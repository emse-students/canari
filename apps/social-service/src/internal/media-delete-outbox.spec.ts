import { of, throwError } from 'rxjs';
import { MediaDeleteOutbox, RECLAIM_GRACE_MS, queueMediaDeletes } from './media-delete-outbox';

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
}) {
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const db = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      if (sql.includes('FROM media_delete_outbox')) return opts.rows ?? [];
      return [];
    }),
  };
  const http = {
    post: opts.post ?? jest.fn(() => of({ data: { deleted: [A] } })),
    get: jest.fn(() => of({ data: { items: opts.images ?? [] } })),
  };
  const references = {
    findReferences: jest.fn(async (ids: string[]) => {
      const m = new Map<string, Set<string>>();
      for (const id of ids) if (opts.cited?.includes(id)) m.set(id, new Set(['posts']));
      return m;
    }),
    addAvatarReferences: jest.fn(async () => undefined),
  };
  const outbox = new MediaDeleteOutbox(db as never, http as never, references as never);
  return { outbox, db, http, queries };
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
    const s = await outbox.drain();
    expect(s.deleted).toBe(1);
    expect(http.post.mock.calls[0][1]).toEqual({ mediaIds: [A], includeVault: false });
    expect(queries.some((q) => q.sql.startsWith('DELETE FROM media_delete_outbox'))).toBe(true);
  });

  it('does not delete a referenced object: the call is never made and the row is dropped', async () => {
    const { outbox, http, queries } = harness({ rows: [row(A)], cited: [A] });
    const s = await outbox.drain();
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
    const first = await outbox.drain();
    expect(first.failed).toBe(1);
    expect(queries.some((q) => q.sql.includes('attempts = attempts + 1'))).toBe(true);
    expect(queries.some((q) => q.sql.startsWith('DELETE FROM media_delete_outbox'))).toBe(false);
    const second = await outbox.drain();
    expect(second.deleted).toBe(1);
    expect(post.mock.calls[1][1]).toEqual({ mediaIds: [B], includeVault: true });
  });

  it('drops a row media-service refuses (no entry, not on its allowlist)', async () => {
    const post = jest.fn(() => of({ data: { deleted: [] } }));
    const { outbox } = harness({ rows: [row(A)], post });
    expect((await outbox.drain()).refused).toBe(1);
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
