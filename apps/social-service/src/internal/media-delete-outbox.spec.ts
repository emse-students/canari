import { of, throwError } from 'rxjs';
import {
  MediaDeleteOutbox,
  OUTBOX_CHUNK,
  RECLAIM_GRACE_MS,
  claimMediaReferences,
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
  post?: jest.Mock;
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
  const http = {
    post: opts.post ?? jest.fn(() => of({ data: { deleted: [A] } })),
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
      'why'
    );
    expect(n).toBe(1);
    expect(manager.query.mock.calls[0][1][0]).toEqual([A]);
    expect(manager.query.mock.calls[0][0]).toContain('ON CONFLICT');
  });

  it('throws inside a transaction but swallows (and logs) when asked to', async () => {
    const manager = { query: jest.fn().mockRejectedValue(new Error('db down')) };
    await expect(queueMediaDeletes(manager, logger, [A], 'why')).rejects.toThrow('db down');
    logger.error.mockClear();
    expect(await queueMediaDeletes(manager, logger, [A], 'why', { swallow: true })).toBe(0);
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('MediaDeleteOutbox.drain', () => {
  const row = (id: string, vault = false) => ({ mediaId: id, reason: 'r', vault, attempts: 0 });

  it('deletes an unreferenced id and drops its row', async () => {
    const { outbox, http, queries } = harness({ rows: [row(A)] });
    const s = await outbox.drain(true);
    expect(s.deleted).toBe(1);
    expect(http.post.mock.calls[0][1]).toEqual({ mediaIds: [A], includeVault: false });
    expect(queries.some((q) => q.sql.startsWith('DELETE FROM media_delete_outbox'))).toBe(true);
  });

  it('does not delete a referenced object: the call is never made and the row is dropped', async () => {
    const { outbox, http, queries } = harness({ rows: [row(A)], cited: [A] });
    const s = await outbox.drain(true);
    expect(s.keptCited).toBe(1);
    expect(http.post).not.toHaveBeenCalled();
    expect(queries.some((q) => q.sql.startsWith('DELETE FROM media_delete_outbox'))).toBe(true);
  });

  it('retries a failed delete: the row stays with attempts + 1, the next drain succeeds', async () => {
    const post = jest
      .fn()
      .mockReturnValueOnce(throwError(() => new Error('media down')))
      .mockReturnValueOnce(of({ data: { deleted: [B] } }));
    const { outbox, queries } = harness({ rows: [row(B, true)], post });
    const first = await outbox.drain(true);
    expect(first.failed).toBe(1);
    expect(queries.some((q) => q.sql.includes('attempts = attempts + 1'))).toBe(true);
    expect(queries.some((q) => q.sql.startsWith('DELETE FROM media_delete_outbox'))).toBe(false);
    const second = await outbox.drain(true);
    expect(second.deleted).toBe(1);
    expect(post.mock.calls[1][1]).toEqual({ mediaIds: [B], includeVault: true });
  });

  it('asks chat-delivery for the group avatars too: a drain that skipped them would take a live picture', async () => {
    const { outbox, references } = harness({ rows: [row(A)] });
    await outbox.drain(true);
    expect(references.addAvatarReferences).toHaveBeenCalledWith([A], expect.any(Map));
  });

  it('re-checks the references inside a per-id advisory lock right before the delete', async () => {
    const { outbox, http, queries, db } = harness({ rows: [row(A)], citedLater: [A] });
    const s = await outbox.drain(true);
    // Cited between the batch scan and the delete: the call is never made.
    expect(http.post).not.toHaveBeenCalled();
    expect(s.keptCited).toBe(1);
    expect(db.transaction).toHaveBeenCalled();
    expect(queries.some((q) => q.sql.includes('pg_advisory_xact_lock(hashtextextended'))).toBe(
      true
    );
  });

  it('with the switch off it deletes and drops NOTHING, and reports what it would do', async () => {
    const { outbox, http, queries } = harness({ rows: [row(A)] });
    const s = await outbox.drain(false);
    expect(s).toMatchObject({ applied: false, wouldDelete: 1, deleted: 0 });
    expect(http.post).not.toHaveBeenCalled();
    expect(queries.some((q) => q.sql.startsWith('DELETE FROM media_delete_outbox'))).toBe(false);
    expect(s.scan.tables).toBe(1);
  });

  it('the switch is the environment variable, off by default', async () => {
    const saved = process.env.MEDIA_DELETE_OUTBOX_APPLY;
    try {
      delete process.env.MEDIA_DELETE_OUTBOX_APPLY;
      const { outbox, http } = harness({ rows: [row(A)] });
      expect((await outbox.drain()).applied).toBe(false);
      expect(http.post).not.toHaveBeenCalled();
      process.env.MEDIA_DELETE_OUTBOX_APPLY = '1';
      expect((await outbox.drain()).applied).toBe(true);
      expect(http.post).toHaveBeenCalled();
    } finally {
      if (saved === undefined) delete process.env.MEDIA_DELETE_OUTBOX_APPLY;
      else process.env.MEDIA_DELETE_OUTBOX_APPLY = saved;
    }
  });

  it('a table the scan cannot read decides nothing: no delete, no throw, the table is named', async () => {
    const { outbox, http, queries } = harness({ rows: [row(A)], unreadable: 'big_table' });
    const s = await outbox.drain(true);
    expect(s.undecided).toBe(1);
    expect(s.scan.failed).toEqual(['big_table']);
    expect(http.post).not.toHaveBeenCalled();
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
    const post = jest.fn(() => of({ data: { deleted: [] } }));
    const { outbox } = harness({ rows: [row(A)], post });
    expect((await outbox.drain(true)).refused).toBe(1);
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
    expect(s).toMatchObject({ listed: 3, cited: 1, tooYoung: 1, unreferenced: 1, queued: 0 });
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
 * un-queue, scan and HTTP call is what is asserted, not the SQL text.
 */
describe('writer claim and drain chunk protocol', () => {
  function fake(queued: string[], onScan?: (ids: string[]) => void) {
    const table = new Set(queued);
    const events: string[] = [];
    const run = async (sql: string, params?: unknown[]) => {
      if (sql.includes('pg_advisory_xact_lock')) {
        events.push(`lock:${String(params?.[0]).replace('media-ref:', '')}`);
        return [];
      }
      if (sql.startsWith('DELETE FROM media_delete_outbox') && sql.includes('RETURNING')) {
        const gone = ((params?.[0] ?? []) as string[]).filter((i) => table.delete(i));
        events.push(`unqueue:${gone.length}`);
        return gone.map((mediaId) => ({ mediaId }));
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
    const post = jest.fn((_u: string, body: { mediaIds: string[] }) => {
      events.push('http');
      return of({ data: { deleted: body.mediaIds } });
    });
    const references = {
      findReferences: jest.fn(async (ids: string[]) => {
        events.push('scan');
        onScan?.(ids);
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

  it('a writer claim un-queues the id, so the drain makes NO delete call for it', async () => {
    const f = fake([A, B]);
    // The batch SELECT has read both rows; the writer claims A before the chunk transaction.
    const drain = f.outbox.drain(true);
    await claimMediaReferences({ query: f.run } as never, logger, [A]);
    const s = await drain;
    expect(f.table.has(A)).toBe(false);
    expect(s.keptCited).toBeGreaterThanOrEqual(0);
    expect(f.post.mock.calls.flatMap((c) => c[1].mediaIds)).not.toContain(A);
  });

  it('the chunk takes every lock in sorted order, then re-reads the queue, then scans, then deletes', async () => {
    const f = fake([B, A]);
    await f.outbox.drain(true);
    const first = f.events.filter((e) => e.startsWith('lock:')).slice(0, 2);
    expect(first).toEqual([`lock:${A}`, `lock:${B}`]);
    expect(f.events.indexOf('http')).toBeGreaterThan(f.events.lastIndexOf('scan') - 1);
    expect(f.events.indexOf(`lock:${B}`)).toBeLessThan(f.events.indexOf('http'));
  });

  it('a reference that lands inside the transaction scan keeps the object', async () => {
    const f = fake([A]);
    f.references.findReferences
      .mockImplementationOnce(async () => new Map())
      .mockImplementation(async () => new Map([[A, new Set(['posts'])]]));
    const s = await f.outbox.drain(true);
    expect(f.post).not.toHaveBeenCalled();
    expect(s.keptCited).toBe(1);
  });

  it('scans once per chunk, not once per id', async () => {
    const ids = Array.from(
      { length: OUTBOX_CHUNK },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    );
    const f = fake(ids);
    await f.outbox.drain(true);
    // One batch scan plus one in-transaction scan for the single chunk.
    expect(f.references.findReferences).toHaveBeenCalledTimes(2);
  });

  it('claim ignores non-UUIDs and does nothing for an empty list', async () => {
    const q = jest.fn().mockResolvedValue([]);
    expect(await claimMediaReferences({ query: q } as never, logger, [null, 'x'])).toEqual([]);
    expect(q).not.toHaveBeenCalled();
  });

  it('the dry run pages through the queue by cursor and wraps when a page is short', async () => {
    const seen: unknown[] = [];
    const db = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM media_delete_outbox')) {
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
