import { ConflictException, Logger } from '@nestjs/common';
import { AssociationsService } from './associations.service';
import { EVENT_DELETE_STALE } from './event-delete-base';

/**
 * THE OWED-DELETE GUARD IS WIRED INTO THE DELETE: a delete naming a `base` the event no longer holds
 * (or after which a registration was created) is a typed 409 and deletes NOTHING; a delete with no
 * base is unaffected and reads nothing. Fails if the call is moved or dropped from
 * `deleteCalendarEvent`.
 */
function makeService(counts: { participants: number; exceptions: number }) {
  const row = {
    id: 'ev-1',
    associationId: 'asso-1',
    title: 'Gala',
    description: null,
    startsAt: new Date('2026-10-06T18:00:00.000Z'),
    endsAt: null,
    kind: 'event',
    imageMediaId: null,
  };
  const calendarRepo = {
    delete: jest.fn(async () => undefined),
    query: jest.fn(async (sql: string) =>
      sql.includes('event_participants') ? [{ n: counts.participants }] : [{ n: counts.exceptions }]
    ),
  };
  const service = new AssociationsService(
    undefined as never,
    undefined as never,
    calendarRepo as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    { enabled: () => false, tell: async () => 0 } as never
  );
  const s = service as any;
  s.findById = jest.fn(async () => ({}));
  s.findCalendarEventForAssociation = jest.fn(async () => row);
  s.releaseMedia = jest.fn(async () => undefined);
  s.tellAdminQueues = jest.fn(async () => undefined);
  return { service, calendarRepo };
}

const base = {
  title: 'Gala',
  description: '',
  startsAt: '2026-10-06T18:00:00.000Z',
  endsAt: null,
  kind: 'event',
  at: '2026-10-01T10:00:00.000Z',
};

describe('deleteCalendarEvent owed-delete guard', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('refuses and deletes nothing when a registration was created after the base', async () => {
    const { service, calendarRepo } = makeService({ participants: 1, exceptions: 0 });
    const err = await service
      .deleteCalendarEvent('asso-1', 'ev-1', { base })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({ code: EVENT_DELETE_STALE });
    expect(calendarRepo.delete).not.toHaveBeenCalled();
  });

  it('deletes when nothing changed since the base', async () => {
    const { service, calendarRepo } = makeService({ participants: 0, exceptions: 0 });
    await service.deleteCalendarEvent('asso-1', 'ev-1', { base });
    expect(calendarRepo.delete).toHaveBeenCalledWith({ id: 'ev-1' });
  });

  it('a direct delete (no base) reads nothing and deletes whatever exists', async () => {
    const { service, calendarRepo } = makeService({ participants: 5, exceptions: 5 });
    await service.deleteCalendarEvent('asso-1', 'ev-1', {});
    expect(calendarRepo.query).not.toHaveBeenCalled();
    expect(calendarRepo.delete).toHaveBeenCalled();
  });
});
