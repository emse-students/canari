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
 *  4. EACH DELETE is preceded by its own re-check, INSIDE a per-id advisory lock
 *     (`pg_advisory_xact_lock`, the repo's pattern): the batch scan may be seconds old, the check
 *     right before the call is not.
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
 */

/** Rows one drain handles; the rest waits for the next hour. */
export const OUTBOX_BATCH = 200;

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
    // Never-tried rows first, then the least recently tried; a failed row waits `attempts` x 30 min
    // since its stored last attempt (durable state only), so a refused head cannot starve the queue.
    const rows = (await this.db.query(
      `SELECT "mediaId", reason, vault, attempts FROM media_delete_outbox
        WHERE "lastAttemptAt" IS NULL
           OR "lastAttemptAt" < now() - make_interval(mins => LEAST(attempts, 48) * 30)
        ORDER BY "lastAttemptAt" NULLS FIRST, "createdAt" LIMIT $1`,
      [OUTBOX_BATCH]
    )) as Array<{ mediaId: string; reason: string; vault: boolean; attempts: number }>;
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
      await this.deleteOne(row, summary);
    }
    this.logger.log(`[MEDIA_OUTBOX] drain done: ${JSON.stringify(summary)}`);
    return summary;
  }

  /**
   * One delete, preceded by its own re-check INSIDE a per-id advisory lock: the batch scan may be
   * seconds old, this one is not. A failure keeps the row (attempts + 1, stored error); the HTTP call
   * runs inside the lock's transaction and its failure never rolls the bookkeeping back.
   */
  private async deleteOne(
    row: { mediaId: string; reason: string; vault: boolean; attempts: number },
    summary: DrainSummary
  ): Promise<void> {
    const id = row.mediaId.toLowerCase();
    await this.db.transaction(async (tx) => {
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`media-ref:${id}`]);
      const report: ScanReport = { tables: [] };
      const cited = await this.references.findReferences([id], report);
      if (!scanComplete(report)) {
        summary.undecided += 1;
        this.logger.error(
          `[MEDIA_OUTBOX] ${id} (${row.reason}) the last check could not read ${report.tables
            .filter((t) => t.failed !== undefined)
            .map((t) => t.table)
            .join(', ')} - kept, the row waits`
        );
        return;
      }
      await this.references.addAvatarReferences([id], cited);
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
    });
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
