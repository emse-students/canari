import type { DataSource } from 'typeorm';
import {
  CANAQUIZ_GAME_RETENTION,
  CanaquizRetentionScheduler,
} from './canaquiz-retention.scheduler';

/**
 * The sweep's control flow over a scripted DataSource: the clock it judges on, the batching, the
 * guards and the failure branches. What the SQL really deletes (finishedAt else createdAt, the
 * cascade to players and answers) is asserted against PostgreSQL in canaquiz-game.integration.spec.ts.
 */
type Call = { sql: string; params?: unknown[] };

function fakeSource(deletes: number[], dbNow = new Date('2026-12-15T03:30:00Z')) {
  const calls: Call[] = [];
  const queue = [...deletes];
  const ds = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      if (sql.includes('SELECT NOW()')) return [{ now: dbNow.toISOString() }];
      return [{ n: queue.shift() ?? 0 }];
    }),
  };
  return { ds: ds as unknown as DataSource, calls, raw: ds };
}

describe('CanaquizRetentionScheduler', () => {
  it('judges on the DATABASE clock, once per run, with the 30 day window', async () => {
    const { ds, calls } = fakeSource([3]);
    const deleted = await new CanaquizRetentionScheduler(ds).purgeOnce();
    expect(deleted).toBe(3);
    expect(calls[0].sql).toContain('SELECT NOW()');
    const del = calls[1];
    expect(del.sql).toContain('COALESCE("finishedAt", "createdAt")');
    expect((del.params?.[0] as Date).toISOString()).toBe('2026-12-15T03:30:00.000Z');
    expect(del.params?.[1]).toBe(CANAQUIZ_GAME_RETENTION);
    expect(CANAQUIZ_GAME_RETENTION).toBe('30 days');
    expect(calls.filter((c) => c.sql.includes('SELECT NOW()'))).toHaveLength(1);
  });

  it('judges at the instant it is given, never reading the wall clock', async () => {
    const { ds, calls } = fakeSource([0]);
    const at = new Date('2030-01-01T00:00:00Z');
    await new CanaquizRetentionScheduler(ds).purgeOnce(at);
    expect(calls.some((c) => c.sql.includes('SELECT NOW()'))).toBe(false);
    expect(calls[0].params?.[0]).toBe(at);
  });

  it('loops while a batch comes back full and stops on the first short one', async () => {
    const { ds, calls } = fakeSource([100, 100, 7]);
    expect(await new CanaquizRetentionScheduler(ds).purgeOnce(new Date())).toBe(207);
    expect(calls).toHaveLength(3);
  });

  it('a failed run is logged and swallowed by the daily tick, and the guard is released', async () => {
    const { ds, raw } = fakeSource([]);
    raw.query.mockRejectedValueOnce(new Error('relation does not exist'));
    const sweep = new CanaquizRetentionScheduler(ds);
    const err = jest.spyOn(sweep['logger'], 'error').mockImplementation();
    await expect(sweep.purgeExpired()).resolves.toBeUndefined();
    expect(err).toHaveBeenCalledTimes(1);
    await sweep.purgeExpired();
    expect(raw.query).toHaveBeenCalledTimes(3);
  });

  it('skips a tick while the previous run is still going', async () => {
    const { ds, raw } = fakeSource([0]);
    let release: () => void = () => undefined;
    raw.query.mockImplementationOnce(() => new Promise((r) => (release = () => r([{ n: 0 }]))));
    const sweep = new CanaquizRetentionScheduler(ds);
    const warn = jest.spyOn(sweep['logger'], 'warn').mockImplementation();
    const first = sweep.purgeExpired();
    await sweep.purgeExpired();
    expect(warn).toHaveBeenCalledTimes(1);
    release();
    await first;
  });

  it('runs once at boot and never takes the process down when the tables are not there yet', async () => {
    const { ds, raw } = fakeSource([2]);
    const sweep = new CanaquizRetentionScheduler(ds);
    await sweep.onApplicationBootstrap();
    expect(raw.query).toHaveBeenCalledTimes(2);
    raw.query.mockRejectedValue(new Error('no such table'));
    jest.spyOn(sweep['logger'], 'error').mockImplementation();
    await expect(sweep.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});
