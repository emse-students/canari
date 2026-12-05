import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  claimUntoldDelegationRequest,
  tellDelegationRequest,
  untoldDelegationRequestIds,
} from '../associations/delegation-request-notice';
import { writeSystemBellRows } from '../posts/system-bell-rows';
import {
  CASH_PENDING_NOTICE_TIME_ZONE,
  claimCashPendingForm,
  dueCashPendingFormIds,
} from './cash-pending-notice';
import { Form } from './entities/form.entity';
import { formManagerRecipients } from './stale-open-forms';

/** The bell row's type of the cash queue notice (floor `1.8.5`, `notification-client-floor.ts`). */
export const FORM_CASH_PENDING_TYPE = 'form_cash_pending';

/** What one sweep did, returned for the specs and summarised in the log. */
export interface PaymentQueueSweepReport {
  /** Forms whose managers were told cash waits. */
  cashForms: number;
  /** Delegation requests made before their notice existed, told now (the backfill). */
  backfilledRequests: number;
  /** Notice rows written, over every recipient. */
  told: number;
  /** Items whose transaction failed: nothing was claimed or written, the next sweep finds them. */
  failed: number;
  /** Queues whose list of due items could not be read: none of them was looked at this sweep. */
  unread: number;
}

const TAG = '[PAYMENT-QUEUES]';

/**
 * THE DAILY SWEEP OF THE TWO PAYMENT QUEUES (owner decisions of 2026-12-01): the cash answers waiting
 * for a form's managers (`cash-pending-notice.ts`), and the payment delegation requests made before
 * their receiver was told of any (`delegation-request-notice.ts`). The app's own scheduled-job
 * mechanism - a `@Cron` of the service at the hour the question put to a form left open is asked
 * (`StaleOpenFormScheduler`) - so no workflow is added.
 *
 * CHARTER, PRINCIPLE 3 (your attention is not for sale): bell rows only, no push; at most one cash
 * row per form per day and none when nothing new arrived; one delegation row per request, ever.
 *
 * AT MOST ONCE comes from each claim (a conditional `UPDATE` on durable state), never from the clock
 * this fires on: a restart at 09:30, two replicas and a manual re-run all find nothing the second
 * time. AT LEAST ONCE comes from the transaction: a claim and its rows commit together, so a notice
 * that cannot be written leaves its item unclaimed for the next sweep.
 */
@Injectable()
export class PaymentQueueNoticeScheduler {
  private readonly logger = new Logger(PaymentQueueNoticeScheduler.name);
  private running = false;

  constructor(@InjectRepository(Form) private readonly formRepo: Repository<Form>) {}

  /** Daily at 09:30 Paris time - when managers open the app. */
  @Cron('30 9 * * *', { timeZone: CASH_PENDING_NOTICE_TIME_ZONE })
  async tellPaymentQueues(): Promise<void> {
    if (this.running) {
      this.logger.warn(`${TAG} the previous sweep is still going - this tick is skipped`);
      return;
    }
    this.running = true;
    try {
      await this.sweep();
    } catch (e) {
      // Only the database clock is read outside the two queues' own `try`: nothing was claimed.
      this.logger.error(`${TAG} sweep failed before either queue was read - nothing claimed`, e);
    } finally {
      this.running = false;
    }
  }

  /**
   * The whole sweep, separated so a spec can call it without a scheduler.
   *
   * @param at The instant to judge at; omitted, the database's `now()` (the clock the answers'
   *   `updatedAt` was written by).
   */
  async sweep(at?: Date): Promise<PaymentQueueSweepReport> {
    const now = at ?? (await this.databaseNow());
    const report: PaymentQueueSweepReport = {
      cashForms: 0,
      backfilledRequests: 0,
      told: 0,
      failed: 0,
      unread: 0,
    };
    // Each queue in its own `try`: one that cannot be read never costs the other its notices.
    const forms = await this.dueOrNone('cash', () =>
      dueCashPendingFormIds(this.formRepo.manager, now)
    );
    if (forms === null) report.unread += 1;
    for (const formId of forms ?? []) {
      // Its own `try`: one form's failure never costs another its notice.
      try {
        const told = await this.tellCash(formId, now);
        if (told === null) continue;
        report.cashForms += 1;
        report.told += told;
      } catch (e) {
        report.failed += 1;
        this.logger.error(
          `${TAG} form ${formId.slice(0, 8)} not told - its transaction rolled back, so its claim ` +
            `was not kept and the next sweep finds it again: ${String(e)}`
        );
      }
    }
    const requests = await this.dueOrNone('delegation', () =>
      untoldDelegationRequestIds(this.formRepo.manager)
    );
    if (requests === null) report.unread += 1;
    for (const childId of requests ?? []) {
      try {
        const told = await this.backfillRequest(childId);
        if (told === null) continue;
        report.backfilledRequests += 1;
        report.told += told;
      } catch (e) {
        report.failed += 1;
        this.logger.error(
          `${TAG} delegation request ${childId.slice(0, 8)} not told - its transaction rolled back, ` +
            `so its stamp was not kept and the next sweep finds it again: ${String(e)}`
        );
      }
    }
    if ((forms?.length ?? 0) > 0 || (requests?.length ?? 0) > 0 || report.unread > 0) {
      this.logger.log(
        `${TAG} cash forms due=${forms?.length ?? 'unread'} told=${report.cashForms}; ` +
          `untold requests=${requests?.length ?? 'unread'} told=${report.backfilledRequests}; ` +
          `notices=${report.told} failed=${report.failed}`
      );
    }
    return report;
  }

  /**
   * Reads one queue's due items, or answers `null` - said at ERROR - when the read fails: nothing of
   * that queue is claimed this sweep, and the next one reads it again.
   */
  private async dueOrNone(queue: string, read: () => Promise<string[]>): Promise<string[] | null> {
    try {
      return await read();
    } catch (e) {
      this.logger.error(
        `${TAG} the ${queue} queue could not be read - none of it claimed this sweep, the other ` +
          `queue still runs: ${String(e)}`
      );
      return null;
    }
  }

  /**
   * Claims one form and writes its managers' bell rows in ONE transaction. Answers how many rows were
   * written, or `null` when the form was no longer due or another replica held it. The rows carry
   * the claim's instant (`meta.toldAt`): the bell shows a row only while it names the form's CURRENT
   * `cashPendingToldAt`, so a form holds one row at a time.
   */
  private async tellCash(formId: string, at: Date): Promise<number | null> {
    return this.formRepo.manager.transaction(async (m) => {
      const form = await claimCashPendingForm(m, formId, at);
      if (!form) return null;
      const told = await writeSystemBellRows(m, {
        type: FORM_CASH_PENDING_TYPE,
        postId: form.id,
        text: form.title ?? '',
        // No count: one written here would be frozen while the queue moves (review of #4346).
        meta: { toldAt: at.toISOString() },
        recipients: await formManagerRecipients(m, form),
      });
      if (told === 0) {
        this.logger.warn(
          `${TAG} form ${form.id.slice(0, 8)}: ${form.waiting} cash answer(s) waiting, claimed but ` +
            'told 0 manager(s) (no MANAGE_FORMS holder left)'
        );
      } else {
        this.logger.log(
          `${TAG} form ${form.id.slice(0, 8)}: ${form.waiting} cash answer(s) waiting, told ${told} manager(s)`
        );
      }
      return told;
    });
  }

  /**
   * THE BACKFILL: claims one pending request made before its notice existed and tells its receiver,
   * in ONE transaction. A request made by this image is stamped and told when it is made
   * (`requestPaymentDelegation`), so what is found here is a request from before the deploy - or
   * from an older image still serving during the deploy's overlap.
   */
  private async backfillRequest(childId: string): Promise<number | null> {
    return this.formRepo.manager.transaction(async (m) => {
      const request = await claimUntoldDelegationRequest(m, childId);
      if (!request) return null;
      return tellDelegationRequest(m, request);
    });
  }

  /** PostgreSQL's clock, read once for the whole sweep. */
  private async databaseNow(): Promise<Date> {
    const [{ now }] = (await this.formRepo.query(`SELECT now() AS now`)) as Array<{
      now: Date | string;
    }>;
    return new Date(now);
  }
}
