/// <reference types="jest" />

/**
 * THE MEDIA INDEX AGAINST A REAL POSTGRESQL - migration 001 included (media-index.ts,
 * media-index-postgres.ts; docs/wiki/services/media-state-postgres.md, "Moving the state to Postgres (owner, 2026-12-05)").
 *
 * What only a real database can judge: the advisory lock ordering two replicas' sections, the
 * `lock_timeout` bound turning a stuck wait into a refusal, the jsonb round trip, the NULL row that
 * carries a removal, the import's set-based upsert and its `import` mark (once, and refused over rows
 * the last snapshot did not hold), the merge of a rollback against its base, the reaping of old
 * removal rows and the whole reload of a replica behind it, the migration applied under the lock, the
 * pool's `idle_in_transaction_session_timeout`, and a section whose session the server ended. And the
 * upload ledger (slice 2, migration 002): two replicas racing ONE member's budget through the real
 * `MediaService.reserveUploadBudget`, the rows of a boot whose liveness lock the server freed
 * released by the next section of another replica (and that replica told it lost its lock), an
 * orderly stop releasing its own rows. Each ordering is run deterministically: a raw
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
import { randomBytes, randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { Client, Pool } from 'pg';
import { LivenessLostError, MediaIndex, baseFileOf } from './media-index';
import { MEDIA_INDEX_LOCK, PostgresIndexBackend, mediaIndexPool } from './media-index-postgres';
import { MEMBER_UPLOAD_OVER_BUDGET, MediaService } from './media.service';
import { erasedOwnerKey } from './erased-owners';

const URL = process.env.MEDIA_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

type Entry = { ownerId?: string; holds?: { chat: { dueAt: number } | null }; purgedAt?: number };

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444';
const DIGEST = 'b'.repeat(64);
/** How many reads of `pg_locks` a case waits for a parked section before it fails. */
const PARK_READS = 5_000;
const LEDGER = { ledger: true } as const;

maybe('the media index on PostgreSQL', () => {
  const schema = `media_it_${randomBytes(6).toString('hex')}`;
  const pools: Pool[] = [];
  const dirs: string[] = [];
  let admin: Client;
  let logged: Record<'log' | 'warn' | 'error' | 'debug', string[]>;
  const backends: Array<PostgresIndexBackend<Entry>> = [];
  /**
   * This file's liveness-lock namespace: advisory locks are per DATABASE, and the schema is not, so
   * a run beside another one in the same database must not read the other's boots as its own.
   */
  const NS = 0x10000000 + randomBytes(3).readUIntBE(0, 3);
  /** Every liveness loss a backend reported: never `process.exit` in a spec. */
  const lost = new Map<PostgresIndexBackend<Entry>, Error[]>();
  /** Resolves on a backend's first liveness loss: what a case awaits instead of polling. */
  const whenLost = new Map<PostgresIndexBackend<Entry>, Promise<Error>>();
  /** The backend under each replica a case booted. */
  const backendOf = new Map<MediaIndex<Entry>, PostgresIndexBackend<Entry>>();

  /** A backend on its own pool, its liveness loss recorded. */
  function backend(): PostgresIndexBackend<Entry> {
    let signal!: (err: Error) => void;
    const made: PostgresIndexBackend<Entry> = new PostgresIndexBackend<Entry>(pool(), {
      lockNamespace: NS,
      onLivenessLost: (err) => {
        lost.set(made, [...(lost.get(made) ?? []), err]);
        signal(err);
      },
    });
    whenLost.set(made, new Promise<Error>((resolve) => (signal = resolve)));
    backends.push(made);
    return made;
  }

  /** A pool on the throwaway schema: one per replica, as two containers each hold their own. */
  function pool(): Pool {
    const p = new Pool({ connectionString: URL, options: `-c search_path=${schema}`, max: 2 });
    pools.push(p);
    return p;
  }

  async function replica(file: string | null = null): Promise<MediaIndex<Entry>> {
    const store = backend();
    const index = new MediaIndex<Entry>(store, file);
    backendOf.set(index, store);
    await index.boot();
    return index;
  }

  /** Empties the tables between cases: each case starts from an index nobody wrote. */
  async function truncate(): Promise<void> {
    await admin.query(
      `TRUNCATE ${schema}.media_index_entries, ${schema}.media_erased_owners, ${schema}.media_index_marks, ${schema}.media_upload_ledger, ${schema}.media_upload_sessions CASCADE`
    );
  }

  /** A file in a throwaway directory. */
  function tmpFile(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-index-it-'));
    dirs.push(dir);
    return path.join(dir, 'media_metadata.json');
  }

  /**
   * Resolves once `count` sessions are parked waiting for the index lock (read, never slept on). The
   * reads are BOUNDED: a regression that never parks fails the case with a reason instead of hanging
   * until jest's timeout.
   */
  async function untilParkedOnTheLock(count = 1): Promise<void> {
    for (let read = 0; read < PARK_READS; read += 1) {
      const { rows } = await admin.query<{ n: string }>(
        `SELECT count(*) AS n FROM pg_locks
         WHERE locktype = 'advisory' AND NOT granted
           AND ((classid::bigint << 32) | objid::bigint) = $1::bigint`,
        [MEDIA_INDEX_LOCK]
      );
      if (Number(rows[0].n) >= count) return;
    }
    throw new Error(`${count} section(s) never parked on the index lock in ${PARK_READS} reads`);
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

  /**
   * Ends every liveness connection (a closed backend ignores its own end), then every pool, and
   * forgets them. Run after EACH case: a replica holds a liveness session plus a pool of two, and a
   * suite that kept them all until the end exhausted the server's `max_connections` in CI.
   */
  async function endConnections(): Promise<void> {
    for (const made of backends.splice(0)) {
      await made.close(0).catch(() => undefined);
    }
    for (const p of pools.splice(0)) if (!p.ended) await p.end();
  }

  afterAll(async () => {
    await endConnections();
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
  afterEach(async () => {
    await endConnections(); // under the spied logger, so a closing replica prints nothing
    jest.restoreAllMocks();
  });

  it('migration 001 applies, and applies again as a no-op; the boot refuses a database without it', async () => {
    const store = backend();
    // Absent: the boot refuses, naming the files that were not applied.
    await expect(store.prepareSchema({})).rejects.toThrow(
      /001_media_index\.sql, .*002_media_upload_ledger\.sql, .*003_media_upload_sessions\.sql, .*004_media_chunk_uploads\.sql not applied/
    );
    // Applied twice, as the deploy ledger's replay and the local estate do.
    await store.prepareSchema({ TYPEORM_SYNCHRONIZE: '1' });
    await store.prepareSchema({ TYPEORM_SYNCHRONIZE: '1' });
    await expect(store.prepareSchema({})).resolves.toBeUndefined();
    const { rows } = await admin.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY 1`,
      [schema]
    );
    expect(rows.map((r) => r.table_name)).toEqual([
      'media_chunk_upload_parts',
      'media_erased_owners',
      'media_index_entries',
      'media_index_marks',
      'media_upload_ledger',
      'media_upload_session_parts',
      'media_upload_sessions',
    ]);
  });

  it('applies the migration under the index lock: a boot waits for the replica holding it', async () => {
    const store = backend();
    const held = await holdTheLock();
    let done = false;
    const preparing = store.prepareSchema({ TYPEORM_SYNCHRONIZE: '1' }).then(() => {
      done = true;
    });
    await untilParkedOnTheLock();
    expect(done).toBe(false);
    await held.release();
    await preparing;
    expect(done).toBe(true);
  });

  it('the pool ends a transaction left idle: idle_in_transaction_session_timeout is set', async () => {
    const env = { DB_HOST: 'h', DB_USERNAME: 'u', DB_PASSWORD: 'p', DB_DATABASE: 'd' };
    const p = mediaIndexPool(env, { connectionString: URL, options: `-c search_path=${schema}` });
    pools.push(p);
    const { rows } = await p.query<{ idle_in_transaction_session_timeout: string }>(
      'SHOW idle_in_transaction_session_timeout'
    );
    expect(rows[0].idle_in_transaction_session_timeout).toBe('30s');
  });

  it('takes its liveness lock from DB_* fields, as the estate boots it (the password a SCRAM login needs)', async () => {
    // Every other case reaches the database through a connection string, which carries the password
    // in an ENUMERABLE field; the estate passes separate fields, and pg-pool hides the password one.
    const url = new globalThis.URL(URL as string);
    const env = {
      DB_HOST: url.hostname,
      DB_PORT: url.port || '5432',
      DB_USERNAME: decodeURIComponent(url.username),
      DB_PASSWORD: decodeURIComponent(url.password),
      DB_DATABASE: url.pathname.slice(1),
    };
    const p = mediaIndexPool(env, { options: `-c search_path=${schema}` });
    pools.push(p);
    const store = new PostgresIndexBackend<Entry>(p, {
      lockNamespace: NS,
      onLivenessLost: (err) => {
        throw err;
      },
    });
    await store.prepareSchema({ TYPEORM_SYNCHRONIZE: '1' });
    const bootId = await store.acquireBoot();
    expect(bootId).toBeGreaterThan(0);
    await store.close(bootId);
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
    // A rollback: the build without Postgres started from the last snapshot, which held every row.
    await admin.query(
      `INSERT INTO ${schema}.media_index_marks (name, seq) VALUES ('snapshot', $1::bigint)
       ON CONFLICT (name) DO UPDATE SET seq = EXCLUDED.seq`,
      [running.watermark]
    );
    const file = tmpFile();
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

    // The import mark is durable state: a second boot on the same file imports nothing, and the
    // file is never written back (read-only since slice 5).
    expect(await fs.readJson(file)).not.toHaveProperty('postgresSeq');
    logged.warn = [];
    await replica(file);
    expect(logged.warn.filter((w) => w.includes('imported as the truth'))).toEqual([]);
  });

  it('imports a file ONCE: the same bytes found again after the import revert nothing', async () => {
    await truncate();
    const file = tmpFile();
    const unstamped = { items: { [A]: { ownerId: 'alice' } }, erasedOwners: {} };
    await fs.writeJson(file, unstamped);
    const first = await replica(file);
    await first.section(() => {
      delete first.items[A];
      first.items[B] = { ownerId: 'bob' };
    });
    await first.settle();
    // A second replica booting on the pre-Postgres file, still on disk because nothing rewrites it.
    const second = await replica(file);
    expect(second.committedCopy().items).toEqual({ [B]: { ownerId: 'bob' } });
    const { rows } = await admin.query(
      `SELECT name, seq::int AS seq FROM ${schema}.media_index_marks WHERE name = 'import'`
    );
    expect(rows).toEqual([{ name: 'import', seq: 1 }]);
  });

  it('refuses a file that would revert rows committed after the last snapshot, at ERROR', async () => {
    await truncate();
    const running = await replica();
    await running.section(() => {
      running.items[A] = { ownerId: 'alice' };
    });
    const file = tmpFile();
    await fs.writeJson(file, { items: { [C]: { ownerId: 'carol' } }, erasedOwners: {} });
    const booted = await replica(file);
    expect(booted.committedCopy().items).toEqual({ [A]: { ownerId: 'alice' } });
    expect(
      logged.error.some((e) =>
        e.includes('Postgres holds 1 row(s) committed after the last snapshot written (seq 0')
      )
    ).toBe(true);
    // The file is read-only here: refused means left as it is, never set aside.
    expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)]);
    logged.error = [];
  });

  it('reaps removal rows past the horizon, never the one holding the highest seq', async () => {
    await truncate();
    const one = await replica();
    await one.section(() => {
      one.items[A] = {};
      one.items[B] = {};
      one.erasedOwners[DIGEST] = 1;
    });
    await one.section(() => {
      delete one.items[A];
      delete one.erasedOwners[DIGEST];
    });
    await one.section(() => {
      delete one.items[B];
    });
    expect(await one.reapRemovals(60_000)).toBe(0);
    await admin.query(
      `UPDATE ${schema}.media_index_entries SET written_at = written_at - interval '2 minutes'`
    );
    await admin.query(
      `UPDATE ${schema}.media_erased_owners SET written_at = written_at - interval '2 minutes'`
    );
    expect(await one.reapRemovals(60_000)).toBe(2);
    const { rows } = await admin.query(
      `SELECT media_id FROM ${schema}.media_index_entries ORDER BY 1`
    );
    expect(rows).toEqual([{ media_id: B }]);
    // The seq stays monotonic: the next write lands after the row kept.
    const before = one.watermark;
    await one.section(() => {
      one.items[C] = {};
    });
    expect(one.watermark).toBe(before + 1);
  });

  it('merges a rollback against its base: its changes applied, rows it never saw kept', async () => {
    await truncate();
    const file = tmpFile();
    const running = await replica(file);
    await running.section(() => {
      running.items[A] = { ownerId: 'alice' };
      running.items[B] = { ownerId: 'bob' };
      running.erasedOwners[DIGEST] = 5;
    });
    // What the last build to write a snapshot left: the file and its base, stamped.
    const state = { ...running.committedCopy(), postgresSeq: running.watermark };
    await fs.writeJson(baseFileOf(file), state);
    await running.close();
    // Committed after the snapshot, by a replica writing no file: the rollback never sees it.
    const other = await replica();
    await other.section(() => {
      other.items[C] = { ownerId: 'carol' };
    });
    await fs.writeJson(file, {
      items: { [B]: { ownerId: 'bob' }, [D]: { ownerId: 'dan' } },
      erasedOwners: {},
    });
    const booted = await replica(file);
    expect(booted.committedCopy()).toEqual({
      items: { [B]: { ownerId: 'bob' }, [C]: { ownerId: 'carol' }, [D]: { ownerId: 'dan' } },
      erasedOwners: {},
    });
    expect(
      logged.warn.some((w) =>
        w.includes('merged: what it changed from its base, 1 row(s) written, 2 removed')
      )
    ).toBe(true);
  });

  it('imports, not refuses, after an import whose boot snapshot never landed and a rollback', async () => {
    await truncate();
    await backend().boot({
      items: { [A]: { ownerId: 'alice' } },
      erasedOwners: {},
      digest: 'first',
      readBase: () => null,
      isGone: () => false,
    });
    const file = tmpFile();
    await fs.writeJson(file, {
      items: { [A]: { ownerId: 'alice' }, [B]: { ownerId: 'bob' } },
      erasedOwners: {},
    });
    const booted = await replica(file);
    expect(Object.keys(booted.committedCopy().items).sort()).toEqual([A, B]);
    expect(logged.error).toEqual([]);
  });

  it('a replica behind the reap reloads whole, and sees the removal it never read', async () => {
    await truncate();
    const one = await replica();
    const two = await replica();
    await one.section(() => {
      one.items[A] = {};
      one.items[B] = {};
    });
    await two.section(() => Object.keys(two.items));
    await one.section(() => {
      delete one.items[A];
    });
    await one.section(() => {
      one.items[C] = {};
    });
    await admin.query(
      `UPDATE ${schema}.media_index_entries SET written_at = written_at - interval '2 minutes'`
    );
    expect(await one.reapRemovals(60_000)).toBe(1);
    expect(await two.section(() => Object.keys(two.items).sort())).toEqual([B, C]);
    expect(logged.warn.some((w) => w.includes('reloading the whole index'))).toBe(true);
  });

  it('a whole reload whose top row is a removal: the next section is a delta, a new seq is above every one', async () => {
    await truncate();
    const one = await replica();
    const two = await replica();
    await one.section(() => {
      one.items[A] = {};
      one.items[B] = {};
    });
    await two.section(() => Object.keys(two.items));
    await one.section(() => {
      delete one.items[A];
    });
    await one.section(() => {
      one.items[C] = {};
    });
    // The top row is a removal: C removed last.
    await one.section(() => {
      delete one.items[C];
    });
    await admin.query(
      `UPDATE ${schema}.media_index_entries SET written_at = written_at - interval '2 minutes'`
    );
    expect(await one.reapRemovals(60_000)).toBe(1);
    const { rows } = await admin.query<{ top: string }>(
      `SELECT max(seq)::text AS top FROM ${schema}.media_index_entries`
    );
    const top = Number(rows[0].top);
    // The reload: the watermark is the store's top, held by C's removal row - not B's live row.
    expect(await two.section(() => Object.keys(two.items))).toEqual([B]);
    expect(two.watermark).toBe(top);
    logged.warn = [];
    await two.section(() => {
      two.items[D] = {};
    });
    expect(logged.warn.filter((w) => w.includes('reloading the whole index'))).toEqual([]);
    expect(two.watermark).toBe(top + 1);
    expect(await one.section(() => Object.keys(one.items).sort())).toEqual([B, D]);
  });

  it('a merge never undoes an erasure or a delete committed after the base', async () => {
    await truncate();
    const file = tmpFile();
    const running = new MediaIndex<Entry>(backend(), file, undefined, (e) => Boolean(e.purgedAt));
    await running.boot();
    await running.section(() => {
      running.items[A] = { ownerId: 'alice' };
      running.items[B] = { ownerId: 'bob' };
      running.erasedOwners[DIGEST] = 100;
    });
    await fs.writeJson(baseFileOf(file), {
      ...running.committedCopy(),
      postgresSeq: running.watermark,
    });
    await running.close();
    const base = await fs.readJson(baseFileOf(file));
    const other = await replica();
    await other.section(() => {
      other.items[A] = { purgedAt: 5 };
      other.erasedOwners[DIGEST] = 200;
      delete other.items[B];
    });
    await fs.writeJson(file, {
      items: {
        [A]: { ownerId: 'alice', holds: { chat: null } },
        [B]: { ownerId: 'bob', holds: { chat: null } },
      },
      erasedOwners: { [DIGEST]: 150 },
    });
    expect(base.postgresSeq).toBeGreaterThan(0);
    const booted = new MediaIndex<Entry>(backend(), file, undefined, (e) => Boolean(e.purgedAt));
    await booted.boot();
    expect(booted.committedCopy()).toEqual({
      items: { [A]: { purgedAt: 5 } },
      erasedOwners: { [DIGEST]: 200 },
    });
  });

  it('a section whose session the server ends fails alone: the process lives, the next one runs', async () => {
    await truncate();
    const one = await replica();
    const held = await holdTheLock();
    const parked = one.section(() => {
      one.items[A] = {};
    });
    await untilParkedOnTheLock();
    await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_locks
       WHERE locktype = 'advisory' AND NOT granted
         AND ((classid::bigint << 32) | objid::bigint) = $1::bigint`,
      [MEDIA_INDEX_LOCK]
    );
    await expect(parked).rejects.toThrow(/terminat/i);
    await held.release();
    await one.section(() => {
      one.items[B] = {};
    });
    expect(Object.keys(one.committedCopy().items)).toEqual([B]);
    logged.error = [];
  });

  /** A MediaService over a replica: the real budget code, no storage (a reservation stores nothing). */
  function serviceOver(index: MediaIndex<Entry>): MediaService {
    const service = Object.create(MediaService.prototype) as MediaService;
    const internals = service as unknown as Record<string, unknown>;
    internals.meta = index;
    internals.logger = new Logger('MediaService');
    return service;
  }

  /** Opens an upload session row through `index`'s store (no caps in the way); its id. */
  async function openSession(
    index: MediaIndex<Entry>,
    ownerId: string,
    bytes: number
  ): Promise<string> {
    const id = randomUUID();
    const now = Date.now();
    const refused = await index.sessions.insertUnderCaps(
      {
        id,
        ownerId,
        totalBytes: bytes,
        partBytes: 1024 * 1024,
        createdAt: now,
        expiresAt: now + 86_400_000,
        touched: false,
        completingBoot: null,
        budgetPending: false,
      },
      {
        maxOpenPerOwner: 100,
        maxStagedBytes: Number.MAX_SAFE_INTEGER,
        maxOwnerStagedBytes: Number.MAX_SAFE_INTEGER,
        emptyTtlMs: 86_400_000,
        now,
      }
    );
    expect(refused).toBeNull();
    return id;
  }

  /** The ledger rows as the database holds them. */
  async function ledgerRows(): Promise<Array<{ boot_id: number; kind: string; bytes: string }>> {
    const { rows } = await admin.query<{ boot_id: number; kind: string; bytes: string }>(
      `SELECT boot_id, kind, bytes FROM ${schema}.media_upload_ledger ORDER BY boot_id`
    );
    return rows;
  }

  it('two replicas racing ONE member budget: exactly one passes, its reservation a row of its boot', async () => {
    await truncate();
    const one = await replica();
    const two = await replica();
    const GB = 1024 * 1024 * 1024;
    // Both sections wait on the index lock a raw client holds, then race for it: the default bound
    // is 2 GB, so the two 1.5 GB reservations cannot both fit, whichever replica goes first.
    // Each reservation is granted to a session of its own (slice 3), whose open row keeps it.
    const sessionOf = new Map([
      [one, await openSession(one, 'member', 1.5 * GB)],
      [two, await openSession(two, 'member', 1.5 * GB)],
    ]);
    const held = await holdTheLock();
    const racing = [one, two].map((index) =>
      serviceOver(index)
        .reserveUploadBudget('ephemeral', 'member', 1.5 * GB, sessionOf.get(index) as string)
        .then(
          () => 'granted',
          (err: { response?: { code?: string } }) => err.response?.code ?? String(err)
        )
    );
    await untilParkedOnTheLock(2);
    await held.release();
    const results = await Promise.all(racing);
    expect([...results].sort()).toEqual(['granted', MEMBER_UPLOAD_OVER_BUDGET]);
    const winner = results[0] === 'granted' ? one : two;
    const rows = await ledgerRows();
    expect(rows).toEqual([
      { boot_id: winner.liveBootId, kind: 'member-upload', bytes: String(1.5 * GB) },
    ]);
    // The pseudonym, never the id.
    const { rows: keys } = await admin.query<{ owner_key: string }>(
      `SELECT owner_key FROM ${schema}.media_upload_ledger`
    );
    expect(keys).toEqual([{ owner_key: erasedOwnerKey('member') }]);
  });

  it("a dead boot's rows are released by another replica's next section; a live boot's are kept", async () => {
    await truncate();
    const one = await replica();
    const two = await replica();
    const reservation = await one.section(
      () => one.reserve('member-upload', erasedOwnerKey('member'), 1000, null),
      LEDGER
    );
    expect(reservation.id).toMatch(/^[0-9a-f-]{36}$/);
    // Alive: the other replica reads the row, and leaves it.
    expect(
      await two.section(() => two.ledgerRows('member-upload').map((r) => r.bytes), LEDGER)
    ).toEqual([1000]);
    expect(await ledgerRows()).toHaveLength(1);

    // The process of `one` dies: the server ends the session holding its liveness lock (waiting
    // until that backend is gone, so the lock is free - a fact, not a delay).
    const { rows: killed } = await admin.query<{ ok: boolean }>(
      `SELECT pg_terminate_backend(pid, 10000) AS ok FROM pg_locks
       WHERE locktype = 'advisory' AND granted AND objsubid = 2
         AND classid = $1::integer::oid AND objid = $2::integer::oid`,
      [NS, one.liveBootId]
    );
    expect(killed).toEqual([{ ok: true }]);

    expect(await two.section(() => two.ledgerRows('member-upload'), LEDGER)).toEqual([]);
    expect(await ledgerRows()).toEqual([]);
    expect(logged.warn).toContainEqual(
      expect.stringContaining(`ledger row(s) of boot(s) ${one.liveBootId} released`)
    );
    // And `one` was told, once: in an estate it exits, since every replica now reads it as dead.
    const store = backendOf.get(one) as PostgresIndexBackend<Entry>;
    await whenLost.get(store);
    expect(lost.get(store)).toHaveLength(1);
    expect(lost.get(backendOf.get(two) as PostgresIndexBackend<Entry>)).toBeUndefined();
  });

  it('an orderly stop releases its own rows: nothing is left to reclaim, no WARN', async () => {
    await truncate();
    const one = await replica();
    const two = await replica();
    await one.section(
      () => one.reserve('upload-in-flight', erasedOwnerKey('member'), 0, 42),
      LEDGER
    );
    expect(await ledgerRows()).toHaveLength(1);
    await one.close();
    expect(await ledgerRows()).toEqual([]);
    expect(await two.section(() => two.ledgerRows('upload-in-flight'), LEDGER)).toEqual([]);
    expect(logged.warn.filter((line) => line.includes('[LEDGER]'))).toEqual([]);
  });

  it('a release outside a section is written by the section it queues', async () => {
    await truncate();
    const one = await replica();
    const handle = await one.section(
      () => one.reserve('chat-reel', erasedOwnerKey('member'), 7, null),
      LEDGER
    );
    expect(await ledgerRows()).toHaveLength(1);
    handle.release();
    handle.release();
    await one.settle();
    expect(await ledgerRows()).toEqual([]);
  });

  it('a replica whose OWN lock is free refuses its ledger sections (rolled back), told once; plain sections run', async () => {
    await truncate();
    const one = await replica();
    const store = backendOf.get(one) as PostgresIndexBackend<Entry>;
    // The lock is freed WITHOUT ending its connection (unlocked through that very session), so no
    // connection event fires: only the FACT read by the next ledger section can find it.
    const liveness = (store as unknown as { liveness: Client }).liveness;
    await liveness.query('SELECT pg_advisory_unlock($1::integer, $2::integer)', [
      NS,
      one.liveBootId,
    ]);
    expect(lost.get(store)).toBeUndefined();
    await expect(
      one.section(() => one.reserve('member-upload', erasedOwnerKey('member'), 1, null), LEDGER)
    ).rejects.toThrow(LivenessLostError);
    expect(await ledgerRows()).toEqual([]);
    expect(lost.get(store)).toHaveLength(1);
    expect(logged.error).toContainEqual(
      expect.stringContaining('expected after a Postgres restart or a terminated session')
    );
    // The index itself is still served: a download's section reads neither the ledger nor pg_locks.
    await one.section(() => {
      one.items[A] = { ownerId: 'alice' };
    });
    expect((await replica()).committedCopy().items[A]).toEqual({ ownerId: 'alice' });
  });

  it('the liveness session is never ended for idling: its own timeouts are off', async () => {
    await truncate();
    const one = await replica();
    const { rows } = await admin.query<{ pid: number }>(
      `SELECT pid FROM pg_locks
       WHERE locktype = 'advisory' AND granted AND objsubid = 2
         AND classid = $1::integer::oid AND objid = $2::integer::oid`,
      [NS, one.liveBootId]
    );
    expect(rows).toHaveLength(1);
    // Read from the session itself through the backend's private client: its settings, not the pool's.
    const liveness = (backendOf.get(one) as unknown as { liveness: Client }).liveness;
    const idle = await liveness.query<{ idle_session_timeout: string }>(
      'SHOW idle_session_timeout'
    );
    const statement = await liveness.query<{ statement_timeout: string }>('SHOW statement_timeout');
    expect([idle.rows[0], statement.rows[0]]).toEqual([
      { idle_session_timeout: '0' },
      { statement_timeout: '0' },
    ]);
  });

  // --- Slice 3: the upload sessions' rows (migration 003, upload-session-store-postgres.ts) ---

  /** Frees a boot's liveness lock as its process's death would (the server ends that session). */
  async function killBoot(index: MediaIndex<Entry>): Promise<void> {
    const { rows } = await admin.query<{ ok: boolean }>(
      `SELECT pg_terminate_backend(pid, 10000) AS ok FROM pg_locks
       WHERE locktype = 'advisory' AND granted AND objsubid = 2
         AND classid = $1::integer::oid AND objid = $2::integer::oid`,
      [NS, index.liveBootId]
    );
    expect(rows).toEqual([{ ok: true }]);
  }

  it('two replicas opening sessions at once judge ONE set of caps: exactly four of six open', async () => {
    await truncate();
    const one = await replica();
    const two = await replica();
    const now = Date.now();
    const caps = {
      maxOpenPerOwner: 4,
      maxStagedBytes: Number.MAX_SAFE_INTEGER,
      maxOwnerStagedBytes: Number.MAX_SAFE_INTEGER,
      emptyTtlMs: 86_400_000,
      now,
    };
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        (i % 2 ? two : one).sessions.insertUnderCaps(
          {
            id: randomUUID(),
            ownerId: 'alice',
            totalBytes: 1000,
            partBytes: 1024,
            createdAt: now,
            expiresAt: now + 86_400_000,
            touched: false,
            completingBoot: null,
            budgetPending: false,
          },
          caps
        )
      )
    );
    expect(results.filter((r) => r === null)).toHaveLength(4);
    expect(results.filter((r) => r?.cap === 'owner-open')).toHaveLength(2);
  });

  it("a live boot's claim refuses a part and a disposal; once that boot is dead both go through", async () => {
    await truncate();
    const one = await replica();
    const two = await replica();
    const id = await openSession(one, 'alice', 2048);
    expect(
      await one.sessions.recordPart(id, { index: 0, key: 'upload-staging/x/0-a', headHex: 'ab' })
    ).toEqual({
      recorded: true,
      replaced: null,
    });
    const claim = await one.sessions.claimCompletion(id, one.liveBootId);
    expect(claim).toMatchObject({
      claimed: true,
      parts: [{ index: 0, key: 'upload-staging/x/0-a', headHex: 'ab' }],
    });
    // Claimed by a LIVE boot: the other replica can neither record nor remove, nor claim.
    expect(
      await two.sessions.recordPart(id, { index: 1, key: 'upload-staging/x/1-a', headHex: null })
    ).toEqual({
      recorded: false,
      why: 'completing',
    });
    expect(await two.sessions.remove(id)).toEqual({ removed: false, why: 'completing' });
    expect(await two.sessions.claimCompletion(id, two.liveBootId)).toMatchObject({
      claimed: false,
      why: 'completing',
    });

    // The claiming process dies: its lock is free, so its claim binds nobody.
    await killBoot(one);
    expect(
      await two.sessions.recordPart(id, { index: 0, key: 'upload-staging/x/0-b', headHex: 'cd' })
    ).toEqual({
      recorded: true,
      replaced: 'upload-staging/x/0-a',
    });
    const taken = await two.sessions.claimCompletion(id, two.liveBootId);
    expect(taken).toMatchObject({ claimed: true, session: { completingBoot: two.liveBootId } });
    await two.sessions.finishCompletion(id, D, 1, 2);
    expect(await two.sessions.get(id)).toMatchObject({
      session: { completed: { mediaId: D, at: 1 }, expiresAt: 2, completingBoot: null },
      parts: [],
    });
    // A cancel never removes a completed session; an erasure does.
    expect(await two.sessions.remove(id, { open: true })).toEqual({
      removed: false,
      why: 'completed',
    });
    expect(await two.sessions.remove(id)).toMatchObject({ removed: true });
    expect(await two.sessions.existing([id])).toEqual(new Set());
  });

  it("a session's reservation outlives its boot and goes, silently, with the session", async () => {
    await truncate();
    const one = await replica();
    const two = await replica();
    const id = await openSession(one, 'member', 1000);
    await serviceOver(one).reserveUploadBudget('ephemeral', 'member', 1000, id);
    await killBoot(one);
    // The boot is dead, the session open: the reservation is kept, and no death is reported.
    expect(
      await two.section(() => two.ledgerRows('member-upload').map((r) => r.bytes), LEDGER)
    ).toEqual([1000]);
    expect(logged.warn.filter((w) => w.includes('[LEDGER]'))).toEqual([]);
    // The session ends: the next ledger section deletes the reservation, as an ordinary release.
    expect(await two.sessions.remove(id)).toMatchObject({ removed: true });
    expect(await two.section(() => two.ledgerRows('member-upload'), LEDGER)).toEqual([]);
    expect(await ledgerRows()).toEqual([]);
    expect(logged.warn.filter((w) => w.includes('[LEDGER]'))).toEqual([]);
    expect(logged.debug).toContainEqual(
      expect.stringContaining('reservation(s) of ended upload session(s) released')
    );
    logged.error = [];
  });

  it('a registration hands the session reservation over in ITS OWN transaction: the bytes count once, session still open', async () => {
    await truncate();
    const one = await replica();
    const id = await openSession(one, 'member', 1000);
    const service = serviceOver(one);
    await service.reserveUploadBudget('ephemeral', 'member', 1000, id);
    expect(await ledgerRows()).toHaveLength(1);
    const mediaId = randomUUID();
    await service.registerUpload(
      mediaId,
      'member',
      'ephemeral',
      1000,
      () => {},
      undefined,
      undefined,
      undefined,
      id
    );
    // The session has NOT completed (its own write may still fail), yet no reservation is left
    // beside the entry the registration wrote.
    expect(await ledgerRows()).toEqual([]);
    const { rows } = await admin.query<{ completed_media_id: string | null }>(
      `SELECT completed_media_id FROM ${schema}.media_upload_sessions WHERE id = $1::uuid`,
      [id]
    );
    expect(rows).toEqual([{ completed_media_id: null }]);
    expect(await one.section(() => one.items[mediaId] !== undefined)).toBe(true);
  });

  it('a session still awaiting its budget weighs on its opener only, and releaseCompletion says whether it freed a claim', async () => {
    await truncate();
    const one = await replica();
    const caps = {
      maxOpenPerOwner: 10,
      maxStagedBytes: 1500,
      maxOwnerStagedBytes: Number.MAX_SAFE_INTEGER,
      emptyTtlMs: 86_400_000,
      now: Date.now(),
    };
    const draft = (owner: string, bytes: number) => ({
      id: randomUUID(),
      ownerId: owner,
      totalBytes: bytes,
      partBytes: 1024 * 1024,
      createdAt: caps.now,
      expiresAt: caps.now + 86_400_000,
      touched: false,
      completingBoot: null,
      budgetPending: true,
    });
    const alice = draft('alice', 1000);
    expect(await one.sessions.insertUnderCaps(alice, caps)).toBeNull();
    expect(await one.sessions.insertUnderCaps(draft('bob', 1000), caps)).toBeNull();
    expect(await one.sessions.insertUnderCaps(draft('alice', 600), caps)).toMatchObject({
      cap: 'staging',
    });
    await one.sessions.settleBudget(alice.id);
    expect(await one.sessions.insertUnderCaps(draft('carol', 1000), caps)).toMatchObject({
      cap: 'staging',
    });
    const claimed = await one.sessions.claimCompletion(alice.id, one.liveBootId);
    expect(claimed).toMatchObject({ claimed: true });
    expect(await one.sessions.releaseCompletion(alice.id, one.liveBootId + 1)).toBe(false);
    expect(await one.sessions.releaseCompletion(alice.id, one.liveBootId)).toBe(true);
    expect(await one.sessions.releaseCompletion(alice.id, one.liveBootId)).toBe(false);
  });

  it("an orderly stop keeps the reservations of its sessions: they are the sessions', not the boot's", async () => {
    await truncate();
    const one = await replica();
    const two = await replica();
    const id = await openSession(one, 'member', 1000);
    await serviceOver(one).reserveUploadBudget('ephemeral', 'member', 1000, id);
    await one.close();
    expect(
      await two.section(() => two.ledgerRows('member-upload').map((r) => r.bytes), LEDGER)
    ).toEqual([1000]);
    expect(await two.sessions.expiredIds(Date.now(), 86_400_000)).toEqual([]);
  });

  // --- Slice 3b: the legacy chunk sessions (migration 004) ---

  it('two replicas opening chunk sessions at once never pass the per-member cap together', async () => {
    await truncate();
    const one = await replica();
    const two = await replica();
    const now = Date.now();
    const open = (i: number) =>
      (i % 2 ? two : one).sessions.insertChunkSession(
        {
          id: randomUUID(),
          ownerId: 'alice',
          totalBytes: 0,
          partBytes: 0,
          createdAt: now,
          expiresAt: now + 86_400_000,
          touched: true,
          completingBoot: null,
          budgetPending: false,
        },
        3,
        now
      );
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => open(i)));
    expect(results.filter((r) => r === null)).toHaveLength(3);
    expect(results.filter((r) => r !== null)).toHaveLength(5);
  });

  it('two replicas appending chunks at once get distinct, gap-free indexes under the row lock', async () => {
    await truncate();
    const one = await replica();
    const two = await replica();
    const id = randomUUID();
    const now = Date.now();
    await one.sessions.insertChunkSession(
      {
        id,
        ownerId: 'alice',
        totalBytes: 0,
        partBytes: 0,
        createdAt: now,
        expiresAt: now + 86_400_000,
        touched: true,
        completingBoot: null,
        budgetPending: false,
      },
      8,
      now
    );
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        (i % 2 ? two : one).sessions.appendChunkPart(
          id,
          { key: `upload-staging/${id}/c-${i}`, size: 100 },
          1_000_000
        )
      )
    );
    const indexes = results.map((r) => ('why' in r ? -1 : r.index)).sort((a, b) => a - b);
    expect(indexes).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const found = await two.sessions.get(id);
    expect(found?.parts.map((p) => p.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    // The cap is judged on the same lock: a ninth chunk over it is refused and recorded nowhere.
    const over = await two.sessions.appendChunkPart(
      id,
      { key: 'upload-staging/x/c-9', size: 1 },
      800
    );
    expect(over).toMatchObject({ recorded: false, why: 'over-cap' });
    expect((await one.sessions.get(id))?.parts).toHaveLength(8);
    // A live boot's claim refuses a chunk; the session's removal takes its chunk rows with it.
    await one.sessions.claimCompletion(id, one.liveBootId);
    expect(
      await two.sessions.appendChunkPart(id, { key: 'upload-staging/x/c-10', size: 1 }, 1_000_000)
    ).toMatchObject({ recorded: false, why: 'completing' });
    await killBoot(one);
    expect(await two.sessions.remove(id)).toMatchObject({ removed: true });
    const { rows } = await admin.query<{ n: string }>(
      `SELECT count(*) AS n FROM ${schema}.media_chunk_upload_parts`
    );
    expect(rows[0].n).toBe('0');
  });
});
