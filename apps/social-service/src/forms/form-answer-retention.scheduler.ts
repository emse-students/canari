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

/** What one run did, returned for the specs and summarised in the log. */
export interface FormAnswerPurgeReport {
  /** Submissions deleted. */
  submissions: number;
  /** `purchase_records` whose `submissionId` was cleared (the accounting row itself is kept). */
  recordsUnlinked: number;
  /** `form_respondents` rows (the "already answered" markers of anonymous forms) deleted. */
  respondents: number;
}

/**
 * Erases the answers of forms closed more than a year ago.
 *
 * WHAT GOES: `submissions` rows of such forms (the answers, the guest identity, the respondent
 * snapshot, the review notes, the seat and waiting-list data) and the `form_respondents` markers of
 * the same forms. WHAT STAYS: the form itself, `purchase_records` (the association's accounting: amount,
 * date, method, association, status), and `lydia_refunds`; only `purchase_records."submissionId"` is
 * cleared, since the answer it named is gone. `form_files` rows are released by their own foreign key
 * (`ON DELETE SET NULL`), which makes them unsent uploads that `FormFileRetentionScheduler` removes,
 * blob included, within the day.
 *
 * THE ALLOWLIST is the four tables above and nothing else. A submission with a PENDING refund is
 * left until the refund is settled, so a refund in flight never loses the answer it traces to.
 *
 * Idempotent from the rows alone: the predicate is a fact of `forms` and a second run finds nothing.
 * One clock, the database's.
 */
@Injectable()
export class FormAnswerRetentionScheduler {
  private readonly logger = new Logger(FormAnswerRetentionScheduler.name);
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
    const report: FormAnswerPurgeReport = { submissions: 0, recordsUnlinked: 0, respondents: 0 };

    for (;;) {
      const batch = await this.formRepo.manager.transaction(async (tx) => {
        const rows = (await tx.query(
          // A CTE, so the driver answers with the rows (a bare DELETE answers `[rows, count]`).
          `WITH gone AS (
             DELETE FROM submissions
              WHERE id IN (
                SELECT s.id FROM submissions s JOIN forms f ON f.id = s."formId"
                 WHERE ${FORM_CLOSED_AT_SQL} <= $1::timestamptz - make_interval(hours => 24 * $2::int)
                   AND NOT EXISTS (
                     SELECT 1 FROM purchase_records pr JOIN lydia_refunds r ON r."purchaseRecordId" = pr.id
                      WHERE pr."submissionId" = s.id AND r.status = 'pending')
                 LIMIT $3)
              RETURNING id)
           SELECT id FROM gone`,
          [now.toISOString(), FORM_ANSWER_RETENTION_DAYS, BATCH]
        )) as Array<{ id: string }>;
        if (rows.length === 0) return { gone: 0, unlinked: 0 };
        const ids = rows.map((r) => r.id);
        const [, unlinked]: [unknown, number] = await tx.query(
          `UPDATE purchase_records SET "submissionId" = NULL WHERE "submissionId" = ANY($1::uuid[])`,
          [ids]
        );
        return { gone: rows.length, unlinked: unlinked ?? 0 };
      });
      if (batch.gone === 0) break;
      report.submissions += batch.gone;
      report.recordsUnlinked += batch.unlinked;
    }

    const [, respondents]: [unknown, number] = await this.formRepo.manager.query(
      `DELETE FROM form_respondents fr USING forms f
        WHERE f.id = fr."formId"
          AND ${FORM_CLOSED_AT_SQL} <= $1::timestamptz - make_interval(hours => 24 * $2::int)`,
      [now.toISOString(), FORM_ANSWER_RETENTION_DAYS]
    );
    report.respondents = respondents ?? 0;

    if (report.submissions + report.respondents > 0) {
      this.logger.log(
        `${TAG} submissions=${report.submissions} records-unlinked=${report.recordsUnlinked} ` +
          `respondents=${report.respondents} (forms closed over ${FORM_ANSWER_RETENTION_DAYS} days)`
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
