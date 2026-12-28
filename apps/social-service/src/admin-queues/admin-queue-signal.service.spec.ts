import { Logger } from '@nestjs/common';
import { ADMIN_QUEUES_CHANGED_EVENT, AdminQueueSignal } from './admin-queue-signal.service';

/**
 * The admin badges' signal (lead, 2026-11-18): one content-free frame to the accounts the queue's
 * scope SQL names, never a throw. Who those accounts are is proved against PostgreSQL in
 * `bde-moderation.integration.spec`.
 */
describe('AdminQueueSignal', () => {
  let error: jest.SpyInstance;
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  function make(rows: { uid: string }[] | Error) {
    const query = jest.fn(async (_sql: string, _params: unknown[]) => {
      if (rows instanceof Error) throw rows;
      return rows;
    });
    const publishChannelEvent = jest.fn(async () => undefined);
    const signal = new AdminQueueSignal({ query } as never, { publishChannelEvent } as never);
    return { signal, query, publishChannelEvent };
  }

  it('sends one empty frame to each account named once', async () => {
    const { signal, query, publishChannelEvent } = make([{ uid: 'a' }, { uid: 'b' }, { uid: 'a' }]);
    await signal.changed({ queue: 'agenda', associationId: 'asso' });
    expect(query.mock.calls[0][1]).toEqual(['asso', null]);
    expect(publishChannelEvent).toHaveBeenCalledWith(ADMIN_QUEUES_CHANGED_EVENT, {}, ['a', 'b']);
  });

  it('names the platform admins of an agenda change only when no manager holds the event (owner, 2026-12-16)', async () => {
    const { signal, query } = make([{ uid: 'a' }]);
    await signal.changed({ queue: 'agenda', associationId: 'asso' });
    const sql = query.mock.calls[0][0] as string;
    expect(sql).toContain(
      'admin = true AND $2::uuid IS NULL AND NOT EXISTS (SELECT 1 FROM association_members mgr_m'
    );
    // The profile queues stay the admins' alone, unscoped.
    await signal.changed({ queue: 'profile-corrections' });
    expect(query.mock.calls[1][0]).not.toContain('mgr_m');
  });

  it('tells every admin and the account itself when an agenda manager changes (owner, 2026-12-16)', async () => {
    const { signal, query } = make([{ uid: 'adm' }, { uid: 'u1' }]);
    await signal.changed({ queue: 'agenda-managers', userId: 'u1' });
    expect(query.mock.calls[0][1]).toEqual(['u1']);
    expect(query.mock.calls[0][0]).toContain('admin = true');
  });

  it('tells the MANAGE_ASSO holders of the request BDE, and the platform admins only when it has none', async () => {
    const { signal, query, publishChannelEvent } = make([{ uid: 'mgr' }]);
    await signal.changed({ queue: 'association-requests', bdeId: 'bde' });
    expect(query.mock.calls[0][1]).toEqual(['bde']);
    const sql = query.mock.calls[0][0] as string;
    expect(sql).toContain('association_members ar_m');
    expect(sql).toContain('admin = true');
    // The rescue arm: admins only while no manager holds the BDE.
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM association_members nm');
    expect(publishChannelEvent).toHaveBeenCalledWith(ADMIN_QUEUES_CHANGED_EVENT, {}, ['mgr']);
  });

  it('asks nothing for no report, and sends nothing to nobody', async () => {
    const none = make([{ uid: 'a' }]);
    await none.signal.changed({ queue: 'moderation', reportIds: [] });
    expect(none.query).not.toHaveBeenCalled();
    const nobody = make([]);
    await nobody.signal.changed({ queue: 'profile-corrections' });
    expect(nobody.publishChannelEvent).not.toHaveBeenCalled();
  });

  it('a failure is logged at error and never thrown', async () => {
    const { signal } = make(new Error('db down'));
    await expect(signal.changed({ queue: 'profile-corrections' })).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('NOT told'));
  });
});
