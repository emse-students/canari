import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Form } from './entities/form.entity';

/**
 * How long a form's answers are kept after the form closes (owner, 2026-12-27, GDPR register
 * item h). Charter principle 1 (your messages are yours: what people typed is not kept for ever) and
 * principle 2 (the essential is never lost: the money stays in the accounts, see below).
 */
export const FORM_ANSWER_RETENTION_DAYS = 365;

/** How many submissions one transaction removes. The run loops until none is due. */
const BATCH = 500;

const TAG = '[FORM_ANSWER_GC]';

/**
 * THE INSTANT A FORM IS CLOSED, as SQL over `forms` aliased `f`: the earliest of its close date
 * (`closedAt`, which "Clore le formulaire" also writes) and its retirement (`deletedAt`: an archived
 * form takes no more answers). A form with NEITHER is open and has a NULL end: it is never due.
 * PostgreSQL's LEAST ignores NULLs, so one bound alone is enough. A close date still in the future
 * is not past the window either, so no extra guard is needed.
 */
export const FORM_CLOSED_AT_SQL = `LEAST(f."closedAt", f."deletedAt")`;

/**
 * A PAID ANSWER WHOSE ACCOUNTING WRITE NEVER LANDED, as SQL over `submissions` `s` and `forms` `f`:
 * the form belongs to an association, money was taken (`totalPaid` > 0, a paid status) and the claim
 * flag of the `purchase_records` write is NULL (`purchaseRecordedAt`, or `balanceRecordedAt` once
 * the balance is paid). Migration 084 backfilled the flag on every paid row, so a NULL is a write
 * that failed and was released for the next replay: the answer is then the ONLY record of that
 * amount and is kept, and the run logs it at WARN for someone to replay.
 */
export const FORM_ANSWER_UNRECORDED_SQL = `(
  f."associationId" IS NOT NULL AND s."totalPaid" > 0
  AND s."paymentStatus" IN ('paid', 'paid_deposit', 'paid_over_capacity')
  AND (s."purchaseRecordedAt" IS NULL
       OR (s."balancePaidAt" IS NOT NULL AND s."balanceRecordedAt" IS NULL)))`;

/**
 * THE ANSWERS WHOSE MONEY IS STILL OWED OR MOVING, as SQL over `submissions` aliased `s`: never
 * purged, whatever the form's age, because the answer is what a payment, a refund or a callback
 * still reads. A row is KEPT while any of these holds:
 * - its status is `pending` (an online request in its hold), `payment_due` (a promoted waiting
 *   answer awaiting payment), `pending_cash` (cash to validate) or `paid_over_capacity` (money in,
 *   no seat: the organiser still owes the refund);
 * - it is a deposit whose balance is unpaid (`paid_deposit` with no `balancePaidAt`), or a balance
 *   request is open (`balanceRequestedAt` set, `balancePaidAt` not);
 * - a switch to cash holds it (`cashSwitchClaimId`).
 * Once the row settles (`paid`, `refunded`, `cancelled`, `expired`, `free`, `waiting`) it is judged by
 * the form's age alone. A row that stays owed for ever stays, and the log's kept count says so.
 */
export const FORM_ANSWER_MONEY_OPEN_SQL = `(
  s."paymentStatus" IN ('paid_over_capacity', 'pending', 'payment_due', 'pending_cash')
  OR (s."paymentStatus" = 'paid_deposit' AND s."balancePaidAt" IS NULL)
  OR (s."balanceRequestedAt" IS NOT NULL AND s."balancePaidAt" IS NULL)
  OR s."cashSwitchClaimId" IS NOT NULL
  OR ${FORM_ANSWER_UNRECORDED_SQL})`;

/** What one run did, returned for the specs and summarised in the log. */
export interface FormAnswerPurgeReport {
  /** Submissions deleted. */
  submissions: number;
  /** `purchase_records` whose `submissionId` was cleared (the accounting row itself is kept). */
  recordsUnlinked: number;
  /** `form_respondents` rows (the "already answered" markers of anonymous forms) deleted. */
  respondents: number;
  /** `form_answers_held` rows (an anonymous form's answers waiting for their batch) deleted. */
  heldAnswers: number;
  /** Submissions deleted, per form id (a form id names no person). */
  byForm: Record<string, number>;
  /** Answers kept because their accounting write never landed (`FORM_ANSWER_UNRECORDED_SQL`), per form. */
  stuck: Record<string, number>;
}

/**
 * Erases the answers of forms closed more than a year ago.
 *
 * WHAT GOES: `submissions` rows of such forms (the answers, the guest identity, the respondent
 * snapshot, the review notes, the seat and waiting-list data), the `form_answers_held` rows and the
 * `form_respondents` markers of the same forms. WHAT STAYS: the form itself, `purchase_records` (the association's accounting: amount,
 * date, method, association, status), and `lydia_refunds`; only `purchase_records."submissionId"` is
 * cleared, since the answer it named is gone. `form_files` rows are released by their own foreign key
 * (`ON DELETE SET NULL`), which makes them unsent uploads that `FormFileRetentionScheduler` removes,
 * blob included, within the day.
 *
 * THE ALLOWLIST is the tables above and nothing else. A submission whose money is still owed or
 * moving (`FORM_ANSWER_MONEY_OPEN_SQL`), or with a PENDING refund, is left until it settles; the
 * candidates are locked `FOR UPDATE SKIP LOCKED`, so a refund, a callback or a balance request that
 * holds the row is never deleted under it (the next run finds it again).
 *
 * Idempotent from the rows alone: the predicate is a fact of `forms` and a second run finds nothing.
 * One clock, the database's.
 */
@Injectable()
export class FormAnswerRetentionScheduler {
  private readonly logger = new Logger(FormAnswerRetentionScheduler.name);
  /**
   * PER PROCESS: with several replicas each has its own flag, and two runs may overlap. That is
   * safe, not merely tolerated: the candidates are locked `SKIP LOCKED`, so the runs divide the rows
   * between them, and every other statement is a predicate over durable rows.
   */
  private running = false;

  constructor(@InjectRepository(Form) private readonly formRepo: Repository<Form>) {}

  /** Daily at 04:10, after the other GC jobs. */
  @Cron('10 4 * * *')
  async purgeExpiredFormAnswers(): Promise<void> {
    this.logger.debug(`${TAG} tick`);
    if (this.running) {
      this.logger.warn(`${TAG} the previous run is still going - this tick is skipped`);
      return;
    }
    this.running = true;
    try {
      await this.purgeOnce();
    } catch (e) {
      this.logger.error(
        `${TAG} run failed - answers past the window are kept until the next run`,
        e
      );
    } finally {
      this.running = false;
    }
  }

  /**
   * The whole run, separated so a test can call it without a scheduler. The interval is counted in
   * hours (24 x days), never calendar days, which a session time zone with daylight saving bends.
   *
   * @param at The instant to judge at; omitted, the database's `NOW()`.
   */
  async purgeOnce(at?: Date): Promise<FormAnswerPurgeReport> {
    const now = at ?? (await this.databaseNow());
    this.logger.debug(`${TAG} judging at ${now.toISOString()}`);
    const report: FormAnswerPurgeReport = {
      submissions: 0,
      recordsUnlinked: 0,
      respondents: 0,
      heldAnswers: 0,
      byForm: {},
      stuck: {},
    };

    for (;;) {
      const batch = await this.formRepo.manager.transaction(async (tx) => {
        const rows = (await tx.query(
          // A CTE, so the driver answers with the rows (a bare DELETE answers `[rows, count]`).
          `WITH gone AS (
             DELETE FROM submissions
              WHERE id IN (
                -- The forms join is not locked: only the answers are, and a form's end moves one way.
                SELECT s.id FROM submissions s JOIN forms f ON f.id = s."formId"
                 WHERE ${FORM_CLOSED_AT_SQL} <= $1::timestamptz - make_interval(hours => 24 * $2::int)
                   AND NOT ${FORM_ANSWER_MONEY_OPEN_SQL}
                   -- A refund opened after this read but before the DELETE is not seen: its own lock
                   -- on the answer (refunds.service) is what orders it, and a pending one is re-read next run.
                   AND NOT EXISTS (
                     SELECT 1 FROM purchase_records pr JOIN lydia_refunds r ON r."purchaseRecordId" = pr.id
                      WHERE pr."submissionId" = s.id AND r.status = 'pending')
                 ORDER BY s.id
                 LIMIT $3
                 FOR UPDATE OF s SKIP LOCKED)
              RETURNING id, "formId")
           SELECT id, "formId" FROM gone`,
          [now.toISOString(), FORM_ANSWER_RETENTION_DAYS, BATCH]
        )) as Array<{ id: string; formId: string }>;
        if (rows.length === 0) return { gone: 0, unlinked: 0, forms: [] as string[] };
        const ids = rows.map((r) => r.id);
        const [, unlinked]: [unknown, number] = await tx.query(
          `UPDATE purchase_records SET "submissionId" = NULL WHERE "submissionId" = ANY($1::uuid[])`,
          [ids]
        );
        return { gone: rows.length, unlinked: unlinked ?? 0, forms: rows.map((r) => r.formId) };
      });
      if (batch.gone === 0) break;
      report.submissions += batch.gone;
      report.recordsUnlinked += batch.unlinked;
      for (const formId of batch.forms) report.byForm[formId] = (report.byForm[formId] ?? 0) + 1;
    }

    const [, respondents]: [unknown, number] = await this.formRepo.manager.query(
      `DELETE FROM form_respondents fr USING forms f
        WHERE f.id = fr."formId"
          AND ${FORM_CLOSED_AT_SQL} <= $1::timestamptz - make_interval(hours => 24 * $2::int)`,
      [now.toISOString(), FORM_ANSWER_RETENTION_DAYS]
    );
    report.respondents = respondents ?? 0;

    const stuck = (await this.formRepo.query(
      `SELECT s."formId", count(*)::int AS n FROM submissions s JOIN forms f ON f.id = s."formId"
        WHERE ${FORM_CLOSED_AT_SQL} <= $1::timestamptz - make_interval(hours => 24 * $2::int)
          AND ${FORM_ANSWER_UNRECORDED_SQL}
        GROUP BY s."formId"`,
      [now.toISOString(), FORM_ANSWER_RETENTION_DAYS]
    )) as Array<{ formId: string; n: number }>;
    for (const row of stuck) report.stuck[row.formId] = row.n;
    if (stuck.length > 0) {
      this.logger.warn(
        `${TAG} KEPT past the window: paid answers whose purchase record was never written ` +
          `(a stuck accounting write to replay), per form ${stuck.map((r) => `${r.formId}:${r.n}`).join(',')}`
      );
    }

    // An anonymous form's answers still waiting for their batch carry the same personal data (the
    // answers, the respondent snapshot) and the privacy page promises the same erasure.
    const [, held]: [unknown, number] = await this.formRepo.manager.query(
      `DELETE FROM form_answers_held h USING forms f
        WHERE f.id = h."formId"
          AND ${FORM_CLOSED_AT_SQL} <= $1::timestamptz - make_interval(hours => 24 * $2::int)`,
      [now.toISOString(), FORM_ANSWER_RETENTION_DAYS]
    );
    report.heldAnswers = held ?? 0;

    if (report.submissions + report.respondents + report.heldAnswers > 0) {
      const perForm = Object.entries(report.byForm)
        .map(([formId, n]) => `${formId}:${n}`)
        .join(',');
      this.logger.log(
        `${TAG} submissions=${report.submissions} records-unlinked=${report.recordsUnlinked} ` +
          `respondents=${report.respondents} held=${report.heldAnswers} ` +
          `(forms closed over ${FORM_ANSWER_RETENTION_DAYS} days; per form ${perForm || 'none'})`
      );
    } else {
      this.logger.debug(`${TAG} nothing past the window`);
    }
    return report;
  }

  /** PostgreSQL's clock - the one every predicate over `forms` is written against. */
  private async databaseNow(): Promise<Date> {
    const [{ now }] = (await this.formRepo.query(`SELECT NOW() AS now`)) as Array<{
      now: Date | string;
    }>;
    return new Date(now);
  }
}
