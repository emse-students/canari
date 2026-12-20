import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { GALLERY_CATEGORY, recipientsOptedIn } from '../push/notification-category';
import { galleryNewPhotosContent } from '../push/push-content';
import { NOTIFICATIONS_TARGET } from '../push/push-target';
import { PushService, WAKE_ONLY_DATA_KEY } from '../push/push.service';
import { GALLERY_NOTICE_SOURCE, type GalleryNoticeBatch } from './gallery-notice-body';

/**
 * HOW LONG A RECEIPT IS KEPT: 90 days, three times MiGallery's retry horizon (it drops a parked batch
 * after 30 days). A receipt purged before its batch could still arrive would send the notice twice;
 * a retained one costs one 60-byte row. The purge is a retention, never the idempotence itself: the
 * receipt is what answers "already seen", and it is only removed long after MiGallery stopped asking.
 */
export const GALLERY_RECEIPT_RETENTION_DAYS = 90;

/** How many pushes leave at once: a batch is at most a few hundred people, chat-delivery is one hop. */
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
  /** People whose push was handed to chat-delivery in the background. */
  queued: number;
}

/**
 * MIGALLERY TELLS CANARI THAT SOMEONE HAS NEW PHOTOS OF THEM (N1, docs/wiki/migallery-notices.md).
 *
 * ONE DURABLE STEP DECIDES THE SEND: `INSERT ... ON CONFLICT DO NOTHING` into `external_notice_receipts`
 * answers, atomically, "is this the first time". A conflict is a duplicate (answered 200, nothing sent);
 * a row is the licence to send. The receipt is written BEFORE any push, so a crash after it loses at
 * most the pushes of that batch (MiGallery saw a transport failure, retries, and is told "seen"):
 * at-most-once, chosen over a notice sent twice. Idempotence comes from this row, never a clock.
 *
 * The answer returns before the pushes leave (MiGallery aborts after 4 s): they run in the
 * background, tracked so a SIGTERM waits for them ({@link settle}), each in its own try.
 *
 * What is kept of a person: nothing. An unknown sub is a count; a known one is only used to address
 * the push. The counts MiGallery sends are validated and logged as totals, never per person, and
 * never stored.
 */
@Injectable()
export class GalleryNoticesService {
  private readonly logger = new Logger(GalleryNoticesService.name);
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly db: DataSource,
    private readonly push: PushService
  ) {}

  /** Records the batch and queues its pushes; throws when the receipt cannot be written (answered 500, retried). */
  async accept(batch: GalleryNoticeBatch): Promise<GalleryNoticeOutcome> {
    const total = batch.recipients.length;
    this.logger.log(
      `[GALLERY_NOTICE] batch ${batch.idempotencyKey.slice(0, 8)} received: ${total} recipient(s)`
    );
    const inserted: unknown[] = await this.db.query(
      `INSERT INTO external_notice_receipts (source, "idempotencyKey", "recipientCount")
       VALUES ($1, $2, $3)
       ON CONFLICT (source, "idempotencyKey") DO NOTHING
       RETURNING 1`,
      [GALLERY_NOTICE_SOURCE, batch.idempotencyKey, total]
    );
    if (inserted.length === 0) {
      this.logger.log(
        `[GALLERY_NOTICE] batch ${batch.idempotencyKey.slice(0, 8)} already seen: answered 200, nothing sent`
      );
      return { status: 'duplicate', recipients: total, unknown: 0, optedOut: 0, queued: 0 };
    }

    const subs = batch.recipients.map((r) => r.sub);
    const known: { id: string }[] = await this.db.query(
      `SELECT id FROM users WHERE id = ANY($1::varchar[])`,
      [subs]
    );
    const knownIds = known.map((row) => row.id);
    const unknown = total - knownIds.length;
    if (unknown > 0) {
      this.logger.warn(
        `[GALLERY_NOTICE] batch ${batch.idempotencyKey.slice(0, 8)}: ${unknown} of ${total} sub(s) unknown to Canari, no notice`
      );
    }
    let optedIn: string[];
    try {
      optedIn = await recipientsOptedIn(this.db.manager, GALLERY_CATEGORY, knownIds);
    } catch (e) {
      // The receipt is written, so a retry would be told "seen": nobody is told rather than everybody.
      this.logger.error(
        `[GALLERY_NOTICE] batch ${batch.idempotencyKey.slice(0, 8)}: the opt-in read failed, nobody told: ${(e as Error).name}`
      );
      return { status: 'accepted', recipients: total, unknown, optedOut: 0, queued: 0 };
    }
    const optedOut = knownIds.length - optedIn.length;
    this.logger.log(
      `[GALLERY_NOTICE] batch ${batch.idempotencyKey.slice(0, 8)}: ${total} recipient(s), ${unknown} unknown, ${optedOut} opted out, ${optedIn.length} to notify`
    );
    if (optedIn.length > 0) this.track(this.fanOut(batch.idempotencyKey, optedIn));
    return { status: 'accepted', recipients: total, unknown, optedOut, queued: optedIn.length };
  }

  /** Resolves once every push started in this process has ended; the SIGTERM path awaits it. */
  async settle(): Promise<void> {
    while (this.inFlight.size > 0) {
      this.logger.log(`[GALLERY_NOTICE] waiting for ${this.inFlight.size} fan-out(s) before exit`);
      await Promise.allSettled(this.inFlight);
    }
  }

  /** Deletes the receipts older than {@link GALLERY_RECEIPT_RETENTION_DAYS}; daily, off the request path. */
  @Cron('17 4 * * *')
  async purgeReceipts(): Promise<number> {
    this.logger.log('[GALLERY_NOTICE] purging old receipts');
    try {
      const gone: unknown[] = await this.db.query(
        `DELETE FROM external_notice_receipts
          WHERE "createdAt" < now() - make_interval(days => $1) RETURNING 1`,
        [GALLERY_RECEIPT_RETENTION_DAYS]
      );
      this.logger.log(`[GALLERY_NOTICE] purged ${gone.length} receipt(s)`);
      return gone.length;
    } catch (e) {
      this.logger.error(`[GALLERY_NOTICE] receipt purge failed: ${(e as Error).name}`);
      return 0;
    }
  }

  private track(work: Promise<void>): void {
    const running = work.finally(() => this.inFlight.delete(running));
    this.inFlight.add(running);
  }

  /** One push per person, `PUSH_CONCURRENCY` at a time, each in its own try. Never throws. */
  private async fanOut(key: string, accounts: string[]): Promise<void> {
    let failed = 0;
    for (let i = 0; i < accounts.length; i += PUSH_CONCURRENCY) {
      const slice = accounts.slice(i, i + PUSH_CONCURRENCY);
      const results = await Promise.allSettled(
        slice.map((account) =>
          // Content-free only: chat-delivery skips a device it cannot wake without content.
          this.push.notifyContent(account, galleryNewPhotosContent(), {
            // Until the tap route `/ecosystem/migallery` exists (N1 follow-up) the tap opens the bell.
            target: NOTIFICATIONS_TARGET,
            [WAKE_ONLY_DATA_KEY]: 'true',
          })
        )
      );
      failed += results.filter((r) => r.status === 'rejected').length;
    }
    if (failed > 0) {
      this.logger.warn(
        `[GALLERY_NOTICE] batch ${key.slice(0, 8)}: ${failed} of ${accounts.length} push(es) failed`
      );
    } else {
      this.logger.log(
        `[GALLERY_NOTICE] batch ${key.slice(0, 8)}: ${accounts.length} push(es) handed over`
      );
    }
  }
}
