# Form answers: erased one year after the form closes

**Decision (owner, 2026-12-27; GDPR register item h).** The answers to a form are kept for ONE YEAR
after the form closes, then erased; the payment amounts stay in the association's accounting without
the answers. Charter ([principes](../principes.md)): principle 1, your messages are yours (what a
person typed is not kept for ever), kept in balance with principle 2, the essential is never lost
(the money and the form itself stay).

## What "closed" means

The end of a form is the EARLIEST of `forms."closedAt"` (the scheduled close date, which "Clore le
formulaire" also writes) and `forms."deletedAt"` (an archived form takes no more answers); see
`FORM_CLOSED_AT_SQL`. A form with neither, or whose close date is still to come, is open and is
NEVER purged, however old. The window is 365 x 24 hours counted on the database's clock (never
calendar days, which a time zone with daylight saving bends).

## What goes, what stays (the allowlist)

`FormAnswerRetentionScheduler` (`apps/social-service/src/forms/form-answer-retention.scheduler.ts`,
daily 04:10) touches four things and nothing else:

| Table | Action |
| --- | --- |
| `submissions` of a form past the window | rows deleted (answers, guest identity, respondent snapshot, review note, seats, waiting-list data), in batches of 500, one transaction each |
| `purchase_records."submissionId"` | set to NULL for the deleted answers; the record (amount, date, method, status, association) is the accounting and is KEPT |
| `form_respondents` of the same forms | rows deleted (the "already answered" marker of an anonymous form) |
| `form_answers_held` of the same forms | rows deleted (an anonymous form's answers waiting for their batch: answers and respondent snapshot); counted from the form's LAST close |
| `form_files` | released by their own foreign key (`ON DELETE SET NULL`); `FormFileRetentionScheduler` then removes the blob and the row as an unsent upload within the day |

Kept untouched: `forms`, `lydia_refunds`, `purchase_records` (but for the one column). The one foreign
key onto `submissions` that exists (`form_files`, migration 085) is `SET NULL`, so nothing cascades
into accounting rows; no migration is needed. ## What is never purged while it is owed (`FORM_ANSWER_MONEY_OPEN_SQL`)

An answer is skipped, however old its form, while its status is `pending`, `payment_due`,
`pending_cash` or `paid_over_capacity`, while it is a `paid_deposit` with no `balancePaidAt` or has an
open balance request, while a PAID answer's accounting write never landed (`FORM_ANSWER_UNRECORDED_SQL`: an association's form, `totalPaid` > 0, a paid status, `purchaseRecordedAt` NULL - or `balanceRecordedAt` NULL once the balance is paid; migration 084 backfilled the flag, so a NULL is a failed `purchase_records` write and the answer is the only record of the amount; the run logs it at WARN per form for someone to replay), while a switch to cash holds it (`cashSwitchClaimId`), or while a refund of
one of its payments is pending. Candidates are locked `FOR UPDATE SKIP LOCKED`, so a refund or a
callback holding the row is never deleted under it. The flag that stops overlap is per process; with
replicas two runs divide the rows through the lock.

## What the purge changes elsewhere

- The accounting scope survives: `purchaseIdsTakenBy` (`payment-delegation.util.ts`) also matches the
  record's own `lydiaVendorToken` (migration 169), not only the answer's.
- A refund of such a payment is refused with `LYDIA_REFUND_NOT_REFUNDABLE`, reason `answer-erased`
  (the refund screen and the privacy page say so). `answer-erased` is an INFERENCE from the form's end being past the window, not a proof that this answer was purged (a record with no answer link on such a form reads the same).
- A tier tag whose `metadata.submissionId` names an erased answer reads "the form answer that
  granted its tag was erased" in the closing check, never "another form answer".
 Consequence: a payment older than a year past its form's close can no longer be
refunded from the answer (the refund's own `orderRef` is snapshotted on `lydia_refunds`).

Idempotent from the rows alone (a second run finds nothing). Every run logs under `[FORM_ANSWER_GC]`;
a failure is an error line and the rows wait for the next run. Test:
`form-answer-retention.integration.spec.ts` (366 days purged, 364 kept, open form kept, accounting
rows kept). Register: C8 in [associations and payments](compliance/register-canari-associations-payments.md); the
privacy policy says the same (section on associations, forms and payments).
