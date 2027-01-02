/**
 * The upload sessions' rows in Postgres (migration `003_media_upload_sessions.sql`): the store behind
 * `UploadSessionService` in every estate. See upload-session-store.ts for the design.
 *
 * Every method is ONE transaction. A change to a session takes its row lock (`SELECT ... FOR
 * UPDATE`) and judges it there, so a part recorded, a `complete` claimed and a disposal never
 * interleave on one session, whichever replicas run them. Opening a session takes one advisory lock
 * ({@link MEDIA_UPLOAD_SESSIONS_LOCK}) so the open-session caps are judged and the row inserted as one
 * step across replicas.
 *
 * A CLAIM OF A DEAD BOOT IS A FACT, READ IN `pg_locks`: `completing_boot` names the boot running a
 * `complete`; it blocks a part or a disposal only while that boot's liveness lock (migration 002,
 * media-index-postgres.ts) is granted.
 */
import { Logger } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import {
  guardRefusal,
  judgeCaps,
  type CapRefusal,
  type ChunkOutcome,
  type ClaimOutcome,
  type PartOutcome,
  type RemoveGuard,
  type RemoveOutcome,
  type SessionCaps,
  type SessionClosed,
  type StoredPart,
  type StoredSession,
  type UploadSessionStore,
} from './upload-session-store';

/**
 * The advisory lock an `init` takes to judge the open-session caps and insert its row as one step:
 * "mediaups" in ASCII, as a 64-bit key. No other code of this repository takes it.
 */
export const MEDIA_UPLOAD_SESSIONS_LOCK = '7882817126551351411';

/** The row as `pg` hands it back (bigints as strings). */
interface SessionRowSql {
  id: string;
  owner_id: string;
  retention_class: string | null;
  total_bytes: string;
  part_bytes: number;
  header_hex: string | null;
  encoding: string | null;
  created_at: string;
  expires_at: string;
  touched: boolean;
  intended_media_id: string | null;
  completed_media_id: string | null;
  completed_at: string | null;
  completing_boot: number | null;
  budget_pending: boolean;
  ticket_hash: string | null;
  /** Whether `completing_boot`'s liveness lock is granted now. */
  completing_live: boolean;
}

/** A bigint column as a number. */
function num(value: string | number): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n))
    throw new Error(`upload session: unreadable number ${String(value)}`);
  return n;
}

function sessionOf(r: SessionRowSql): StoredSession {
  return {
    id: r.id,
    ownerId: r.owner_id,
    ...(r.retention_class ? { retentionClass: r.retention_class } : {}),
    totalBytes: num(r.total_bytes),
    partBytes: r.part_bytes,
    ...(r.header_hex !== null ? { headerHex: r.header_hex } : {}),
    ...(r.encoding !== null ? { encoding: r.encoding } : {}),
    createdAt: num(r.created_at),
    expiresAt: num(r.expires_at),
    touched: r.touched,
    ...(r.intended_media_id ? { intendedMediaId: r.intended_media_id } : {}),
    ...(r.completed_media_id && r.completed_at !== null
      ? { completed: { mediaId: r.completed_media_id, at: num(r.completed_at) } }
      : {}),
    completingBoot: r.completing_boot,
    budgetPending: r.budget_pending,
    ...(r.ticket_hash ? { ticketHash: r.ticket_hash } : {}),
  };
}

export class PostgresUploadSessionStore implements UploadSessionStore {
  private readonly logger = new Logger(PostgresUploadSessionStore.name);

  /**
   * @param lockNamespace the first key of every boot's liveness lock (`MEDIA_LIVENESS_LOCK_NAMESPACE`,
   *   or a spec's own), what a claim's liveness is read under
   */
  constructor(
    private readonly pool: Pool,
    private readonly lockNamespace: number
  ) {}

  /** The columns of a session, with whether its claiming boot is alive (`$1` is the lock namespace). */
  private static readonly SELECT = `
    SELECT s.id, s.owner_id, s.retention_class, s.total_bytes, s.part_bytes, s.header_hex,
           s.encoding, s.created_at, s.expires_at, s.touched, s.intended_media_id,
           s.completed_media_id, s.completed_at, s.completing_boot, s.budget_pending, s.ticket_hash,
           (s.completing_boot IS NOT NULL AND EXISTS (
             SELECT 1 FROM pg_locks l
             WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 2
               AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
               AND l.classid = $1::integer::oid AND l.objid = s.completing_boot::oid)) AS completing_live
    FROM media_upload_sessions s`;

  /** Runs `fn` in one transaction; rolls back on any throw. */
  private async tx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken = false;
    // A session the server ends while this client is checked out must fail this call, never the
    // process: listened to, and the connection destroyed on release.
    const onError = (err: Error) => {
      broken = true;
      this.logger.error(`[SESSIONS] a checked-out connection failed: ${err.message}`);
    };
    client.on('error', onError);
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL lock_timeout = '5s'`);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.off('error', onError);
      client.release(broken);
    }
  }

  /** The session row, locked for this transaction. */
  private async locked(client: PoolClient, id: string): Promise<SessionRowSql | null> {
    const { rows } = await client.query<SessionRowSql>(
      `${PostgresUploadSessionStore.SELECT} WHERE s.id = $2::uuid FOR UPDATE OF s`,
      [this.lockNamespace, id]
    );
    return rows[0] ?? null;
  }

  private static closedBy(r: SessionRowSql | null): SessionClosed | null {
    if (!r) return 'gone';
    if (r.completed_media_id) return 'completed';
    if (r.completing_boot !== null && r.completing_live) return 'completing';
    return null;
  }

  /**
   * The parts of a session: a resumable session's from `media_upload_session_parts`, a legacy chunk
   * session's from `media_chunk_upload_parts` (migration 004) - a session has rows in one of them.
   */
  private async partsOf(client: PoolClient | Pool, id: string): Promise<StoredPart[]> {
    const { rows } = await client.query<{
      part_index: number;
      object_key: string;
      head_hex: string | null;
      size_bytes: string | null;
    }>(
      `SELECT part_index, object_key, head_hex, NULL::bigint AS size_bytes
         FROM media_upload_session_parts WHERE session_id = $1::uuid
       UNION ALL
       SELECT part_index, object_key, NULL AS head_hex, size_bytes
         FROM media_chunk_upload_parts WHERE session_id = $1::uuid
       ORDER BY part_index`,
      [id]
    );
    return rows.map((r) => ({
      index: r.part_index,
      key: r.object_key,
      headHex: r.head_hex,
      ...(r.size_bytes !== null ? { size: num(r.size_bytes) } : {}),
    }));
  }

  async insertChunkSession(
    session: StoredSession,
    maxOpen: number,
    now: number
  ): Promise<{ open: number } | null> {
    return this.tx(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [MEDIA_UPLOAD_SESSIONS_LOCK]);
      // Chunk sessions are the rows with no part size; the count is the owner's open ones.
      const { rows } = await client.query<{ open: string }>(
        `SELECT count(*) AS open FROM media_upload_sessions
          WHERE owner_id = $1 AND part_bytes = 0 AND completed_media_id IS NULL
            AND expires_at > $2::bigint`,
        [session.ownerId, now]
      );
      const open = Number(rows[0]?.open ?? 0);
      if (open >= maxOpen) return { open };
      await client.query(
        `INSERT INTO media_upload_sessions
           (id, owner_id, retention_class, total_bytes, part_bytes, created_at, expires_at, touched,
            budget_pending)
         VALUES ($1::uuid, $2, $3, $4::bigint, 0, $5::bigint, $6::bigint, $7, $8)`,
        [
          session.id,
          session.ownerId,
          session.retentionClass ?? null,
          session.totalBytes,
          session.createdAt,
          session.expiresAt,
          session.touched,
          session.budgetPending,
        ]
      );
      return null;
    });
  }

  async appendChunkPart(
    id: string,
    chunk: { key: string; size: number },
    capBytes: number
  ): Promise<ChunkOutcome> {
    return this.tx(async (client) => {
      const row = await this.locked(client, id);
      const why = PostgresUploadSessionStore.closedBy(row);
      if (why) return { recorded: false, why };
      // Under the row lock: the sum and the next index are what THIS append sees, and no other
      // append, on any replica, interleaves with it.
      const { rows } = await client.query<{ next: number; bytes: string }>(
        `SELECT COALESCE(MAX(part_index) + 1, 0)::integer AS next,
                COALESCE(SUM(size_bytes), 0)::bigint AS bytes
         FROM media_chunk_upload_parts WHERE session_id = $1::uuid`,
        [id]
      );
      const receivedBytes = num(rows[0].bytes) + chunk.size;
      if (receivedBytes > capBytes) return { recorded: false, why: 'over-cap' };
      // A claim of a boot that is gone is taken over: nobody is completing this session any more.
      await client.query(
        `UPDATE media_upload_sessions SET completing_boot = NULL, touched = true WHERE id = $1::uuid`,
        [id]
      );
      await client.query(
        `INSERT INTO media_chunk_upload_parts (session_id, part_index, object_key, size_bytes)
         VALUES ($1::uuid, $2::integer, $3, $4::bigint)`,
        [id, rows[0].next, chunk.key, chunk.size]
      );
      return { recorded: true, index: rows[0].next, receivedBytes };
    });
  }

  async insertUnderCaps(session: StoredSession, caps: SessionCaps): Promise<CapRefusal> {
    return this.tx(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [MEDIA_UPLOAD_SESSIONS_LOCK]);
      // Every open session: a handful at most (four per member, a staging budget in bytes).
      const { rows } = await client.query<SessionRowSql>(
        `${PostgresUploadSessionStore.SELECT} WHERE s.completed_media_id IS NULL`,
        [this.lockNamespace]
      );
      const refused = judgeCaps(rows.map(sessionOf), session.ownerId, session.totalBytes, caps);
      if (refused) return refused;
      await client.query(
        `INSERT INTO media_upload_sessions
           (id, owner_id, retention_class, total_bytes, part_bytes, header_hex, encoding,
            created_at, expires_at, touched, budget_pending, ticket_hash)
         VALUES ($1::uuid, $2, $3, $4::bigint, $5::integer, $6, $7, $8::bigint, $9::bigint, $10, $11, $12)`,
        [
          session.id,
          session.ownerId,
          session.retentionClass ?? null,
          session.totalBytes,
          session.partBytes,
          session.headerHex ?? null,
          session.encoding ?? null,
          session.createdAt,
          session.expiresAt,
          session.touched,
          session.budgetPending,
          session.ticketHash ?? null,
        ]
      );
      return null;
    });
  }

  async settleBudget(id: string): Promise<void> {
    await this.pool.query(
      'UPDATE media_upload_sessions SET budget_pending = false WHERE id = $1::uuid',
      [id]
    );
  }

  async get(id: string): Promise<{ session: StoredSession; parts: StoredPart[] } | null> {
    const { rows } = await this.pool.query<SessionRowSql>(
      `${PostgresUploadSessionStore.SELECT} WHERE s.id = $2::uuid`,
      [this.lockNamespace, id]
    );
    if (rows.length === 0) return null;
    return { session: sessionOf(rows[0]), parts: await this.partsOf(this.pool, id) };
  }

  async touch(id: string): Promise<void> {
    await this.pool.query(
      `UPDATE media_upload_sessions SET touched = true
       WHERE id = $1::uuid AND completed_media_id IS NULL AND NOT touched`,
      [id]
    );
  }

  async recordPart(id: string, part: StoredPart): Promise<PartOutcome> {
    return this.tx(async (client) => {
      const row = await this.locked(client, id);
      const why = PostgresUploadSessionStore.closedBy(row);
      if (why) return { recorded: false, why };
      // A claim of a boot that is gone is taken over: nobody is completing this session any more.
      await client.query(
        `UPDATE media_upload_sessions SET completing_boot = NULL, touched = true WHERE id = $1::uuid`,
        [id]
      );
      const { rows } = await client.query<{ object_key: string }>(
        `SELECT object_key FROM media_upload_session_parts
         WHERE session_id = $1::uuid AND part_index = $2::integer`,
        [id, part.index]
      );
      await client.query(
        `INSERT INTO media_upload_session_parts (session_id, part_index, object_key, head_hex)
         VALUES ($1::uuid, $2::integer, $3, $4)
         ON CONFLICT (session_id, part_index) DO UPDATE
           SET object_key = EXCLUDED.object_key, head_hex = EXCLUDED.head_hex, written_at = now()`,
        [id, part.index, part.key, part.headHex]
      );
      return { recorded: true, replaced: rows[0]?.object_key ?? null };
    });
  }

  async claimCompletion(id: string, bootId: number): Promise<ClaimOutcome> {
    return this.tx(async (client) => {
      const row = await this.locked(client, id);
      const why = PostgresUploadSessionStore.closedBy(row);
      if (why) return { claimed: false, why, ...(row ? { session: sessionOf(row) } : {}) };
      await client.query(
        'UPDATE media_upload_sessions SET completing_boot = $2::integer WHERE id = $1::uuid',
        [id, bootId]
      );
      const session = sessionOf(row as SessionRowSql);
      return {
        claimed: true,
        session: { ...session, completingBoot: bootId },
        parts: await this.partsOf(client, id),
      };
    });
  }

  async setIntendedMediaId(id: string, mediaId: string): Promise<void> {
    await this.pool.query(
      'UPDATE media_upload_sessions SET intended_media_id = $2::uuid WHERE id = $1::uuid',
      [id, mediaId]
    );
  }

  async finishCompletion(
    id: string,
    mediaId: string,
    at: number,
    expiresAt: number
  ): Promise<void> {
    await this.tx(async (client) => {
      await client.query(
        `UPDATE media_upload_sessions
         SET completed_media_id = $2::uuid, completed_at = $3::bigint, expires_at = $4::bigint,
             completing_boot = NULL
         WHERE id = $1::uuid`,
        [id, mediaId, at, expiresAt]
      );
      await client.query('DELETE FROM media_upload_session_parts WHERE session_id = $1::uuid', [
        id,
      ]);
      await client.query('DELETE FROM media_chunk_upload_parts WHERE session_id = $1::uuid', [id]);
    });
  }

  async releaseCompletion(id: string, bootId: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE media_upload_sessions SET completing_boot = NULL
       WHERE id = $1::uuid AND completing_boot = $2::integer`,
      [id, bootId]
    );
    return (rowCount ?? 0) > 0;
  }

  async remove(id: string, guard: RemoveGuard = {}): Promise<RemoveOutcome> {
    return this.tx(async (client) => {
      const row = await this.locked(client, id);
      if (!row) return { removed: false, why: 'gone' };
      if (row.completing_boot !== null && row.completing_live) {
        return { removed: false, why: 'completing' };
      }
      const kept = guardRefusal(sessionOf(row), guard);
      if (kept) return { removed: false, why: kept };
      // The part rows go with it (ON DELETE CASCADE); their objects are the caller's to delete.
      await client.query('DELETE FROM media_upload_sessions WHERE id = $1::uuid', [id]);
      return { removed: true, session: sessionOf(row) };
    });
  }

  async expiredIds(now: number, emptyTtlMs: number): Promise<string[]> {
    // effectiveSessionExpiry (upload-session.ts), in SQL.
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT id FROM media_upload_sessions
       WHERE (CASE WHEN completed_media_id IS NOT NULL OR touched THEN expires_at
                   ELSE LEAST(expires_at, created_at + $2::bigint) END) <= $1::bigint`,
      [now, emptyTtlMs]
    );
    return rows.map((r) => r.id);
  }

  async idsOwnedBy(ownerId: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      'SELECT id FROM media_upload_sessions WHERE owner_id = $1',
      [ownerId]
    );
    return rows.map((r) => r.id);
  }

  async existing(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const { rows } = await this.pool.query<{ id: string }>(
      'SELECT id FROM media_upload_sessions WHERE id = ANY($1::uuid[])',
      [ids]
    );
    return new Set(rows.map((r) => r.id));
  }
}
