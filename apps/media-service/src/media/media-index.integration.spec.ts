/// <reference types="jest" />

/**
 * THE MEDIA INDEX AGAINST A REAL POSTGRESQL - migration 001 included (media-index.ts,
 * media-index-postgres.ts; docs/wiki/services/media-service.md, "Moving the state to Postgres").
 *
 * What only a real database can judge: the advisory lock ordering two replicas' sections, the
 * `lock_timeout` bound turning a stuck wait into a refusal, the jsonb round trip, the NULL row that
 * carries a removal, and the import's set-based upsert. Each ordering is run deterministically: a raw
 * client holds the lock in an open transaction, the test reads `pg_locks` until the replica's section
 * is parked on it, then commits. No sleep anywhere.
 *
 * GATED ON `MEDIA_IT_DATABASE_URL`; CI's `boot-nest-apps` sets it for media-service and refuses a
 * skip. Locally, against a throwaway PostgreSQL:
 *
 *   MEDIA_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- media-index.integration
 *
 * Everything happens in a throwaway schema, created first and dropped at the end.
 */
import * as fs from 'fs-extra';
import * as os from 'os';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { Logger } from '@nestjs/common';
import { Client, Pool } from 'pg';
import { MediaIndex } from './media-index';
import { MEDIA_INDEX_LOCK, PostgresIndexBackend } from './media-index-postgres';

const URL = process.env.MEDIA_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

type Entry = { ownerId?: string; holds?: { chat: { dueAt: number } | null } };

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const DIGEST = 'b'.repeat(64);

maybe('the media index on PostgreSQL', () => {
  const schema = `media_it_${randomBytes(6).toString('hex')}`;
  const pools: Pool[] = [];
  const dirs: string[] = [];
  let admin: Client;
  let logged: Record<'log' | 'warn' | 'error' | 'debug', string[]>;

  /** A pool on the throwaway schema: one per replica, as two containers each hold their own. */
  function pool(): Pool {
    const p = new Pool({ connectionString: URL, options: `-c search_path=${schema}`, max: 2 });
    pools.push(p);
    return p;
  }

  async function replica(file: string | null = null): Promise<MediaIndex<Entry>> {
    const index = new MediaIndex<Entry>(new PostgresIndexBackend<Entry>(pool()), file);
    await index.boot();
    return index;
  }

  /** Empties both tables between cases: each case starts from an index nobody wrote. */
  async function truncate(): Promise<void> {
    await admin.query(`TRUNCATE ${schema}.media_index_entries, ${schema}.media_erased_owners`);
  }

  /** Resolves once a session is parked waiting for the index lock (read, never slept on). */
  async function untilParkedOnTheLock(): Promise<void> {
    for (;;) {
      const { rows } = await admin.query<{ n: string }>(
        `SELECT count(*) AS n FROM pg_locks
         WHERE locktype = 'advisory' AND NOT granted
           AND ((classid::bigint << 32) | objid::bigint) = $1::bigint`,
        [MEDIA_INDEX_LOCK]
      );
      if (Number(rows[0].n) > 0) return;
    }
  }

  /** A raw client holding the index lock in an open transaction, as a frozen replica would. */
  async function holdTheLock(): Promise<{ release: () => Promise<void> }> {
    const holder = new Client({ connectionString: URL });
    await holder.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT pg_advisory_xact_lock($1::bigint)', [MEDIA_INDEX_LOCK]);
    return {
      release: async () => {
        await holder.query('COMMIT');
        await holder.end();
      },
    };
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
  });

  afterAll(async () => {
    for (const p of pools) await p.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
    for (const dir of dirs) fs.removeSync(dir);
  });

  beforeEach(() => {
    logged = { log: [], warn: [], error: [], debug: [] };
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => void logged[level].push(String(args[0])));
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('migration 001 applies, and applies again as a no-op; the boot refuses a database without it', async () => {
    const backend = new PostgresIndexBackend<Entry>(pool());
    // Absent: the boot refuses, naming the file that was not applied.
    await expect(backend.prepareSchema({})).rejects.toThrow('001_media_index.sql was not applied');
    // Applied twice, as the deploy ledger's replay and the local estate do.
    await backend.prepareSchema({ TYPEORM_SYNCHRONIZE: '1' });
    await backend.prepareSchema({ TYPEORM_SYNCHRONIZE: '1' });
    await expect(backend.prepareSchema({})).resolves.toBeUndefined();
    const { rows } = await admin.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY 1`,
      [schema]
    );
    expect(rows.map((r) => r.table_name)).toEqual(['media_erased_owners', 'media_index_entries']);
  });

  it("two replicas see each other's writes and removals, through the jsonb and bigint round trip", async () => {
    await truncate();
    const one = await replica();
    const two = await replica();
    const at = 1_765_000_000_000; // past 2^31, as every millisecond time is

    await one.section(() => {
      one.items[A] = { ownerId: 'alice', holds: { chat: { dueAt: at } } };
      one.items[B] = { ownerId: 'bob', holds: { chat: null } };
      one.erasedOwners[DIGEST] = at;
    });
    expect(
      await two.section(() => ({ items: { ...two.items }, erased: { ...two.erasedOwners } }))
    ).toEqual({
      items: {
        [A]: { ownerId: 'alice', holds: { chat: { dueAt: at } } },
        [B]: { ownerId: 'bob', holds: { chat: null } },
      },
      erased: { [DIGEST]: at },
    });

    await two.section(() => {
      delete two.items[A];
      delete two.erasedOwners[DIGEST];
    });
    expect(
      await one.section(() => [Object.keys(one.items), Object.keys(one.erasedOwners)])
    ).toEqual([[B], []]);
    // A removal is a NULL row, never a deleted one: a replica that has not looked still learns of it.
    const { rows } = await admin.query(
      `SELECT entry FROM ${schema}.media_index_entries WHERE media_id = $1`,
      [A]
    );
    expect(rows).toEqual([{ entry: null }]);
    // And a fresh boot does not resurrect it.
    expect(Object.keys((await replica()).committedCopy().items)).toEqual([B]);
  });

  it('a section waits for the lock another replica holds, and its body runs on what that one committed', async () => {
    await truncate();
    const one = await replica();
    const two = await replica();
    // `two` holds the lock in a section of its own: simulated by a raw holder, then `two` writes.
    const held = await holdTheLock();
    let ran = false;
    const claiming = one.section(() => {
      ran = true;
      if (A in one.items) return 'taken';
      one.items[A] = { ownerId: 'alice' };
      return 'claimed';
    });
    await untilParkedOnTheLock();
    expect(ran).toBe(false);
    // While `one` waits, the holder lets go and `two` claims first: `one` must see that claim.
    await held.release();
    const results = await Promise.all([
      claiming,
      two.section(() => {
        if (A in two.items) return 'taken';
        two.items[A] = { ownerId: 'bob' };
        return 'claimed';
      }),
    ]);
    // Exactly one claim, whichever replica the lock served first.
    expect([...results].sort()).toEqual(['claimed', 'taken']);
    const winner = results[0] === 'claimed' ? 'alice' : 'bob';
    expect((await one.section(() => one.items[A])).ownerId).toBe(winner);
    expect((await two.section(() => two.items[A])).ownerId).toBe(winner);
  });

  it('a wait past lock_timeout is a refusal on the request that waited, and keeps nothing', async () => {
    await truncate();
    const one = await replica();
    const held = await holdTheLock();
    try {
      await expect(
        one.section(() => {
          one.items[C] = { ownerId: 'carol' };
        })
      ).rejects.toMatchObject({ code: '55P03' }); // lock_not_available
    } finally {
      await held.release();
    }
    expect(one.committedCopy().items).toEqual({});
    // The lock and the queue are free again.
    await one.section(() => {
      one.items[C] = { ownerId: 'carol' };
    });
    expect(Object.keys((await replica()).committedCopy().items)).toEqual([C]);
  }, 30_000);

  it('a body that throws rolls the transaction back and leaves no row', async () => {
    await truncate();
    const one = await replica();
    await expect(
      one.section(() => {
        one.items[A] = { ownerId: 'alice' };
        throw new Error('refused');
      })
    ).rejects.toThrow('refused');
    const { rows } = await admin.query(
      `SELECT count(*)::int AS n FROM ${schema}.media_index_entries`
    );
    expect(rows[0].n).toBe(0);
  });

  it('imports a JSON index written by a build without Postgres: the rows it names, NULL for the rest', async () => {
    await truncate();
    const running = await replica();
    await running.section(() => {
      running.items[A] = { ownerId: 'stale' };
      running.items[C] = { ownerId: 'gone-since' };
      running.erasedOwners['c'.repeat(64)] = 1;
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-index-it-'));
    dirs.push(dir);
    const file = path.join(dir, 'media_metadata.json');
    await fs.writeJson(file, {
      items: { [A]: { ownerId: 'alice' }, [B]: { ownerId: 'bob' } },
      erasedOwners: { [DIGEST]: 9 },
    });

    const booted = await replica(file);
    expect(booted.committedCopy()).toEqual({
      items: { [A]: { ownerId: 'alice' }, [B]: { ownerId: 'bob' } },
      erasedOwners: { [DIGEST]: 9 },
    });
    expect(
      logged.warn.some((w) => w.includes('imported as the truth: 3 row(s) written, 2 removed'))
    ).toBe(true);
    // The replica already running learns of all of it at its next section.
    expect(await running.section(() => ({ ...running.items }))).toEqual({
      [A]: { ownerId: 'alice' },
      [B]: { ownerId: 'bob' },
    });

    // The next commit writes the snapshot back WITH postgresSeq: a second boot imports nothing.
    await booted.section(() => {
      booted.items[C] = { ownerId: 'carol' };
    });
    await booted.flushSnapshots();
    expect((await fs.readJson(file)).postgresSeq).toBe(booted.watermark);
    logged.warn = [];
    await replica(file);
    expect(logged.warn.filter((w) => w.includes('imported as the truth'))).toEqual([]);
  });
});
