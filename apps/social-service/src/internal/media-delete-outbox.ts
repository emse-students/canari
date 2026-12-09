import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { firstValueFrom } from 'rxjs';
import { mediaUrl } from './service-urls';
import { describeHttpError } from '../common/http-error-log';
import { UnclassifiedMediaPass } from './unclassified-media-pass.service';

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
 *     and vault documents only when the row says `vault`).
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
  queued: number;
  deleted: number;
  keptCited: number;
  refused: number;
  failed: number;
}

export interface ReclaimSummary {
  applied: boolean;
  listed: number;
  cited: number;
  tooYoung: number;
  unreferenced: number;
  queued: number;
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
   */
  async drain(): Promise<DrainSummary> {
    const summary: DrainSummary = { queued: 0, deleted: 0, keptCited: 0, refused: 0, failed: 0 };
    const rows = (await this.db.query(
      `SELECT "mediaId", reason, vault, attempts FROM media_delete_outbox
        ORDER BY "createdAt" LIMIT $1`,
      [OUTBOX_BATCH]
    )) as Array<{ mediaId: string; reason: string; vault: boolean; attempts: number }>;
    summary.queued = rows.length;
    if (rows.length === 0) return summary;
    this.logger.log(`[MEDIA_OUTBOX] drain: ${rows.length} row(s)`);

    // A reference scan that cannot complete THROWS: "cited by nothing" must never be a guess.
    const ids = rows.map((r) => r.mediaId.toLowerCase());
    const cited = await this.references.findReferences(ids);
    await this.references.addAvatarReferences(ids, cited);

    for (const row of rows) {
      const id = row.mediaId.toLowerCase();
      if ((cited.get(id)?.size ?? 0) > 0) {
        summary.keptCited += 1;
        this.logger.warn(
          `[MEDIA_OUTBOX] ${id} (${row.reason}) is cited again by ${[...(cited.get(id) ?? [])].join(', ')} - kept, row dropped`
        );
        await this.dropRow(id);
        continue;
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
        await this.dropRow(id);
      } catch (err) {
        summary.failed += 1;
        const message = describeHttpError(err);
        this.logger.warn(
          `[MEDIA_OUTBOX] ${id} (${row.reason}) delete failed, attempt ${row.attempts + 1}, retried next hour: ${message}`
        );
        await this.db.query(
          `UPDATE media_delete_outbox SET attempts = attempts + 1, "lastError" = $2, "lastAttemptAt" = now()
            WHERE "mediaId" = $1`,
          [id, message.slice(0, 300)]
        );
      }
    }
    this.logger.log(`[MEDIA_OUTBOX] drain done: ${JSON.stringify(summary)}`);
    return summary;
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
    const cited = await this.references.findReferences(ids);
    await this.references.addAvatarReferences(ids, cited);
    const summary: ReclaimSummary = {
      applied: apply,
      listed: listed.length,
      cited: 0,
      tooYoung: 0,
      unreferenced: 0,
      queued: 0,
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
