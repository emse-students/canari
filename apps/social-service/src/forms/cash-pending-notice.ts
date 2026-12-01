import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { associationArchivedSql } from '../associations/association-archived';
import { rowsOf } from '../common/query-rows';

/**
 * A FORM'S MANAGERS ARE TOLD THAT CASH ANSWERS WAIT FOR THEIR VALIDATION (owner, 2026-12-01, "Oui,
 * sobrement"; docs/wiki/frontend/modules/forms.md, "The managers are told cash waits").
 *
 * Until then only the member was told (`cash-reminder.ts`), and nothing brought a manager to the
 * queue. Now a daily sweep writes ONE bell row per form - "des réponses en espèces attendent votre
 * validation", with no number: a count written in the row would be frozen while the queue moves
 * (review of #4346) - to its managers (`formManagerRecipients`). No push: the bell and its unread
 * count are the badge. A form of an ARCHIVED association is never told, and its row leaves.
 *
 * AT MOST ONCE PER FORM PER DAY, FROM DURABLE STATE: `forms."cashPendingToldAt"` (migration 191) is
 * the claim, written by ONE conditional statement ({@link CASH_PENDING_CLAIM_SQL}) in the transaction
 * of the form's rows. A form is due when cash waits AND it was never told, or it was told on an
 * EARLIER Paris day ({@link CASH_PENDING_NOTICE_TIME_ZONE}) and an answer waits that was not
 * waiting then (`cashPendingToldIds`, the set the claim recorded): a queue nothing ARRIVED in is not
 * re-announced every morning - its row is still in the bell. Never an answer's `updatedAt`: the
 * member's cash reminder and its release write the row without anything arriving. A restart, a
 * second replica or a re-run on the same day finds
 * nothing due.
 *
 * CLEARED WITH THE QUEUE: a row is shown while it names the form's CURRENT claim (`meta.toldAt`) AND
 * the form still has an answer waiting for cash ({@link cashWaitingSql}) - validated, cancelled or
 * expired, the last one takes the row out of every manager's bell, and the next day's row replaces
 * the previous one.
 */

/** The day "once per day" counts in: the managers' day, whatever the process's own clock reads. */
export const CASH_PENDING_NOTICE_TIME_ZONE = 'Europe/Paris';

const logger = new Logger('CashPendingNotice');

const short = (id: string) => id.slice(0, 8);

/** Form `f` (an alias) has an answer waiting for cash validation. */
export function cashWaitingSql(f: string): string {
  return `EXISTS (SELECT 1 FROM submissions cash_s
      WHERE cash_s."formId" = ${f}.id AND cash_s."paymentStatus" = 'pending_cash')`;
}

/**
 * Form `f` is one whose managers a cash notice may address: not deleted, and its association (if
 * any) not archived. The sweep's predicate and the bell gate both read it.
 */
export function cashNoticeFormLiveSql(f: string): string {
  return `${f}."deletedAt" IS NULL AND NOT ${associationArchivedSql(`${f}."associationId"`)}`;
}

/** The Paris day of instant `at` (a timestamptz expression). */
const parisDay = (at: string) => `((${at}) AT TIME ZONE '${CASH_PENDING_NOTICE_TIME_ZONE}')::date`;

/**
 * THE PREDICATE, over form alias `f`, with `$1` the instant to judge at: live
 * ({@link cashNoticeFormLiveSql}), cash waiting, and never told - or told on an earlier day with an
 * answer waiting that was not waiting then (not in `cashPendingToldIds`).
 */
const CASH_PENDING_DUE_WHERE = `${cashNoticeFormLiveSql('f')}
     AND ${cashWaitingSql('f')}
     AND (f."cashPendingToldAt" IS NULL
          OR (${parisDay('f."cashPendingToldAt"')} < ${parisDay('$1::timestamptz')}
              AND EXISTS (SELECT 1 FROM submissions cash_new
                WHERE cash_new."formId" = f.id AND cash_new."paymentStatus" = 'pending_cash'
                  AND NOT (cash_new.id = ANY (COALESCE(f."cashPendingToldIds", '{}'::uuid[]))))))`;

/** The forms due at `$1`, read only - what the sweep then claims one by one. */
export const CASH_PENDING_DUE_SQL = `SELECT f.id FROM forms f
  WHERE ${CASH_PENDING_DUE_WHERE}
  ORDER BY f.id`;

/**
 * Claims ONE due form (`$2`): stamps `cashPendingToldAt` with `$1` and records the answers waiting
 * now (`cashPendingToldIds`) on the row it locks (`SKIP LOCKED`: a form another replica holds is
 * theirs), and answers it with how many wait (for the log). Run INSIDE the transaction that writes
 * the form's rows.
 */
export const CASH_PENDING_CLAIM_SQL = `WITH due AS (
   SELECT f.id FROM forms f
    WHERE f.id = $2::uuid AND ${CASH_PENDING_DUE_WHERE}
    FOR UPDATE OF f SKIP LOCKED)
 UPDATE forms f SET "cashPendingToldAt" = $1::timestamptz,
   "cashPendingToldIds" = ARRAY(SELECT c.id FROM submissions c
     WHERE c."formId" = f.id AND c."paymentStatus" = 'pending_cash' ORDER BY c.id)
   FROM due
  WHERE f.id = due.id
 RETURNING f.id, f.title, f."ownerId", f."associationId",
   cardinality(f."cashPendingToldIds") AS waiting`;

/** One form claimed: whose managers to tell, and how many answers wait. */
export interface ClaimedCashPendingForm {
  id: string;
  title: string | null;
  ownerId: string;
  associationId: string | null;
  waiting: number;
}

/** The ids of the forms due at `at` - read only, nothing claimed. */
export async function dueCashPendingFormIds(
  db: Pick<EntityManager, 'query'>,
  at: Date
): Promise<string[]> {
  return rowsOf<{ id: string }>(await db.query(CASH_PENDING_DUE_SQL, [at])).map((r) => r.id);
}

/**
 * Claims one form at `at`, or answers `null` when it is no longer due (told today already, the
 * queue emptied, nothing new) or another replica holds it. Idempotent: a second call claims nothing.
 */
export async function claimCashPendingForm(
  db: Pick<EntityManager, 'query'>,
  formId: string,
  at: Date
): Promise<ClaimedCashPendingForm | null> {
  const [claimed] = rowsOf<ClaimedCashPendingForm>(
    await db.query(CASH_PENDING_CLAIM_SQL, [at, formId])
  );
  logger.log(
    `[CASH-PENDING] claim form=${short(formId)} at=${at.toISOString()} taken=${!!claimed}`
  );
  return claimed ?? null;
}
