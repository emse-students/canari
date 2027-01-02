import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { randomUUID } from 'crypto';
import { firstValueFrom } from 'rxjs';
import { mediaUrl } from './service-urls';
import { describeHttpError } from '../common/http-error-log';
import {
  UnclassifiedMediaPass,
  scanComplete,
  type ScanReport,
} from './unclassified-media-pass.service';

/**
 * THE ONE RELIABLE WAY A STORED IMAGE OR VAULT DOCUMENT IS DELETED (owner, 2026-12-09, charter
 * principles 1, 2 and 8).
 *
 * The old way was a best-effort HTTP call that logged at debug and forgot: when media-service was
 * down, the object stayed in the bucket for ever (nothing sweeps a public image, nothing sweeps a
 * vault document). Now:
 *  1. the code that makes an object useless calls {@link queueMediaDeletes}, which writes a row of
 *     `media_delete_outbox` - inside the caller's transaction when it has one, so the row exists if
 *     and only if the change committed;
 *  2. {@link MediaDeleteOutbox.drain} retries every row until media-service confirms, logging each
 *     failure (warn) and each confirmation, and counting attempts;
 *  3. BEFORE deleting, the drain re-reads the references (the same scan the classification pass
 *     uses: every text, uuid and json column of every non-`media_*` table, plus the chat-delivery
 *     group avatars): an id some row still cites is NOT deleted and its row is dropped, so a queue
 *     entry can never take a live object. The media-service side is an allowlist too (public assets,
 *     and vault documents only when the row says `vault`). A scan that could not read a table
 *     decides NOTHING: the rows wait, the failed table is named in the log and in the report.
 *  4. THE DELETE PROTOCOL, ONE ORDERING POINT. media-service's index section is the single place
 *     where "reserved", "cited" and "deleted" are ordered (`docs/wiki/services/media-reclaim-and-erasure.md`,
 *     "Rules in force"). Per chunk of {@link OUTBOX_CHUNK} ids the drain
 *       a. takes every id's advisory lock in ONE sorted batch ({@link lockMediaReferences}), inside
 *          a short transaction, and keeps only ids still queued;
 *       b. RESERVES the ids in media-service under a fresh token (one call, the reservation lives in
 *          the index section);
 *       c. re-scans the references for the chunk IN THE SAME TRANSACTION. A cited id gets its row
 *          dropped and its reservation released; the transaction ends (no HTTP delete ever runs
 *          inside it);
 *       d. then deletes the still-uncited ids WITH the token. media-service refuses a token whose
 *          reservation a citation cleared, and writes its tombstone before the bytes go. So a delete
 *          that completes late, after this process gave up on it, can only be one nobody cited since
 *          the scan; and a citation arriving after the reserve either waits for the lock (writers
 *          here) or clears the reservation (a writer that holds no lock: it cites after it writes).
 *     Nothing is a clock, and a writer is never able to cancel an owed delete: it only cites, and
 *     the drain itself drops the row once the scan sees the committed citation.
 *  5. THE DRAIN IS GATED by `MEDIA_DELETE_OUTBOX_APPLY=1` (owner's go-ahead, flipped after the dev
 *     reading). Off, it still queues and reports what it WOULD do (counts, and the scan time per
 *     table) and touches no row.
 *  6. ORDER AND BACKOFF come from durable state: rows never tried first, then the least recently
 *     tried, and a row that failed waits `attempts` x 30 minutes since its stored last attempt, so a
 *     permanently refused head can never starve the rest of the queue.
 *
 * {@link MediaDeleteOutbox.reconcilePublicImages} is the catch-up for everything that never reached
 * step 1 (a path nobody listed, a crash, the images stored before today): it lists the public images
 * media-service holds, keeps the ones some row cites, and queues the rest - DRY-RUN until the
 * `MEDIA_RECLAIM_APPLY=1` switch is flipped on the dev reading.
 *
 * A DRY-RUN DRAIN walks the queue with a keyset cursor (an in-memory position, wrapping to the start
 * when a page comes back short), so its `wouldDelete` forecast covers every queued row over a few
 * hours instead of re-reading the first {@link OUTBOX_BATCH} for ever.
 */

/** Rows one drain handles; the rest waits for the next hour. */
export const OUTBOX_BATCH = 200;

/**
 * Ids one check transaction holds the locks of: a writer storing an id waits at most for one
 * reservation call and one scan, and the references are re-scanned once per chunk.
 */
export const OUTBOX_CHUNK = 10;

/** A public image younger than this is never reclaimed: the save that will cite it may be coming. */
export const RECLAIM_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const PAGE = 500;
/** Bound on every call to media-service from the drain: a hung call must not hold a chunk for ever. */
const MEDIA_HTTP_TIMEOUT_MS = 20_000;
const internalHeaders = () => ({ 'x-internal-secret': process.env.INTERNAL_SECRET ?? '' });
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Records that `mediaIds` are owed a delete. Idempotent (an id already queued keeps its row), and a
 * null, empty or non-UUID entry is skipped. `vault` marks vault documents.
 *
 * It NEVER THROWS when `swallow` is set (a replace must not fail because the queue could not be
 * written): the failure is logged at error and the reconciler is the net. Inside a transaction leave
 * it unset - a failed write then rolls the change back with it.
 */
export async function queueMediaDeletes(
  manager: Pick<EntityManager, 'query'>,
  logger: Pick<Logger, 'log' | 'error' | 'debug'>,
  mediaIds: ReadonlyArray<string | null | undefined>,
  cause: MediaDeleteCause,
  reason: string,
  options: { vault?: boolean; swallow?: boolean } = {}
): Promise<number> {
  const ids = [
    ...new Set(
      mediaIds
        .filter((id): id is string => typeof id === 'string' && UUID_SHAPE.test(id))
        .map((id) => id.toLowerCase())
    ),
  ];
  if (ids.length === 0) return 0;
  logger.log(`[MEDIA_OUTBOX] queue ${ids.length} delete(s): ${reason}`);
  try {
    await manager.query(
      `INSERT INTO media_delete_outbox ("mediaId", reason, vault, cause)
       SELECT id::uuid, $2, $3, $4 FROM unnest($1::text[]) AS id
       ON CONFLICT ("mediaId") DO NOTHING`,
      [ids, reason, options.vault === true, cause]
    );
    return ids.length;
  } catch (err) {
    if (!options.swallow) throw err;
    logger.error(
      `[MEDIA_OUTBOX] ${ids.length} delete(s) NOT queued (${reason}), the reconciler is the net: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    return 0;
  }
}

/**
 * WHY a delete is owed, as a code: what a report groups by. The free-text `reason` beside it is the
 * detail for a log line and may name an id.
 */
export type MediaDeleteCause =
  /** A newer image took its place. */
  | 'replaced'
  /** The image or document was taken off something that stays. */
  | 'removed'
  /** What held it was deleted (association, event, product, community). */
  | 'owner_deleted'
  /** The public-image reclaim found no row citing it. */
  | 'reclaim'
  /** Another service said it is no longer used. */
  | 'peer_service';

/** One queued row as the drain reads it. */
interface QueuedRow {
  mediaId: string;
  reason: string;
  /** `unrecorded`: queued before migration 278, or by an older image. */
  cause: MediaDeleteCause | 'unrecorded';
  vault: boolean;
  attempts: number;
}

/** The advisory-lock key of one media id: the SAME key the drain and every reference writer take. */
export const mediaRefLockKey = (mediaId: string): string => `media-ref:${mediaId.toLowerCase()}`;

/** Managers (one per transaction) that already took their media-ref locks. */
const lockedManagers = new WeakSet<object>();

/**
 * THE LOCK HALF OF THE PROTOCOL, shared by the drain and by every writer that stores a client-named
 * media id in a row here. Call it INSIDE the transaction, BEFORE the citation call to media-service
 * and BEFORE the write: it takes the per-id advisory lock (waiting for a drain that is checking that
 * very id), ids in SORTED order. The lock ends with the transaction, i.e. after the row is committed,
 * which is what the drain's in-transaction re-scan reads.
 *
 * IT DROPS NOTHING. A writer never un-queues an owed delete: the row goes when the drain's scan sees
 * the committed citation, or stays if the writer's transaction is refused and rolled back. (A claim
 * that dropped the row let any caller cancel someone else's owed delete.)
 *
 * ONE CALL PER TRANSACTION, with every id the transaction will cite: two calls in one transaction
 * could take their locks in opposite orders against another transaction and deadlock, so a second
 * call on the same manager THROWS. Throws on a database failure too (the caller's transaction rolls
 * back: a write is never stored on an unverified id).
 */
export async function lockMediaReferences(
  manager: Pick<EntityManager, 'query'>,
  logger: Pick<Logger, 'log' | 'debug'>,
  mediaIds: ReadonlyArray<string | null | undefined>
): Promise<string[]> {
  if (lockedManagers.has(manager)) {
    throw new Error(
      'media-ref locks were already taken in this transaction: take them in ONE sorted batch'
    );
  }
  lockedManagers.add(manager);
  const ids = [
    ...new Set(
      mediaIds
        .filter((id): id is string => typeof id === 'string' && UUID_SHAPE.test(id))
        .map((id) => id.toLowerCase())
    ),
  ].sort();
  if (ids.length === 0) return ids;
  logger.debug(`[MEDIA_OUTBOX] locking ${ids.length} id(s) before they are cited`);
  for (const id of ids) {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      mediaRefLockKey(id),
    ]);
  }
  return ids;
}

/** Ids written to ONE report line; the response carries the whole list. */
const ID_LOG_CAP = 300;

/** How many ids each citing label holds (a table name, `reel`, `group_avatar`). */
export function countCitations(
  ids: Iterable<string>,
  cited: ReadonlyMap<string, ReadonlySet<string>>,
  into: Record<string, number> = {}
): Record<string, number> {
  for (const id of ids) {
    for (const label of cited.get(id) ?? []) into[label] = (into[label] ?? 0) + 1;
  }
  return into;
}

export interface DrainSummary {
  /** True when the switch is on: otherwise nothing was deleted or dropped, the counts are a forecast. */
  applied: boolean;
  /** Rows this run read (one page). */
  queued: number;
  /** Dry run: pass it back as `after` for the next page; `null` once the page reached the end. */
  next: string | null;
  /** Every row of the queue, the ones this page did not read or that are backing off included. */
  waiting: number;
  /** Rows no delete was tried for because a table could not be read: they wait. */
  undecided: number;
  /** With the switch off: the rows that WOULD be deleted (uncited AND on media-service's allowlist). */
  wouldDelete: number;
  /** `wouldDelete`, split by the cause the row was queued for ({@link MediaDeleteCause}). */
  wouldDeleteByCause: Record<string, number>;
  /** The ids of `wouldDelete`, for the operator to check by hand. */
  wouldDeleteIds: string[];
  deleted: number;
  /** Already ended in media-service: nothing to delete, the row goes (would go, dry run). */
  alreadyGone: number;
  /** Something cites the id: never deleted. */
  keptCited: number;
  /** `keptCited`, split by what cites (one id can count under several). */
  citedBy: Record<string, number>;
  /** media-service will not delete it: no entry, or not an image or vault document. */
  refused: number;
  /** A writer holds a pin. With the switch on these are also counted in `failed` (retried). */
  pinned: number;
  /** Dry run only: media-service could not be asked, so nothing is forecast for them. */
  unchecked: number;
  failed: number;
  /** The reference scan: how long each table took, and the ones it could not read. */
  scan: { tables: number; totalMs: number; slowest: string | null; failed: string[] };
}

/** `MEDIA_DELETE_OUTBOX_APPLY=1`: the drain deletes. Anything else: it only reports. */
export const outboxApplyOn = (): boolean => process.env.MEDIA_DELETE_OUTBOX_APPLY === '1';

/** `MEDIA_RECLAIM_APPLY=1`: the public-image reclaim queues deletes. Anything else: it only reports. */
export const reclaimApplyOn = (): boolean => process.env.MEDIA_RECLAIM_APPLY === '1';

/** What one chunk has done so far, so a failure counts only what is durable and releases what it holds. */
interface ChunkState {
  token: string;
  /** Rows reserved in media-service by the chunk's transaction. */
  reserved: QueuedRow[];
  /** True once the chunk's transaction committed (the counters it bumped are then durable). */
  committed: boolean;
  /** Rows still owed a delete after the commit (only these take a failure if the delete phase throws). */
  pending: QueuedRow[];
}

/** The per-table facts of one scan, for the drain's report line. */
export function summariseScan(report: ScanReport): DrainSummary['scan'] {
  const slowest = report.tables.reduce<ScanReport['tables'][number] | null>(
    (best, t) => (best === null || t.ms > best.ms ? t : best),
    null
  );
  return {
    tables: report.tables.length,
    totalMs: report.tables.reduce((sum, t) => sum + t.ms, 0),
    slowest: slowest ? `${slowest.table} (${slowest.ms} ms)` : null,
    failed: report.tables.filter((t) => t.failed !== undefined).map((t) => t.table),
  };
}

/** Adds one chunk's scan facts to the drain's running ones (the slowest table is kept). */
function mergeScans(total: DrainSummary['scan'], next: DrainSummary['scan']): DrainSummary['scan'] {
  const ms = (label: string | null): number => Number(/\((\d+) ms\)/.exec(label ?? '')?.[1] ?? -1);
  return {
    tables: Math.max(total.tables, next.tables),
    totalMs: total.totalMs + next.totalMs,
    slowest: ms(next.slowest) > ms(total.slowest) ? next.slowest : total.slowest,
    failed: [...new Set([...total.failed, ...next.failed])],
  };
}

export interface ReclaimSummary {
  applied: boolean;
  listed: number;
  cited: number;
  /** `cited`, split by what cites (one id can count under several). */
  citedBy: Record<string, number>;
  tooYoung: number;
  /** Listed ids nothing could be decided for because a table could not be read. */
  undecided: number;
  unreferenced: number;
  /** The ids of `unreferenced`: what an apply run queues. */
  unreferencedIds: string[];
  queued: number;
  scan?: DrainSummary['scan'];
}

@Injectable()
export class MediaDeleteOutbox {
  private readonly logger = new Logger(MediaDeleteOutbox.name);
  private draining = false;
  private reclaiming = false;
  /** The CRON's dry runs only: the last id of its previous page. An on-demand one carries its own. */
  private dryRunAfter: string | null = null;

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly http: HttpService,
    private readonly references: UnclassifiedMediaPass
  ) {}

  /** Hourly, at :41 - off the minutes the other purges use. Single-flight, never throws. */
  @Cron('41 * * * *')
  async drainTick(): Promise<void> {
    try {
      if ((await this.drainNow(outboxApplyOn())) === null) {
        this.logger.warn('[MEDIA_OUTBOX] drain still running - this tick is skipped');
      }
    } catch (err) {
      this.logger.error(
        `[MEDIA_OUTBOX] drain failed, retried next hour: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  /**
   * One drain under the single-flight flag the cron uses; `null` (a 409) when one is already running.
   * `after` is an on-demand dry run's own cursor (see {@link drain}).
   *
   * THE FLAG IS PER PROCESS: two replicas can each run a drain. An apply run stays safe across them
   * because of the protocol, not of this flag: each chunk takes `pg_advisory_xact_lock` per media id,
   * reads the queue again under it, and deletes only under its own per-chunk reservation token, which
   * media-service checks (a replaced token refuses the delete).
   */
  async drainNow(apply: boolean, after?: string | null): Promise<DrainSummary | null> {
    if (this.draining) return null;
    this.draining = true;
    try {
      return await this.drain(apply, after);
    } finally {
      this.draining = false;
    }
  }

  /**
   * One public-image reclaim under the cron's flag; `null` when one is already running. Per process
   * too: an apply run only QUEUES (an id already queued keeps its row), and the delete is the drain's,
   * under the per-id `pg_advisory_xact_lock` and the per-chunk reservation token of media-service.
   */
  async reclaimNow(apply: boolean): Promise<ReclaimSummary | null> {
    if (this.reclaiming) return null;
    this.reclaiming = true;
    try {
      return await this.reclaimPublicImages(apply);
    } finally {
      this.reclaiming = false;
    }
  }

  /**
   * Handles up to {@link OUTBOX_BATCH} rows: asks the references, deletes what nothing cites, drops
   * what something still cites, and keeps a row (attempts + 1, error stored) whose delete failed.
   * `apply` defaults to the `MEDIA_DELETE_OUTBOX_APPLY` switch; off, it reads and reports only.
   * A dry run pages by `after`: a caller's own cursor (`null` = from the top), or, when omitted (the
   * cron), the one this process keeps. A caller's page never moves the cron's.
   */
  async drain(apply = outboxApplyOn(), after?: string | null): Promise<DrainSummary> {
    const summary: DrainSummary = {
      applied: apply,
      queued: 0,
      next: null,
      waiting: 0,
      undecided: 0,
      wouldDelete: 0,
      wouldDeleteByCause: {},
      wouldDeleteIds: [],
      deleted: 0,
      alreadyGone: 0,
      keptCited: 0,
      citedBy: {},
      refused: 0,
      pinned: 0,
      unchecked: 0,
      failed: 0,
      scan: { tables: 0, totalMs: 0, slowest: null, failed: [] },
    };
    // Apply: never-tried rows first, then the least recently tried; a failed row waits
    // `attempts` x 30 min since its stored last attempt (durable state only), so a refused head
    // cannot starve the queue. Dry-run: a keyset cursor over the ids, so every row is forecast.
    const eligible = `("lastAttemptAt" IS NULL
           OR "lastAttemptAt" < now() - make_interval(mins => LEAST(attempts, 48) * 30))`;
    const rows = (
      apply
        ? await this.db.query(
            `SELECT "mediaId", reason, cause, vault, attempts FROM media_delete_outbox
              WHERE ${eligible}
              ORDER BY "lastAttemptAt" NULLS FIRST, "createdAt" LIMIT $1`,
            [OUTBOX_BATCH]
          )
        : await this.db.query(
            `SELECT "mediaId", reason, cause, vault, attempts FROM media_delete_outbox
              WHERE ${eligible} AND ($2::uuid IS NULL OR "mediaId" > $2::uuid)
              ORDER BY "mediaId" LIMIT $1`,
            [OUTBOX_BATCH, after === undefined ? this.dryRunAfter : after]
          )
    ) as QueuedRow[];
    if (!apply) {
      // Wraps to the start when the page is short: the next dry run begins again from the top.
      summary.next =
        rows.length < OUTBOX_BATCH ? null : rows[rows.length - 1].mediaId.toLowerCase();
      if (after === undefined) this.dryRunAfter = summary.next;
      this.logger.log(
        `[MEDIA_OUTBOX] dry-run page of ${rows.length} row(s) (${after === undefined ? 'cron cursor' : 'caller cursor'}), next starts ${summary.next ?? 'at the top'}`
      );
    }
    summary.queued = rows.length;
    const [count] = (await this.db.query(
      `SELECT count(*)::int AS waiting FROM media_delete_outbox`
    )) as Array<{ waiting?: number }>;
    summary.waiting = count?.waiting ?? 0;
    if (rows.length === 0) {
      this.logger.log(`[MEDIA_OUTBOX] drain done: ${JSON.stringify(summary)}`);
      return summary;
    }
    this.logger.log(`[MEDIA_OUTBOX] drain (${apply ? 'APPLY' : 'dry-run'}): ${rows.length} row(s)`);

    if (!apply) {
      // The forecast: one scan and one read-only question to media-service (its allowlist), nothing
      // is reserved, deleted or dropped.
      const ids = rows.map((r) => r.mediaId.toLowerCase());
      const report: ScanReport = { tables: [] };
      const cited = await this.references.findReferences(ids, report);
      summary.scan = summariseScan(report);
      if (!scanComplete(report)) {
        summary.undecided = rows.length;
        this.logger.error(
          `[MEDIA_OUTBOX] the reference scan could not read ${summary.scan.failed.join(', ')}: ${rows.length} row(s) wait, nothing is deleted`
        );
      } else {
        await this.references.addAvatarReferences(ids, cited);
        const uncited: QueuedRow[] = [];
        for (const row of rows) {
          const id = row.mediaId.toLowerCase();
          if ((cited.get(id)?.size ?? 0) > 0) {
            summary.keptCited += 1;
            countCitations([id], cited, summary.citedBy);
            this.logger.warn(
              `[MEDIA_OUTBOX] ${id} is cited by ${[...(cited.get(id) ?? [])].join(', ')} - kept (dry-run: row kept)`
            );
          } else {
            uncited.push(row);
          }
        }
        await this.preview(uncited, summary);
      }
      this.logIds('[MEDIA_OUTBOX] would delete', summary.wouldDeleteIds);
      this.logDrainDone(summary);
      return summary;
    }
    for (let i = 0; i < rows.length; i += OUTBOX_CHUNK) {
      const chunk = rows.slice(i, i + OUTBOX_CHUNK);
      // ONE CHUNK'S FAILURE ENDS THAT CHUNK, NEVER THE DRAIN (pre-flip checklist (d)): a transaction
      // or a chat-delivery call that throws used to abort every later chunk and leave the failing
      // rows with no trace. Each row of the failed chunk keeps its place with the error stored.
      const before = { ...summary, citedBy: { ...summary.citedBy } };
      const state: ChunkState = {
        token: randomUUID(),
        reserved: [],
        committed: false,
        pending: [],
      };
      try {
        await this.deleteChunk(chunk, summary, state);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `[MEDIA_OUTBOX] chunk of ${chunk.length} row(s) failed, the rows keep their place with the error stored and the drain goes on: ${message}`
        );
        // COUNT ONLY WHAT IS DURABLE: a transaction that threw rolled back every row it dropped and
        // every counter it bumped, so those counts are restored before the failures are recorded
        // (the summary used to count a rolled-back row twice, once as dropped and once as failed).
        if (!state.committed) {
          Object.assign(summary, {
            undecided: before.undecided,
            deleted: before.deleted,
            alreadyGone: before.alreadyGone,
            keptCited: before.keptCited,
            citedBy: before.citedBy,
            refused: before.refused,
            pinned: before.pinned,
            failed: before.failed,
          });
        }
        await this.releaseAfterFailure(state);
        const failedRows = state.committed ? state.pending : chunk;
        for (const row of failedRows) await this.recordFailureSafely(row, summary, message);
      }
    }
    this.logDrainDone(summary);
    return summary;
  }

  /** The drain's report line: every count, the ids only as a number (they have their own line). */
  private logDrainDone(summary: DrainSummary): void {
    this.logger.log(
      `[MEDIA_OUTBOX] drain done: ${JSON.stringify({ ...summary, wouldDeleteIds: summary.wouldDeleteIds.length })}`
    );
  }

  /** One bounded line naming ids (`... N more` when the list is longer). */
  private logIds(what: string, ids: string[]): void {
    if (ids.length === 0) return;
    const shown = ids.slice(0, ID_LOG_CAP);
    this.logger.log(
      `${what} (${ids.length}): ${shown.join(' ')}${ids.length > shown.length ? ` ... ${ids.length - shown.length} more in the response` : ''}`
    );
  }

  /**
   * DRY RUN: asks media-service what it WOULD answer to a reservation of the uncited rows
   * (`action: 'preview'`, read-only), so the forecast goes through the same allowlist as the delete
   * and names why a row would not be deleted. A failed question forecasts nothing (`unchecked`).
   */
  private async preview(rows: QueuedRow[], summary: DrainSummary): Promise<void> {
    for (const vault of [false, true]) {
      const group = rows.filter((r) => r.vault === vault);
      if (group.length === 0) continue;
      const ids = group.map((r) => r.mediaId.toLowerCase());
      try {
        const { data } = await firstValueFrom(
          this.http.post<{
            reserved?: string[];
            gone?: string[];
            refused?: string[];
            pinned?: string[];
          }>(
            mediaUrl('media/internal/public-asset-reservation'),
            { action: 'preview', mediaIds: ids, includeVault: vault },
            { headers: internalHeaders(), timeout: MEDIA_HTTP_TIMEOUT_MS }
          )
        );
        const would = new Set(data?.reserved ?? []);
        const gone = new Set(data?.gone ?? []);
        const refused = new Set(data?.refused ?? []);
        const pinned = new Set(data?.pinned ?? []);
        for (const row of group) {
          const id = row.mediaId.toLowerCase();
          if (would.has(id)) {
            summary.wouldDelete += 1;
            summary.wouldDeleteIds.push(id);
            summary.wouldDeleteByCause[row.cause] =
              (summary.wouldDeleteByCause[row.cause] ?? 0) + 1;
          } else if (gone.has(id)) summary.alreadyGone += 1;
          else if (refused.has(id)) summary.refused += 1;
          else if (pinned.has(id)) summary.pinned += 1;
          else summary.unchecked += 1;
        }
      } catch (err) {
        summary.unchecked += group.length;
        this.logger.error(
          `[MEDIA_OUTBOX] dry-run: media-service could not be asked about ${group.length} id(s), nothing is forecast for them: ${describeHttpError(err)}`
        );
      }
    }
  }

  /**
   * One chunk, in the order of the protocol (file header, point 4): [transaction: lock, still
   * queued, RESERVE, re-scan, drop the cited rows and release their reservations] then [outside any
   * transaction: DELETE with the token, settle each row]. A failure keeps the row (attempts + 1,
   * stored error); a reservation lost to a citation leaves the row for the next drain's scan.
   */
  private async deleteChunk(
    chunk: QueuedRow[],
    summary: DrainSummary,
    state: ChunkState
  ): Promise<void> {
    const token = state.token;
    const toDelete: QueuedRow[] = [];
    await this.db.transaction(async (tx) => {
      const sorted = await lockMediaReferences(
        tx,
        this.logger,
        chunk.map((r) => r.mediaId)
      );
      const stillQueued = new Set(
        (
          (await tx.query(
            `SELECT "mediaId" FROM media_delete_outbox WHERE "mediaId" = ANY($1::uuid[])`,
            [sorted]
          )) as Array<{ mediaId: string }>
        ).map((r) => r.mediaId.toLowerCase())
      );
      const live = chunk.filter((r) => stillQueued.has(r.mediaId.toLowerCase()));
      if (live.length === 0) return;

      // RESERVE first: from here a citation that holds no lock clears the reservation.
      const reserved = await this.reserve(tx, live, token, summary);
      state.reserved = reserved;
      if (reserved.length === 0) return;
      const ids = reserved.map((r) => r.mediaId.toLowerCase());
      const report: ScanReport = { tables: [] };
      const cited = await this.references.findReferences(ids, report, tx);
      summary.scan = mergeScans(summary.scan, summariseScan(report));
      if (!scanComplete(report)) {
        summary.undecided += reserved.length;
        this.logger.error(
          `[MEDIA_OUTBOX] the last check of ${reserved.length} id(s) could not read ${report.tables
            .filter((t) => t.failed !== undefined)
            .map((t) => t.table)
            .join(', ')} - kept, the rows wait`
        );
        await this.release(reserved, token);
        return;
      }
      await this.references.addAvatarReferences(ids, cited);
      const citedRows: QueuedRow[] = [];
      for (const row of reserved) {
        const id = row.mediaId.toLowerCase();
        if ((cited.get(id)?.size ?? 0) > 0) {
          summary.keptCited += 1;
          countCitations([id], cited, summary.citedBy);
          citedRows.push(row);
          this.logger.warn(
            `[MEDIA_OUTBOX] ${id} (${row.reason}) is cited by ${[...(cited.get(id) ?? [])].join(', ')} - kept, row dropped`
          );
          await tx.query(`DELETE FROM media_delete_outbox WHERE "mediaId" = $1`, [id]);
        } else {
          toDelete.push(row);
        }
      }
      await this.release(citedRows, token);
    });
    state.committed = true;
    state.pending = toDelete;
    for (const vault of [false, true]) {
      const group = toDelete.filter((r) => r.vault === vault);
      if (group.length > 0) await this.deleteReserved(group, vault, token, summary);
    }
  }

  /**
   * Reserves the chunk in media-service (one call per vault flag). Settles what needs no delete: an
   * id media-service already ended (row dropped), one it will not touch (row dropped), a failed call
   * (attempts + 1). Returns the rows that are reserved and still to be checked.
   */
  private async reserve(
    tx: Pick<EntityManager, 'query'>,
    rows: QueuedRow[],
    token: string,
    summary: DrainSummary
  ): Promise<QueuedRow[]> {
    const reserved: QueuedRow[] = [];
    for (const vault of [false, true]) {
      const group = rows.filter((r) => r.vault === vault);
      if (group.length === 0) continue;
      const ids = group.map((r) => r.mediaId.toLowerCase());
      try {
        const { data } = await firstValueFrom(
          this.http.post<{
            reserved?: string[];
            gone?: string[];
            refused?: string[];
            pinned?: string[];
          }>(
            mediaUrl('media/internal/public-asset-reservation'),
            { action: 'reserve', mediaIds: ids, includeVault: vault, token },
            { headers: internalHeaders(), timeout: MEDIA_HTTP_TIMEOUT_MS }
          )
        );
        const gone = new Set(data?.gone ?? []);
        const refused = new Set(data?.refused ?? []);
        const got = new Set(data?.reserved ?? []);
        const pinned = new Set(data?.pinned ?? []);
        for (const row of group) {
          const id = row.mediaId.toLowerCase();
          if (got.has(id)) {
            reserved.push(row);
          } else if (gone.has(id)) {
            summary.alreadyGone += 1;
            this.logger.log(
              `[MEDIA_OUTBOX] ${id} (${row.reason}) is already deleted - row dropped`
            );
            await tx.query(`DELETE FROM media_delete_outbox WHERE "mediaId" = $1`, [id]);
          } else if (refused.has(id)) {
            summary.refused += 1;
            this.logger.warn(
              `[MEDIA_OUTBOX] ${id} (${row.reason}) refused by media-service (no entry, or not an image or vault document) - row dropped`
            );
            await tx.query(`DELETE FROM media_delete_outbox WHERE "mediaId" = $1`, [id]);
          } else if (pinned.has(id)) {
            // A writer is about to cite it (a group picture write in flight): not deleted now, and
            // retried with the row's backoff - the pin is released once its row committed.
            summary.pinned += 1;
            this.logger.log(`[MEDIA_OUTBOX] ${id} (${row.reason}) is pinned by a writer - retried`);
            await this.recordFailure(tx, row, summary, 'pinned by a writer, retried');
          } else {
            await this.recordFailure(tx, row, summary, 'the reservation answer did not name it');
          }
        }
      } catch (err) {
        for (const row of group) {
          await this.recordFailure(tx, row, summary, describeHttpError(err));
        }
      }
    }
    return reserved;
  }

  /**
   * After a chunk whose transaction threw: the reservations it took in media-service are released
   * (best effort), and any that could not be are LOGGED by id (bounded), so an operator can see which
   * ids hold a reservation nothing will use. A reservation is harmless (only its token can delete,
   * and the token dies with the chunk) but never silent.
   */
  private async releaseAfterFailure(state: ChunkState): Promise<void> {
    if (state.committed || state.reserved.length === 0) return;
    const left = await this.release(state.reserved, state.token);
    if (left.length > 0) {
      this.logger.error(
        `[MEDIA_OUTBOX] ${left.length} reservation(s) left unreleased after a failed chunk (harmless, the token is never reused): ${left.slice(0, 20).join(', ')}${left.length > 20 ? ' ...' : ''}`
      );
    }
  }

  /**
   * Drops this chunk's reservations on ids found cited (best effort: a stale one can never delete).
   * Returns the ids whose release failed, for the caller that reports them.
   */
  private async release(rows: QueuedRow[], token: string): Promise<string[]> {
    const left: string[] = [];
    for (const vault of [false, true]) {
      const ids = rows.filter((r) => r.vault === vault).map((r) => r.mediaId.toLowerCase());
      if (ids.length === 0) continue;
      try {
        await firstValueFrom(
          this.http.post(
            mediaUrl('media/internal/public-asset-reservation'),
            { action: 'release', mediaIds: ids, token },
            { headers: internalHeaders(), timeout: MEDIA_HTTP_TIMEOUT_MS }
          )
        );
      } catch (err) {
        left.push(...ids);
        this.logger.warn(
          `[MEDIA_OUTBOX] releasing ${ids.length} reservation(s) failed (harmless, the token is never reused): ${describeHttpError(err)}`
        );
      }
    }
    return left;
  }

  /**
   * The delete itself, OUTSIDE any transaction, under the reservation token. media-service decides
   * in its own section: a reservation a citation cleared answers `reservationLost` (the row stays,
   * the next drain's scan decides); the tombstone is written before the bytes go, so a call that
   * completes after a timeout here can only be a delete nobody cited since the scan, and the next
   * drain finds the id `gone`.
   */
  private async deleteReserved(
    rows: QueuedRow[],
    vault: boolean,
    token: string,
    summary: DrainSummary
  ): Promise<void> {
    const ids = rows.map((r) => r.mediaId.toLowerCase());
    // True once the answer was read and every row of the group was counted (deleted, kept or
    // refused): a failure after that point is the settle DELETE, and the rows must not be counted
    // a second time as failed.
    let counted = false;
    try {
      const { data } = await firstValueFrom(
        this.http.post<{ deleted?: string[]; refused?: string[]; reservationLost?: string[] }>(
          mediaUrl('media/internal/public-asset-delete'),
          { mediaIds: ids, includeVault: vault, token },
          { headers: internalHeaders(), timeout: MEDIA_HTTP_TIMEOUT_MS }
        )
      );
      const deleted = new Set(data?.deleted ?? []);
      const lost = new Set(data?.reservationLost ?? []);
      const settled: string[] = [];
      for (const row of rows) {
        const id = row.mediaId.toLowerCase();
        if (deleted.has(id)) {
          summary.deleted += 1;
          settled.push(id);
          this.logger.log(
            `[MEDIA_OUTBOX] ${id} deleted (${row.reason}, attempt ${row.attempts + 1})`
          );
        } else if (lost.has(id)) {
          summary.keptCited += 1;
          this.logger.warn(
            `[MEDIA_OUTBOX] ${id} (${row.reason}) was cited after the check - the delete was refused, the row stays for the next scan`
          );
        } else {
          summary.refused += 1;
          settled.push(id);
          this.logger.warn(
            `[MEDIA_OUTBOX] ${id} (${row.reason}) refused by media-service (no entry, or not an image or vault document) - row dropped`
          );
        }
      }
      counted = true;
      if (settled.length > 0) {
        await this.db.query(`DELETE FROM media_delete_outbox WHERE "mediaId" = ANY($1::uuid[])`, [
          settled,
        ]);
      }
    } catch (err) {
      const message = describeHttpError(err);
      if (counted) {
        // The rows were already counted from media-service's answer: the settle DELETE failed, so
        // they stay queued and the next drain finds them refused (no entry) and drops them.
        this.logger.error(
          `[MEDIA_OUTBOX] ${ids.length} row(s) were settled by media-service but the outbox DELETE failed, they stay queued and are not counted failed: ${message}`
        );
        return;
      }
      for (const row of rows) await this.recordFailure(this.db, row, summary, message);
    }
  }

  /** {@link recordFailure} for a row whose chunk threw: a store that is down too is logged, never rethrown. */
  private async recordFailureSafely(
    row: QueuedRow,
    summary: DrainSummary,
    message: string
  ): Promise<void> {
    try {
      await this.recordFailure(this.db, row, summary, message);
    } catch (err) {
      this.logger.error(
        `[MEDIA_OUTBOX] ${row.mediaId.toLowerCase()}: the failure could not be stored on the row either: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  /** A failed attempt: counted, logged, stored on the row (backoff reads it). */
  private async recordFailure(
    runner: Pick<EntityManager, 'query'>,
    row: QueuedRow,
    summary: DrainSummary,
    message: string
  ): Promise<void> {
    const id = row.mediaId.toLowerCase();
    summary.failed += 1;
    this.logger.warn(
      `[MEDIA_OUTBOX] ${id} (${row.reason}) delete failed, attempt ${row.attempts + 1}, retried later: ${message}`
    );
    await runner.query(
      `UPDATE media_delete_outbox SET attempts = attempts + 1, "lastError" = $2, "lastAttemptAt" = now()
        WHERE "mediaId" = $1`,
      [id, message.slice(0, 300)]
    );
  }

  /** Daily, at 03:27. Single-flight, never throws; dry-run unless `MEDIA_RECLAIM_APPLY=1`. */
  @Cron('27 3 * * *')
  async reclaimTick(): Promise<void> {
    try {
      if ((await this.reclaimNow(reclaimApplyOn())) === null) {
        this.logger.warn('[MEDIA_RECLAIM] still running - this tick is skipped');
      }
    } catch (err) {
      this.logger.error(
        `[MEDIA_RECLAIM] failed, retried tomorrow: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  /**
   * The catch-up: public images media-service holds that NO row cites (the allowlist is the
   * references themselves, read from every table and from chat-delivery), older than
   * {@link RECLAIM_GRACE_MS}. `apply: false` only counts; `apply: true` queues them, and the drain
   * (which re-checks the references once more) deletes them.
   */
  async reclaimPublicImages(apply: boolean, now = Date.now()): Promise<ReclaimSummary> {
    this.logger.log(`[MEDIA_RECLAIM] start, ${apply ? 'APPLY' : 'dry-run'}`);
    const listed = await this.listPublicImages();
    const ids = listed.map((i) => i.mediaId.toLowerCase());
    const report: ScanReport = { tables: [] };
    const cited = await this.references.findReferences(ids, report);
    if (!scanComplete(report)) {
      const failed = report.tables.filter((t) => t.failed !== undefined).map((t) => t.table);
      this.logger.error(
        `[MEDIA_RECLAIM] the reference scan could not read ${failed.join(', ')}: nothing is queued`
      );
      return {
        applied: false,
        listed: listed.length,
        cited: 0,
        citedBy: {},
        tooYoung: 0,
        undecided: listed.length,
        unreferenced: 0,
        unreferencedIds: [],
        queued: 0,
        scan: summariseScan(report),
      };
    }
    await this.references.addAvatarReferences(ids, cited);
    const summary: ReclaimSummary = {
      applied: apply,
      listed: listed.length,
      cited: 0,
      citedBy: countCitations(ids, cited),
      tooYoung: 0,
      undecided: 0,
      unreferenced: 0,
      unreferencedIds: [],
      queued: 0,
      scan: summariseScan(report),
    };
    const toQueue: string[] = [];
    for (const image of listed) {
      const id = image.mediaId.toLowerCase();
      if ((cited.get(id)?.size ?? 0) > 0) {
        summary.cited += 1;
      } else if (now - image.createdAt < RECLAIM_GRACE_MS) {
        summary.tooYoung += 1;
      } else {
        summary.unreferenced += 1;
        toQueue.push(id);
      }
    }
    summary.unreferencedIds = toQueue;
    this.logIds(`[MEDIA_RECLAIM] ${apply ? 'queueing' : 'would queue'}`, toQueue);
    if (apply && toQueue.length > 0) {
      summary.queued = await queueMediaDeletes(
        this.db,
        this.logger,
        toQueue,
        'reclaim',
        'reclaim: no row cites this public image'
      );
    }
    this.logger.log(
      `[MEDIA_RECLAIM] done: ${JSON.stringify({ ...summary, unreferencedIds: toQueue.length })}`
    );
    return summary;
  }

  /** Every live public image, paged from media-service; a failed page aborts (no partial picture). */
  private async listPublicImages(): Promise<Array<{ mediaId: string; createdAt: number }>> {
    const all: Array<{ mediaId: string; createdAt: number }> = [];
    let after: string | undefined;
    for (;;) {
      const res = await firstValueFrom(
        this.http.get<{ items: Array<{ mediaId: string; createdAt: number }> }>(
          mediaUrl('media/internal/public-images'),
          { params: { limit: PAGE, ...(after ? { after } : {}) }, headers: internalHeaders() }
        )
      );
      const items = res.data?.items ?? [];
      all.push(...items);
      if (items.length < PAGE) return all;
      after = items[items.length - 1].mediaId;
    }
  }
}
