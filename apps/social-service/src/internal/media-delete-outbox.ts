import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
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
 *  4. THE DELETES RUN IN CHUNKS, each in ONE transaction that first takes a per-id advisory lock
 *     (`pg_advisory_xact_lock`, ids in sorted order) for every id of the chunk, re-reads that the
 *     row is still queued, re-scans the references for the whole chunk IN THAT TRANSACTION (one scan
 *     per chunk, not per id), and only then calls media-service. EVERY WRITER that stores a
 *     client-named media id takes the same lock and un-queues the id first
 *     ({@link claimMediaReferences}), so the database serialises the two sides: a writer either
 *     commits before the re-scan (the scan sees the citation, the object is kept) or waits for the
 *     delete and then finds the object gone (its ownership check fails). Nothing is a clock.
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
 * Ids one delete transaction holds the locks of: a writer storing an id waits at most for one chunk
 * of HTTP calls, and the references are re-scanned once per chunk.
 */
export const OUTBOX_CHUNK = 10;

/** A public image younger than this is never reclaimed: the save that will cite it may be coming. */
export const RECLAIM_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const PAGE = 500;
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
      `INSERT INTO media_delete_outbox ("mediaId", reason, vault)
       SELECT id::uuid, $2, $3 FROM unnest($1::text[]) AS id
       ON CONFLICT ("mediaId") DO NOTHING`,
      [ids, reason, options.vault === true]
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

/** One queued row as the drain reads it. */
interface QueuedRow {
  mediaId: string;
  reason: string;
  vault: boolean;
  attempts: number;
}

/** The advisory-lock key of one media id: the SAME key the drain and every reference writer take. */
export const mediaRefLockKey = (mediaId: string): string => `media-ref:${mediaId.toLowerCase()}`;

/**
 * THE WRITER'S HALF OF THE LOCK PROTOCOL. A writer about to store a client-named media id in a row
 * calls this INSIDE its transaction, BEFORE it checks the object still exists and BEFORE it writes:
 * it takes the per-id advisory lock (waiting for a drain that is deleting that very id), then drops
 * the id's outbox row, because the id is being cited again. Locks are taken in sorted order so two
 * writers can never deadlock. The lock ends with the writer's transaction, i.e. after its row is
 * committed, which is what the drain's in-transaction re-scan reads. Throws on a database failure
 * (the caller's transaction then rolls back: a write is never stored on an unverified id).
 */
export async function claimMediaReferences(
  manager: Pick<EntityManager, 'query'>,
  logger: Pick<Logger, 'log' | 'debug'>,
  mediaIds: ReadonlyArray<string | null | undefined>
): Promise<string[]> {
  const ids = [
    ...new Set(
      mediaIds
        .filter((id): id is string => typeof id === 'string' && UUID_SHAPE.test(id))
        .map((id) => id.toLowerCase())
    ),
  ].sort();
  if (ids.length === 0) return ids;
  logger.debug(`[MEDIA_OUTBOX] claiming ${ids.length} id(s) before they are cited`);
  for (const id of ids) {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      mediaRefLockKey(id),
    ]);
  }
  const dropped = (await manager.query(
    `DELETE FROM media_delete_outbox WHERE "mediaId" = ANY($1::uuid[]) RETURNING "mediaId"`,
    [ids]
  )) as unknown[];
  if (Array.isArray(dropped) && dropped.length > 0) {
    logger.log(`[MEDIA_OUTBOX] ${dropped.length} queued id(s) are cited again - un-queued`);
  }
  return ids;
}

export interface DrainSummary {
  /** True when the switch is on: otherwise nothing was deleted or dropped, the counts are a forecast. */
  applied: boolean;
  queued: number;
  /** Rows no delete was tried for because a table could not be read: they wait. */
  undecided: number;
  /** With the switch off: the rows that WOULD be deleted. */
  wouldDelete: number;
  deleted: number;
  keptCited: number;
  refused: number;
  failed: number;
  /** The reference scan: how long each table took, and the ones it could not read. */
  scan: { tables: number; totalMs: number; slowest: string | null; failed: string[] };
}

/** `MEDIA_DELETE_OUTBOX_APPLY=1`: the drain deletes. Anything else: it only reports. */
export const outboxApplyOn = (): boolean => process.env.MEDIA_DELETE_OUTBOX_APPLY === '1';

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

export interface ReclaimSummary {
  applied: boolean;
  listed: number;
  cited: number;
  tooYoung: number;
  unreferenced: number;
  queued: number;
  scan?: DrainSummary['scan'];
}

@Injectable()
export class MediaDeleteOutbox {
  private readonly logger = new Logger(MediaDeleteOutbox.name);
  private draining = false;
  private reclaiming = false;
  /** Dry-run only: the last id of the previous page, so each dry run forecasts the next rows. */
  private dryRunAfter: string | null = null;

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly http: HttpService,
    private readonly references: UnclassifiedMediaPass
  ) {}

  /** Hourly, at :41 - off the minutes the other purges use. Single-flight, never throws. */
  @Cron('41 * * * *')
  async drainTick(): Promise<void> {
    if (this.draining) {
      this.logger.warn('[MEDIA_OUTBOX] drain still running - this tick is skipped');
      return;
    }
    this.draining = true;
    try {
      await this.drain();
    } catch (err) {
      this.logger.error(
        `[MEDIA_OUTBOX] drain failed, retried next hour: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      this.draining = false;
    }
  }

  /**
   * Handles up to {@link OUTBOX_BATCH} rows: asks the references, deletes what nothing cites, drops
   * what something still cites, and keeps a row (attempts + 1, error stored) whose delete failed.
   * `apply` defaults to the `MEDIA_DELETE_OUTBOX_APPLY` switch; off, it reads and reports only.
   */
  async drain(apply = outboxApplyOn()): Promise<DrainSummary> {
    const summary: DrainSummary = {
      applied: apply,
      queued: 0,
      undecided: 0,
      wouldDelete: 0,
      deleted: 0,
      keptCited: 0,
      refused: 0,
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
            `SELECT "mediaId", reason, vault, attempts FROM media_delete_outbox
              WHERE ${eligible}
              ORDER BY "lastAttemptAt" NULLS FIRST, "createdAt" LIMIT $1`,
            [OUTBOX_BATCH]
          )
        : await this.db.query(
            `SELECT "mediaId", reason, vault, attempts FROM media_delete_outbox
              WHERE ${eligible} AND ($2::uuid IS NULL OR "mediaId" > $2::uuid)
              ORDER BY "mediaId" LIMIT $1`,
            [OUTBOX_BATCH, this.dryRunAfter]
          )
    ) as QueuedRow[];
    if (!apply) {
      // Wraps to the start when the page is short: the next dry run begins again from the top.
      this.dryRunAfter =
        rows.length < OUTBOX_BATCH ? null : rows[rows.length - 1].mediaId.toLowerCase();
      this.logger.log(
        `[MEDIA_OUTBOX] dry-run page of ${rows.length} row(s), next starts ${this.dryRunAfter ?? 'at the top'}`
      );
    }
    summary.queued = rows.length;
    if (rows.length === 0) return summary;
    this.logger.log(`[MEDIA_OUTBOX] drain (${apply ? 'APPLY' : 'dry-run'}): ${rows.length} row(s)`);

    // A reference scan that cannot complete DECIDES NOTHING: "cited by nothing" is never a guess.
    const ids = rows.map((r) => r.mediaId.toLowerCase());
    const report: ScanReport = { tables: [] };
    const cited = await this.references.findReferences(ids, report);
    summary.scan = summariseScan(report);
    if (!scanComplete(report)) {
      summary.undecided = rows.length;
      this.logger.error(
        `[MEDIA_OUTBOX] the reference scan could not read ${summary.scan.failed.join(', ')}: ${rows.length} row(s) wait, nothing is deleted`
      );
      this.logger.log(`[MEDIA_OUTBOX] drain done: ${JSON.stringify(summary)}`);
      return summary;
    }
    await this.references.addAvatarReferences(ids, cited);

    const toDelete: QueuedRow[] = [];
    for (const row of rows) {
      const id = row.mediaId.toLowerCase();
      if ((cited.get(id)?.size ?? 0) > 0) {
        summary.keptCited += 1;
        this.logger.warn(
          `[MEDIA_OUTBOX] ${id} (${row.reason}) is cited again by ${[...(cited.get(id) ?? [])].join(', ')} - kept${apply ? ', row dropped' : ' (dry-run: row kept)'}`
        );
        if (apply) await this.dropRow(id);
        continue;
      }
      if (!apply) {
        summary.wouldDelete += 1;
        continue;
      }
      toDelete.push(row);
    }
    for (let i = 0; i < toDelete.length; i += OUTBOX_CHUNK) {
      await this.deleteChunk(toDelete.slice(i, i + OUTBOX_CHUNK), summary);
    }
    this.logger.log(`[MEDIA_OUTBOX] drain done: ${JSON.stringify(summary)}`);
    return summary;
  }

  /**
   * One chunk of deletes, in ONE transaction: take every id's advisory lock (sorted), keep only the
   * ids still queued (a writer may have un-queued one: it is being cited), re-scan the references
   * for the whole chunk INSIDE the transaction with one scan, then call media-service per id. The
   * locks are held through the calls, so a writer citing one of these ids waits and then finds the
   * object gone. A failure keeps the row (attempts + 1, stored error); it never rolls the
   * bookkeeping of the other ids back.
   */
  private async deleteChunk(chunk: QueuedRow[], summary: DrainSummary): Promise<void> {
    const sorted = [...chunk].sort((a, b) =>
      a.mediaId.toLowerCase() < b.mediaId.toLowerCase() ? -1 : 1
    );
    await this.db.transaction(async (tx) => {
      for (const row of sorted) {
        await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
          mediaRefLockKey(row.mediaId),
        ]);
      }
      const stillQueued = new Set(
        (
          (await tx.query(
            `SELECT "mediaId" FROM media_delete_outbox WHERE "mediaId" = ANY($1::uuid[])`,
            [sorted.map((r) => r.mediaId.toLowerCase())]
          )) as Array<{ mediaId: string }>
        ).map((r) => r.mediaId.toLowerCase())
      );
      const live = sorted.filter((r) => {
        const queued = stillQueued.has(r.mediaId.toLowerCase());
        if (!queued) {
          summary.keptCited += 1;
          this.logger.warn(
            `[MEDIA_OUTBOX] ${r.mediaId} (${r.reason}) was un-queued by a writer citing it before the delete - kept`
          );
        }
        return queued;
      });
      if (live.length === 0) return;
      const ids = live.map((r) => r.mediaId.toLowerCase());
      const report: ScanReport = { tables: [] };
      const cited = await this.references.findReferences(ids, report, tx);
      if (!scanComplete(report)) {
        summary.undecided += live.length;
        this.logger.error(
          `[MEDIA_OUTBOX] the last check of ${live.length} id(s) could not read ${report.tables
            .filter((t) => t.failed !== undefined)
            .map((t) => t.table)
            .join(', ')} - kept, the rows wait`
        );
        return;
      }
      await this.references.addAvatarReferences(ids, cited);
      for (const row of live) {
        await this.deleteLocked(tx, row, cited, summary);
      }
    });
  }

  /** One delete under the chunk's locks, once the in-transaction re-scan said whether it is cited. */
  private async deleteLocked(
    tx: Pick<EntityManager, 'query'>,
    row: QueuedRow,
    cited: Map<string, Set<string>>,
    summary: DrainSummary
  ): Promise<void> {
    const id = row.mediaId.toLowerCase();
    if ((cited.get(id)?.size ?? 0) > 0) {
      summary.keptCited += 1;
      this.logger.warn(
        `[MEDIA_OUTBOX] ${id} (${row.reason}) was cited between the scan and the delete by ${[...(cited.get(id) ?? [])].join(', ')} - kept, row dropped`
      );
      await tx.query(`DELETE FROM media_delete_outbox WHERE "mediaId" = $1`, [id]);
      return;
    }
    try {
      const { data } = await firstValueFrom(
        this.http.post<{ deleted?: string[]; refused?: string[] }>(
          mediaUrl('media/internal/public-asset-delete'),
          { mediaIds: [id], includeVault: row.vault },
          { headers: internalHeaders() }
        )
      );
      if (data?.deleted?.includes(id)) {
        summary.deleted += 1;
        this.logger.log(
          `[MEDIA_OUTBOX] ${id} deleted (${row.reason}, attempt ${row.attempts + 1})`
        );
      } else {
        // No entry or not on the allowlist: media-service answers that it is not ours to delete.
        summary.refused += 1;
        this.logger.warn(
          `[MEDIA_OUTBOX] ${id} (${row.reason}) refused by media-service (no entry, or not an image or vault document) - row dropped`
        );
      }
      await tx.query(`DELETE FROM media_delete_outbox WHERE "mediaId" = $1`, [id]);
    } catch (err) {
      summary.failed += 1;
      const message = describeHttpError(err);
      this.logger.warn(
        `[MEDIA_OUTBOX] ${id} (${row.reason}) delete failed, attempt ${row.attempts + 1}, retried later: ${message}`
      );
      await tx.query(
        `UPDATE media_delete_outbox SET attempts = attempts + 1, "lastError" = $2, "lastAttemptAt" = now()
          WHERE "mediaId" = $1`,
        [id, message.slice(0, 300)]
      );
    }
  }

  private async dropRow(mediaId: string): Promise<void> {
    await this.db.query(`DELETE FROM media_delete_outbox WHERE "mediaId" = $1`, [mediaId]);
  }

  /** Daily, at 03:27. Single-flight, never throws; dry-run unless `MEDIA_RECLAIM_APPLY=1`. */
  @Cron('27 3 * * *')
  async reclaimTick(): Promise<void> {
    if (this.reclaiming) {
      this.logger.warn('[MEDIA_RECLAIM] still running - this tick is skipped');
      return;
    }
    this.reclaiming = true;
    try {
      await this.reclaimPublicImages(process.env.MEDIA_RECLAIM_APPLY === '1');
    } catch (err) {
      this.logger.error(
        `[MEDIA_RECLAIM] failed, retried tomorrow: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      this.reclaiming = false;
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
        tooYoung: 0,
        unreferenced: 0,
        queued: 0,
        scan: summariseScan(report),
      };
    }
    await this.references.addAvatarReferences(ids, cited);
    const summary: ReclaimSummary = {
      applied: apply,
      listed: listed.length,
      cited: 0,
      tooYoung: 0,
      unreferenced: 0,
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
    if (apply && toQueue.length > 0) {
      summary.queued = await queueMediaDeletes(
        this.db,
        this.logger,
        toQueue,
        'reclaim: no row cites this public image'
      );
    }
    this.logger.log(`[MEDIA_RECLAIM] done: ${JSON.stringify(summary)}`);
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
