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
| `form_files` | released by their own foreign key (`ON DELETE SET NULL`); `FormFileRetentionScheduler` then removes the blob and the row as an unsent upload within the day |

Kept untouched: `forms`, `lydia_refunds`, `purchase_records` (but for the one column). The one foreign
key onto `submissions` that exists (`form_files`, migration 085) is `SET NULL`, so nothing cascades
into accounting rows; no migration is needed. A submission with a PENDING refund is skipped until the
refund is settled. Consequence: a payment older than a year past its form's close can no longer be
refunded from the answer (the refund's own `orderRef` is snapshotted on `lydia_refunds`).

Idempotent from the rows alone (a second run finds nothing). Every run logs under `[FORM_ANSWER_GC]`;
a failure is an error line and the rows wait for the next run. Test:
`form-answer-retention.integration.spec.ts` (366 days purged, 364 kept, open form kept, accounting
rows kept). Register: C8 in [associations and payments](compliance/register-canari-associations-payments.md); the
privacy policy says the same (section on associations, forms and payments).
