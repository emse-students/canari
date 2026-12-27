import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron, Interval } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { GALLERY_CATEGORY, recipientsOptedIn } from '../push/notification-category';
import { flagOptedOut } from './gallery-invitation.service';
import { galleryNewPhotosContent } from '../push/push-content';
import { GALLERY_TAP_TARGET } from '../push/push-target';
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
 * WHEN A PUSH IS GIVEN UP, STATED AS AGE, NOT AS A COUNT OF PASSES: a row is exhausted only when it is
 * older than {@link GALLERY_PUSH_GIVE_UP_AGE_HOURS} hour AND has been attempted at least
 * {@link GALLERY_PUSH_GIVE_UP_MIN_ATTEMPTS} times. Attempts are paced by a lease, one per
 * {@link GALLERY_PUSH_RETRY_SECONDS} at most, so a restart or an outage of chat-delivery of a few
 * minutes (a deploy, a crash loop) never kills a row; only an hour of failures does, and it is then
 * ACCUSED at error ("GIVEN UP"). A notice hours late says "new photos" about a moment long gone.
 */
export const GALLERY_PUSH_GIVE_UP_AGE_HOURS = 1;
/** See {@link GALLERY_PUSH_GIVE_UP_AGE_HOURS}. */
export const GALLERY_PUSH_GIVE_UP_MIN_ATTEMPTS = 3;
/** The pause before a failed row is eligible again; also the poll, so one retry per minute at most. */
export const GALLERY_PUSH_RETRY_SECONDS = 60;
/**
 * The lease a claim takes: a row claimed by a process that then dies is eligible again after it, and
 * its push repeated at most once (documented at-least-once). Longer than a page's worst case
 * (50 rows, ten at a time, a 5 s push timeout, about 25 s).
 */
export const GALLERY_PUSH_LEASE_SECONDS = 120;

/** The pace of the poll (a retry opportunity, never a correctness clock). */
const DRAIN_EVERY_MS = GALLERY_PUSH_RETRY_SECONDS * 1000;

/** Rows claimed by one claim. */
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
 * The worker is SINGLE-FLIGHT per process ({@link kick}: a kick while a drain runs only asks for one
 * more pass). It CLAIMS a page in one short statement (`FOR UPDATE SKIP LOCKED`, attempts + 1 and a
 * lease set up front), pushes OUTSIDE any transaction (no pooled connection or row lock is held
 * across the network), then SETTLES in a second short transaction: delete what chat-delivery
 * answered for, push a failed row's lease out by the retry delay, and give up by age
 * ({@link GALLERY_PUSH_GIVE_UP_AGE_HOURS}). A row is eligible only when its lease has expired, so
 * two replicas never send a row at once, and a crash mid-push repeats at most one courtesy push
 * after the lease (at-least-once; the push layer has no dedup key).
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
    this.kick();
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
        // The invitation flag: ONE row per known account named while opted out (and nothing about the
        // batch). Written in this transaction, so a rolled-back receipt leaves no flag either.
        const optedInSet = new Set(optedIn);
        const flagged = await flagOptedOut(
          em,
          knownIds.filter((id) => !optedInSet.has(id))
        );
        if (flagged > 0) {
          this.logger.log(
            `[GALLERY_NOTICE] batch ${tag}: ${flagged} account(s) newly flagged for the invitation`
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
      if (outcome.queued > 0) this.kick();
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
    this.kick();
  }

  private running: Promise<void> | null = null;
  private again = false;

  /**
   * ASKS FOR A DRAIN, SINGLE-FLIGHT: while one runs, a kick only marks "run once more after", it never
   * starts a second. So a burst of accepted batches (or of polls) costs one drain, one claim at a time,
   * and holds at most one pooled connection at a moment.
   */
  kick(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    const run = (async () => {
      try {
        do {
          this.again = false;
          await this.drain();
        } while (this.again);
      } finally {
        // SYNCHRONOUSLY after the last check of `again`: no kick can land between the loop's exit
        // and this line, so a kick either sets `again` before the check or finds no drain running.
        this.running = null;
      }
    })();
    this.running = run;
    this.track(run);
  }

  /**
   * ONE PASS over the owed rows, a page at a time, until none is claimable. Never throws. A row is
   * tried once per pass (`triedThisPass`) and, failed, waits for its lease: neither a second pass nor
   * a second replica burns an attempt before the retry delay.
   */
  async drain(): Promise<void> {
    const triedThisPass: string[] = [];
    try {
      for (;;) {
        const rows = await this.claimPage(DRAIN_PAGE, triedThisPass);
        if (rows.length === 0) return;
        for (const r of rows) triedThisPass.push(`${r.idempotencyKey}|${r.userId}`);
        // OUTSIDE any transaction: no connection or lock is held across the network.
        const results = await this.pushAll(rows.map((r) => r.userId));
        const done = rows.filter((_, i) => results[i].ok);
        const failed = rows.filter((_, i) => !results[i].ok);
        const woken = results.filter((r) => r.ok && r.devices > 0).length;
        await this.settleRows(done, failed);
        this.logger.log(
          `[GALLERY_NOTICE] drained ${rows.length} row(s): ${woken} woken a device, ${done.length - woken} had no device to wake (wake-only skip or no token), ${failed.length} failed and kept for retry`
        );
      }
    } catch (e) {
      // Rows claimed and not settled keep their lease and come back when it expires.
      this.logger.error(`[GALLERY_NOTICE] drain failed, rows stay owed: ${(e as Error).name}`);
    }
  }

  /**
   * CLAIMS up to `limit` eligible rows in ONE statement: attempts + 1 and the lease are written before
   * any push, `SKIP LOCKED` makes concurrent claims disjoint. Eligible: not exhausted, lease expired,
   * and not in `tried` (`key|user` strings, empty allowed).
   */
  async claimPage(
    limit: number,
    tried: string[]
  ): Promise<{ idempotencyKey: string; userId: string; attempts: number }[]> {
    const res: unknown = await this.db.query(
      `UPDATE external_notice_outbox o
          SET attempts = o.attempts + 1, "claimedUntil" = now() + make_interval(secs => $4)
         FROM (SELECT source, "idempotencyKey", "userId" FROM external_notice_outbox
                WHERE source = $1 AND "exhaustedAt" IS NULL
                  AND ("claimedUntil" IS NULL OR "claimedUntil" < now())
                  AND ("idempotencyKey" || '|' || "userId") <> ALL($3::text[])
                ORDER BY "createdAt", "userId" LIMIT $2
                FOR UPDATE SKIP LOCKED) c
        WHERE o.source = c.source AND o."idempotencyKey" = c."idempotencyKey" AND o."userId" = c."userId"
        RETURNING o."idempotencyKey", o."userId", o.attempts`,
      [GALLERY_NOTICE_SOURCE, limit, tried, GALLERY_PUSH_LEASE_SECONDS]
    );
    return rowsOf(res);
  }

  /** The second short transaction: delete what was answered, delay the failed, give up by age. */
  private async settleRows(
    done: { idempotencyKey: string; userId: string }[],
    failed: { idempotencyKey: string; userId: string }[]
  ): Promise<void> {
    await this.db.transaction(async (em) => {
      if (done.length > 0) {
        await em.query(
          `DELETE FROM external_notice_outbox o
            USING unnest($2::varchar[], $3::varchar[]) AS t(k, u)
            WHERE o.source = $1 AND o."idempotencyKey" = t.k AND o."userId" = t.u`,
          [GALLERY_NOTICE_SOURCE, done.map((r) => r.idempotencyKey), done.map((r) => r.userId)]
        );
      }
      if (failed.length > 0) {
        const updated: unknown = await em.query(
          `UPDATE external_notice_outbox o
              SET "claimedUntil" = now() + make_interval(secs => $4),
                  "exhaustedAt" = CASE WHEN o."createdAt" < now() - make_interval(hours => $5)
                                        AND o.attempts >= $6 THEN now() END
             FROM unnest($2::varchar[], $3::varchar[]) AS t(k, u)
            WHERE o.source = $1 AND o."idempotencyKey" = t.k AND o."userId" = t.u
            RETURNING o."idempotencyKey", o.attempts, o."exhaustedAt"`,
          [
            GALLERY_NOTICE_SOURCE,
            failed.map((r) => r.idempotencyKey),
            failed.map((r) => r.userId),
            GALLERY_PUSH_RETRY_SECONDS,
            GALLERY_PUSH_GIVE_UP_AGE_HOURS,
            GALLERY_PUSH_GIVE_UP_MIN_ATTEMPTS,
          ]
        );
        for (const row of rowsOf<{
          idempotencyKey: string;
          attempts: number;
          exhaustedAt: Date | null;
        }>(updated)) {
          if (row.exhaustedAt) {
            this.logger.error(
              `[GALLERY_NOTICE] batch ${String(row.idempotencyKey).slice(0, 8)}: a push failed ${row.attempts} times over more than ${GALLERY_PUSH_GIVE_UP_AGE_HOURS} h and is GIVEN UP (the person is not told)`
            );
          }
        }
      }
    });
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
            // The tap opens MiGallery signed in on /mes-photos (`/ecosystem/migallery`); a build
            // without the host lands on the notifications list.
            target: GALLERY_TAP_TARGET,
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
      const goneRaw: unknown = await this.db.query(
        `DELETE FROM external_notice_receipts
          WHERE "createdAt" < now() - make_interval(days => $1) RETURNING 1`,
        [GALLERY_RECEIPT_RETENTION_DAYS]
      );
      await this.db.query(
        `DELETE FROM external_notice_outbox
          WHERE "createdAt" < now() - make_interval(days => $1)`,
        [GALLERY_RECEIPT_RETENTION_DAYS]
      );
      const gone = rowsOf(goneRaw).length;
      this.logger.log(`[GALLERY_NOTICE] purged ${gone} receipt(s)`);
      return gone;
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

/** TypeORM answers an UPDATE or DELETE as `[rows, count]` and everything else as the rows. */
function rowsOf<T = unknown>(raw: unknown): T[] {
  return (Array.isArray(raw) && Array.isArray(raw[0]) ? raw[0] : raw) as T[];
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
