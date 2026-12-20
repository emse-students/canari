import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron, Interval } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { GALLERY_CATEGORY, recipientsOptedIn } from '../push/notification-category';
import { galleryNewPhotosContent } from '../push/push-content';
import { NOTIFICATIONS_TARGET } from '../push/push-target';
import { PushService, WAKE_ONLY_DATA_KEY, type PushOutcome } from '../push/push.service';
import { GALLERY_NOTICE_SOURCE, type GalleryNoticeBatch } from './gallery-notice-body';

/**
 * HOW LONG A RECEIPT IS KEPT: 90 days, three times MiGallery's retry horizon (it drops a parked batch
 * after 30 days). A receipt purged before its batch could still arrive would send the notice twice;
 * a retained one costs one 60-byte row. The purge is a retention, never the idempotence itself: the
 * receipt is what answers "already seen", and it is only removed long after MiGallery stopped asking.
 * Outbox rows that exhausted their retries go with it.
 */
export const GALLERY_RECEIPT_RETENTION_DAYS = 90;

/**
 * THE RETRY BOUND of one owed push: 5 failed sends (chat-delivery unreachable, refused, or every
 * device it tried failed), one per {@link DRAIN_EVERY_MS}, so about five minutes. A longer outage
 * leaves the row `exhaustedAt`, accused at ERROR with its batch key; the notice is a courtesy, and a
 * push that arrives hours late says "new photos" about a moment long gone.
 */
export const GALLERY_PUSH_MAX_ATTEMPTS = 5;

/** The pace of the worker (a poll between retries, never a correctness clock). */
const DRAIN_EVERY_MS = 60_000;

/** Rows claimed by one drain pass. */
const DRAIN_PAGE = 50;

/** How many pushes leave at once inside a claimed page. */
const PUSH_CONCURRENCY = 10;

/** What the route answers, counts only. */
export interface GalleryNoticeOutcome {
  /** `duplicate`: the key was already seen, nothing was or will be sent. */
  status: 'accepted' | 'duplicate';
  recipients: number;
  /** Subs Canari does not know (counted, never named). */
  unknown: number;
  /** Known people who did not turn the `gallery` category on. */
  optedOut: number;
  /** People queued in the outbox, in the same transaction as the receipt. */
  queued: number;
}

/**
 * MIGALLERY TELLS CANARI THAT SOMEONE HAS NEW PHOTOS OF THEM (N1, docs/wiki/migallery-notices.md).
 *
 * THE 200 IS TRUTHFUL: ONE TRANSACTION writes the receipt, resolves who is known and opted in, and
 * inserts one `external_notice_outbox` row per person to notify. Any failure inside it (the users
 * read, the opt-in read, an insert) rolls the receipt back too and answers 5xx, so MiGallery retries
 * with a clean slate; a 200 means every push is DURABLY owed. A crash or a deploy after the commit
 * loses nothing: the outbox is drained at boot and every minute.
 *
 * The worker ({@link drain}) claims rows with `FOR UPDATE SKIP LOCKED` (two replicas never send the
 * same row twice), pushes each in its own try, deletes a row chat-delivery answered for and counts a
 * failure on the row; at {@link GALLERY_PUSH_MAX_ATTEMPTS} the row is marked exhausted and accused.
 * Delivery is at-least-once per row (a crash between the push and the delete repeats one push of a
 * courtesy notice); the push layer has no dedup key, and the chat-delivery collapse is by content.
 *
 * What is kept of a person: only the outbox row while the push is owed. An unknown sub is a count.
 * The counts MiGallery sends are validated and dropped, never stored.
 */
@Injectable()
export class GalleryNoticesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(GalleryNoticesService.name);
  private readonly inFlight = new Set<Promise<unknown>>();

  constructor(
    private readonly db: DataSource,
    private readonly push: PushService
  ) {}

  /** Drains what a previous process left owed (a crash or a deploy between commit and push). */
  onApplicationBootstrap(): void {
    this.logger.log('[GALLERY_NOTICE] boot: draining the outbox');
    this.track(this.drain());
  }

  /**
   * Records the batch durably and answers; throws (so 5xx) when ANY step fails, with nothing kept.
   * The pushes themselves leave from the worker, kicked here and then polled.
   */
  async accept(batch: GalleryNoticeBatch): Promise<GalleryNoticeOutcome> {
    const total = batch.recipients.length;
    const tag = batch.idempotencyKey.slice(0, 8);
    this.logger.log(`[GALLERY_NOTICE] batch ${tag} received: ${total} recipient(s)`);
    let outcome: GalleryNoticeOutcome;
    try {
      outcome = await this.db.transaction(async (em) => {
        const inserted: unknown[] = await em.query(
          `INSERT INTO external_notice_receipts (source, "idempotencyKey", "recipientCount")
           VALUES ($1, $2, $3)
           ON CONFLICT (source, "idempotencyKey") DO NOTHING
           RETURNING 1`,
          [GALLERY_NOTICE_SOURCE, batch.idempotencyKey, total]
        );
        if (inserted.length === 0) {
          this.logger.log(
            `[GALLERY_NOTICE] batch ${tag} already seen: answered 200, nothing queued`
          );
          return { status: 'duplicate', recipients: total, unknown: 0, optedOut: 0, queued: 0 };
        }
        const known: { id: string }[] = await em.query(
          `SELECT id FROM users WHERE id = ANY($1::varchar[])`,
          [batch.recipients.map((r) => r.sub)]
        );
        const knownIds = known.map((row) => row.id);
        const optedIn = await recipientsOptedIn(em, GALLERY_CATEGORY, knownIds);
        if (optedIn.length > 0) {
          await em.query(
            `INSERT INTO external_notice_outbox (source, "idempotencyKey", "userId")
             SELECT $1, $2, u FROM unnest($3::varchar[]) AS u
             ON CONFLICT DO NOTHING`,
            [GALLERY_NOTICE_SOURCE, batch.idempotencyKey, optedIn]
          );
        }
        return {
          status: 'accepted',
          recipients: total,
          unknown: total - knownIds.length,
          optedOut: knownIds.length - optedIn.length,
          queued: optedIn.length,
        };
      });
    } catch (e) {
      // Nothing was kept (the transaction rolled back, receipt included): answered 5xx, retried.
      this.logger.error(
        `[GALLERY_NOTICE] batch ${tag}: not recorded, answering 5xx so MiGallery retries: ${(e as Error).name}`
      );
      throw e;
    }
    if (outcome.status === 'accepted') {
      if (outcome.unknown > 0) {
        this.logger.warn(
          `[GALLERY_NOTICE] batch ${tag}: ${outcome.unknown} of ${total} sub(s) unknown to Canari, no notice`
        );
      }
      this.logger.log(
        `[GALLERY_NOTICE] batch ${tag}: ${total} recipient(s), ${outcome.unknown} unknown, ${outcome.optedOut} opted out, ${outcome.queued} queued`
      );
      if (outcome.queued > 0) this.track(this.drain());
    }
    return outcome;
  }

  /** Resolves once every drain started in this process has ended; the SIGTERM path awaits it. */
  async settle(): Promise<void> {
    while (this.inFlight.size > 0) {
      this.logger.log(`[GALLERY_NOTICE] waiting for ${this.inFlight.size} drain(s) before exit`);
      await Promise.allSettled(this.inFlight);
    }
  }

  /** The poll that retries failed rows (and picks up a replica's leftovers). */
  @Interval(DRAIN_EVERY_MS)
  pollOutbox(): void {
    this.track(this.drain());
  }

  /**
   * Sends the owed pushes, a page at a time, until none is left to claim. Never throws. Each page is
   * claimed in a transaction (`FOR UPDATE SKIP LOCKED`) and settled in it: a crash mid-page rolls
   * back its deletes and counts, so the page is claimed again.
   */
  async drain(): Promise<void> {
    // A row is tried ONCE per pass: a failed one waits for the next poll, never retried in a burst.
    const triedThisPass: string[] = [];
    try {
      for (;;) {
        const claimed = await this.db.transaction(async (em) => {
          const rows: { idempotencyKey: string; userId: string; attempts: number }[] =
            await em.query(
              `SELECT "idempotencyKey", "userId", attempts FROM external_notice_outbox
                WHERE source = $1 AND "exhaustedAt" IS NULL
                  AND ("idempotencyKey" || '|' || "userId") <> ALL($3::text[])
                ORDER BY "createdAt", "userId" LIMIT $2
                FOR UPDATE SKIP LOCKED`,
              [GALLERY_NOTICE_SOURCE, DRAIN_PAGE, triedThisPass]
            );
          if (rows.length === 0) return 0;
          for (const r of rows) triedThisPass.push(`${r.idempotencyKey}|${r.userId}`);
          const results = await this.pushAll(rows.map((r) => r.userId));
          let sent = 0;
          let noDevice = 0;
          for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const outcome = results[i];
            if (outcome.ok) {
              if (outcome.devices > 0) sent++;
              else noDevice++;
              await em.query(
                `DELETE FROM external_notice_outbox WHERE source = $1 AND "idempotencyKey" = $2 AND "userId" = $3`,
                [GALLERY_NOTICE_SOURCE, row.idempotencyKey, row.userId]
              );
              continue;
            }
            const attempts = row.attempts + 1;
            const exhausted = attempts >= GALLERY_PUSH_MAX_ATTEMPTS;
            await em.query(
              `UPDATE external_notice_outbox
                  SET attempts = $4, "exhaustedAt" = CASE WHEN $5 THEN now() ELSE NULL END
                WHERE source = $1 AND "idempotencyKey" = $2 AND "userId" = $3`,
              [GALLERY_NOTICE_SOURCE, row.idempotencyKey, row.userId, attempts, exhausted]
            );
            if (exhausted) {
              this.logger.error(
                `[GALLERY_NOTICE] batch ${row.idempotencyKey.slice(0, 8)}: a push failed ${attempts} times and is GIVEN UP (the person is not told)`
              );
            }
          }
          const failed = rows.length - sent - noDevice;
          this.logger.log(
            `[GALLERY_NOTICE] drained ${rows.length} row(s): ${sent} woken a device, ${noDevice} had no device to wake (wake-only skip or no token), ${failed} failed and kept for retry`
          );
          return rows.length;
        });
        if (claimed === 0) return;
      }
    } catch (e) {
      this.logger.error(`[GALLERY_NOTICE] drain failed, rows stay owed: ${(e as Error).name}`);
    }
  }

  /** One push per person, `PUSH_CONCURRENCY` at a time, each in its own try. Never throws. */
  private async pushAll(accounts: string[]): Promise<{ ok: boolean; devices: number }[]> {
    const results: { ok: boolean; devices: number }[] = [];
    for (let i = 0; i < accounts.length; i += PUSH_CONCURRENCY) {
      const slice = accounts.slice(i, i + PUSH_CONCURRENCY);
      const settled = await Promise.allSettled(
        slice.map((account) =>
          // Content-free only: chat-delivery skips a device it cannot wake without content.
          this.push.notifyContentOutcome(account, galleryNewPhotosContent(), {
            // Until the tap route `/ecosystem/migallery` exists (N1 follow-up) the tap opens the bell.
            target: NOTIFICATIONS_TARGET,
            [WAKE_ONLY_DATA_KEY]: 'true',
          })
        )
      );
      for (const r of settled) {
        results.push(r.status === 'fulfilled' ? judge(r.value) : { ok: false, devices: 0 });
      }
    }
    return results;
  }

  /** Deletes the receipts, and the outbox rows, older than the retention; daily, off the request path. */
  @Cron('17 4 * * *')
  async purgeReceipts(): Promise<number> {
    this.logger.log('[GALLERY_NOTICE] purging old receipts and exhausted outbox rows');
    try {
      const gone: unknown[] = await this.db.query(
        `DELETE FROM external_notice_receipts
          WHERE "createdAt" < now() - make_interval(days => $1) RETURNING 1`,
        [GALLERY_RECEIPT_RETENTION_DAYS]
      );
      await this.db.query(
        `DELETE FROM external_notice_outbox
          WHERE "createdAt" < now() - make_interval(days => $1)`,
        [GALLERY_RECEIPT_RETENTION_DAYS]
      );
      this.logger.log(`[GALLERY_NOTICE] purged ${gone.length} receipt(s)`);
      return gone.length;
    } catch (e) {
      this.logger.error(`[GALLERY_NOTICE] receipt purge failed: ${(e as Error).name}`);
      return 0;
    }
  }

  private track(work: Promise<unknown>): void {
    const running = work.finally(() => this.inFlight.delete(running));
    this.inFlight.add(running);
  }
}

/**
 * Whether chat-delivery ANSWERED for the account, and how many devices it woke. `null` (unreached,
 * refused, unreadable) and "every device it tried failed" are failures to retry; an answer with no
 * device at all (no token, or the wake-only skip) is final: retrying cannot create a device.
 */
function judge(outcome: PushOutcome): { ok: boolean; devices: number } {
  if (outcome === null) return { ok: false, devices: 0 };
  if (outcome.sent === 0 && outcome.failed > 0) return { ok: false, devices: 0 };
  return { ok: true, devices: outcome.sent };
}
