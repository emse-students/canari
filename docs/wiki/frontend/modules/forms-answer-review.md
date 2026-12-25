# Reviewing an answer (G-REVIEW, 2026-12-25)

A manager of a form can give each answer a **status** and a private **note**: the recruitment, selection
and trip-sign-up forms where an answer is an application. It is the audit's gap G-REVIEW
([forms capability audit](../../forms-capability-audit-2026-11-06.md#5-the-other-gaps-ranked), section 5, rank 13);
the rest of the forms module is in [forms](forms.md).

## What it is

- **Status**: none (not reviewed), `shortlisted`, `accepted` or `rejected`. Nothing else is sent anywhere: no
  notice, no e-mail, no change to payment or seat. It is a manager's own filing.
- **Note**: one memo of at most 1000 characters (`REVIEW_NOTE_MAX`, mirrored in `frontend/src/lib/forms/api.ts`),
  trimmed; an empty note clears it. One note per answer, no history, no tags (decision of this build: a notes
  table and tags can come if a form asks for several reviewers; reversible, the columns are on the row).
- **Who and when**: `reviewedBy` and `reviewedAt` are written with every change and cleared when both parts are
  emptied. `reviewedBy` is never sent to a client; the audit line is in the log (`[FORMS] submission ... reviewed
  by ...`).

## The rules, on the server (`answer-review.ts`, `FormsService.reviewSubmission`)

1. **Only the form's managers read or write it** - `assertFormAnswersReader`, the same gate as the answers
   (owner decision: form answers are read only by the form's managers; an administrator who is not seated in the
   organising association reads nothing here). The review is in `MANAGER_FIELDS` of `submission.projection.ts`
   (status, note, date) and in no submitter view: `submission.projection.review.spec.ts` fails otherwise.
2. **Never on an anonymous form** (`409 FORM_REVIEW_ANONYMOUS`): there is no person to judge, and a status would
   single one answer out for a later reader (charter principle 1). The table draws no review control there.
3. **Typed refusals**: `400 FORM_REVIEW_INVALID` (unknown status, note too long or not text, unknown field, empty
   body), `404 FORM_SUBMISSION_NOT_FOUND` for an answer that is not this form's.
4. **Erasure** (`account-erasure.ts`, register C8): the person who answered - the row stays as a seat, its
   `reviewStatus`, `reviewNote` and `reviewedAt` are NULLed; the manager who wrote it - `reviewedBy` becomes
   the deleted-account marker. The coverage spec classifies all four columns.

5. **One statement, only the keys sent** (review of #5384): the write is a single `UPDATE` that sets the keys of
   the request and pins the row to the account it read (`"userId" IS NOT DISTINCT FROM`), so two managers saving
   the status and the note never overwrite each other, and a review never lands on a seat the erasure anonymised
   in between (`409 FORM_REVIEW_ROW_CHANGED`). `answer-review.integration.spec.ts` proves it on PostgreSQL.

## The route and the screen

`PATCH /api/forms/:id/submissions/:submissionId/review` with `{ status?, note? }`: a key left out is kept, `null`
clears. The answer is `{ reviewStatus, reviewNote, reviewedAt }`.

In the responses table (`FormSubmissionsTable.svelte`, `AnswerReview.svelte`) a reviewed row carries a status pill
beside the name; the row's panel ends with the status picker (saves on pick) and the note field (its own save
button, so typing never writes). On a named form the panel always opens, even for an answer that adds nothing
else, otherwise a one-word answer could never be reviewed. Words: Paraglide `form_review_*`.

## Not done

The export does not carry the review (a sheet leaves the app; a note about a person should not), and a duplicated
form copies no answer so no review. **Not read on a phone or on dev.**

Data-subject requests: the note is excluded from the respondent's views, so an Art. 15 request for it is answered by hand
([data-subject-requests](../../compliance/data-subject-requests.md)).

Tests: `answer-review.integration.spec.ts` (database), `answer-review.spec.ts` (the body rules), `forms.service.review.spec.ts` (gate, anonymous, wrong form,
who and when, clear), `forms.controller.review.spec.ts`, `submission.projection.review.spec.ts`,
`account-erasure.integration.spec.ts` (needs the database), `FormSubmissionsTable.review.svelte.test.ts`,
`answerReview.test.ts`.
