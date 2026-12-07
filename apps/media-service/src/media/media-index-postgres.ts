/**
 * The media index's rows in Postgres (migration `001_media_index.sql` of this service): the store
 * behind {@link MediaIndex} in every estate. See `media-index.ts` for the design.
 *
 * ONE ADVISORY LOCK ORDERS EVERY WRITER. Each section is one transaction that takes
 * `pg_advisory_xact_lock(MEDIA_INDEX_LOCK)` first, so two replicas' sections never overlap and the
 * `seq` a write is given (one more than the highest committed) is commit order. The lock is released
 * by the COMMIT or the ROLLBACK, never by hand, so a process that dies mid-section releases it with
 * its connection.
 *
 * A WAIT FOR THE LOCK IS BOUNDED, AND THE BOUND IS A REFUSAL, NOT A RETRY: `lock_timeout` 5 s turns a
 * section stuck behind another (a frozen replica holding the lock) into a visible error on the
 * request that waited, instead of a queue of requests that never ends. Nothing retries it.
 *
 * THE UPLOAD LEDGER'S LIVENESS FACT (slice 2, migration `002_media_upload_ledger.sql`). Each replica
 * takes a boot id from `media_replica_boot_seq` and holds a SESSION-level advisory lock on it
 * (`(MEDIA_LIVENESS_LOCK_NAMESPACE, boot id)`) on a connection of its own, outside the pool, for its
 * whole life. Every section deletes the ledger rows whose boot's lock no session holds (`pg_locks`):
 * the process that wrote them is gone, and what it reserved died with it. The fact is EXACT because
 * the converse is enforced: a replica whose lock connection ends - its socket closed, a Postgres
 * restart, an administrator's `pg_terminate_backend` - exits at once ({@link LivenessOptions}), and
 * a ledger section that finds its own lock free refuses and does the same, so a
 * free lock never belongs to a process still running. Direct connection to Postgres, no pooler: a
 * session lock under a transaction-pooling PgBouncer would follow a server connection, not a process.
 */
import { Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { Client, Pool, type ClientConfig, type PoolClient, type PoolConfig } from 'pg';
import {
  changedKeys,
  judgeFile,
  mergeRows,
  type BootResult,
  type ImportFacts,
  type IndexBackend,
  type IndexChanges,
  type IndexRow,
  type IndexWrites,
  type LedgerKind,
  type LedgerRow,
  LivenessLostError,
  type StoredRowView,
  type UnstampedFile,
} from './media-index';
import { typeormSynchronize } from '../typeorm-synchronize';
import { PostgresUploadSessionStore } from './upload-session-store-postgres';
import type { UploadSessionStore } from './upload-session-store';

/**
 * The advisory lock every section takes: one fixed 64-bit key, `canari/media/index` folded to a
 * number (0x6d65646961696478 is "mediaidx" in ASCII). No other code of this repository takes it.
 */
export const MEDIA_INDEX_LOCK = '7882834937584575608';

/**
 * The first key of every replica's liveness lock (the two-int4 form, `objsubid = 2` in `pg_locks`,
 * a space apart from the one-bigint keys every other lock of this repository uses): "mliv" in ASCII.
 * The second key is the boot id.
 */
export const MEDIA_LIVENESS_LOCK_NAMESPACE = 0x6d6c6976;

/**
 * The first keepalive probe on the liveness connection, after this long idle (the OS default is two
 * hours). Not a clock any decision reads: it bounds how soon the kernel reports a peer that vanished
 * without closing its socket.
 */
const LIVENESS_KEEPALIVE_DELAY_MS = 60_000;

/** The relations the boot checks, each with the migration file that creates it. */
const RELATIONS: ReadonlyArray<readonly [name: string, file: string]> = [
  ['media_index_entries', '001_media_index.sql'],
  ['media_erased_owners', '001_media_index.sql'],
  ['media_index_marks', '001_media_index.sql'],
  ['media_upload_ledger', '002_media_upload_ledger.sql'],
  ['media_replica_boot_seq', '002_media_upload_ledger.sql'],
  ['media_upload_sessions', '003_media_upload_sessions.sql'],
  ['media_upload_session_parts', '003_media_upload_sessions.sql'],
  ['media_chunk_upload_parts', '004_media_chunk_uploads.sql'],
];

/** What the replica does when its liveness lock is lost, and the lock space (a spec isolates its own). */
export interface LivenessOptions {
  /**
   * The first key of the liveness lock. {@link MEDIA_LIVENESS_LOCK_NAMESPACE} in every estate; an
   * integration spec gives its own, since advisory locks are per DATABASE and its schema is not.
   */
  lockNamespace?: number;
  /**
   * Called ONCE, after the backend's ERROR line, when the lock is lost while the replica runs: its
   * connection ended, or a ledger section found the lock no longer held. Every other replica now
   * reads this boot as dead and deletes its rows, so the process must not go on acting on them: the
   * default EXITS (the container's `restart: always` boots a new replica under a new boot id);
   * `bootMediaIndex` writes the rollback snapshot first. A spec records the call instead.
   */
  onLivenessLost?: (err: Error) => void;
}

/**
 * How long a session may sit INSIDE a transaction doing nothing before the SERVER ends it. A section
 * never waits on anything but Postgres while it holds the lock (its body is synchronous), so a
 * transaction idle this long is a holder that stalled or died with its socket open: the server's
 * proof, which releases the lock, rather than a client timer guessing.
 */
const IDLE_IN_TRANSACTION_MS = 30_000;

/**
 * The directory of this service's migration files: `src/migrations` beside `src/media` in the
 * repository, and `/app/src/migrations` in the image (its Dockerfile copies them there), so one path
 * relative to this file serves both.
 */
export function mediaMigrationsDir(): string {
  return path.resolve(__dirname, '..', '..', 'src', 'migrations');
}

/**
 * The pool, from the same `DB_*` variables every other service of the estate reads. `options` is
 * how the integration spec points it at a throwaway schema.
 */
export function mediaIndexPool(env: NodeJS.ProcessEnv = process.env, extra: PoolConfig = {}): Pool {
  const missing = ['DB_HOST', 'DB_USERNAME', 'DB_PASSWORD', 'DB_DATABASE'].filter((k) => !env[k]);
  if (missing.length > 0) {
    throw new Error(
      `media-service holds its index in Postgres and ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} unset - refusing to start`
    );
  }
  return new Pool({
    host: env.DB_HOST,
    port: Number.parseInt(env.DB_PORT ?? '5432', 10),
    user: env.DB_USERNAME,
    password: env.DB_PASSWORD,
    database: env.DB_DATABASE,
    // Sections run one at a time per process; the upload sessions' transactions (slice 3) run beside
    // them - a part recorded while a section holds its connection - and the boot's checks need one.
    max: 4,
    // TCP keepalive: a half-open connection (a host gone without a FIN) fails a section instead of
    // stalling it until the kernel gives up on its own.
    keepAlive: true,
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_MS,
    ...extra,
  });
}

/**
 * The liveness connection's config, from the POOL's own resolved options - one reading of the
 * credentials, never a second one of the environment - plus what that session needs of its own: TCP
 * keepalive and no idle or statement timeout. `pg-pool` stores `password` (and `ssl.key`) as
 * NON-ENUMERABLE properties so a logged pool never prints them, so a spread of `pool.options` drops
 * them and the connection is refused with "client password must be a string" (SCRAM); both are
 * carried by name.
 */
export function livenessClientConfig(pool: Pool): ClientConfig {
  const base = pool.options as PoolConfig;
  const config: ClientConfig = {
    ...base,
    password: base.password,
    keepAlive: true,
    keepAliveInitialDelayMillis: LIVENESS_KEEPALIVE_DELAY_MS,
    options: `${base.options ?? ''} -c idle_session_timeout=0 -c statement_timeout=0`.trim(),
  };
  if (base.ssl && typeof base.ssl === 'object') config.ssl = { ...base.ssl, key: base.ssl.key };
  return config;
}

/** A `seq` column, which `pg` hands back as a string (bigint), as a number. */
function seqOf(value: unknown): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error(`media index: unreadable seq ${String(value)}`);
  return n;
}

export class PostgresIndexBackend<E> implements IndexBackend<E> {
  private readonly logger = new Logger(PostgresIndexBackend.name);
  private readonly lockNamespace: number;
  private readonly onLivenessLost: (err: Error) => void;
  /** The connection holding this replica's liveness lock, from {@link acquireBoot} to {@link close}. */
  private liveness: Client | null = null;
  private closing = false;
  /** This replica's boot, once {@link acquireBoot} took its lock. */
  private bootId: number | null = null;
  /** Set once the lock is known lost: {@link onLivenessLost} is called once, and only once. */
  private livenessLost = false;
  /** Set when the liveness connection has ended: {@link close} must not wait on it again. */
  private livenessEnded = false;
  /** The upload sessions' rows (slice 3), on the same pool and liveness namespace. */
  readonly sessions: UploadSessionStore;

  constructor(
    private readonly pool: Pool,
    options: LivenessOptions = {}
  ) {
    this.lockNamespace = options.lockNamespace ?? MEDIA_LIVENESS_LOCK_NAMESPACE;
    this.onLivenessLost = options.onLivenessLost ?? (() => process.exit(1));
    this.sessions = new PostgresUploadSessionStore(pool, this.lockNamespace);
  }

  /**
   * The lock is lost: one ERROR that says what it means - EXPECTED after a Postgres restart or a
   * terminated session, and paired with the reclaim WARN of the next replica that reads the ledger -
   * then the owner's handler, once.
   */
  private loseLiveness(err: Error): void {
    if (this.closing || this.livenessLost) return;
    this.livenessLost = true;
    this.logger.error(
      `[LEDGER] boot ${this.bootId ?? 'unassigned'} lost its liveness lock (${err.message}) - expected after a Postgres restart or a terminated session: every other replica now reads this boot as dead and releases its ledger rows (their "[LEDGER] ... released" WARN is the other half of this pair), so this process exits rather than act on them`
    );
    this.onLivenessLost(err);
  }

  /**
   * Takes the next boot id and its liveness lock on a connection of its own. That session must never
   * be ended for idling: `idle_session_timeout` and `statement_timeout` are set to 0 on it, whatever
   * the server or the role says. TCP keepalive is on, its first probe after
   * {@link LIVENESS_KEEPALIVE_DELAY_MS} idle: how soon the kernel finds a peer that vanished without
   * closing its socket - a bound on noticing, never a decision (a dead peer noticed later errs the
   * safe way: this replica exits later, another one counts its rows longer).
   * `pg_try_advisory_lock`, not the blocking form: a lock already held (a session in another schema
   * of the same database, in a spec) makes this boot take the NEXT id - each attempt consumes one, so
   * it ends.
   */
  async acquireBoot(): Promise<number> {
    const client = new Client(livenessClientConfig(this.pool));
    await client.connect();
    let id: number;
    try {
      id = await this.takeBootLock(client);
    } catch (err) {
      // No lock was taken, so no liveness was lost: the connection is ended, never left open beside a
      // boot that fails.
      this.logger.error(
        `[LEDGER] no boot id could be taken (the boot fails): ${err instanceof Error ? err.message : String(err)}`
      );
      await client.end().catch(() => undefined);
      throw err;
    }
    client.on('error', (err: Error) => this.loseLiveness(err));
    client.on('end', () => {
      this.livenessEnded = true;
      this.loseLiveness(new Error('the connection was closed'));
    });
    this.liveness = client;
    this.bootId = id;
    return id;
  }

  /** The next boot id whose liveness lock `client`'s session took. */
  private async takeBootLock(client: Client): Promise<number> {
    for (;;) {
      const next = await client.query<{ id: number }>(
        `SELECT nextval('media_replica_boot_seq')::integer AS id`
      );
      const id = next.rows[0].id;
      const got = await client.query<{ ok: boolean }>(
        'SELECT pg_try_advisory_lock($1::integer, $2::integer) AS ok',
        [this.lockNamespace, id]
      );
      if (got.rows[0].ok) return id;
      this.logger.warn(
        `[LEDGER] the liveness lock of boot id ${id} is already held by another session - taking the next id`
      );
    }
  }

  async releaseBoot(bootId: number): Promise<number> {
    const { rowCount } = await this.pool.query(
      // A session's reservation is the session's, not this boot's: it outlives the process.
      'DELETE FROM media_upload_ledger WHERE boot_id = $1::integer AND session_id IS NULL',
      [bootId]
    );
    return rowCount ?? 0;
  }

  /**
   * Makes sure the tables exist. In an estate they come from the deploy's migrations, and their
   * absence refuses the boot. Locally and in the CI boot (`TYPEORM_SYNCHRONIZE=1`, the estate-wide
   * "build the schema here" switch, refused next to `NODE_ENV=production`) this service applies its
   * own migration files, which are schema-only and idempotent - the same files the deploy applies.
   */
  async prepareSchema(env: NodeJS.ProcessEnv = process.env): Promise<void> {
    if (typeormSynchronize(env)) {
      const dir = mediaMigrationsDir();
      const files = fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.sql'))
        .sort();
      // Under the index lock, so two replicas booting at once apply the files one after the other.
      await this.inLock(async (client) => {
        for (const file of files) {
          this.logger.warn(
            `[INDEX] applying ${file} here (TYPEORM_SYNCHRONIZE=1: a local or CI schema)`
          );
          await client.query(fs.readFileSync(path.join(dir, file), 'utf8'));
        }
      });
    }
    const { rows } = await this.pool.query<{ name: string; present: boolean }>(
      `SELECT t AS name, to_regclass(t) IS NOT NULL AS present FROM unnest($1::text[]) AS t`,
      [RELATIONS.map(([name]) => name)]
    );
    const absent = rows.filter((r) => !r.present).map((r) => r.name);
    if (absent.length > 0) {
      const files = [
        ...new Set(RELATIONS.filter(([name]) => absent.includes(name)).map(([, file]) => file)),
      ];
      throw new Error(
        `media index relations absent (${absent.join(', ')}): ${files.map((f) => `apps/media-service/src/migrations/${f}`).join(', ')} not applied to this database - refusing to start`
      );
    }
    this.logger.log('[INDEX] the media index tables are present');
  }

  /** Ends the liveness connection (its lock with it: this boot is over) and the pool. */
  async close(_bootId: number): Promise<void> {
    this.closing = true;
    // A connection that ended already (the server ended it) is not waited on: its end has happened.
    if (this.liveness && !this.livenessEnded) {
      await this.liveness.end().catch((err: unknown) => {
        this.logger.error(`[LEDGER] the liveness connection did not end cleanly: ${String(err)}`);
      });
      this.liveness = null;
    }
    await this.pool.end();
  }

  /**
   * Under the index lock: DELETES the ledger rows of every boot whose liveness lock no session holds,
   * and the rows of upload sessions that are gone or completed (slice 3: a session's reservation
   * belongs to the session, whatever boot wrote it), and reads the rest - one statement, so what is
   * handed to the section is exactly what survived.
   */
  private async readLedger(
    client: PoolClient,
    bootId: number
  ): Promise<{ ledger: LedgerRow[]; reclaimed: LedgerRow[]; ended: LedgerRow[] }> {
    // THIS replica's own lock first: a FACT read at every section that writes the ledger for a
    // reason of its own, not a late event. Free, every other replica reads this boot as dead - the
    // section refuses (its transaction rolls back) and the owner is told.
    const own = await client.query<{ held: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_locks l
         WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 2
           AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
           AND l.classid = $1::integer::oid AND l.objid = $2::integer::oid) AS held`,
      [this.lockNamespace, bootId]
    );
    if (!own.rows[0].held) {
      const err = new LivenessLostError(bootId);
      this.loseLiveness(err);
      throw err;
    }
    const { rows } = await client.query<{
      fate: 'dead' | 'ended' | 'live';
      id: string;
      boot_id: number;
      kind: LedgerKind;
      owner_key: string;
      bytes: string;
      issued_at: string | null;
      session_id: string | null;
    }>(
      `WITH gone AS (
         DELETE FROM media_upload_ledger r
         WHERE CASE WHEN r.session_id IS NULL
           THEN NOT EXISTS (
             SELECT 1 FROM pg_locks l
             WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 2
               AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
               AND l.classid = $1::integer::oid AND l.objid = r.boot_id::oid)
           ELSE NOT EXISTS (
             SELECT 1 FROM media_upload_sessions s
             WHERE s.id = r.session_id AND s.completed_media_id IS NULL)
         END
         RETURNING id, boot_id, kind, owner_key, bytes, issued_at, session_id)
       SELECT CASE WHEN session_id IS NULL THEN 'dead' ELSE 'ended' END AS fate,
              id, boot_id, kind, owner_key, bytes, issued_at, session_id FROM gone
       UNION ALL
       SELECT 'live', id, boot_id, kind, owner_key, bytes, issued_at, session_id
       FROM media_upload_ledger
       WHERE id NOT IN (SELECT id FROM gone)`,
      [this.lockNamespace]
    );
    const ledger: LedgerRow[] = [];
    const reclaimed: LedgerRow[] = [];
    const ended: LedgerRow[] = [];
    for (const r of rows) {
      const row: LedgerRow = {
        id: r.id,
        bootId: r.boot_id,
        kind: r.kind,
        ownerKey: r.owner_key,
        bytes: seqOf(r.bytes),
        issuedAt: r.issued_at === null ? null : seqOf(r.issued_at),
        sessionId: r.session_id,
      };
      (r.fate === 'dead' ? reclaimed : r.fate === 'ended' ? ended : ledger).push(row);
    }
    return { ledger, reclaimed, ended };
  }

  /** Runs `fn` in one transaction holding the index lock; rolls back on any throw. */
  private async inLock<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    // A session the SERVER ends while checked out (idle_in_transaction_session_timeout, a restart)
    // emits 'error' on the client: unheard, Node would end the process. Logged, and the connection
    // is destroyed on release rather than handed to the next section.
    let lost: Error | undefined;
    const onError = (err: Error) => {
      lost = err;
      this.logger.error(`[INDEX] the section's connection was ended: ${err.message}`);
    };
    client.on('error', onError);
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL lock_timeout = '5s'`);
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [MEDIA_INDEX_LOCK]);
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch((rollbackErr: unknown) => {
        this.logger.error(
          `[INDEX] ROLLBACK failed after a failed section (the connection is dropped with it): ${String(rollbackErr)}`
        );
      });
      throw err;
    } finally {
      client.off('error', onError);
      client.release(lost);
    }
  }

  /** The highest `seq` committed in either table: under the lock, that is every writer's last word. */
  private async maxSeq(client: PoolClient): Promise<number> {
    const { rows } = await client.query<{ seq: string }>(
      `SELECT GREATEST(
         COALESCE((SELECT max(seq) FROM media_index_entries), 0),
         COALESCE((SELECT max(seq) FROM media_erased_owners), 0)
       ) AS seq`
    );
    return seqOf(rows[0].seq);
  }

  /** The marks and the highest seq: the facts {@link importVerdict} judges, under the lock. */
  private async importFacts(client: PoolClient): Promise<ImportFacts> {
    const { rows } = await client.query<{ name: string; seq: string; digest: string | null }>(
      'SELECT name, seq, digest FROM media_index_marks'
    );
    const imported = rows.find((r) => r.name === 'import');
    const snapshot = rows.find((r) => r.name === 'snapshot');
    return {
      maxSeq: await this.maxSeq(client),
      importedDigest: imported?.digest ?? null,
      snapshotSeq: snapshot ? seqOf(snapshot.seq) : 0,
    };
  }

  async boot(file: UnstampedFile<E> | null): Promise<BootResult<E>> {
    return this.inLock(async (client) => {
      const facts = await this.importFacts(client);
      const judged = file ? judgeFile(file, facts) : null;
      const verdict = judged?.verdict ?? null;
      // Counted BEFORE any write: the rows the rollback never saw, not the merge's own.
      let committedSinceSnapshot = 0;
      if (verdict === 'refused' || verdict === 'merge') {
        const { rows } = await client.query<{ n: string }>(
          `SELECT (SELECT count(*) FROM media_index_entries WHERE seq > $1::bigint)
                + (SELECT count(*) FROM media_erased_owners WHERE seq > $1::bigint) AS n`,
          [facts.snapshotSeq]
        );
        committedSinceSnapshot = Number(rows[0].n);
      }
      let imported: { written: number; removed: number } | null = null;
      if (file && verdict === 'merge' && judged?.base) {
        const seq = facts.maxSeq + 1;
        const base = judged.base;
        const keys = changedKeys(base, file);
        const current = await this.rowsOf(client, keys.items, keys.erasedOwners);
        const rows = mergeRows(
          base,
          file,
          {
            items: (key) => current.items.get(key),
            erasedOwners: (key) => current.erasedOwners.get(key),
          },
          file.isGone
        );
        imported = await this.writeMerge(client, rows, seq);
        await client.query(
          `INSERT INTO media_index_marks (name, seq, digest) VALUES ('import', $1::bigint, $2)
           ON CONFLICT (name) DO UPDATE SET seq = EXCLUDED.seq, digest = EXCLUDED.digest`,
          [seq, file.digest]
        );
      }
      if (file && verdict === 'import') {
        const seq = facts.maxSeq + 1;
        const items = JSON.stringify(file.items);
        const erased = JSON.stringify(file.erasedOwners);
        // The file is the truth: every entry that differs is written, every row it does not name
        // is removed (a NULL value, so a replica that has not looked still learns of it).
        const wroteItems = await client.query(
          `INSERT INTO media_index_entries (media_id, entry, seq)
           SELECT key::uuid, value, $2::bigint FROM jsonb_each($1::jsonb)
           ON CONFLICT (media_id) DO UPDATE
             SET entry = EXCLUDED.entry, seq = EXCLUDED.seq, written_at = now()
           WHERE media_index_entries.entry IS DISTINCT FROM EXCLUDED.entry`,
          [items, seq]
        );
        const removedItems = await client.query(
          `UPDATE media_index_entries SET entry = NULL, seq = $2::bigint, written_at = now()
           WHERE entry IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys($1::jsonb) AS k WHERE k::uuid = media_id)`,
          [items, seq]
        );
        const wroteErased = await client.query(
          `INSERT INTO media_erased_owners (owner_key, erased_at, seq)
           SELECT key, (value #>> '{}')::bigint, $2::bigint FROM jsonb_each($1::jsonb)
           ON CONFLICT (owner_key) DO UPDATE
             SET erased_at = EXCLUDED.erased_at, seq = EXCLUDED.seq, written_at = now()
           WHERE media_erased_owners.erased_at IS DISTINCT FROM EXCLUDED.erased_at`,
          [erased, seq]
        );
        const removedErased = await client.query(
          `UPDATE media_erased_owners SET erased_at = NULL, seq = $2::bigint, written_at = now()
           WHERE erased_at IS NOT NULL AND NOT ($1::jsonb ? owner_key)`,
          [erased, seq]
        );
        // In the same transaction as the rows: the import happened once, durably, or not at all.
        await client.query(
          `INSERT INTO media_index_marks (name, seq, digest) VALUES ('import', $1::bigint, $2)
           ON CONFLICT (name) DO UPDATE SET seq = EXCLUDED.seq, digest = EXCLUDED.digest`,
          [seq, file.digest]
        );
        // The file equals the store at this seq: as good as a snapshot written there, so a crash
        // before the boot's own snapshot still lets a rollback started from this file roll forward.
        await client.query(
          `INSERT INTO media_index_marks (name, seq) VALUES ('snapshot', $1::bigint)
           ON CONFLICT (name) DO UPDATE SET seq = GREATEST(media_index_marks.seq, EXCLUDED.seq)`,
          [seq]
        );
        imported = {
          written: (wroteItems.rowCount ?? 0) + (wroteErased.rowCount ?? 0),
          removed: (removedItems.rowCount ?? 0) + (removedErased.rowCount ?? 0),
        };
      }
      const items = Object.create(null) as Record<string, E>;
      const erasedOwners = Object.create(null) as Record<string, number>;
      const entryRows = await client.query<{ media_id: string; entry: E }>(
        'SELECT media_id, entry FROM media_index_entries WHERE entry IS NOT NULL'
      );
      for (const row of entryRows.rows) items[row.media_id] = row.entry;
      const erasedRows = await client.query<{ owner_key: string; erased_at: string }>(
        'SELECT owner_key, erased_at FROM media_erased_owners WHERE erased_at IS NOT NULL'
      );
      for (const row of erasedRows.rows) erasedOwners[row.owner_key] = seqOf(row.erased_at);
      return {
        items,
        erasedOwners,
        seq: await this.maxSeq(client),
        facts,
        verdict,
        imported,
        committedSinceSnapshot,
      };
    });
  }

  async markSnapshot(seq: number): Promise<void> {
    // Monotonic, and outside the index lock: it only ever names a file already on disk.
    await this.pool.query(
      `INSERT INTO media_index_marks (name, seq) VALUES ('snapshot', $1::bigint)
       ON CONFLICT (name) DO UPDATE SET seq = GREATEST(media_index_marks.seq, EXCLUDED.seq)`,
      [seq]
    );
  }

  async reapRemovals(olderThanMs: number): Promise<number> {
    return this.inLock(async (client) => {
      const top = await this.maxSeq(client);
      const entries = await client.query<{ seq: string }>(
        `DELETE FROM media_index_entries
         WHERE entry IS NULL AND seq < $1::bigint
           AND written_at < now() - make_interval(secs => $2::double precision / 1000)
         RETURNING seq`,
        [top, olderThanMs]
      );
      const erased = await client.query<{ seq: string }>(
        `DELETE FROM media_erased_owners
         WHERE erased_at IS NULL AND seq < $1::bigint
           AND written_at < now() - make_interval(secs => $2::double precision / 1000)
         RETURNING seq`,
        [top, olderThanMs]
      );
      const deleted = [...entries.rows, ...erased.rows].map((r) => seqOf(r.seq));
      if (deleted.length > 0) {
        // The proof a lagging replica reloads by: below this seq, a removal may be gone.
        await client.query(
          `INSERT INTO media_index_marks (name, seq) VALUES ('reaped', $1::bigint)
           ON CONFLICT (name) DO UPDATE SET seq = GREATEST(media_index_marks.seq, EXCLUDED.seq)`,
          [Math.max(...deleted)]
        );
      }
      return deleted.length;
    });
  }

  /** The stored rows (value and seq) of the keys a merge touches, under the lock. */
  private async rowsOf(
    client: PoolClient,
    itemKeys: string[],
    erasedKeys: string[]
  ): Promise<{
    items: Map<string, StoredRowView<E>>;
    erasedOwners: Map<string, StoredRowView<number>>;
  }> {
    const items = new Map<string, StoredRowView<E>>();
    const erasedOwners = new Map<string, StoredRowView<number>>();
    const entryRows = await client.query<{ media_id: string; entry: E | null; seq: string }>(
      'SELECT media_id, entry, seq FROM media_index_entries WHERE media_id = ANY($1::uuid[])',
      [itemKeys]
    );
    for (const r of entryRows.rows) items.set(r.media_id, { value: r.entry, seq: seqOf(r.seq) });
    const erasedRows = await client.query<{
      owner_key: string;
      erased_at: string | null;
      seq: string;
    }>(
      'SELECT owner_key, erased_at, seq FROM media_erased_owners WHERE owner_key = ANY($1::text[])',
      [erasedKeys]
    );
    for (const r of erasedRows.rows) {
      erasedOwners.set(r.owner_key, {
        value: r.erased_at === null ? null : seqOf(r.erased_at),
        seq: seqOf(r.seq),
      });
    }
    return { items, erasedOwners };
  }

  /** Writes a merge's rows (a value, or NULL for a removal) at `seq`; counts what changed. */
  private async writeMerge(
    client: PoolClient,
    rows: { items: Array<IndexRow<E>>; erasedOwners: Array<IndexRow<number>> },
    seq: number
  ): Promise<{ written: number; removed: number }> {
    const puts = Object.fromEntries(rows.items.filter(([, v]) => v !== null));
    const gone = rows.items.filter(([, v]) => v === null).map(([k]) => k);
    const erasedPuts = Object.fromEntries(rows.erasedOwners.filter(([, v]) => v !== null));
    const erasedGone = rows.erasedOwners.filter(([, v]) => v === null).map(([k]) => k);
    const wrote = await client.query(
      `INSERT INTO media_index_entries (media_id, entry, seq)
       SELECT key::uuid, value, $2::bigint FROM jsonb_each($1::jsonb)
       ON CONFLICT (media_id) DO UPDATE
         SET entry = EXCLUDED.entry, seq = EXCLUDED.seq, written_at = now()
       WHERE media_index_entries.entry IS DISTINCT FROM EXCLUDED.entry`,
      [JSON.stringify(puts), seq]
    );
    const removed = await client.query(
      `UPDATE media_index_entries SET entry = NULL, seq = $2::bigint, written_at = now()
       WHERE entry IS NOT NULL AND media_id = ANY($1::uuid[])`,
      [gone, seq]
    );
    const wroteErased = await client.query(
      `INSERT INTO media_erased_owners (owner_key, erased_at, seq)
       SELECT key, (value #>> '{}')::bigint, $2::bigint FROM jsonb_each($1::jsonb)
       ON CONFLICT (owner_key) DO UPDATE
         SET erased_at = EXCLUDED.erased_at, seq = EXCLUDED.seq, written_at = now()
       WHERE media_erased_owners.erased_at IS DISTINCT FROM EXCLUDED.erased_at`,
      [JSON.stringify(erasedPuts), seq]
    );
    const removedErased = await client.query(
      `UPDATE media_erased_owners SET erased_at = NULL, seq = $2::bigint, written_at = now()
       WHERE erased_at IS NOT NULL AND owner_key = ANY($1::text[])`,
      [erasedGone, seq]
    );
    return {
      written: (wrote.rowCount ?? 0) + (wroteErased.rowCount ?? 0),
      removed: (removed.rowCount ?? 0) + (removedErased.rowCount ?? 0),
    };
  }

  async transact(
    since: number,
    body: (changes: IndexChanges<E>) => IndexWrites<E>,
    ledgerOf: number | null
  ): Promise<number> {
    return this.inLock(async (client) => {
      const reaped = await client.query<{ seq: string }>(
        `SELECT seq FROM media_index_marks WHERE name = 'reaped'`
      );
      // Below the reaped mark, a removal this replica never read may be gone: every live row instead.
      const whole = reaped.rows.length > 0 && since < seqOf(reaped.rows[0].seq);
      const entryRows = await client.query<{ media_id: string; entry: E | null; seq: string }>(
        whole
          ? 'SELECT media_id, entry, seq FROM media_index_entries WHERE entry IS NOT NULL'
          : 'SELECT media_id, entry, seq FROM media_index_entries WHERE seq > $1::bigint',
        whole ? [] : [since]
      );
      const erasedRows = await client.query<{
        owner_key: string;
        erased_at: string | null;
        seq: string;
      }>(
        whole
          ? 'SELECT owner_key, erased_at, seq FROM media_erased_owners WHERE erased_at IS NOT NULL'
          : 'SELECT owner_key, erased_at, seq FROM media_erased_owners WHERE seq > $1::bigint',
        whole ? [] : [since]
      );
      // A whole reload reads LIVE rows only, so its watermark is the store's highest seq - a removal
      // may hold it - never the highest live row's: a lower one would hand out a seq already used.
      let watermark = whole ? Math.max(since, await this.maxSeq(client)) : since;
      const items: Array<IndexRow<E>> = entryRows.rows.map((r) => {
        watermark = Math.max(watermark, seqOf(r.seq));
        return [r.media_id, r.entry];
      });
      const erasedOwners: Array<IndexRow<number>> = erasedRows.rows.map((r) => {
        watermark = Math.max(watermark, seqOf(r.seq));
        return [r.owner_key, r.erased_at === null ? null : seqOf(r.erased_at)];
      });

      const { ledger, reclaimed, ended } =
        ledgerOf === null
          ? { ledger: null, reclaimed: [], ended: [] }
          : await this.readLedger(client, ledgerOf);

      const writes = body({ items, erasedOwners, whole, ledger, reclaimed, ended });
      if (writes.ledger.deletes.length > 0) {
        await client.query('DELETE FROM media_upload_ledger WHERE id = ANY($1::uuid[])', [
          writes.ledger.deletes,
        ]);
      }
      if (writes.ledger.inserts.length > 0) {
        await client.query(
          `INSERT INTO media_upload_ledger (id, boot_id, kind, owner_key, bytes, issued_at, session_id)
           SELECT r.id, r."bootId", r.kind, r."ownerKey", r.bytes, r."issuedAt", r."sessionId"
           FROM jsonb_to_recordset($1::jsonb)
             AS r(id uuid, "bootId" integer, kind text, "ownerKey" text, bytes bigint,
                  "issuedAt" bigint, "sessionId" uuid)`,
          [JSON.stringify(writes.ledger.inserts)]
        );
      }
      if (writes.items.length + writes.erasedOwners.length === 0) return watermark;

      // Every row of one section carries the same seq: they are applied together by any reader.
      const seq = watermark + 1;
      if (writes.items.length > 0) {
        await client.query(
          `INSERT INTO media_index_entries (media_id, entry, seq)
           SELECT (r->>0)::uuid, NULLIF(r->1, 'null'::jsonb), $2::bigint
           FROM jsonb_array_elements($1::jsonb) AS r
           ON CONFLICT (media_id) DO UPDATE
             SET entry = EXCLUDED.entry, seq = EXCLUDED.seq, written_at = now()`,
          [JSON.stringify(writes.items), seq]
        );
      }
      if (writes.erasedOwners.length > 0) {
        await client.query(
          `INSERT INTO media_erased_owners (owner_key, erased_at, seq)
           SELECT r->>0, (r->>1)::bigint, $2::bigint
           FROM jsonb_array_elements($1::jsonb) AS r
           ON CONFLICT (owner_key) DO UPDATE
             SET erased_at = EXCLUDED.erased_at, seq = EXCLUDED.seq, written_at = now()`,
          [JSON.stringify(writes.erasedOwners), seq]
        );
      }
      return seq;
    });
  }
}
