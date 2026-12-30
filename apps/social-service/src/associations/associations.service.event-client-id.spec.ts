import { ConflictException, GoneException } from '@nestjs/common';
import { AssociationsService } from './associations.service';

/**
 * AN OWED EVENT CREATE SENT TWICE IS ONE EVENT (migration 265, `event-client-id.ts`). The service's
 * part: the claim is written in the event's own transaction, the row is saved UNDER the device's id,
 * a replay returns the stored event and neither saves nor announces again, and a tombstoned or
 * foreign id is refused before any row is written. Same stand-in shape as
 * `associations.service.never-auto-validates.spec.ts`.
 */

type Row = Record<string, unknown>;

const EVENT_ID = '2b5d6b0e-5c6e-4a0e-9a0a-0f6a4f3a9c11';
const CREATE = { id: EVENT_ID, title: 'Gala', startsAt: '2026-10-06T18:00:00.000Z' };

/** `claims`: what `event_client_ids` holds; `stored`: the event rows. */
function makeService(opts: { claim?: Row | null; stored?: Row | null }) {
  const saved: Row[] = [];
  const calendarRepo = {
    create: jest.fn((e: Row) => ({ id: 'server-minted', ...e })),
    save: jest.fn(async (e: Row) => {
      saved.push({ ...e });
      return e;
    }),
    findOne: jest.fn(async () => opts.stored ?? null),
  };
  const claimed: unknown[][] = [];
  const manager = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      if (sql.includes('INSERT INTO event_client_ids')) {
        claimed.push(params);
        return opts.claim ? [] : [{ id: params[0] }];
      }
      if (sql.includes('FROM event_client_ids')) return opts.claim ? [opts.claim] : [];
      return [];
    }),
    getRepository: () => calendarRepo,
  };
  Object.assign(calendarRepo, {
    manager: {
      transaction: async (work: (m: unknown) => unknown) => work(manager),
      query: manager.query,
      getRepository: manager.getRepository,
    },
  });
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
  const notify = jest.fn().mockResolvedValue(undefined);
  Object.assign(service, {
    findById: jest.fn(async () => ({ id: 'asso-1' })),
    detachLinksBeforeCreate: jest.fn(async () => undefined),
    serializeCalendarEvent: jest.fn((e: Row) => e),
    notifyEventValidatorsOfProposal: notify,
  });
  return { service, saved, claimed, notify };
}

const live = { associationId: 'asso-1', userId: 'alice', deletedAt: null };

describe('createCalendarEvent with a client id - an owed create is one event', () => {
  it('claims the id and saves the row under it', async () => {
    const { service, saved, claimed, notify } = makeService({});
    await service.createCalendarEvent('asso-1', CREATE as never, 'alice', {});
    expect(claimed).toEqual([[EVENT_ID, 'asso-1', 'alice']]);
    expect(saved[0].id).toBe(EVENT_ID);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('a replay returns the stored event: nothing saved, nothing announced again', async () => {
    const stored = { id: EVENT_ID, status: 'pending', title: 'Gala' };
    const { service, saved, notify } = makeService({ claim: live, stored });
    const out = await service.createCalendarEvent('asso-1', CREATE as never, 'alice', {});
    expect(out).toBe(stored);
    expect(saved).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it('a replay answers before the organiser is checked again: findById is never reached', async () => {
    // MUTATION: moving the early lookup below findById makes a lost right refuse a landed create.
    const stored = { id: EVENT_ID, status: 'pending', title: 'Gala' };
    const { service, saved, claimed } = makeService({ claim: live, stored });
    const findById = jest.fn().mockRejectedValue(new Error('the right was lost'));
    Object.assign(service, { findById });
    const out = await service.createCalendarEvent('asso-1', CREATE as never, 'alice', {});
    expect(out).toBe(stored);
    expect(findById).not.toHaveBeenCalled();
    expect(claimed).toHaveLength(0);
    expect(saved).toHaveLength(0);
  });

  it('reads the event row FOR SHARE in the creating transaction', async () => {
    const { service } = makeService({});
    const repo = (service as never as { calendarRepo: { findOne: jest.Mock } }).calendarRepo;
    await service.createCalendarEvent('asso-1', CREATE as never, 'alice', {});
    expect(repo.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ lock: { mode: 'pessimistic_read' } })
    );
  });

  it('a late replay of a deleted event answers 410 and writes no row', async () => {
    const { service, saved } = makeService({
      claim: { ...live, deletedAt: new Date() },
      stored: null,
    });
    await expect(
      service.createCalendarEvent('asso-1', CREATE as never, 'alice', {})
    ).rejects.toBeInstanceOf(GoneException);
    expect(saved).toHaveLength(0);
  });

  it("another writer's id answers 409", async () => {
    const { service, saved } = makeService({ claim: live, stored: { id: EVENT_ID } });
    await expect(
      service.createCalendarEvent('asso-1', CREATE as never, 'mallory', {})
    ).rejects.toBeInstanceOf(ConflictException);
    expect(saved).toHaveLength(0);
  });

  it('a create with no id is as before: no claim, a server-minted id', async () => {
    const { service, saved, claimed } = makeService({});
    await service.createCalendarEvent(
      'asso-1',
      { title: 'Gala', startsAt: CREATE.startsAt } as never,
      'alice',
      {}
    );
    expect(claimed).toHaveLength(0);
    expect(saved[0].id).toBe('server-minted');
  });
});
