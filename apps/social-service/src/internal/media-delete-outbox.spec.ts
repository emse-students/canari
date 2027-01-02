import { of, throwError } from 'rxjs';
import {
  MediaDeleteOutbox,
  OUTBOX_CHUNK,
  RECLAIM_GRACE_MS,
  lockMediaReferences,
  queueMediaDeletes,
} from './media-delete-outbox';

/**
 * The reliable-delete outbox: a queued id is deleted unless a row cites it, a failed delete is kept
 * and retried, and the public-image reclaim is dry-run until applied.
 */
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOW = Date.UTC(2026, 11, 9);
const OLD = NOW - 30 * 86_400_000;

const logger = { log: jest.fn(), error: jest.fn(), debug: jest.fn() };

function harness(opts: {
  rows?: unknown[];
  cited?: string[];
  /** The DELETE call (url public-asset-delete); the reservation call has its own default. */
  post?: jest.Mock;
  /** The RESERVATION call (url public-asset-reservation). */
  reserve?: jest.Mock;
  images?: unknown[];
  /** Ids cited only from the second look on (a citation that lands between the scan and the delete). */
  citedLater?: string[];
  /** A table the scan cannot read. */
  unreadable?: string;
}) {
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const run = async (sql: string, params?: unknown[]) => {
    queries.push({ sql, params });
    if (sql.includes('FROM media_delete_outbox')) return opts.rows ?? [];
    return [];
  };
  const db = {
    query: jest.fn(run),
    transaction: jest.fn(async (work: (tx: { query: typeof run }) => Promise<unknown>) =>
      work({ query: run })
    ),
  };
  const deletePost =
    opts.post ??
    jest.fn((_u: string, body: { mediaIds: string[] }, _cfg?: unknown) =>
      of({ data: { deleted: body.mediaIds } })
    );
  const reservePost =
    opts.reserve ??
    jest.fn((_u: string, body: { mediaIds: string[]; action: string }, _cfg?: unknown) =>
      of({ data: body.action === 'reserve' ? { reserved: body.mediaIds } : { released: 1 } })
    );
  const http = {
    post: jest.fn((url: string, body: never, cfg: never) =>
      String(url).includes('public-asset-reservation')
        ? reservePost(url, body, cfg)
        : deletePost(url, body, cfg)
    ),
    deletePost,
    reservePost,
    get: jest.fn(() => of({ data: { items: opts.images ?? [] } })),
  };
  let looks = 0;
  const references = {
    findReferences: jest.fn(async (ids: string[], report?: { tables: unknown[] }) => {
      looks += 1;
      if (opts.unreadable) {
        report?.tables.push({
          table: opts.unreadable,
          label: opts.unreadable,
          ms: 5,
          failed: 'timeout',
        });
      } else {
        report?.tables.push({ table: 'posts', label: 'posts', ms: 7 });
      }
      const m = new Map<string, Set<string>>();
      for (const id of ids) {
        if (opts.cited?.includes(id) || (looks > 1 && opts.citedLater?.includes(id))) {
          m.set(id, new Set(['posts']));
        }
      }
      return m;
    }),
    addAvatarReferences: jest.fn(async () => undefined),
  };
  const outbox = new MediaDeleteOutbox(db as never, http as never, references as never);
  return { outbox, db, http, queries, references };
}

beforeAll(() => {
  process.env.INTERNAL_SECRET = 'test-secret';
});

describe('queueMediaDeletes', () => {
  it('queues valid ids once and skips null and non-UUID entries', async () => {
    const manager = { query: jest.fn().mockResolvedValue([]) };
    const n = await queueMediaDeletes(
      manager,
      logger,
      [A, A.toUpperCase(), null, 'not-a-uuid'],
      'removed',
      'why'
    );
    expect(n).toBe(1);
    expect(manager.query.mock.calls[0][1][0]).toEqual([A]);
    expect(manager.query.mock.calls[0][0]).toContain('ON CONFLICT');
  });

  it('throws inside a transaction but swallows (and logs) when asked to', async () => {
    const manager = { query: jest.fn().mockRejectedValue(new Error('db down')) };
    await expect(queueMediaDeletes(manager, logger, [A], 'removed', 'why')).rejects.toThrow(
      'db down'
    );
    logger.error.mockClear();
    expect(await queueMediaDeletes(manager, logger, [A], 'removed', 'why', { swallow: true })).toBe(
      0
    );
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('MediaDeleteOutbox.drain', () => {
  const row = (id: string, vault = false) => ({ mediaId: id, reason: 'r', vault, attempts: 0 });

  it('reserves, then deletes under the token, and drops the row', async () => {
    const { outbox, http, queries } = harness({ rows: [row(A)] });
    const s = await outbox.drain(true);
    expect(s.deleted).toBe(1);
    const reserve = http.reservePost.mock.calls[0][1];
    expect(reserve).toMatchObject({ action: 'reserve', mediaIds: [A], includeVault: false });
    const del = http.deletePost.mock.calls[0][1];
    expect(del).toMatchObject({ mediaIds: [A], includeVault: false, token: reserve.token });
    expect(queries.some((q) => q.sql.startsWith('DELETE FROM media_delete_outbox'))).toBe(true);
  });

  it('does not delete a referenced object: no delete call, the row is dropped, the reservation released', async () => {
    const { outbox, http, queries } = harness({ rows: [row(A)], cited: [A] });
    const s = await outbox.drain(true);
    expect(s.keptCited).toBe(1);
    expect(http.deletePost).not.toHaveBeenCalled();
    expect(http.reservePost.mock.calls.map((c) => c[1].action)).toEqual(['reserve', 'release']);
    expect(queries.some((q) => q.sql.startsWith('DELETE FROM media_delete_outbox'))).toBe(true);
  });

  it('NO HTTP delete runs inside the transaction: the order is lock, reserve, scan, commit, delete', async () => {
    const events: string[] = [];
    const h = harness({ rows: [row(A)] });
    h.db.transaction.mockImplementation(async (work: (tx: never) => Promise<unknown>) => {
      events.push('tx-begin');
      await work({
        query: async () => {
          events.push('tx-query');
          return [{ mediaId: A }];
        },
      } as never);
      events.push('tx-commit');
    });
    h.http.post.mockImplementation((url: string, body: { action?: string }) => {
      events.push(String(url).includes('reservation') ? `reserve:${body.action}` : 'delete');
      return of({
        data: String(url).includes('reservation') ? { reserved: [A] } : { deleted: [A] },
      });
    });
    h.references.findReferences.mockImplementation(async () => {
      events.push('scan');
      return new Map();
    });
    await h.outbox.drain(true);
    expect(events.filter((e) => !e.startsWith('tx-query'))).toEqual([
      'tx-begin',
      'reserve:reserve',
      'scan',
      'tx-commit',
      'delete',
    ]);
  });

  it('a reservation lost to a citation leaves the row for the next scan and counts no failure', async () => {
    const post = jest.fn(() => of({ data: { deleted: [], reservationLost: [A] } }));
    const { outbox, queries } = harness({ rows: [row(A)], post });
    const s = await outbox.drain(true);
    expect(s).toMatchObject({ deleted: 0, failed: 0, keptCited: 1 });
    expect(queries.some((q) => q.sql.startsWith('DELETE FROM media_delete_outbox'))).toBe(false);
    expect(queries.some((q) => q.sql.includes('attempts = attempts + 1'))).toBe(false);
  });

  it('a delete call that times out keeps the row with attempts + 1; the next drain finds it gone', async () => {
    const post = jest
      .fn()
      .mockReturnValueOnce(throwError(() => new Error('timeout of 20000ms exceeded')));
    const reserve = jest
      .fn()
      .mockReturnValueOnce(of({ data: { reserved: [B] } }))
      .mockReturnValueOnce(of({ data: { gone: [B] } }));
    const { outbox, queries } = harness({ rows: [row(B, true)], post, reserve });
    const first = await outbox.drain(true);
    expect(first.failed).toBe(1);
    expect(queries.some((q) => q.sql.includes('attempts = attempts + 1'))).toBe(true);
    expect(queries.some((q) => q.sql.startsWith('DELETE FROM media_delete_outbox'))).toBe(false);
    // The late completion tombstoned it: the next reservation answers `gone`, the row is dropped.
    const second = await outbox.drain(true);
    expect(second).toMatchObject({ deleted: 0, alreadyGone: 1 });
    expect(post).toHaveBeenCalledTimes(1);
    expect(queries.some((q) => q.sql.startsWith('DELETE FROM media_delete_outbox'))).toBe(true);
  });

  it('a settle DELETE that throws after the group was counted deleted does not count it failed too', async () => {
    const { outbox, db, queries } = harness({ rows: [row(A)] });
    const normal = db.query.getMockImplementation() as (
      sql: string,
      p?: unknown[]
    ) => Promise<unknown[]>;
    db.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.startsWith('DELETE FROM media_delete_outbox')) throw new Error('store went away');
      return normal(sql, params);
    });
    const errors = jest
      .spyOn((outbox as unknown as { logger: { error: (m: string) => void } }).logger, 'error')
      .mockImplementation(() => undefined);
    const s = await outbox.drain(true);
    expect(s.deleted).toBe(1);
    expect(s.failed).toBe(0);
    expect(queries.some((q) => q.sql.includes('attempts = attempts + 1'))).toBe(false);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('outbox DELETE failed'));
  });

  it('a failed reservation call keeps every row of the chunk with attempts + 1 and deletes nothing', async () => {
    const reserve = jest.fn(() => throwError(() => new Error('media down')));
    const { outbox, http } = harness({ rows: [row(A), row(B)], reserve });
    const s = await outbox.drain(true);
    expect(s.failed).toBe(2);
    expect(http.deletePost).not.toHaveBeenCalled();
  });

  it('vault rows are reserved and deleted with includeVault, public rows without', async () => {
    const { outbox, http } = harness({ rows: [row(A, false), row(B, true)] });
    await outbox.drain(true);
    const flags = http.deletePost.mock.calls.map((c) => [c[1].mediaIds, c[1].includeVault]);
    expect(flags).toEqual([
      [[A], false],
      [[B], true],
    ]);
  });

  it('asks chat-delivery for the group avatars too: a drain that skipped them would take a live picture', async () => {
    const { outbox, references } = harness({ rows: [row(A)] });
    await outbox.drain(true);
    expect(references.addAvatarReferences).toHaveBeenCalledWith([A], expect.any(Map));
  });

  it('one chunk that throws is isolated: its rows keep a stored lastError and the next chunk still runs', async () => {
    const ids = Array.from(
      { length: OUTBOX_CHUNK + 1 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    );
    const { outbox, http, queries, references } = harness({ rows: ids.map((id) => row(id)) });
    references.addAvatarReferences.mockRejectedValueOnce(new Error('chat-delivery is down'));
    const s = await outbox.drain(true);
    const stored = queries.filter(
      (q) =>
        q.sql.includes('"lastError"') && String(q.params?.[1]).includes('chat-delivery is down')
    );
    expect(stored).toHaveLength(OUTBOX_CHUNK);
    expect(s.failed).toBe(OUTBOX_CHUNK);
    // The second chunk (one row) was still reserved and deleted.
    expect(http.deletePost).toHaveBeenCalledTimes(1);
    expect(s.deleted).toBe(1);
  });

  it('a chunk that rolls back counts only what is durable, and releases the reservations it took', async () => {
    const reserve = jest.fn(
      (_u: string, body: { mediaIds: string[]; action: string }, _cfg?: unknown) =>
        of({
          data:
            body.action === 'reserve'
              ? { gone: [A], reserved: body.mediaIds.filter((id) => id !== A) }
              : { released: 1 },
        })
    );
    const { outbox, references } = harness({ rows: [row(A), row(B)], reserve });
    references.addAvatarReferences.mockRejectedValueOnce(new Error('chat-delivery is down'));
    const s = await outbox.drain(true);
    // A was "already deleted" inside the rolled-back transaction: that count never happened.
    expect(s.alreadyGone).toBe(0);
    // Both rows of the chunk keep their place with a stored error: counted once each.
    expect(s.failed).toBe(2);
    // B's reservation was taken and is released after the failure.
    const releases = reserve.mock.calls.filter((c) => c[1].action === 'release');
    expect(releases).toHaveLength(1);
    expect(releases[0][1].mediaIds).toEqual([B]);
  });

  it('re-checks the references inside the lock, after the reservation', async () => {
    const { outbox, http, queries, db } = harness({ rows: [row(A)], cited: [A] });
    const s = await outbox.drain(true);
    expect(http.deletePost).not.toHaveBeenCalled();
    expect(s.keptCited).toBe(1);
    expect(db.transaction).toHaveBeenCalled();
    expect(queries.some((q) => q.sql.includes('pg_advisory_xact_lock(hashtextextended'))).toBe(
      true
    );
  });

  it('with the switch off it reserves, deletes and drops NOTHING, and reports what it would do', async () => {
    const reserve = jest.fn((_u: string, body: { mediaIds: string[] }) =>
      of({ data: { reserved: body.mediaIds } })
    );
    const { outbox, http, queries } = harness({
      rows: [{ ...row(A), cause: 'replaced' }],
      reserve,
    });
    const s = await outbox.drain(false);
    expect(s).toMatchObject({
      applied: false,
      wouldDelete: 1,
      wouldDeleteIds: [A],
      wouldDeleteByCause: { replaced: 1 },
      deleted: 0,
    });
    expect(reserve.mock.calls.map((c) => (c[1] as { action?: string }).action)).toEqual([
      'preview',
    ]);
    expect(http.deletePost).not.toHaveBeenCalled();
    expect(queries.some((q) => q.sql.startsWith('DELETE FROM media_delete_outbox'))).toBe(false);
    expect(s.scan.tables).toBe(1);
  });

  it('the switch is the environment variable, off by default', async () => {
    const saved = process.env.MEDIA_DELETE_OUTBOX_APPLY;
    try {
      delete process.env.MEDIA_DELETE_OUTBOX_APPLY;
      const { outbox, http } = harness({ rows: [row(A)] });
      expect((await outbox.drain()).applied).toBe(false);
      expect(http.deletePost).not.toHaveBeenCalled();
      process.env.MEDIA_DELETE_OUTBOX_APPLY = '1';
      expect((await outbox.drain()).applied).toBe(true);
      expect(http.deletePost).toHaveBeenCalled();
    } finally {
      if (saved === undefined) delete process.env.MEDIA_DELETE_OUTBOX_APPLY;
      else process.env.MEDIA_DELETE_OUTBOX_APPLY = saved;
    }
  });

  it('a table the scan cannot read decides nothing: no delete, no throw, the table is named, reservations released', async () => {
    const { outbox, http, queries } = harness({ rows: [row(A)], unreadable: 'big_table' });
    const s = await outbox.drain(true);
    expect(s.undecided).toBe(1);
    expect(s.scan.failed).toEqual(['big_table']);
    expect(http.deletePost).not.toHaveBeenCalled();
    expect(http.reservePost.mock.calls.map((c) => c[1].action)).toEqual(['reserve', 'release']);
    expect(queries.some((q) => q.sql.startsWith('DELETE FROM media_delete_outbox'))).toBe(false);
  });

  it('reads the queue least-recently-tried first with a per-row backoff (no starving head)', async () => {
    const { outbox, queries } = harness({ rows: [] });
    await outbox.drain(true);
    const select = queries.find((q) => q.sql.includes('FROM media_delete_outbox'))?.sql ?? '';
    expect(select).toContain('"lastAttemptAt" NULLS FIRST');
    expect(select).toContain('make_interval');
  });

  it('drops a row media-service refuses (no entry, not on its allowlist)', async () => {
    const reserve = jest.fn(() => of({ data: { refused: [A] } }));
    const { outbox, http } = harness({ rows: [row(A)], reserve });
    expect((await outbox.drain(true)).refused).toBe(1);
    expect(http.deletePost).not.toHaveBeenCalled();
  });

  it('keeps a row whose id a writer pinned: retried later, never deleted, never dropped', async () => {
    const reserve = jest.fn(() => of({ data: { pinned: [A] } }));
    const { outbox, http, queries } = harness({ rows: [row(A)], reserve });
    const out = await outbox.drain(true);
    expect(out).toMatchObject({ failed: 1, pinned: 1 });
    expect(http.deletePost).not.toHaveBeenCalled();
    expect(queries.some((q) => q.sql.startsWith('DELETE FROM media_delete_outbox'))).toBe(false);
  });
});

describe('MediaDeleteOutbox dry-run report', () => {
  const row = (id: string, vault = false) => ({ mediaId: id, reason: 'r', vault, attempts: 0 });

  it('groups by the typed cause, never by the sentence that names an id', async () => {
    const reserve = jest.fn((_u: string, body: { mediaIds: string[] }) =>
      of({ data: { reserved: body.mediaIds } })
    );
    const { outbox } = harness({
      rows: [
        { ...row(A), cause: 'owner_deleted', reason: 'association 1 was deleted' },
        { ...row(B), cause: 'owner_deleted', reason: 'association 2 was deleted' },
      ],
      reserve,
    });
    expect((await outbox.drain(false)).wouldDeleteByCause).toEqual({ owner_deleted: 2 });
  });

  it("an on-demand page never moves the cron's cursor, and the cron never moves the caller's", async () => {
    const full = Array.from({ length: 200 }, (_, i) => ({
      ...row(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`),
      cause: 'removed',
    }));
    const last = full[199].mediaId;
    const { outbox, queries } = harness({ rows: full });
    const cursors = () =>
      queries.filter((q) => q.sql.includes('LIMIT $1')).map((q) => q.params?.[1]);
    expect((await outbox.drain(false, null)).next).toBe(last);
    await outbox.drain(false); // the cron: still at the top
    await outbox.drain(false, A); // the caller's own
    await outbox.drain(false); // the cron: its own second page
    await outbox.drain(false, null); // the caller asks for the top again
    expect(cursors()).toEqual([null, null, A, last, null]);
  });
  const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const E = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

  it('tells every cause apart, through the same allowlist as the delete', async () => {
    const reserve = jest.fn(() => of({ data: { gone: [B], refused: [C], pinned: [D] } }));
    const { outbox, http } = harness({
      rows: [row(A), row(B), row(C), row(D), row(E)],
      cited: [A],
      reserve,
    });
    const s = await outbox.drain(false);
    expect(s).toMatchObject({
      keptCited: 1,
      citedBy: { posts: 1 },
      alreadyGone: 1,
      refused: 1,
      pinned: 1,
      unchecked: 1,
      wouldDelete: 0,
    });
    expect(http.deletePost).not.toHaveBeenCalled();
  });

  it('a media-service that cannot be asked forecasts nothing, never a delete', async () => {
    const reserve = jest.fn(() => throwError(() => new Error('media down')));
    const { outbox } = harness({ rows: [row(A), row(B)], reserve });
    expect(await outbox.drain(false)).toMatchObject({ wouldDelete: 0, unchecked: 2, failed: 0 });
  });
});

describe('MediaDeleteOutbox.reclaimPublicImages', () => {
  const images = [
    { mediaId: A, createdAt: OLD },
    { mediaId: B, createdAt: NOW - RECLAIM_GRACE_MS + 1000 },
    { mediaId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', createdAt: OLD },
  ];

  it('dry-run counts and queues nothing', async () => {
    const { outbox, queries } = harness({
      images,
      cited: ['cccccccc-cccc-4ccc-8ccc-cccccccccccc'],
    });
    const s = await outbox.reclaimPublicImages(false, NOW);
    expect(s).toMatchObject({
      listed: 3,
      cited: 1,
      citedBy: { posts: 1 },
      tooYoung: 1,
      undecided: 0,
      unreferenced: 1,
      unreferencedIds: [A],
      queued: 0,
    });
    expect(queries.some((q) => q.sql.includes('INSERT INTO media_delete_outbox'))).toBe(false);
  });

  it('apply queues only the unreferenced, old ones (a cited image is kept)', async () => {
    const { outbox, queries } = harness({
      images,
      cited: ['cccccccc-cccc-4ccc-8ccc-cccccccccccc'],
    });
    const s = await outbox.reclaimPublicImages(true, NOW);
    expect(s.queued).toBe(1);
    const insert = queries.find((q) => q.sql.includes('INSERT INTO media_delete_outbox'));
    expect(insert?.params?.[0]).toEqual([A]);
  });
});

/**
 * The lock protocol, behaviourally: a stateful fake of the outbox table, so the order of lock,
 * scan and HTTP calls is what is asserted, not the SQL text.
 */
describe('writer lock and drain chunk protocol', () => {
  function fake(queued: string[]) {
    const table = new Set(queued);
    const events: string[] = [];
    const run = async (sql: string, params?: unknown[]) => {
      if (sql.includes('pg_advisory_xact_lock')) {
        events.push(`lock:${String(params?.[0]).replace('media-ref:', '')}`);
        return [];
      }
      if (sql.startsWith('DELETE FROM media_delete_outbox')) {
        events.push('drop-row');
        for (const i of [params?.[0]].flat() as string[]) table.delete(i);
        return [];
      }
      if (sql.startsWith('SELECT "mediaId" FROM media_delete_outbox WHERE "mediaId" = ANY')) {
        return ((params?.[0] ?? []) as string[])
          .filter((i) => table.has(i))
          .map((mediaId) => ({ mediaId }));
      }
      if (sql.includes('FROM media_delete_outbox')) {
        return [...table].map((mediaId) => ({ mediaId, reason: 'r', vault: false, attempts: 0 }));
      }
      return [];
    };
    const db = {
      query: jest.fn(run),
      transaction: jest.fn(async (work: (tx: { query: typeof run }) => Promise<unknown>) =>
        work({ query: run })
      ),
    };
    const post = jest.fn((url: string, body: { mediaIds: string[] }) => {
      const reservation = String(url).includes('reservation');
      events.push(reservation ? 'reserve' : 'delete');
      return of({ data: reservation ? { reserved: body.mediaIds } : { deleted: body.mediaIds } });
    });
    const references = {
      findReferences: jest.fn(async () => {
        events.push('scan');
        return new Map<string, Set<string>>();
      }),
      addAvatarReferences: jest.fn(async () => undefined),
    };
    const outbox = new MediaDeleteOutbox(
      db as never,
      { post, get: jest.fn() } as never,
      references as never
    );
    return { table, events, outbox, post, references, run };
  }

  it('a writer lock drops NOTHING: a vault row queued for deletion survives a citation request', async () => {
    const f = fake([A]);
    const dropped = await lockMediaReferences({ query: f.run } as never, logger, [A]);
    expect(dropped).toEqual([A]);
    expect(f.table.has(A)).toBe(true);
    expect(f.events).toEqual([`lock:${A}`]);
  });

  it('the chunk takes every lock in sorted order, then reserves, then scans, then (outside the transaction) deletes', async () => {
    const f = fake([B, A]);
    await f.outbox.drain(true);
    const locks = f.events.filter((e) => e.startsWith('lock:')).slice(0, 2);
    expect(locks).toEqual([`lock:${A}`, `lock:${B}`]);
    expect(f.events.indexOf('reserve')).toBeLessThan(f.events.indexOf('scan'));
    expect(f.events.indexOf('scan')).toBeLessThan(f.events.indexOf('delete'));
  });

  it('a reference that lands before the in-transaction scan keeps the object and drops the row', async () => {
    const f = fake([A]);
    f.references.findReferences.mockImplementation(async () => new Map([[A, new Set(['posts'])]]));
    const s = await f.outbox.drain(true);
    expect(f.post.mock.calls.some((c) => !String(c[0]).includes('reservation'))).toBe(false);
    expect(s.keptCited).toBe(1);
    expect(f.table.has(A)).toBe(false);
  });

  it('scans once per chunk, not once per id', async () => {
    const ids = Array.from(
      { length: OUTBOX_CHUNK },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    );
    const f = fake(ids);
    await f.outbox.drain(true);
    expect(f.references.findReferences).toHaveBeenCalledTimes(1);
  });

  it('takes the locks in ONE batch per transaction: a second call on the same manager throws', async () => {
    const manager = { query: jest.fn().mockResolvedValue([]) };
    await lockMediaReferences(manager as never, logger, [B, A]);
    await expect(lockMediaReferences(manager as never, logger, [A])).rejects.toThrow(
      /ONE sorted batch/
    );
    expect(manager.query.mock.calls.map((c) => c[1][0])).toEqual([
      `media-ref:${A}`,
      `media-ref:${B}`,
    ]);
  });

  it('ignores non-UUIDs and does nothing for an empty list', async () => {
    const q = jest.fn().mockResolvedValue([]);
    expect(await lockMediaReferences({ query: q } as never, logger, [null, 'x'])).toEqual([]);
    expect(q).not.toHaveBeenCalled();
  });

  it('the dry run pages through the queue by cursor and wraps when a page is short', async () => {
    const seen: unknown[] = [];
    const db = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM media_delete_outbox') && sql.includes('LIMIT $1')) {
          seen.push(params?.[1]);
          return seen.length === 1
            ? Array.from({ length: 200 }, (_, i) => ({
                mediaId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
                reason: 'r',
                vault: false,
                attempts: 0,
              }))
            : [];
        }
        return [];
      }),
      transaction: jest.fn(),
    };
    const references = {
      findReferences: jest.fn(async () => new Map()),
      addAvatarReferences: jest.fn(),
    };
    const outbox = new MediaDeleteOutbox(
      db as never,
      { post: jest.fn(), get: jest.fn() } as never,
      references as never
    );
    await outbox.drain(false);
    await outbox.drain(false);
    await outbox.drain(false);
    expect(seen[0]).toBeNull();
    expect(seen[1]).not.toBeNull();
    expect(seen[2]).toBeNull();
  });
});
