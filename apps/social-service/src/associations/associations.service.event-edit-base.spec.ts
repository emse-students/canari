import { ConflictException, Logger } from '@nestjs/common';
import { AssociationsService } from './associations.service';
import {
  AssociationCalendarEventKind,
  AssociationCalendarEventStatus,
} from './entities/association-calendar-event.entity';
import { EVENT_EDIT_STALE } from './event-edit-base';

/**
 * THE OWED-EDIT GUARD IS WIRED INTO THE UPDATE: an edit naming a `base` the stored event no longer
 * holds is a typed 409 and writes NOTHING; an edit with no base is unaffected. The guard's own cases
 * are in `event-edit-base.spec.ts`; this one fails if the call is moved or dropped from
 * `applyCalendarEventUpdate`. The collaborators are replaced as in the revalidation spec.
 */

type Overrides = Record<string, unknown>;

function makeService(event: Overrides) {
  const saved: Overrides[] = [];
  const calendarRepo = {
    save: jest.fn(async (e: Overrides) => {
      // A snapshot, because the service keeps mutating the same entity object afterwards.
      saved.push({ ...e });
      return e;
    }),
    // The announcement re-reads the status (it must still be pending): the stored row, as written.
    findOne: jest.fn(async () => row),
  };

  // POSITIONAL, AND FOURTEEN LONG - keep these comments aligned with the parameter list in
  // `associations.service.ts`, and change them in the same commit that changes it.
  const service = new AssociationsService(
    undefined as never, // assoRepo
    undefined as never, // memberRepo
    calendarRepo as never, // calendarRepo
    undefined as never, // coOwnerRepo
    undefined as never, // docRepo
    undefined as never, // reviewerGrantRepo
    undefined as never, // postRepo
    undefined as never, // formRepo
    undefined as never, // productRepo
    undefined as never, // redis
    undefined as never, // httpService
    undefined as never, // notifications
    undefined as never, // userTagService
    { enabled: () => false, tell: async () => 0 } as never // lydiaNotifier
  );

  const row: Overrides = {
    id: 'ev-1',
    associationId: 'asso-1',
    title: 'Gala',
    description: null,
    startsAt: new Date('2026-10-06T18:00:00.000Z'),
    endsAt: new Date('2026-10-06T23:00:00.000Z'),
    createdBy: 'author-1',
    kind: AssociationCalendarEventKind.Event,
    status: AssociationCalendarEventStatus.Validated,
    validatedAt: new Date('2026-09-01T09:00:00.000Z'),
    validatedBy: 'bde-1',
    linkedFormId: null,
    ...event,
  };

  // What a moved start re-plans (`rearmReminders`) is written on the lock's own manager.
  const manager = { query: jest.fn(async () => []) };
  const notifiedValidators = jest.fn().mockResolvedValue(undefined);
  const notifiedAssoAdmins = jest.fn();
  Object.assign(service, {
    findById: jest.fn(async () => ({ id: 'asso-1' })),
    // The event lock is a transaction in production; here the work simply runs on the stub repo.
    withEventLock: async (_id: string, work: (repo: unknown, manager: unknown) => unknown) =>
      work(calendarRepo, manager),
    findCalendarEventForAssociation: jest.fn(async () => row),
    batchLoadCoOwners: jest.fn(async () => new Map()),
    syncCoOwners: jest.fn(async () => []),
    serializeCalendarEvent: jest.fn((e: Overrides) => e),
    // The event's parties, read once before either notice is written ('author-1' validates too).
    eventPartyIds: jest.fn(async () => new Set(['author-1'])),
    notifyEventValidatorsOfProposal: notifiedValidators,
    notifyEventReopenedParties: notifiedAssoAdmins,
  });

  return { service, row, saved, notifiedValidators, notifiedAssoAdmins, manager };
}

describe('updateCalendarEvent - an owed edit written from a stale base', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('is a 409 EVENT_EDIT_STALE and the stored event is left untouched', async () => {
    const { service, row, saved } = makeService({});
    const err = await service
      .updateCalendarEvent(
        'asso-1',
        'ev-1',
        { title: 'Soiree', base: { title: 'Old title' } } as never,
        { callerUserId: 'admin-1' }
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({ code: EVENT_EDIT_STALE });
    expect(saved).toEqual([]);
    expect(row.title).toBe('Gala');
  });

  it('applies when the base still holds', async () => {
    const { service, saved } = makeService({});
    await service.updateCalendarEvent(
      'asso-1',
      'ev-1',
      { title: 'Soiree', base: { title: 'Gala' } } as never,
      { callerUserId: 'admin-1' }
    );
    expect(saved[0]?.title).toBe('Soiree');
  });

  it('leaves an edit with no base unaffected (a direct edit)', async () => {
    const { service, saved } = makeService({});
    await service.updateCalendarEvent('asso-1', 'ev-1', { title: 'Soiree' } as never, {
      callerUserId: 'admin-1',
    });
    expect(saved[0]?.title).toBe('Soiree');
  });

  it('is a 409 when the event became a series and a date is sent without its rule', async () => {
    const { service, saved } = makeService({
      recurrence: { intervalWeeks: 1, weekdays: [2], until: '2027-06-01' },
    });
    const err = await service
      .updateCalendarEvent(
        'asso-1',
        'ev-1',
        {
          startsAt: '2026-10-07T18:00:00.000Z',
          base: { startsAt: '2026-10-06T18:00:00.000Z' },
        } as never,
        { callerUserId: 'admin-1' }
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({ code: EVENT_EDIT_STALE });
    expect(saved).toEqual([]);
  });

  it('still applies a text-only owed edit on a series', async () => {
    const { service, saved } = makeService({
      recurrence: { intervalWeeks: 1, weekdays: [2], until: '2027-06-01' },
    });
    await service.updateCalendarEvent(
      'asso-1',
      'ev-1',
      { title: 'Soiree', base: { title: 'Gala' } } as never,
      { callerUserId: 'admin-1' }
    );
    expect(saved[0]?.title).toBe('Soiree');
  });

  it('checks the base BEFORE the kind and before any date demotion', async () => {
    const { service, saved } = makeService({});
    const err = await service
      .updateCalendarEvent(
        'asso-1',
        'ev-1',
        {
          kind: 'break',
          startsAt: '2026-10-02T18:00:00.000Z',
          base: { title: 'Not the title' },
        } as never,
        { callerUserId: 'admin-1', isGlobalAdmin: false }
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(saved).toEqual([]);
  });
});
