# Forms module

**Routes**: `src/routes/forms/[id]/` (fill), `src/routes/f/[id]/` (a public form, answered without an account), `src/routes/forms/create/` + `src/routes/forms/[id]/edit/` (admin)
**Components**: `src/lib/components/forms/` (the fill page: `FormQuestion`, `FormHeader`)
**Shared logic**: `src/lib/forms/` (`fillAnswers.ts`, `cotisationSettings.ts`, `itemsPayload.ts`, `questionTypes.ts`, `formBlocks.ts`)

**CanaQuiz reuses this module's authority rules** (personal, or an association whose member holds MANAGE_FORMS): [canaquiz](canaquiz.md).

**What forms cannot do yet, and the decided priced grid**: [forms capability audit, 2026-11-06](../../forms-capability-audit-2026-11-06.md).

## Responsibilities

- Render dynamic association forms for member submissions.
- Support optional online payments (Lydia) or cash payments.
- Display submission confirmation and payment status.
- Let a form manager build and configure a form, including its price grid and the cotisation a
  paid submission grants.

## Form submission flow

```
/forms/:id
  -> GET /api/forms/:id (form definition: fields, basePrice, allowCashPayment)
  -> GET /api/forms/:id/check           (returns `memberPricing`, computed SERVER-side)
  -> User fills form
  -> POST /api/forms/:id/submit { answers, paymentMethod }

If basePrice > 0 and online payment:
  -> social-service: POST /api/payments/create-checkout-session (core, internal)
  -> Redirect to Lydia's payer page
  -> Lydia's confirm callback, verified with the ASSOCIATION'S Business key, triggers a read of the
     row's own request at Lydia (core webhook -> social provider-confirm; payee checked first)
  -> On return (/forms/success?submission_id=...):
       POST /api/forms/submissions/:id/confirm-payment
       (reads the row's own request at Lydia; records it if paid and still pending)
  -> On leaving (/forms/cancel?submission_id=...):
       POST /api/forms/submissions/:id/cancel

If cash payment:
  -> Submit marked as "pending cash"
  -> Association admin validates/cancels via EditFormsTab
```

## The server validates the item model, not only the frontend

A form or booking space is written through `FormItemDto` (`apps/social-service/src/forms/dto/form.dto.ts`, reused by `space.dto.ts`). Two write-side bounds live there:

- **The question type must be one of `SUPPORTED_QUESTION_TYPES`** (`forms/dto/question-types.ts`) - the backend mirror of the canonical `QUESTION_TYPES` in `src/lib/forms/questionTypes.ts`. An unlisted type (the dev-only junk `text`/`select` a hand-posted call once sent) is now rejected with a 400. The `single` alias is read by `FormQuestion.svelte` for old rows but never written, so it is deliberately absent from the write allowlist. The two lists cannot share a module across the package boundary, so a drift test (`forms/dto/form.dto.spec.ts`) reads the frontend source and fails when they differ.
- **`basePrice` and an option's `priceModifier` are integer CENTS** (`@IsInt`), so a fractional cent is rejected; the client sends `Math.round(euros * 100)` and the service passes a `priceModifier` straight to Stripe as a `unit_amount`. **`priceModifier` is also `@Min(0)`**: `calculateModifiers` ignores a value <= 0, so a negative one would show the payer a discount the charge never applies - the builder number inputs now carry `min="0"` too.

## The fill page is three reusable pieces and its own payment logic (2026-09-30)

`routes/forms/[id]/+page.svelte` was ~1300 lines holding everything; what any page filling a form
needs is now outside it, so a second fill page (a form opened without an account) reuses rather
than copies it:

| Piece | What it owns |
|---|---|
| `forms/fillAnswers.ts` | The empty selection per type, "is this answered", the first required question left empty (and its sentence), which questions an answer reveals, the answers actually sent (the ANSWERED ones only), the amount formatter |
| `forms/answerBounds.ts` | The bounds of an answer (`libs/contracts/form-answers.json`), the sentence for each coded refusal of a submit or a save, and the editor's grid-label check - see [answers, grids and refusals](#answers-grids-and-the-codes-a-submit-is-refused-with-2026-11-06) |
| `forms/FormQuestion.svelte` | One question card: label, help, image, and the input its type calls for, bound to the answer. Pricing arrives as two callbacks (`optionModifier`, `optionClosed`), because only the page holds the grid slice |
| `forms/FormHeader.svelte` | Title, banner, the price badge (once, for both layouts), description, the anonymity notice |

What stays in the page is what only a signed-in submission has: the pricing slice, cash, the
reminder, and the sticky submit bar.

**One defect closed by the extraction**: validation said `!val` where the progress bar said
`val !== ''`, so a required linear scale starting at 0 counted as answered on the bar and was
refused by the button. `isItemAnswered` and `firstMissingAnswer` now share one predicate
(`fillAnswers.test.ts`). `FormQuestion.svelte.test.ts` mounts the card and asserts that each input
type hands its answer back to the PARENT - the one thing moving it behind a `$bindable` could break.

**A post's attached forms are read in batches, and an unknown state draws neutral (pinned 2026-11-22,
`1.7.3-alpha.6`).** A feed of twelve attached forms asked `GET /api/forms/summaries?ids=` seven times (one per render
flush) and no `/api/forms/:id` or `/check` (read on a phone). A stalled request cannot be made on a bench, so
`FormCard.svelte.test.ts` runs the card over the real batcher: a fetcher that rejects leaves the card drawn with
`submitted: null` - neither "Response sent" nor an error; one that resolves `[]` is an ANSWER (not readable by this
reader), so no card is drawn and nothing claims an answer.

## Payment methods

The form UI offers Lydia and cash since 2026-10-07; Stripe and saved cards are gone from it.

| Method | Flow |
|---|---|
| Free | Direct submit, no payment |
| Lydia (online) | The payer types the address Lydia sends the request to (never stored); redirect to Lydia's payer page, return to `/forms/success?submission_id=...` (see the flow above) |
| Cash | Submit marked `pending_cash`, association admin validates manually before its deadline; the member is told once before it expires ([cash notice](#a-cash-hold-is-announced-once-before-it-expires-owner-decision-of-2026-11-21)); a failed card payment can be moved here on the same answer ([cash switch](#a-failed-card-payment-is-settled-in-person-instead-owner-decision-of-2026-11-23)) |

Online is offered only while the editor accepts it AND the association can collect; a form that takes
cash is answered in cash meanwhile - [drafts and publication](#a-form-is-a-draft-until-it-is-published-owner-2026-11-08).

A paid answer can be refunded from Canari, in full or in part, by a payout manager of the association
(the Achats tab, [payments](payments.md#refunds-from-canari-enrolment-lot-4)); a TOTAL refund turns the
answer `refunded`, which frees its seat and its single-answer slot.

**A paid answer is never deleted** (owner, 2026-11-14): `deleteSubmission` refuses `paid` and
`paid_over_capacity` with the typed 409 `FORM_ANSWER_PAID`, and the manager is told to refund or
cancel it instead - the payment's record keeps its Lydia Business either way
([lydia-contract-flux](../../lydia-contract-flux.md#enrolled-or-historical-the-discriminator)). A
`pending` answer is cancelled first by `cancelSubmission`'s rules, its Lydia request settled, so a
request left payable never lands on a deleted answer; one that cannot be settled is a 409
`PREVIOUS_PAYMENT_OPEN`, worded for the manager.
**Until 2026-11-22 the refusal never reached the manager**: TypeORM's postgres driver answers a
`DELETE ... RETURNING` with `[rows, rowCount]`, the service read that pair as the rows, so its length
was always 2 and a delete the guard refused was answered as done while the answer stayed. It reads the
pair now; `anonymous-answer-batches.integration.spec.ts` deletes a paid answer against PostgreSQL and
expects the 409 and the row still there.

## Key component: forms/[id]/+page.svelte

The single form submission page handles the three payment flows. Key state:

- `form` - form definition loaded on mount
- `answers` - user-provided field values
- `paymentStep` - `'form' | 'payment' | 'confirmation'`
- `memberPricing` - a BOOLEAN returned by the API, never derived here. The fill page has no idea
  which tag or tier decides it, which is why swapping that rule server-side needed no change here.

### The submit response names no outcome, because a service with no locale cannot (2026-09-23)

`POST /api/forms/:id/submit` used to answer `{ message: 'Form submitted successfully', submissionId }`
and the page wrote `successMessage = res.message || m.form_view_submission_success()`. The server set
`message` on EVERY success, so the `||` never ran: `form_view_submission_success` - "Reponse envoyee !"
- was dead from the day it was written, and a French interface confirmed a submission in English. That
was not a fallback, it was an unreachable branch, which is why nothing ever reported it.

The response now only IDENTIFIES the submission (`{ submissionId }`) and the page says what happened.
The two other success shapes already worked this way and that is exactly why only one path showed
English: cash returns `{ submissionId, cashPayment: true }` and an online payment returns
`{ checkoutUrl, submissionId }`, neither carrying prose, so both fell through to Paraglide.

**A response field a client RENDERS cannot be written by a service that has no locale.** The server
may return a code or an id; the words are the client's.

The error half of the screen followed on 2026-11-06 (D6 of the forms audit): every refusal of the
submit path a person can meet now carries a typed `code`, and both fill pages word it through
`formSubmitRefusalMessage` - [answers, grids and refusals](#answers-grids-and-the-codes-a-submit-is-refused-with-2026-11-06).

## Answers, grids, and the codes a submit is refused with (2026-11-06)

From the forms capability audit of 2026-11-06 (`docs/wiki/forms-capability-audit-2026-11-06.md`, work package WP-G0).

**A form holding a visible grid could not be submitted from 2026-06-01 to this fix (D1).** A grid
(`matrix_single`, `matrix_multiple`) is answered `{ rowLabel: columnOptionId }` (a list of ids per row
for a multiple grid), and the fill page sent that map for every visible grid, answered or not. The DTO
validator `IsValidAnswers` (from `c586c84cb9`, 2026-06-01) accepted only a string, a string list or a
number per key, so the global `ValidationPipe` answered every such submit an English 400, member and
guest alike. Nothing caught it because every grid test called `FormsService.submit` directly, never
through the pipe. Now:

- **The shape** is accepted by `isAcceptedAnswerValue` (`apps/social-service/src/forms/answer-bounds.ts`):
  one level of object, at most `maxGridRows` keys, values a bounded string or string list.
- **The meaning** is judged in `submit` by `normaliseGridAnswer`: every key one of the question's
  rows, every value one of its column option ids (a list of distinct ids for a multiple grid), else
  400 `FORM_GRID_ANSWER_INVALID`. Empty rows are dropped, and a grid with no answered row is absent,
  so what is STORED holds only answered rows (the export's `answerText` already read a row map).
  A row map is a GRID's shape only: on a declared question that is not a grid it is the same 400
  (a page opened before the question changed type), on a key the form does not declare it is
  dropped (a stale page's `{ row: '' }` for a deleted grid must not fail the send). Rows are
  collected as entries, so a row labelled `__proto__` or `constructor` is an own key and never the
  prototype's. Booking spaces share the rule (`bookings.service.ts` `validAnswers`), and the
  space editor words a form's grid codes (`bookings/refusals.ts` falls back to `formCodeMessage`).
- **`forms.submit-grid.http.spec.ts`** boots the member and guest controllers behind the real
  `ValidationPipe`, configured as `main.ts` does, and submits grid answers over HTTP.

**A required grid wants ONE answered row (D5, decided 2026-11-06).** It demanded every row, so an
order ("which colours") could not be required. `requireEveryRow` (a per-question switch, "Exiger une
réponse dans chaque ligne", shown in the editor for a required grid) restores the old rule. One
predicate on each side: `isQuestionAnswered` (server) and `isItemAnswered` (client). The server's old
`!!val` also refused a required scale answered 0; the shared predicate counts a zero.

**Only answered questions are sent (D3).** `visibleAnswers` sent every visible question's EMPTY
selection too, so a form of more than 50 visible questions was refused whatever was filled. It now
sends answered questions only. The bounds live in ONE contract, `libs/contracts/form-answers.json`
(read by `answer-bounds.spec.ts` and `answerBounds.test.ts`): `maxQuestions` (100) bounds BOTH the
questions a form may hold at save (`FORM_TOO_MANY_QUESTIONS`) and the keys of an answer, so every
savable form is answerable in full; `maxGridRows` (50) bounds a grid's rows at save
(`FORM_GRID_TOO_MANY_ROWS`) and a grid answer's keys; `maxTextLength` (2000) and `maxSelections` (50)
are unchanged.

**A text answer shows its bound (D2).** The `long_text` textarea and the `short_text` input carry
`maxlength` = `maxTextLength`, and the textarea a "n / 2000 caractères" counter, so a cover letter is
stopped where it is typed instead of by an English 400.

**Two rows or two columns of one label are refused at save (D4).** The answer is keyed by the row
LABEL, so two rows "Vert" were one answer and one radio group. `assertFormItemsShape` refuses them
with 400 `FORM_GRID_DUPLICATE_LABEL` (forms and booking spaces); the editor marks the duplicate
inline ("En double") and the create and edit pages refuse the save first (`formItemsProblem`). The
fill page names a row's radio group by its index, not its label. Rows keyed by id are the
`product_grid` design (audit section 4), not this fix.

**Every refusal a person can meet on the submit path carries a code (D6).** `FORM_NOT_OPEN_YET`,
`FORM_CLOSED`, `FORM_FULL`, `FORM_ANSWER_MISSING` (with `itemId`), `FORM_ANSWER_TOO_LONG`,
`FORM_ANSWER_TOO_MANY_SELECTIONS`, `FORM_ANSWER_NOT_AN_OPTION` (a priced answer naming no option of
its question, `answer-options.ts`), `FORM_GRID_ANSWER_INVALID`, `FORM_COMBINATION_UNAVAILABLE` (403),
`FORM_SIGN_IN_REQUIRED`, `FORM_FILE_NEEDS_ACCOUNT`, beside the existing `ALREADY_ANSWERED` (the
anonymous path's second answer now answers it too, as a 409), `GUEST_PENDING_LIMIT` and the payment
codes. `formSubmitRefusalMessage` (both fill pages) maps a form code, then a payment code
(`providerRefusalMessage`), then the status (`describeApiRefusal`), then the page's generic line -
never `e.message`. The contract's `codes` list is asserted on both sides, and the client test fails
on a code with no sentence. What still carries no code: the `ValidationPipe`'s own 400 (a malformed
body the page cannot produce) and a file answer naming no uploaded file (`fileAnswersOf`), both
worded by the generic line. The create and edit pages map the save codes the same way, then the
status, then a generic sentence of their own - never `e.message` either.

**A question type this build does not know** (the coming `product_grid`) is drawn as "Mettez à jour
l'application pour répondre à cette question" (`FormQuestion.svelte`'s `{:else}`), and a required
one blocks the send with the same sentence (`firstMissingAnswer`, kind `update`), instead of an empty
card the server refuses.

## An optional single answer can be cleared, and a price by answer can be found (owner, 2026-12-06)

Two things an organiser of a paid Christmas form could not do. Charter: principle 6 (kindness) and 7 (simplicity) - no new mechanism, the existing ones made reachable.

- **Clearing an answer.** A ticked radio can only move to another answer. `FormQuestion.svelte` now draws a text button "Effacer ma réponse" under an OPTIONAL single-answer question (`single_choice`, `dropdown`/`single`, `linear_scale`, `matrix_single`) once it has an answer, never under a required one (a half-filled matrix counts: any row picked offers it). Its accessible name carries the question (`form_clear_answer_aria`). It sets the value the send reads (`''`, or `''` per row of a matrix), so `visibleAnswers` leaves the question out and prices and conditions recompute as for any unanswered question. It also empties the comment and the "Autre" text written beside the answer. In edit mode the edit simply omits the question: `editAnswer` stores what the payload carries (only the locked questions are carried from the stored row), so an omitted key is no answer - pinned by `answer-edit.integration.spec.ts`. A kept device draft restores the cleared question as unanswered. Checkboxes already untick by themselves.
- **Pricing by answer.** `ChoiceOptionsEditor` shows "Ajouter un prix à une option" while payment is off: it calls `onEnablePayment`, which `FormQuestionsSection` answers by setting the bound `requiresPayment = true` - the payment switch's own state, written once for both pages - only where the page's `canEnablePayment` (`paymentMayBeEnabled`: the shared rule's `paymentSwitchHint` is null AND the association kind sells, the two facts the switch itself reads) says that switch could be turned on. A grid-priced question keeps its one-line reason (`form_builder_priced_by_grid`), which now names the Payment section.
- **Live preview.** `PriceChoicePreview` (under the questions, a one-price paid form with at least one priced option) lets the organiser pick answers and reads "Prix pour ces choix : X €". It totals with `fillPriceState`, the function the respondent's page uses, fed `NO_PRICING_SLICE`, over the questions `visibleItems` (the fill page's own condition helper) says are shown, so a conditional question's supplement is not added while its condition is false; the only translation is euros to cents. It lists exactly the types `fillPriceState` adds a supplement for (`single_choice`, `dropdown`, `multiple_choice`): the legacy `single` is ignored by the charge, so it is by the preview. A grid-priced form gets no preview: its cells come from server slices a draft does not have.

## Product grids may share their columns (owner, 2026-11-21)

**Why.** A read-only survey of production found a shop form with 18 priced grids, one per product,
each with its own image and description, a price in `single` mode on 18 of 19 grids, and the same 6-7
size columns retyped on almost every grid: eighteen editor cards to keep, the sizes copied eighteen
times. The owner's answer of 2026-11-21 launched "shared size columns for product grids". Charter:
principle 7 (simple - the smallest change that removes the retyping) and principle 2 (the essential
is never lost - a past order keeps its label and price when a size changes).

**The choice: a named column set the grids reference, not one grid holding many products.** One grid
with a row per product would have moved the evidence the wrong way: what a shop sells per product
(image, description, ONE price, a cap per cell, closed cells, a category criterion) is grid-level in
every consumer, so a row would have to carry its own image, description and price, the colours of a
product would need a second level of rows, and `single` pricing (18 of 19 grids) would become
`per_row` with the price retyped on every colour row. Every consumer keying on rows (answer keys,
`lines`, "Articles", "Totaux", `answerText`) would have read a new shape. The set leaves the grid as
it is and shares only what the evidence says is retyped.

**The stored shape.** A grid carries an optional `productGrid.columnSet: { id, name }` NEXT TO its
own `columns`. `columns` stays the grid's full copy: **every reader keeps reading it unchanged** -
`parseProductGridAnswer`, `productGridLines`, the price keys of `per_column`, `closedCells`,
`productGridTotals`, `answerText`, the export and an older app. The set is only the statement
"these grids keep identical copies", judged at save:

- `productGridItemRefusal` refuses a malformed set (`PRODUCT_GRID_COLUMN_SET_INVALID`: an id of the
  axis pattern, a name of 1-100 characters);
- `productGridColumnSetRefusal` (both copies of the contract) refuses a form whose grids of one set
  differ in column ids, labels, order or set name (`PRODUCT_GRID_COLUMN_SET_DIVERGED`, naming the
  second grid, `itemId` in the 400 body so the editor draws it under that grid). It runs in
  `normaliseProductGridItems` after every grid is valid, and in the editor's own pre-save check, so
  the page refuses first and in the same words;
- a set has no row of its own: it exists as long as a grid names it. No form column, **no migration,
  no data rewrite** - a grid stored before this carries no `columnSet` and is stored byte for byte as
  it was (`columnSet` is spread only when present). A respondent's view (`productGridView`) never
  carries the set.

**What keys on what, and why nothing moved** (the consumers of `product_grid`):

| Consumer | Keys on | Effect of a shared set |
| --- | --- | --- |
| Answer (`{"rowId:colId": qty}`), `answer-bounds.ts`, `parseProductGridAnswer` | the grid's rows and columns, per question id | none: the same column id in two grids is two cells of two questions |
| Price (`viewerPricesFor`, `productGridLines`), the Stripe/Lydia amount | `item.id` then axis key (`*`, row id, column id) | none: each grid prices from its own `pricing`, so two grids of one set have different prices |
| `submissions.lines` snapshot, "Articles" and "Totaux" sheets (`productGridTotals`) | `itemId`, row/column ids and labels | none: filtered per grid, and past lines keep their labels |
| `answerText` (both copies), the responses panel, `submission.projection` | the labels of the grid's own columns | none |
| Required/ordered predicate (`productGridOrdered`), hidden-question rule | the answer only | none |
| Duplicate a question (`withFreshProductGridIds`) | row and column ids | a copy of a grid in a set keeps the set's column ids (fresh rows), so it stays in the set |
| Older app | `columns` | renders the grids and takes the order exactly as before; the unknown `columnSet` is ignored |

**Older clients (the floor passed `1.8.0` on 2026-11-29, so none is admitted any more).** The columns are
in every grid, so an app older than this change drew every grid and sent the same answer keys. An older
editor that edited one grid's column and kept the `columnSet` it round-tripped was refused with
`PRODUCT_GRID_COLUMN_SET_DIVERGED` (printed as the server's English sentence); one that dropped the
field left the set (`normaliseProductGridItems` stores what it is sent).

**The editor** (`ProductGridEditor.svelte`, model in `forms/productGridColumnSets.ts`; the section is
not drawn in the add wizard):

- *Partager ces colonnes*: name the columns of this grid (the sizes). The grids that already hold
  exactly the same labels in the same order, in no set and with no answer, are offered in the same
  click ("Tout partager"): the 17 other cards of the 18-grid form are one confirm, not seventeen
  gestures. `gridsWithSameColumns` never matches blank labels.
- *Utiliser des colonnes partagées*: a grid with its own columns picks a set a sibling made. Its
  columns become the set's; a column whose label already existed carries its closed cells and its
  per-column price over to the new id, a column the set lacks takes them with it, a new one is
  seeded like any added column.
- Every edit of a shared column (rename, add, paste, move, remove) is written to every grid of the
  set in the same gesture (`propagateColumnSet`), and so is the set's name. *Ne plus partager*
  keeps the grid's columns as its own.

**The rule for changing a shared column after answers exist is the one the editor already applies
to a published grid:** removing a row or column that an answer ordered asks first ("Des réponses
contiennent cet article..."), because past orders keep their label and price (`submissions.lines`)
but the article stops being offered; a rename is always safe because answers and prices are keyed by
id. For a shared column the question reads the orders of EVERY grid of the set
(`orderedCellsOfSet`), since the removal reaches all of them; putting a grid that has answers on a
set (its columns get the set's ids, so its past answer keys no longer match a cell) asks the same
way and says so. The server never refuses a removal, as before.

Tests: `product-grid-contract.spec.ts` (set shape, divergence, an old grid judged as before),
`forms.service.product-grid.spec.ts` (save, stored byte for byte without a set, the divergence 400
naming the grid, a two-grid order charged per grid, a row of another grid refused on a shared
column), `productGridColumnSets.test.ts` and `ProductGridSharedColumns.svelte.test.ts` (the model
and the editor as a manager drives it).

## A form is a draft until it is published (owner, 2026-11-08)

**Why.** A paid form could not be built for an association before its Lydia was ready: every save of a
priced form called `assertPaymentsReady`, so the grid, the prices and the questions had to wait for
the onboarding. And a new form was answerable the moment it was saved. Both are fixed by one state.

**The state.** `forms.status` (migration 145): `draft` or `published`, default `published`, so every
form written before it - and every form an older container or an older client writes - is published
as it always was. A new client creates with `draft: true` (`CreateFormDto.draft`, create only; an edit
sending it is refused `400 FORM_DRAFT_FLAG_ON_EDIT`) and publishes with `POST /forms/:id/draft/publish`
(manager only; the write is `UPDATE ... WHERE status = 'draft'`, in the transaction that applies the
form's revision - the earlier `POST /forms/:id/publish` was removed before it shipped, one publication
route). **A form never goes back to draft**: a link, an answer or a reminder
handed out cannot be taken back. A client that sends no `draft` gets a published form at once, logged
`create without draft` ([legacy-compatibility](../../legacy-compatibility.md)).

**A draft is invisible to every respondent read.** One `where`, `respondentFormWhere` (`form-status.ts`:
id, not archived, `status = 'published'`, its association not archived - [2026-11-14](#an-archived-associations-form-is-closed-by-its-link-2026-11-14)), answers each of them, and a draft answers exactly what an
absent form answers, so its id cannot be probed:

| Read path | What a draft answers |
|---|---|
| `GET /forms/:id` (the fill page) | 404, except to its managers (`managesForm`: owner, global admin, MANAGE_FORMS) |
| `GET /forms/:id/check` | the absent-form shape, `maySubmit: false` |
| `POST /forms/:id/submit`, `POST /public/forms/:id/submit` | 404 |
| `GET /public/forms/:id` (the guest link `/f/:id`) | 404 |
| `POST /forms/:id/files` (`assertMayUploadAnswerFile`, `FormFilesService.upload`) | 404 |
| `POST /forms/:id/remind` (the opening reminder) | 404, so no reminder row exists for a draft and the reminder cron has nothing to send |
| A post attaching it (`createPost`, `updatePost`) | `400 FORM_IS_DRAFT` (`assertFormNotDraft`); the composer's pickers never offer a draft (`publishedForms`) |
| An agenda event linking it (`assertFormBelongsToAssociation`) | `400 FORM_IS_DRAFT`; `link-candidates` lists published forms only |
| The manager list `GET /forms` | listed, with a "Brouillon" badge and no share link or QR |

The engagement chantier's "openings for followers" (WP-2..WP-10, designed, not built) must read
through the same `where`: an opening of a draft is not an opening.

**A paid form is always saved; its publication waits on a way to pay (amended by the owner the same
day).** `payment-offer.ts` is the ONE rule, and the editor mirrors it (`publishBlocker`,
`frontend/src/lib/forms/publish.ts`):

- A paid form takes **online** payment (Lydia, "Paiement Canari") and/or **cash**. Online is now the
  editor's choice too: `forms."allowOnlinePayment"` (migration 145, default true - online was the only
  way before, so every existing form keeps it). Off with cash on is a cash-only form.
- **Saving** a draft never asks about readiness or the association's kind.
- **Publishing** a paid form (and creating one published at once, an older client; and every edit of a
  published one) needs its respondents able to pay NOW: cash accepted, OR online accepted and the
  association able to collect (`canTakePaymentsNow`, read lazily - not asked at all when cash already
  answers). Neither: `409 FORM_PAYMENTS_NOT_READY` ("Activez le paiement en espèces ou attendez que
  l'encaissement en ligne soit configuré"), or `400 FORM_NO_PAYMENT_METHOD` when the editor turned both
  off. The association's kind (`assertKindMayPrice`: an institution never collects, a list only through
  an approved delegate) is judged at the same moment.
- **The editor**: "Publier" is shut with that sentence under it; the payment section's warning stays a
  warning only without cash. With cash on and online not ready it is a note ("L'encaissement en ligne
  n'est pas encore configuré : les réponses seront payées en espèces pour l'instant") and no "Créer un
  formulaire gratuit à la place".

**A personal paid form** (no association) collects through the platform's own account: it is held
to the same rule - `FORM_NO_PAYMENT_METHOD` when neither way is accepted, served `paymentsPaused` when
its editor took online off - with no association readiness to ask.

**Two readiness predicates, deliberately.** Publication asks `canTakePaymentsNow`
(`resolvePaymentTarget`: can money be taken now, the platform's provider switch included); every read
serves `collectsNow` (may this association collect - its kind - and are its accounts ready; the
platform switch is the client's own read of `payments/provider`, so a member read never waits on
core-service). They agree on the accounts; publication also checks the kind through
`assertKindMayPrice`. Merging them would make every form read call core-service.

**The builder always creates drafts** (the `formDrafts` capability branch was retired 2026-12-22; the server still publishes it, `true`, for older apps - [legacy-compatibility](../../legacy-compatibility.md)).

**A published paid form while online is not ready.** It stays published and readable (unchanged
behaviour, measured before this change): every read serves `paymentsPaused`, now
`charges && !(allowOnlinePayment && collectsNow)`. A respondent of a form that takes cash is offered
**cash only** - no online choice, never a dead Lydia button (`offersOnlyCash`, both fill pages) - and the
server refuses an online attempt: `FORM_ONLINE_PAYMENT_NOT_OFFERED` (409, before anything is written)
on a cash-only form, the existing readiness refusal (`PAYMENTS_NOT_ACTIVATED` / `PAYMENTS_BLOCKED`)
when online is accepted but not ready. A form without cash shows its online answer held, as before.
**Online comes back by itself**: `paymentsPaused` is derived on every read, so the first read after the
association becomes ready offers online again, if the editor kept it on. Guests keep the existing cash
rules (a public form's cash answer needs `cashPaymentExpiryDays`, and holds its seat until then).

**"Voir le formulaire"** (the forms list row, the editor's header) opens the respondent view in a new
tab (`target=_blank rel=noopener`, `formViewHref`): the live page for a published form, a PREVIEW
(`/forms/:id?preview=1`) for a draft or a published form holding unpublished edits - drawn from its
unpublished revision ([below](#edits-are-saved-as-they-are-typed-and-published-together-owner-2026-11-08)). The preview draws the questions, says it is one, shuts the send
button ("Envoi désactivé (aperçu)") and asks nothing of the reader's state (`isPreview`,
`routes/forms/[id]/+page.svelte`); the server would refuse a draft's submit anyway. Only what a
manager alone can read is a preview: the `preview` flag never shuts the send of a published form, so a
respondent handed such a link answers as usual.

Tests: `forms.service.draft.spec.ts` (create, edit, publish both ways, cash, idempotence, every read
path, the cash-only submit), `form-status.integration.spec.ts` (migration 145 on PostgreSQL, the
`where`, the conditional publish), `frontend/src/lib/forms/publish.test.ts`,
`FormSaveBar.svelte.test.ts`, `FormPaymentSection.svelte.test.ts`, `routes/forms/page.viewLink`,
`routes/forms/[id]/page.preview`, `routes/forms/[id]/edit/page.draft`.

## Edits are saved as they are typed, and published together (owner, 2026-11-08)

**Why.** An edit of a published form went live at "Enregistrer", and nothing was kept until then: a
closed tab, a dead battery or a lost connection lost the work, and a half-finished edit could not be
kept without showing it to respondents.

**Storage: one unpublished revision per form** (`form_drafts`, migration 146,
`form-draft-revision.ts`). `document` is the editor's whole payload - the body a `PATCH /forms/:id`
would carry - stored AS TYPED, a half-built form included; the form's own row keeps serving
respondents. `revision` is a compare-and-set counter that ONLY GROWS: a publication or a discard
empties `document` (NULL) and bumps it instead of deleting the row, so an editor still holding an old
number is refused rather than handed a fresh revision on top of a form it never saw. No author column:
nothing personal is stored beyond the form's own content (no register change). Two more columns:
`saveId`, the client's id for the save that wrote the revision, and `baseFingerprint`, the md5 of the
form's own content (`forms` minus its ids, the create key, dates, status and cover image) when the
revision STARTED - the first save after none, a publication or a discard. **A tier retag follows the
revisions** (`products.service.ts`, `followRetagInRevisions`): the retag that rewrites
`forms."cotisationVariantKey"` rewrites the same key, in the same transaction, in every open
revision of the association's forms that GRANTS the old key - the form granting it already, or the
revision turning the grant on (`grantsCotisation` in the document, else the form's own) - and
re-takes the base fingerprint of a retagged form's revision that was at its base: a retag is no
"change outside the revision", and no revision published later grants a key that no longer exists.
**The fingerprint check takes the form's row lock (`FOR UPDATE OF f`) on every publication,
`overwrite: true` included**, and a DRAFT with no revision is judged as its row stands under that
lock (`pessimistic_write`), never as the manager check read it before the transaction.
**Lock order: the `forms` row first, then `form_drafts`**, on every path that holds both - the
publication and the tier retag; a save or a discard locks `form_drafts` alone. The opposite order
was a deadlock (`40P01`) between a publication and a retag.
`recentSaveIds` keeps the last 32 save ids that wrote the revision, across a publication or a
discard: the ancestry a device copy is judged against (below).

| Route (managers only, `assertFormManager`) | What it does |
|---|---|
| `GET /forms/:id/draft` | `{ revision, document, savedAt, saveId, recentSaveIds }`; revision 0, no document when none was saved |
| `PUT /forms/:id/draft` `{ baseRevision, document, saveId }` | the autosave: ONE statement (base 0 inserts, later bases update only while the row holds them); a moved base is `409 FORM_DRAFT_CONFLICT` carrying the current `revision`, the `saveId` that wrote it and `recentSaveIds`; a non-object or a document over 1 MB is `400 FORM_DRAFT_MALFORMED`. The question images the document cites are claimed for the form in the same transaction, under the saver (an image uploaded before the form existed is the form's from then on, so a co-manager publishing later is not refused `QUESTION_IMAGE_NOT_YOURS`) |
| `POST /forms/:id/draft/publish` `{ revision, overwrite? }` | "Publier les modifications": in ONE transaction holding the revision's row, the document is validated as the edit route's body (`CreateFormDto`, `whitelist`), applied by `update` itself (every rule of an edit, payment readiness included), and emptied; a DRAFT form is published in the same transaction after its collection rules (`assertPublishable`). A refusal rolls everything back and the revision stays to be fixed. `409 FORM_DRAFT_CONFLICT` on a moved revision, `409 FORM_DRAFT_EMPTY` when a published form holds no change, `400 FORM_DRAFT_INVALID` with the validation messages, `409 FORM_CHANGED_SINCE_REVISION` when the form's fingerprint no longer matches the revision's base (something wrote the form outside the revision - an older build) unless `overwrite: true` confirms it |
| `POST /forms/:id/draft/discard` `{ revision }` | "Abandonner les modifications": empties it; a moved revision is refused, so another tab's edits are never thrown away unseen |

A concurrent autosave waits on the publication's row lock, then finds its base moved
(`form-draft-revision.integration.spec.ts` proves it on PostgreSQL). `GET /forms` marks each row
`hasUnpublishedChanges`; the list badges it ("Modifications non publiées") and its "Voir le
formulaire" opens the preview of those edits. A draft form may still change its anonymity at its
publication (no answer exists yet); a published one may not, as before. So may its association
([below](#a-drafts-association-may-change-a-published-forms-may-not-owner-2026-11-09)): the picker
stays open after the first autosave. What the FIRST create sent named is still remembered while that
create may have landed (no answer, a 5xx, or `FORM_CREATE_KEY_REUSED`) - its replay must name the
same association - but it no longer shuts the picker: a later choice rides in the revision. Any
other 4xx stored nothing, and the next create names the choice of that moment. The association's
"Formulaires" tab marks a draft too (`listFormsByAssociation` serves `status`), and its form card
stacks the actions under the title on a narrow card (`@container`, `@md:flex-row`): side by side,
they crushed the title to single letters on a phone (2026-11-08).

**An edit never writes the status.** `update` saves the form WITHOUT its `status` column: the row was
read before the edit's checks, and a publication landing meanwhile would otherwise be written back as
`draft`. **A create may carry an idempotency key, never an id** (`CreateFormDto.clientCreateId`, a
UUID v4 minted by the client; `forms."clientCreateId"`, unique per owner, migration 146): a second
create with that key by the same account answers the stored form (the insert race included - the
loser reads the winner's row); the SERVER mints every form id. A client choosing the id was refused
in review (2026-11-08): `posts."attachedFormId"`, `/f/:id` links, QR codes and posters may still
name a HARD-deleted form, and a create under that id would have put another account's form behind
them - and the "id taken" answer was an existence oracle. A key is looked up only among the
caller's own forms, so it answers nothing about anyone else's. An edit sending a key is
`400 FORM_CREATE_KEY_ON_EDIT`. A replay must be the SAME create: one naming another association is
`409 FORM_CREATE_KEY_REUSED`, one whose form was archived since `410 FORM_CREATE_KEY_GONE`. The
racing loser meets the winner at the key's unique index (`violatesUniqueIndex(err,
'forms_owner_client_create_id')`), or earlier at the claim of a question image the winner already
bound (`QUESTION_IMAGE_NOT_YOURS`): both answer the stored form. **A draft deleted for good is not
remembered**, decided 2026-11-08: a draft has no answer, so its deletion is a hard delete and frees
its key. A device copy that names the form (`formId`) meets the 404 and is dropped, told; one still
keyed by the create key alone - its create's answer never reached the device - would create the
draft again. That window needs a lost answer, the page closed, and the draft deleted from another
device before the next resend; what comes back is a DRAFT (no respondent sees it, no post or event
may name it) holding the manager's own latest typing, under a new id no link names. A tombstone
table to refuse it was judged more machinery than that case is worth.

**Question images cited only by a revision are cited.** `isCited` and the hourly reconciliation read
`form_drafts.document -> 'items'` as well as `forms.items`, so an image added in the editor outlives
the hour; a discard releases what only the discarded document cited, a publication what the published
revision dropped.

**The client** (`frontend/src/lib/forms/autosave.svelte.ts`, `FormAutosave`):

- every edit is saved after 1.5 s without another (`AUTOSAVE_DELAY_MS`), and AT ONCE when the page is
  hidden (`visibilitychange`) or left (`pagehide`) - those two ask the request to outlive the page
  (`keepalive`) when its body fits the engines' 64 KiB budget (`KEEPALIVE_BODY_MAX`); a larger one is
  held by the device copy below - and when the editor is torn down by an in-app navigation ("Retour",
  a link, the back gesture fire no `pagehide`: the `attach` cleanup and `beforeNavigate` save);
- **a save is named by its client** (`saveId`): a save whose answer was lost is recognised in the next
  save's 409, which names it, and ADOPTED - it landed - never reported as another tab's conflict;
- one save in flight, always the latest document: an edit typed meanwhile is sent on the revision that
  save produced, so one page never races its own compare-and-set;
- the status line under the summary: "Enregistrement...", "Enregistré", "Non enregistré - hors ligne"
  (no server answered), "Non enregistré - nouvel essai à la prochaine modification" (a refusal),
  "Modifié ailleurs entre-temps - rechargez la page pour reprendre" (a conflict: the page stops saving
  rather than overwrite the other tab);
- **offline edits are kept ON THE DEVICE (owner, 2026-11-08, replacing the page-only decision of the
  same day)**: every document is written to `CanariDBFormDrafts_<userId>` (`draftCopies.ts`, one
  record per form, keyed by the form's id, or by the create key until a create of it is answered:
  the base revision, the save id, the document, and `after`, the saves sent before it whose answer
  has not arrived - the one still ON ITS WAY included, from the moment it is sent) before it is sent, and deleted once its save landed (`deleteIfSent`: an answer to an
  older save never deletes a newer edit). The database is the account's: in `accountIndexedDbNames`
  (the account wipe) and erased at every sign-out (`clearAuthUnderway`) - **an INVOLUNTARY sign-out
  (an expired session, a revoked device) erases the unsent edits as well**: the next account on the
  device must neither see nor send them, and the session that typed them is gone. The store REFUSES
  every operation once its account is not the one signed in (`FormDraftCopyAccountGoneError`): a
  store captured earlier - an editor's teardown save on its way to `/login`, a resend pass in flight -
  can neither recreate the erased database nor read it into the next session. **A lost answer
  survives the page**: a save sent and never answered - or still in flight when the tab closed, its
  `pagehide` flush waiting on it - more typing, the app closed: the copy of the typing records that
  save in `after`, and whoever sends it next re-bases it on the revision
  that save wrote (`copyAgainst` on reopen, the resend on the 409 naming it) instead of dropping it.
  An editor reopened on the form opens on the copy when it is built on the revision the server holds
  (directly or through `after`) and sends it as the SAME save; one whose own save is in the
  revision's ANCESTRY (`saveId`, or `recentSaveIds`: it landed, and maybe another writer built on it
  since) is cleared with a debug line and no word to the member - nothing of it is lost; one built on
  a revision another writer moved past is dropped, logged at WARN,
  **and the member TOLD by a toast naming the form** ("Les modifications de « ... » gardées sur cet
  appareil n'ont pas pu être enregistrées ..."). **The background resend** (`draftResend.ts`, started
  by the layout once the session is up, again at each `online`)
  sends the copies no editor holds open - a shared Web Lock per form (`holdFormEditor`) tells it, in
  every tab - creating the form first under its create key when no create of it was answered, then
  re-keying the copy to the form's id. It reads `currentUserId()` before every request and every
  write, and ends the pass at the first change: a copy is never sent under another account's token.
  A copy that reached no server, or met a 5xx, stays; a 4xx (another writer's revision, a form gone
  or no longer the account's) drops it, logged at WARN, with the same toast. A conflict in a live
  editor KEEPS the copy while its edits are on screen: the page says "rechargez", nothing more is
  sent, and the reopened editor or the resend tells the member when it finds the copy unsendable;
- "Publier" / "Publier les modifications" first saves what is pending, and is shut while an edit has
  not reached the server ("Les modifications ne sont pas encore enregistrées sur le serveur"). **An
  edit typed WHILE the publication runs is kept** (`closed(revision, 'published')`): it becomes the
  first save of the next revision, rather than vanish - blocking the inputs would freeze the manager
  for a request's length. That includes an edit whose save LEFT during the publication: sent on the
  old base, its 409 is read by nobody (`#era`), and its document is re-sent on the new revision, its
  device copy kept until it lands. A discard drops it (`'discarded'`): the manager asked for the edits to go;
- **"Publier" is shut by the server's own rule, mirrored**: `formChargesMoney` and
  `publishPaymentRefusal` (`publish.ts`) mirror `chargesMoney` and `publishPaymentRefusal` on the
  server (every way to charge, a personal form included), and both sides assert
  `libs/contracts/form-publish-payment.cases.json`;
- the editor opens on the revision when there is one, and takes its "nothing changed" baseline once
  the question cards have mounted (a card completes its question's defaults when drawn), so opening a
  form saves nothing;
- the create page mints the create's key (`crypto.randomUUID()`, the client post id pattern) and
  creates the draft at the first pause after a title (a shell: the title and the association) under
  it, then saves the rest as its revision: a create whose answer was lost is sent again as the same
  create, and the server answers the form it minted.
  Question images uploaded once the draft exists name it; one uploaded before is bound by the save. A
  reload of the create page starts a new form; the draft already saved is in "Mes formulaires" with its
  badge, and edits a closed create page left unsent reach it through the background resend;
- **"Voir le formulaire" in the editor saves the pending edit first**: the tab is opened at the press
  (a popup opened after an await is blocked) and pointed at the preview once the save returned;
- **a revision refused `FORM_CHANGED_SINCE_REVISION`** says so ("Ce formulaire a ete modifie ailleurs
  ..."), and "Publier" becomes "Publier quand meme", which sends `overwrite: true`;
- **no refusal is worded by `e.message`** on either page: a publication, a discard, a load and an
  image upload or removal map their codes, then the status (`describeApiRefusal`), then a generic
  sentence of their own (`form_publish_failed`, `form_discard_failed`, `form_edit_load_error`,
  `form_builder_image_upload_failed`, `form_image_remove_failed`).

**Two readiness predicates, kept apart on purpose.** PUBLICATION asks `canTakePaymentsNow` (the
platform's active provider, through core-service): may this form go live as paid now. A READ asks
`collectsNow` (the association's kind and accounts, no core-service call) to serve `paymentsPaused`
on every respondent read. Unifying them would put a core-service call on every respondent read; the
publication gate is the stricter one, and a form served paused only shows cash.

Tests: `forms.service.revision.spec.ts` (autosave, a lost answer's save id in the 409, images bound
at the save, stale revision, atomic publish with rollback, a form changed since the revision and its
overwrite and its lock, payment rules, draft-form publication, discard, the create key - repeated,
raced, another owner's, refused on an edit), `form-draft-revision.integration.spec.ts` (migration
146, one-of-two saves, growth only, rollback, the lock, the save id, the fingerprint and the cover
image it ignores, a tier retag reaching the revision), `form-order-ref.integration.spec.ts` (two
racing creates under one key: one row, a server-minted id; another owner's same key: another form), `form-item-images.integration.spec.ts` (an image only a revision cites),
`autosave.svelte.test.ts` (debounce, hidden, left, torn down, single flight, offline then online, a
lost answer adopted, the device copy, conflict keeping it), `draftCopies.test.ts` (the store over
fake-indexeddb, the re-key, the sign-out erase and a late put refused, `copyAgainst`, the resend's
outcomes including a predecessor re-based and an account switch mid-pass, an editor's hold, and the
whole lost-answer-then-typing-then-close sequence), `FormSaveBar.svelte.test.ts` (the status line, publish and discard),
`routes/forms/[id]/edit/page.draft`, `routes/forms/create/page.returnNoRoute`,
`routes/forms/page.viewLink`, `routes/forms/[id]/page.preview`.

## The admin screens

`forms/create` and `forms/[id]/edit` are two thin pages over one set of components. They were two
700-to-900-line copies of each other until 2026-08-23, and the copies had drifted in eight ways a
user could see (two toggle sizes on one screen, a select missing its focus ring, two different
placeholders on the same picker, a cash-expiry field that was a bare input on one page and a
labelled component on the other). Everything shared now lives in one place:

| Piece | What it owns |
|---|---|
| `FormSection.svelte` | The card: icon, title, optional badge, optional collapsing |
| `FormPaymentSection.svelte` | Beneficiary, the single-price / grid toggle, payment methods, cash |
| `FormQuestionsSection.svelte` | The builder list, drag-and-drop, the type picker |
| `FormAdvancedSettings.svelte` | The collapsed "advanced" category: responses, audience, cotisation |
| `FormSaveBar.svelte` | The footer summary and the save button |
| `pricing/PriceGridEditor.svelte` | The criteria (two at most to add) and the "Critère" menu; titled "Prix d'inscription" on a form - see [the price table](#the-price-table---two-criteria-rows-by-columns-owner-2026-11-06) |
| `pricing/PriceCellsEditor.svelte` | The 2D price table, its header bulk bar, and the phone's cards |
| `pricing/CriterionEditor.svelte` | One criterion as compact rows: a line per group, chips, a "+" offering what is left |
| `pricing/bucketValues.ts` | A group's values as chips, and the values no group holds yet |
| `AudienceConditionEditor.svelte` | One condition's criteria, used by the form AND by a question |
| `pricing/priceMatrix.ts` | The matrix state, its cross product, and the payload it becomes |
| `pricing/criteriaOptions.ts` | The promo / formation option lists a criterion offers |
| `forms/audience.ts` | The pre-save guard against a condition with no criterion |
| `pricing/CotisationTierPicker.svelte` | Picks a tier BY NAME |
| `ui/controlClasses.ts` | The one class string every input and select wears |
| `ui/Select.svelte`, `ui/Toggle.svelte` | The select and the switch, one geometry each |
| `forms/cotisationSettings.ts` | The cotisation state, and the payload it becomes |
| `forms/itemsPayload.ts` | Questions to/from the wire, euros to/from cents |
| `ProductGridEditor.svelte`, `ProductGridPreview.svelte` | A priced grid's table editor and its buyer's preview |
| `forms/productGridEditor.ts` | The priced grid's editor model, its payload and its pre-save check |
| `forms/summary.ts` | The save bar's one line: question count, and what the form costs |
| `forms/gridProblem.ts` | One sentence per `GridProblem` code, for the editor AND the save button |

Section order, top to bottom: **General** (title, description, poster), **Payment**, **Questions**,
**Advanced settings** (collapsed). The two pages carry the SAME sections in the SAME order: a
setting reachable only once a form exists is a setting a manager cannot plan for.

### The question editor is one line per question (owner, 2026-11-06)

The owner: *"on peut carrément compresser l'interface d'édition des formulaires, là c'est beaucoup trop d'espace et de choses inutiles."* Four decisions, all answered, plus one added the same day.

1. **Collapsed questions, one line each** (like Google Forms): number, handle, title, type icon and name, an asterisk when required. Clicking the line (or Enter / Space on it) expands it; **only one question is expanded at a time**, the list (`FormQuestionsSection`) owning which. Escape collapses and returns focus to the row. A question just added or just duplicated is created expanded, and expanding moves focus to its title. A form loaded for editing starts fully collapsed.
2. **The grey preview box is deleted** ("L'utilisateur verra un champ court..."): the type's icon and name say it. Choice lists, scale and matrix editors stay, they are the content. A FILE question's explanation (who reads the file, when it goes - `fileHint`, which a booking space overrides, else `form_builder_file_hint`) is a visible muted line under the open card: a tooltip is invisible on touch.
3. **One icon row at the bottom of the open card**, in this order: Obligatoire (asterisk toggle), Conditions (opens the "show only to certain people" panel, `AudienceConditionEditor`, only while switched on; the long explanation is the tooltip), Dupliquer, Supprimer; on touch, where there is no drag handle, two reorder arrows follow, and a collapse chevron ends the row. Every icon has an accessible name. The "show if another answer" picker pair (`dependsOn`) is unchanged and sits above the row.
4. **No visible field labels.** The title is the main field, larger, placeholder "Question sans titre"; the type is a compact menu beside it (icon only below `sm`). The labels remain as `aria-label`s.
5. **Duplicate, easy** (added the same day): the icon on the collapsed row (hover or focus on desktop, always visible on touch), the icon row, and **Cmd+D on Apple platforms, Ctrl+D elsewhere** on a focused question (the browser's bookmark shortcut is cancelled; Shift, Alt and auto-repeat copy nothing). The copy is inserted right AFTER the original, opens expanded with its title selected. It copies everything (`questionDuplicate.ts`) under a NEW question id and new option and row ids. The original keeps its id, so conditions in OTHER questions keep pointing at the original. The copy's own answer condition stays valid because its source is before the original; one that is not (a stale reference to itself or a later question) is dropped and logged. A copy is an ordinary added question: the server rules for a form that already has submissions apply exactly as for any new question.

**A save refused because of a question opens that question.** A folded card hides its own error, so the pages hand the id to the section through `reveal`, a fresh object each time (`questionFault.ts`): the first question with an empty audience condition, and the first grid `formItemsProblem` refuses (a duplicated row or column, too many rows), so its "En double" mark is visible. A form-level refusal (the file rule on a public or anonymous form) has no question to blame: the page scrolls its error banner into view instead of opening a card. After a delete, focus goes to the row that took the place, else the previous row, else the "add a question" button. The form-level option toggles (public, anonymous, tiered pricing) live outside the question cards and are untouched. The drag rule of #3081 applies (a press on a button, field or label never starts a drag), so a collapsed row, whose body is a button, drags from its grip: a 44 x 44 px `data-drag-handle` shown from `sm`; touch reorders with the arrows of the open card. The collapsed row, the grip and the duplicate icon are at least 44 px.

Tests: `FormQuestionsSection.svelte.test.ts` (collapsed / expanded, one at a time, asterisk, conditions panel, reveal, Escape, duplicate by icon and Ctrl+D), `questionDuplicate.test.ts` (the copy's contents, ids, position, references).

### Four sections, because six of them buried the common case

The screen carried six top-level cards on 2026-08-26, and a manager writing a plain free form -
title, questions, save - scrolled past every one of them. A response cap, a repeat switch, an
opening date, an audience restriction and a cotisation grant are each wanted by a handful of forms a
year, so they moved into **Paramètres avancés** as three groups separated by dividers: *Réponses*
(cap, repeats, shotgun date), *Qui peut répondre* (`submitCondition`), *Cotisation* (the grant).

A folded section holding a live restriction is a setting nobody can see, so the header carries a
**badge**: `Accès restreint` when `submitCondition` is set, otherwise a count of the settings that
are actually doing something. The audience wins over the count because it is the one that decides
whether a person may answer at all.

**Payment is a MODE, not two half-live displays.** The section used to show the single price and the
grid together, with the price relabelled "Prix par défaut" and used only to seed a new cell - two
numbers on screen, one of which charged nobody. It is now one toggle: either `Prix de base public`
or the grid, never both. Switching the grid on seeds it from the price that was on screen (so no
total changes), switching it off drops it, and removing the last criterion leaves the grid ON with
nothing to divide on - the mode is the manager's to flip, not the editor's.

That state is a save-time refusal (`no_criterion`), because `matrixPayload` sends null for a grid
with no dimension: the save would look accepted while quietly keeping the single price.

### The save bar says the same thing on both pages

`formSummary` exists because the two pages had drifted: create printed the price, edit printed only
the question count, so one form summarised itself two ways depending on which door you came in by.
A grid gets a RANGE (`8 - 20 €`) rather than one number, since it has no single price. Two
duplicated `_short` error keys went the same way - the long sentences are the ones both pages use.

## Pricing is a MATRIX, so no priority rule exists to get wrong

A price used to be one number plus an optional "cotisants pay less" second number. What managers
actually price on is several things at once - the BDE cotisation depends on the promo, the formation
AND the answer to a menu question. Expressed as an ordered list of rules, that needs a priority
rule, and a priority rule is a thing to get wrong: two rules both matching one person, and whichever
sorts first wins for reasons nobody wrote down.

So the ticked "Filtrer par..." boxes declare **dimensions**, and the grid is their **cross product**.
Exactly one cell applies to any given person, so there is nothing to prioritise, and completeness is
a save-time invariant rather than a runtime hope.

Two properties make that work:

- **A dimension is a PARTITION, not a filter.** Every criterion carries the buckets a manager wrote
  plus one generated, undeletable `others` bucket (`OTHERS_BUCKET_ID = '_others'`). Without it a
  dimension leaves the people it does not name unpriced; with it the cross product stays small and
  everybody lands in exactly one cell.
- **A question used as a dimension contributes no additive `priceModifier`.** Its cell already
  carries the choice, so a supplement on top would charge it twice. The server enforces it
  (`pricedQuestionIds`), and the builder hides the per-option supplement fields for those questions.

`pricing/price-matrix.ts` resolves a subject to a cell, `pricing/validate.ts` refuses an
incomplete or self-contradicting matrix at save time, and `pricing/audience.ts` holds
`matchesCondition` plus `PricingFacts` - EVERY cursus of the person (promo and formation of each
entry), and the cotisation tiers and answers, assembled by `pricing/pricing-facts.service.ts`.

**Two cursus pay the most favourable price (D32, built 2026-11-14).** `PricingFacts.cursus` is a
LIST (`NO_CURSUS`, one empty view, for staff, a guest or a 404 - exactly the old behaviour). A
CONDITION (a question's `showIf`, `submitCondition`, a booking space's audience) holds when it holds
for at least one cursus, promo and formation read from the SAME entry; a refusal's criterion is the
first cursus's, `notCotisation` first. A PRICE is computed WHOLE once per cursus and the cheapest
total wins (`cheapestCursus`; an unavailable cell loses to any price; a tie goes to the first
cursus). The single-cursus facts a bucket, a cell or a grid tier is read from (`CursusFacts`) are
branded: only `cursusViews` makes them, so no caller can price on one cursus by passing the
person's facts. `forms/form-quote.ts` is where a form picks its winner, once per operation:
`quoteSubmission` at submit (base cell for the visible answers + every product grid's lines;
option supplements do not depend on the cursus and are left out of the comparison), and
`displaySlices` for `/check` and the public read: EVERY distinct cursus's slice (`cursusSlices`:
`pricing` + `productGridPrices`, nothing beyond the viewer's own cursus). The fill page
(`fillPricing.ts`) totals each slice for the current answers and shows the cheapest with the same
rule; an option is closed, and "combinaison indisponible" said, only when EVERY slice closes it;
the label and the grid prices shown are the winning slice's; the form is "not open to you" only when
every slice's row is entirely unavailable. One table of cases, `libs/contracts/cursus-pricing.cases.json` ([libs](../../libs.md#cursus-pricingcasesjson)),
is asserted by `form-quote.spec.ts` on the server and `fillPricing.test.ts` on the page, so the two
cannot drift. `pricing` and `productGridPrices` alone are still served - the FIRST slice - for a page
older than D32 ([legacy-compatibility](../../legacy-compatibility.md)).
The cursus come from core-service as `cursusViews`, reconciled THERE (`cursusViewsOf`): every
well-formed entry, plus the legacy `promo`/`formation` pair when no entry carries it (a person the
WP3 backfill has not reached, logged `[PROFILE_CURSUS_BEHIND]`), so D32 only ever ADDS a view -
nobody pays more or sees less than before it. A core-service that serves no `cursusViews` (only a
rollback produces one) gets every profile-priced operation a typed `503 PRICING_CORE_BEHIND`
([cicd](../../cicd.md)).
A boutique product is `cheapestCell`. The winner is logged
(`describeCursus`: `cursus=2/2 formation=ICM promo=2024`). Stored snapshots are unchanged in
meaning: `submissions.lines` carries the winning cursus's tier, as charged.

**The module sits at `src/pricing/`, not under `src/forms/`** (moved 2026-08-31). A boutique product
prices on the same grid, and a shared mechanism kept inside one consumer is a mechanism the second
consumer copies. `PricedSubject` is the one thing that varies: it selects the wording of a refusal
("this form" vs "this product") and nothing else, so a single validator can say what is wrong in
terms the manager on that screen recognises. A product's `CriteriaContext.questions` is EMPTY, which
is exactly what refuses an `answer` dimension on it - a product has no questions to price on, and
that refusal costs no code of its own.

### The price table - two criteria, rows by columns (owner, 2026-11-06)

Redesigned for `1.6.6` from the owner-approved mockup ("Prix d'inscription"); a UI change only, the
stored grid is untouched and an existing form opens unchanged. The editor is shared by forms,
boutique products and cotisation tiers, so all three get it.

- **Two criteria at most.** The "Critère" menu (Promotion / Formation / Cotisation / Réponse à une
  question) greys a used kind ("Déjà utilisé") and every kind once two are set ("Deux critères au
  plus : retirez-en un"), and `add` refuses too (`MAX_CRITERIA`). The SERVER has no such bound
  (`parsePriceMatrix` maps any number of dimensions), so a stored grid with three still loads and
  saves: `gridAxes` nests every criterion but the last down the side, and every cell is still one
  row by one column.
- **A true table.** `gridAxes` puts the first criterion's groups down the side and the second's
  across the top, the corner naming both ("Promotion \ Formation"); one criterion is a single price
  column. A row or column header selects the line and opens a bar with "Même prix partout" and
  "Tout rendre indisponible" (`lineCellKeys` + `fillCells`). "Masquer les lignes indisponibles"
  hides a row whose every cell is `null` (`rowUnavailable`) - display only. **Drawn as ONE ruled
  table (owner, 2026-11-07: "un vrai tableau a double entrees", compacted)**: the headers are the
  table's own `th` cells, tinted, with no gap and no floating card, so a row header is exactly the
  height of its row (2.5rem; 2rem for the header row) and a column header sits over its column; the
  rules are the cells' borders (`border-collapse`), the rounded box around the table draws the
  outer edge, and a cell is one line (price, `EUR`, "Gratuit" chip, corner button) instead of a
  4.75rem box. An unavailable cell stays hatched and struck through, just smaller. The phone keeps
  its cards.
- **Empty is "Gratuit", said.** A cell priced `0` shows an empty box and a muted "Gratuit" chip: the
  semantics of an empty cell did not change, they are now visible. `parseEuros` reads an empty box
  as 0, a comma as a decimal point and ignores spaces (a pasted "1 000,50"); it ROUNDS TO THE CENT,
  the rounding `matrixPayload` applies, so the box shows what will be saved, and refuses a negative
  or an amount whose cents are not a safe integer. Text that is not a price leaves the cell as it
  was, and the box is rewritten from the grid either way.
- **Unavailable is drawn as a closed priced-grid cell**: `.price-cell-closed`, hatched and struck
  through. `.price-cell`, `.price-cell-closed`, `.price-free-chip` in `app.css` are the shared cell
  classes, for the priced-grid question (WP-G3) to wear too.
- **The guest's free seat is flagged where it is fixed.** On a public form, `guestFreeCellKey`
  mirrors the server's `freeFallbackCells` (`answer-options.ts`, PR #3084's rule): only the TRUE
  fallback - "Tous les autres" on every criterion, each reachable, priced 0, in a grid that charges
  someone. That cell carries "Un invité ne peut pas avoir un tarif gratuit" and a status line under
  the table names it.
- **Criteria are compact rows**: one line per group (an underlined name, the values as chips, a "+"
  that offers only what no group of the criterion holds - the server refuses overlapping groups;
  a promo offers the six most recent unplaced years and takes an older one typed), and "Tous les
  autres" as one muted line. A new group is named "Groupe N" at once.
- **A MULTIPLE-choice question takes ONE group** (2026-11-11). A person can tick options of two
  groups, and `bucketFor` takes the first group in the grid's order that any ticked option matches,
  so two groups would make the price depend on their order - and adding an option could pick a
  cheaper cell. The server refuses such a grid at create, and at an edit that INTRODUCES the split,
  with the typed code `FORM_GRID_MULTIPLE_CHOICE_SPLIT` (in `libs/contracts/form-answers.json`; the
  editor's sentence comes from `formCodeMessage`, never from the server's prose)
  (`assertMultipleChoiceGridOneGroup`, `answer-options.ts`; `forms.service.public.spec.ts`). A form
  that already STORES such a split, unchanged, on a question already stored as multiple-choice, stays
  saveable - refusing it would refuse an edit of its title - and each such save logs
  `[FORM_GRID_SPLIT] form <id>` at WARN, so the forms predating the rule are counted. One
  group ("ticked at least one of these") and "Tous les autres" stay allowed, and a single-choice
  question keeps any number of groups. The editor offers no second group on such a criterion and
  says "Choix multiple : un seul groupe" instead (`takesOneGroup`, `bucketValues.ts`;
  `PriceGridEditor.svelte.test.ts`).
- **A phone (< 640px)** gets one card per row with a labelled pill per price; a tap opens an inline
  editor under the card, a hold toggles availability. Nothing scrolls sideways.

### A cell may say the combination DOES NOT EXIST

Some configurations are not sold: "non-cotisant, formule week-end" is a combination the association
never offers. A price cannot say that - 0 means free - and `submitCondition` cannot either, since it
is an AND of criteria and this is a *combination* being excluded, not a person. So a cell is
`CellValue = number | null`, and `null` is the manager's decision that nobody in that situation may
answer (added 2026-08-26, on the user's request to be able to close the grid for "tous les autres").

Three states, never to be confused, and the whole design rests on telling them apart:

| Cell | Meaning | Who honours it |
|---|---|---|
| a number | the price, `0` included = free | `submit` charges it |
| `null` | the combination does not exist | `submit` REFUSES; the fill page greys the option out |
| absent | broken invariant - completeness is enforced at save | `resolveCellPrice` throws |

`hasCell` is the one predicate that separates them, mirrored on both sides. The invariant is
untouched: the grid is still complete, exactly one cell still applies to anybody, and there is still
no priority rule. What changed is that the cell a person lands in may refuse them.

Where each part of that lives:

- **Editor**: a cell toggles between a number and `Indisponible` from a button in its CORNER, or
  a touch hold (`longPress`); an open cell owes its click to the caret, so the corner overlays it
  and costs no width (`.cell-action`, shown on hover or focus, always on a coarse pointer). Coming
  back restores `0`, shown as "Gratuit". A grid with EVERY cell unavailable is refused on both
  sides (`all_unavailable`, `assertMatrixValid`): that is a closed form, not a priced one.
- **Geometry**: `.price-grid` in `app.css` owns the column sizes; the editor supplies only the
  price-column count (`--group-col` 9rem, `--price-col` 8rem, `--price-row` 2.5rem). The total width has to be NAMED: `table-layout: fixed` on a table of width
  `auto` treats column widths as PROPORTIONS - nine columns declared at 8rem inside a 1020px box
  measured 83-91px in Chrome, and unequal. With the total named, every price column is exactly its
  declared size and the wrapper scrolls once they no longer fit.
- **Server**: `resolveCellPrice` returns `null` rather than throwing, and `submit` refuses right
  after it - not in `assertMaySubmit`, because only the VISIBLE answers decide which cell applies.
  `hasSubmission` reports `maySubmit: false` when the submitter's whole row is closed, the same
  outcome as an audience refusal.
- **Fill page**: `pricingViewFor` writes every combination explicitly, `null` included. The page's
  old `cells[key] ?? baseCents` was exactly the fallback that would have priced an unavailable
  combination; it now refuses instead, greys out the options that lead to a closed cell (shown, not
  hidden - an option that vanishes reads as a bug), and disables the submit button.
  **A required priced question not answered yet has chosen no cell** (`pricedQuestionsAwaitingAnswer`,
  `forms/fillAnswers.ts`): until it is (`priceDecided`), the page says nothing about the price - no
  "from" price in the header, no total in the footer or on the button, no "Combinaison indisponible"
  - and closes no option of ANOTHER priced question (`page.pricing.svelte.test.ts`). Its blank used to fall
  in the "others" group and called "Cotisation BDE 2026" unavailable before any answer (Mi 9T,
  v1.2.9-alpha.3). An OPTIONAL priced question left blank still prices as "others", as the server does.

### What the app knows about a person, and why a price may rest on it

Measured on prod 2026-08-23, `auth_db.users`, 221 rows:

| Attribute | Values seen | Comes from |
|---|---|---|
| `formation` | `ICM` 213, `ISMIN` 3, `Master` 2, null 3 | Authentik `userinfo`, refreshed at every login |
| `promo` | 2022 (4), 2023 (15), 2024 (72), 2025 (101), 2026 (24), plus 2020, 1850, 1816, null 2 | idem |
| cotisation tier | `AssociationProduct` rows, `type='membership'`, per association | the association's own catalogue |

Three facts shape the feature:

1. **Neither attribute is self-declared.** `UpdateUserDto` carries `bio` and nothing else; the cursus
   and the `promo`/`formation` columns derived from it are written by `findOrCreateFromOidc` (from
   the identity provider, at every sign-in) and by the platform admin's profile edit
   (`ProfileEditService.applyEdit`, audited in `profile_changes`). That is what makes them safe to
   price on - the payer cannot move themselves into a cheaper cell. Under D32 an admin who ADDS a
   second cursus to somebody can move that person's price (the cheapest cursus wins), which is the
   edit's audit trail's business, not the payer's. **If that DTO ever gains `promo` or `cursus`,
   this becomes a self-service discount**, which is why the warning is written at the DTO itself.
2. **`formation` is a small OPEN vocabulary, not an enum.** The next value arrives from Authentik with
   no deploy, so the picker offers what EXISTS and the `others` bucket catches what it has not seen.
3. **Both can be null**, and five rows on prod are. A null is not an error and must price.

`promo` is an **ENTRY year**: la promo 2024 is the cohort that entered the school in 2024. That is
the whole definition, and the prod distribution above corroborates it - 2025 is the largest cohort
and 2026 already exists, which no graduation reading explains.

**It was read as a graduation year here, and that was wrong.** On that reading a bucket needed a
second, relative mode - `yearsToGraduation`, computed as `promo - academicEndYear` - so that "1A"
would not go stale every September. The mode shipped and matched NOBODY it was ever set for: for the
promo 2025 evaluated in 2026 the expression yields -1, while the editor only ever offered 0..4. The
absolute mode was no better off, offering a six-year window (`end-1..end+5`) that contained no cohort
on prod and omitted the three largest that do.

A relative mode cannot be repaired, either: it needs a cursus length, and nothing in this platform
records one (ICM and ISMIN run three years, Master two). So there is **one reading and no mode**. A
group names its years and the manager names the group - `{ id, label: '2A', values: [2024] }` - and
"les anciens" is a group naming several years. What a manager re-types once a year is a number they
can see, which is strictly better than a mode that silently priced a cohort as "everyone else".

The years a manager may pick run from **1816** (the school's founding year, and therefore the oldest
promo there can be) to the current calendar year. The bound is enforced on BOTH sides - `promoYears`
in `criteriaOptions.ts`, `FIRST_PROMO_YEAR` in `pricing/validate.ts` - because `2O24` typed for
`2024` matches nobody for ever, and a criterion that silently matches nobody is what this module
refuses everywhere else.

**A formation criterion names a formation a profile can carry** (2026-11-15). A cursus may only name
the formations of the grid (`formations` table, WP-D1b; D4: `Autre` is the one bucket for masters, doctorates and the rest),
so any other string in a criterion - a question's `showIf`, the submit condition, a grid dimension -
matches nobody for ever. `asFormationValues` (`pricing/validate.ts`) refuses it where it is written,
`400 { code: 'AUDIENCE_FORMATION_UNKNOWN' }`, worded through Paraglide (`paymentRefusal.ts`). The
picker offers the values in use (`GET forms/criteria/formations`), a subset of the five, so the
refusal reaches an older client or a hand-made request only. Measured on production the same day:
the only formation any stored criterion names is `ICM`, and no profile names one outside the five -
no stored form is refused by this, and no data needed rewriting.

## One predicate, three uses

The criteria that divide a price grid are the same criteria that gate a question and gate the form:

| Where | Field | Meaning |
|---|---|---|
| The form | `submitCondition` | Who may submit at all |
| A question | `showIf` | Who sees this question |
| A price cell | the dimension buckets | What this person pays |

All three are `AudienceCondition`, all three are judged by `matchesCondition`, whose keys are ANDed.
One editor component builds all of them, so a form reserved to one promo and a price for that promo
cannot disagree.

### Conditional questions are evaluated on the SERVER now

`dependsOn`/`dependsValue` used to be a browser-only rule, which had two live consequences: `submit`
enforced `required` on hidden questions while the client sent only visible answers (so a required
question behind a condition made the form unsubmittable for the people the condition excluded), and
an answer to a hidden question was accepted with its price modifier charged. Both get much worse once
an answer can select a price cell, which is why `forms/visibility.ts` landed with the matrix rather
than after it. It stayed in `forms/` when the rest moved to `src/pricing/`: a product has no
questions, so nothing outside a form can ever ask it anything.

`visibleItemIds` is memoised, order-independent, and resolves a dependency cycle to *hidden* - a
question depending on itself has no defensible answer, and hidden is the reading that charges nobody.
`normaliseCondition` folds the legacy `dependsOn` pair into `showIf.answer` so exactly one evaluator
exists, and **ANDs the two shapes**: the builder offers both controls on one question, so "only for
cotisants" and "only if Q1 = menu B" are two requirements of one question. `showIf.answer` wins over
the legacy pair when both name an answer.

### The submit button says what the catalogue says

`submitLabel` looked like a manager's setting and never was one: no screen has ever offered a field
for it, both admin pages wrote a hard-coded French literal computed from `requiresPayment`, and the
fill page rendered it raw with `|| 'Envoyer'` behind it for the rows the entity default had left as
`'Submit'`. An English viewer read French. Migration `052` drops the column; the label is a Paraglide
message derived from `requiresPayment` at render time. If a per-form label is ever wanted, it comes
back as a message KEY or a translated map, never as one language's sentence in a column.

### A condition with no criterion is refused, twice

An empty condition applies to everybody, so it restricts nothing and hides nothing. The server
refuses it (`parseAudienceCondition`), but that refusal is a developer sentence about a document -
not what a manager should read for having flipped a switch and stopped. So `forms/audience.ts`
catches it before the request, naming the form or the question it belongs to.

### A cotisation NOT held: `notCotisation` (owner, 2026-10-30)

A form, or one question, can be reserved to people who do **not** hold a given cotisation - the
creator picks the tier ("BDE" in a `dated` association is this academic year's tag, so "not
BDE 2026-2027"), and nobody pays it twice. The editor's cotisation criterion has a mode, "Detient la
cotisation" / "Ne detient pas la cotisation" (`cotisationModeOf` / `withCotisationMode` in
`frontend/src/lib/forms/audience.ts`); the tiers ticked are kept when the mode flips.

- **Its own key, `notCotisation`, same shape as `cotisation`** (`anyTier` = holds no tier of the
  association at all). Not a `negate` flag inside `cotisation`: a 1.5.1 editor rebuilds
  `cotisation` from its checkboxes and would DROP the flag, silently turning "not a cotisant" into
  "cotisant"; it spreads an unknown key through untouched. `parseAudienceCondition` refuses the two
  keys together - one criterion, one mode - and validates the tiers exactly as for `cotisation`.
- **The server is the only judge, as for every profile criterion.** No client evaluates promo,
  formation or cotisation: `GET /forms/:id/check` answers `maySubmit` and `hiddenItemIds`, so a 1.5.1
  client shows a holder the form as closed and the question as hidden without knowing the key exists.
- **The refusal is typed** (`forms/submit-refusal.ts`): `submit` and the file upload answer
  `403 { code: 'FORM_COTISATION_HELD' }` to a holder, `403 { code: 'FORM_NOT_OPEN_TO_YOU' }` for any
  other failed criterion. `failedCriterion` (`pricing/audience.ts`) names the criterion that failed,
  `notCotisation` first, and `matchesCondition` is `failedCriterion(...) === null`. The check carries
  the same code as `refusalCode`, which is how the fill page says "Vous detenez deja cette cotisation"
  rather than "Ce formulaire ne vous est pas destine".
- **Re-judged when the money lands, INSIDE the locked grant, on a form that GRANTS a cotisation.**
  `fulfilPayment` (online and cash alike) hands the form's `notCotisation` to
  `UserTagService.grantCotisantIfARise`, which decides under the buyer's tier lock - so a shop
  settlement that committed while the form's payment was in flight is SEEN. It refuses a held tier
  of that set (`EXCLUDED_TIER_HELD`) and, on every granting form, the very tier already held
  (`held`): the old rule renewed it, taking its price twice from a holder - the same case submit
  refuses as `FORM_TIER_ALREADY_HELD`, now judged again when the money lands. No path wanted that
  renewal (paid forms are the rule's only caller); the one held tag still answered `granted` is
  this answer's own delivery (`metadata.submissionId`), a replay that writes nothing. A refusal is
  recorded `paid_not_granted` - the existing refund-owed marker the purchases tab and the hourly
  report show, closed by a manager; no new mechanism. A throw of the lock or a read releases the
  grant claim (`failed`) for a replay, never a refusal on a read that failed.
- **A replay reaches the same verdict from durable state.** When the record write failed and is
  replayed (`grant === null`), `formTierDelivered` asks whether the tier is held AS THIS ANSWER'S
  DELIVERY (`holdsTierDeliveredBy`: the tag names this `submissionId`), not merely held - a tier
  bought in the shop is held but not delivered, and its refund stays owed. The manager hint
  (`target-held`), the hourly line and the buyer's status say it: already held when the payment
  landed - refund, do not grant by hand.
- **A form that grants nothing keeps the seat it sold**, holder or not: it took no cotisation's
  price, so nothing was paid twice, and refusing the seat after the money would turn an admitted,
  paid answer into a refund for a rule whose only purpose is not charging a cotisation twice.
- **A 1.5.1 editor sends both keys** when a manager ticks a held tier on a "ne detient pas"
  condition (it spreads `notCotisation` through and adds `cotisation`): refused
  `400 { code: 'AUDIENCE_COTISATION_BOTH_MODES' }`, worded by a newer client through Paraglide; the
  older one shows the English sentence, which says to update the app.
- **Old forms are unchanged**: an absent key is no constraint, and no stored row carries it.
- Booking spaces share the editor and the predicate, so a space's audience gets the mode too.

Tests: `pricing/audience.spec.ts`, `pricing/validate.spec.ts`, `forms/submit-refusal.spec.ts`,
`forms/forms.service.matrix.spec.ts` ("a form for people who do NOT hold a cotisation"),
`frontend/src/lib/forms/audience.test.ts`.

## Cotisations: a form names a TIER, never a tag

This is the rule the whole cotisation surface turns on, and it is the one thing to read before
touching it. See migration `050_forms_cotisation_by_reference.sql` for the full reasoning.

A form stores **which tier**, and the tag is derived at grant time:

| Column | Meaning |
|---|---|
| `grantsCotisation` | A paid submission grants the association's cotisation |
| `cotisationVariantKey` | Which tier is granted. **NULL = the base tier**, not "any tier": "who counts as a member" is a set, "what does payment grant" is exactly one |

The member price is no longer a column. `memberPriceEnabled`, `memberPriceVariantKey` and
`basePriceMember` were "cotisants pay less" spelled as three columns and one hard-coded discount
axis; migration `051_form_price_matrix.sql` drops them, because a cotisation tier is now just one
dimension a price grid may be divided on, alongside promo, formation and an answer. Production held
one form, with `memberPriceEnabled` false and `basePriceMember` null, so nothing needed migrating.

The predecessors - `pricingTagName`, `grantedTagName`, `tagExpiresAt` - stored a literal tag string
typed into the admin screen, and were dropped. Three things were wrong with a literal, all silent:

1. **It went stale.** A dated cotisation's tag carries the academic year. A form configured in June
   stored `cotisant:bde-2025-2026`; submitted in October it granted a tag for a year that was over.
   `provisionCotisationProduct` resyncs the association's products on every slug or mode change;
   nothing resynced a form, and nothing could - the form did not record which tier it meant.
2. **It could not name a tier.** A multi-tier association got the base tag or a hand-typed guess,
   which is the "cotisant nobody can see" that `grantCotisant` refuses to mint.
3. **It bypassed the XOR.** Granting a raw tag through `grantOrRenew` skipped
   `revokeSiblingTierTags`, so a user could hold two tiers at once by buying one in the boutique and
   the other through a form.

Granting now goes through `UserTagService.grantCotisant`, the same call the boutique and the manual
roster add use, so all three are impossible by construction.

### Where the tier list comes from

`GET /api/associations/:id/cotisation-options` -> `{ tiers: { variantKey, name }[], mayGrant }`.

One call answers both questions the screen has: what may be offered, and what this caller is allowed
to do with it. `mayGrant` is `MANAGE_MEMBERS` on that association (or global admin) - see the gate
below. Not `:id/cotisation-tiers`, which requires `MANAGE_MEMBERS` merely to *read* and carries the
derived `tagName` no screen has any use for; the tier list here is unguarded for the same reason
`:id/products` is, since a tier's NAME is already public on the association page.

**No screen ever renders a `variantKey`, an id, or a tag.** The picker shows `name`; the key travels
on the wire only. `AssociationTagAutocomplete` and `GET :id/tag-catalog` were deleted along with the
raw-tag UI that was their only caller.

### Granting a cotisation needs MANAGE_MEMBERS, pricing on one does not

Creating a form needs nothing but an account. Linking it to an association needs MANAGE_FORMS in it
(owner, 2026-11-14: *"seuls les membres d'association qui avaient la permission 'gerer les
formulaires' pouvaient gerer les formulaires"* - membership alone used to be enough, never decided,
an early implementation's `isMember`; see [who manages an association's forms](#who-manages-an-associations-forms-owner-2026-11-14)). But
`grantsCotisation` hands out association membership, and `UserTagService.grantCotisant` has always
required `MANAGE_MEMBERS` - so a plain member with `MANAGE_FORMS` could save a form whose grant would
be refused at payment time, or, worse, use the form as a side door around the flag that guards the
roster. `assertCotisationConfigValid` now takes the caller and refuses the setting itself, and
`mayGrant` hides the toggle so nobody picks an option the save would reject.

Dividing a price grid on a cotisation tier is deliberately NOT gated: charging existing cotisants a
different amount grants nothing and changes no one's membership.

### Who manages an association's forms (owner, 2026-11-14)

**Regulating and rewriting are two gates since 2026-11-30** (owner, 2026-11-15, decision 8 of
[moderation-authority](../../moderation-authority.md#validate-never-rewrite-built-2026-11-30)): the predicate below
is the REGULATING one (close, delete, the answers); REWRITING (the edit, the draft, the images) is
`rewritesForm` - the `MANAGE_FORMS` member or a personal form's owner, never the platform admin or a parent
super-admin - and refuses with `403 FORM_REWRITE_OWNER_ONLY`. `GET /forms` serves `canRewrite` per row.

ONE predicate, `FormsService.managesForm`: a global admin; for an ASSOCIATION's form, MANAGE_FORMS in
that association (`mayAct`: a BDE super-admin of it included), whoever created it; for a PERSONAL
form, its owner. Its creator is no manager by authorship: one who never held MANAGE_FORMS (possible
until this date, when membership was the creation rule) or no longer does loses the form, and
"Mes formulaires" (`list`) no longer lists it. A create naming an association, and a draft moved
from or to one, need MANAGE_FORMS there - else `403 FORM_ASSOCIATION_NOT_YOURS`, typed at the throw
(`assertManagesAssociationForms`); the builders offer only those associations
(`formManagedAssociations`). Measured read-only on production that day: 1 of 15 live association
forms had an owner without MANAGE_FORMS in its association. The fee schedule of the payout
estimate follows (`mayEditAPrice`, [lydia-contract-flux](../../lydia-contract-flux.md)): a form's
creator is not a price editor by being its creator.

## An anonymous form keeps no author (2026-09-30)

A manager can mark a form **anonymous** at creation (`forms.anonymous`, migration 067). It is the
promise *"the server cannot tell you who answered what"*, and it is kept by what is STORED, not by
what is displayed:

| | Named form | Anonymous form |
|---|---|---|
| `submissions.userId` | the submitter | **NULL** (`email` is unmapped and no longer written; its DROP is migration 213, approved 2026-12-14 (lead, 2026-11-03 delegation), applied from the next pre-release) |
| `submissions.createdAt` (and `updatedAt`, `paymentRequestedAt`) | the instant | **the ISO week its batch was released** (Monday 00:00 UTC, [below](#an-anonymous-answer-keeps-only-its-week-2026-11-22)) - a precise clock would re-join the two tables by order alone |
| when the answer is stored | in the request | **in a batch** ([below](#an-anonymous-forms-answers-are-released-in-batches-2026-11-21)) |
| "has this account answered" | a `submissions` row | `form_respondents (formId, userId)`, which names **no answer and no time** |
| Responses list and XLSX | newest first, name columns | **random-id order**, no name column, the week ("semaine du 16 nov.", XLSX column "Semaine du") |

The registry insert is written in the request (`ON CONFLICT DO NOTHING ... RETURNING` is what refuses
a second answer from the same account); the answer is not written beside it. `allowMultipleSubmissions`
still works and then registers nobody.

**Free only, refused where it is chosen** (the shared option rule,
[below](#which-options-rule-each-other-out-one-rule-in-either-order-2026-11-06)): a payment names its
payer to the processor and to the submission, and a cotisation is granted TO an account. A price, a
grid, cash, a cotisation grant and an option supplement are all refused; the editor shuts the
payment switch and the anonymity switch against each other, with the reason as the hint.

**Fixed once published**, like a published form's association link (a draft may still change it): turning it on later would promise
anonymity to answers already stored with a name, and turning it off would quietly start naming
people who were told they were not. `update` refuses a present, different value; the edit screen
shows the toggle read-only.

What it does NOT hide, stated so nobody over-reads it: an audience restriction (`submitCondition`,
`showIf`) is still judged against the submitter's profile at submit time, and a question that asks
for a promo or a formation on a small group re-identifies its answerer by itself. The fill page says
only what is stored, not more. Database history (WAL, backups) taken while the answer was written is
outside this mechanism.

## An anonymous answer keeps only its week (2026-11-22)

**Owner, 2026-11-22** ([decision 15](../../decisions/owner-decisions-of-2026-11-22.md), charter
[principle 1](../../../principes.md), "vos messages sont à vous"): an answer to an anonymous form keeps
its WEEK, never its day. Until then a batch was dated with its UTC day, and a day on which a single
person answered was a "group of one" the manager could read beside the answer and put a name on.

- **Server, ONE rule**: `anonymousAnswerWeekSql` (`anonymous-answer-batches.ts`) is
  `date_trunc('week', ...)` - Monday 00:00 on the UTC wall clock the `timestamp` columns hold. The
  release writes it into `createdAt`, `updatedAt` and `paymentRequestedAt` (`RELEASED_ROW`), and a
  short tail joins every answer whose week is the latest one, whatever day the older precision gave
  it. The release is the only write path of an anonymous answer's dates: the submit holds the answer
  (`form_answers_held`, no time at all), and every later write of a stored row (payment moves,
  fulfilment flags, an edit) is refused or unreachable on an anonymous form.
- **Stored rows**: migration 181 cuts every anonymous answer's three dates to its week in ONE
  `UPDATE` (one `xmin` for every rewritten row, no row re-inserted or re-ordered), idempotent. It is
  a backfill of user data, so it is HELD for the owner's approval line
  ([cicd](../../cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)).
- **Client**: the responses table heads the column "Semaine" and reads each answer as "semaine du
  16 nov." (`answerWeek.ts`, which computes the Monday itself so the label means a week whatever the
  value); the XLSX export heads it "Semaine du" (`exportLabels({ anonymous })`) above the Monday's
  date. The export cuts the date to its week itself (`anonymousAnswerWeekOf`), so it never trusts the
  stored value. (A store build older than `1.8.0` showed the Monday as "16/11/2026" under "Date & heure":
  no more was shown, only a less exact header; the floor passed `1.8.0` on 2026-11-29.)
- **Every row is rewritten**: migration 181 rewrites EVERY anonymous answer, a Monday 00:00 one
  included. One left as it was would keep the `xmin` of its older write, which still says "answered
  on a Monday".

## An anonymous form's answers are released in batches (2026-11-21)

**The lesson, general**: what is stored must not pair an account with an answer - and "what is stored"
includes what the database itself keeps about each write (system columns, physical order, a column's
default clock), not only the columns this service declares. Splitting two writes apart is not enough
on its own either: two writes made one after the other are still neighbours, on a form quiet enough.
So the answer is never written near the registry row; it is written later, with others.

**The mechanism** (`anonymous-answer-batches.ts`, migration 178, principle 1 first):

1. The request writes the registry row and HOLDS the answer apart in `form_answers_held` - its content
   and nothing that names or dates it (no account, no address, no timestamp, a random id).
2. Once `ANONYMOUS_BATCH_SIZE` (5) answers of a form wait, they are released whatever the form's
   state. The submit that brought the count there releases them right after its own transaction
   commits: ONE transaction of their own, under the form's lock (`lockFormSeats`), writes them into
   `submissions` in ONE insert, in a cryptographically random order, with new random ids, dated the
   release's ISO week (`anonymousAnswerWeekSql`), and deletes the held rows. A registry row never shares that write.
3. Fewer than 5 wait and the form takes no more answers (closed by its manager, an end date that came,
   an opening moved later, or FULL): that short tail is released **once per form**
   (`form_anonymous_tail_released`, a durable fact). It **joins the answers released in the form's
   latest release week**: that group is deleted and written again, with new ids, in the SAME shuffled
   insert as the tail, which takes its date - one write, one date, no physical order of old then new.
   **What this does NOT hide from the form's manager** ([principle 1](../../../principes.md), "vos
   messages sont à vous", is the measure): the manager sees the waiting count live and may close the
   form at will, and the answer that fills a full form releases its own tail. A manager who compares
   the list of answers before and after that moment can tell which answers the tail added - a group
   of fewer than 5. There are at most TWO such groups per form: the tail of the first stop (a close
   or the form filling up, released once), and the tail its retirement releases (step 4), whatever
   came before - a form closed, reopened, answered twice more and then archived gives the second. The
   database rows and their order say nothing more than that list does; what the list shows is the
   real bound.
4. A retired form (archived or deleted) releases everything still waiting, joining the same way: no
   answer is lost.
5. The release is a predicate over durable state (`ReleaseMode`: open, closed, retired), looked at by:
   the submit, the close (`setClosed`), a manager's read or export of the answers, `retireForms` (always
   inside a transaction - `releaseHeldAnswersUnderLock` refuses to run without one,
   `HeldAnswersOutsideTransactionError`), and the hourly sweep `AnonymousAnswerReleaseScheduler`, which
   logs why each form is due and how many answers it found. A full batch found there accuses nothing:
   the sweep reads outside the lock and may only have raced the submit that was about to release it; a
   release that failed was already logged as an error where it ran. Each is idempotent. A release that
   fails during a manager's close, read or export is logged as an error and the action is still
   answered: the answers stay held for the sweep.
6. A manager's delete of an answer on an anonymous form takes the same form lock, inside a
   transaction: a release joining that answer's group either ran before (the answer is gone under its
   old id: 404, and the list shows it under its new one) or runs after (the delete removed it, and the
   release never writes it back).

| Question | Answer |
|---|---|
| Does the organiser see an answer at once? | **No, on an anonymous form.** Up to 4 answers wait while the form is open. The responses screen says so: "Réponses en attente : N. Sur un formulaire anonyme, elles s'affichent par groupes de 5, et les dernières à la clôture du formulaire." (`GET /api/forms/:id/held-answers`, managers only, read after the answers). The creation hint says it too. |
| Does a waiting answer count? | Yes: the capacity check and `submissionCount` count it (both counts read in one snapshot), and the one-answer rule holds from the request (the registry). A form it fills takes no more answers, so its tail is released as at a close. |
| What does the respondent get back? | `{ held: true }`, no submission id: an id handed back now would pair the request with the row its batch writes later. |
| When are fewer than 5 answers released? | Once per form, when it stops taking answers, joined to the latest group; afterwards, only when 5 are waiting or the form is archived or deleted. The waiting count is shown to the organiser. |
| What does the database keep of a released held row, or of a joined group written again? | Its old version until vacuum: `form_answers_held` and `submissions` are both vacuumed as soon as a row is gone (migration 178). WAL and backups taken meanwhile are outside this mechanism, as above. |

Tests: `anonymous-answer-batches.integration.spec.ts` (PostgreSQL: the batch is one write no registry
row shares, no instant stored, a joining group written in the same insert in the order asked, the tail
released once, a full form, a delete racing a release moving each answer once, the refusal outside a
transaction, the sweep and `retireForms`, a delete racing a joining release, the rewrite's column
list against the table), the unit specs of the submit and of a failing release during
a manager's action, and `FormsManagerList.svelte.test.ts` (the notice).

## A public form is answered without an account (2026-09-30)

A manager can make a form **public** (`forms.isPublic`, migration 068, switch in "Paramètres
avancés"). Anybody holding its link answers at **`/f/:id`** - no session, no app chrome, no login
redirect (`+layout.ts` lets `/f/` through as it does `/legal`). A member who opens that link is sent
to `/forms/:id`, where the form knows who they are; the share button and the QR code of a public form
hand out the `/f/` address - the forms list and the detail page both through `formSharePath`
(`lib/forms/shareLink.ts`), decided from `isPublic`. A `/forms/:id` link already in circulation for a
public form is answered by the root guard: with no session confirmed, `guestPathForMemberLink` asks the
endpoint the guest page reads (`GET /api/public/forms/:id`, 404 for anything not public) for the
`/forms/<uuid>` shape only, and routes to `/f/:id` on an answer, to login otherwise (logged
`[FormLink]`). `/f/` is deliberately not in the universal-link claim (`appSiteAssociation.ts`): a guest
link opens in the browser; `/forms/*` stays claimed so an installed app gets the guard above.

**Everything follows from a guest having no identity** (the shared option rule
[below](#which-options-rule-each-other-out-one-rule-in-either-order-2026-11-06), then
`assertPublicConfigValid`, refused at save time with a code and shown on the save bar):

| A guest has no... | so a public form... |
|---|---|
| account to grant to | grants no cotisation (refused at save, and `fulfilPayment` refuses it again for a guest row - ERROR, no grant) |
| profile to match | has no `submitCondition` and no question shown by promo, formation or cotisation (an ANSWER condition is fine). A price grid on promo, formation or cotisation IS allowed (owner, 2026-11-06): a guest lands in the "everyone else" group of each such criterion and pays that tier |
| account to charge | still CHARGES (WP-P1, decision PP1): a base price, a grid, option supplements, online payment to the e-mail it types, or cash |
| identity to recognise twice | takes several answers (`allowMultipleSubmissions` is forced on) - identify guests by asking their name or e-mail ([below](#a-guests-name-and-e-mail-when-the-form-asks-2026-11-06)) |

## Which options rule each other out: one rule, in either order (2026-11-06)

The owner found the editor asymmetric: a grid by promo shut "Formulaire public", but switching the
form public FIRST and adding the grid afterwards was accepted - each switch carried its own copy of
the rule. Now **one pure function** decides: `frontend/src/lib/forms/formOptionRules.ts` =
`apps/social-service/src/forms/form-option-rules.ts`, copied byte for byte and held so by the
`declared-duplicates` gate (no shared TS package, as for `answerText.ts`). Each pair is ONE row of
`FORM_OPTION_CONFLICTS`:

- the editor shuts a switch when `conflictsIfEnabled(state, option)` is not empty, whichever of the
  two was on first, and its hint lists every real reason and nothing else (`conflictHint`,
  `formOptionConflict.ts`); the save button runs `formConfigConflicts` before sending;
- the server runs `formConfigConflicts` in `assertFormOptionsCoherent` on create, and on update over
  the form AS IT WILL BE SAVED (the edit merged onto the stored form), and refuses with a 400 whose
  body carries `code`.

| Options | Verdict | Code | Why |
|---|---|---|---|
| anonymous + payment (price, grid, cash, supplement) | refused | `FORM_ANONYMOUS_PAYMENT` | paying names the payer |
| anonymous + cotisation grant | refused | `FORM_ANONYMOUS_COTISATION_GRANT` | a cotisation is granted to an account |
| anonymous + file question | refused | `FORM_ANONYMOUS_FILE` | a file is tied to its uploader |
| anonymous + "Autoriser la modification de la réponse" | refused | `FORM_ANONYMOUS_ANSWER_EDIT` | an anonymous answer names nobody who could reopen it ([changing an answer](#a-respondent-changes-their-own-answer-owner-2026-11-13)) |
| public + restricted audience, or a question shown by promo, formation or cotisation | refused | `FORM_PUBLIC_AUDIENCE` | a guest has no profile to check |
| public + cotisation grant | refused | `FORM_PUBLIC_COTISATION_GRANT` | a guest has no account |
| public + file question | allowed | - | a guest's file, claimed by a secret ([below](#a-guests-file-on-a-public-form-2026-12-17)) |
| public + payment | allowed | - | WP-P1: a guest pays with the e-mail it types |
| public + grid on promo, formation or cotisation | allowed | - | the guest pays the "everyone else" tier |
| public + grid whose every guest cell is unavailable | refused | `FORM_PUBLIC_GUEST_TIER_UNAVAILABLE` | no guest could answer: a public form in name only |
| every other pair | allowed | - | |

**The guest's tier is never a client's number.** `PricingFactsService.build` with no user answers
`NO_CURSUS` and no cotisation without asking anyone, `bucketFor` puts that in `_others` on
every profile criterion, and `submit` prices the cell from those facts
(`forms.service.seat-hold.spec.ts`, "charges a guest the everyone else tier"). The "everyone else"
group always EXISTS - a grid is complete at save (`assertMatrixValid`) - so a guest always has a
cell; what a manager can do is close it, which is why the closed case is refused rather than a rule
"an others tier must exist". A guest cell at **0** is refused by `freeFallbackCells` only when it is the TRUE fallback, "everyone
else" on EVERY criterion with each reachable; a cell naming an option ("Sans repas : 0") is a free
choice and is accepted, and so is a member tier at 0 (the manager's business).
The editor says it under a public form's grid by promo, formation or cotisation: "Les invités paient
le tarif « autres »".

Not in the table, because they read a value rather than two options: a public form forces several
answers on (the editor sets it with the switch), a public form taking cash needs a deadline, and the
free-fallback check above (`assertPublicConfigValid`).

A guest's answer is a `submissions` row with `userId` NULL and its real time (cut to the day when the
form is ALSO anonymous); the responses table names it "Invité". The two routes live in
`PublicFormsController` under `/api/public/forms/` - nginx strips every identity header there - and
the page calls them with plain `fetch`, never `apiFetch`, whose refresh-and-retry is for a session.

**No captcha**: the edge that offered one is gone. Two guards instead:

- **A throttle of 30 answers per minute per visitor** (`ClientIpThrottlerGuard`). Building it found
  that no per-IP throttle here had ever been one: the container nginx overwrote `X-Real-IP` with the
  Docker gateway, so prod logged the bridge gateway's address for every visitor and the existing "20/min per IP" on
  `/api/public/` was 20/min for everybody. The container now takes the client from the host proxy
  (`set_real_ip_from` the private ranges, `real_ip_header X-Real-IP`) and the guard keys on that
  header. A room of guests behind ONE NAT (a school network at an event) shares an address, which is
  why the limit is far above what one person types.
- **A honeypot** field (`website`), off-screen and out of the tab order. A filled one is answered
  `{ ok: true }` like a real answer, stored nowhere, and logged.

**A guest pays (WP-P1, [chantier](../../public-paid-forms-chantier.md))** through the member's
paid path, with `userId` NULL: the same seat lock and 30-minute hold, the same `markPaid`. What a
guest cannot steer, the server sets: a `userId` or `email` in the body is dropped (a name or e-mail the form asked travels in its own fields, [below](#a-guests-name-and-e-mail-when-the-form-asks-2026-11-06)), and the Lydia
return URL is `/f/:id`, never one the client names. `getPublic` is an allowlist (price, currency,
cash, the answer-grid slice) and the submit reply is one too (`toGuestSubmitReply`: the payer page or
"cash owed", never the submission id). A guest's purchase record has `userId` NULL (migration 103);
the association's Achats tab names it "Invité". Both fill pages total with ONE rule,
`lib/forms/fillPricing.ts`.

### A guest's name and e-mail, when the form asks (2026-11-06)

**Widened on 2026-11-16** into the form's respondent fields - the same block, also joining a member's
account fields and asking promo, status and campus: [the respondent's account fields](#the-respondents-account-fields-owner-2026-11-16).

Owner's decisions of 2026-11-06, built for `1.6.6`. **Off by default**: a guest is asked nothing
about who they are. The creator ticks any of **Nom / Prénom / E-mail** ("Demander aux invités",
`GuestIdentitySettings.svelte`, drawn under the "Formulaire public" switch while it is on) - three
independent choices stored as `forms.guestFields` (jsonb, migration 138: a canonical list drawn from
`lastName`, `firstName`, `email`; null asks nothing, and an empty list is stored as null). The
settings advise ticking them on a public form, firmly on one that charges ("Conseillé pour un
formulaire payant : retrouver qui a commandé").

| Rule | Where |
|---|---|
| A ticked field is REQUIRED of a guest; a field not ticked is REFUSED (400 `FORM_GUEST_IDENTITY_NOT_ASKED`), so the columns hold only what the creator asked | `guestIdentityFor` (`apps/social-service/src/forms/guest-identity.ts`), called in `submit` before anything is written or issued; a missing one is 400 `FORM_GUEST_IDENTITY_MISSING` |
| Lengths: a name 100 characters, the e-mail 254 and shaped like one | `GuestSubmitFormDto`, `libs/contracts/form-answers.json` (`maxGuestNameLength`, `maxGuestEmailLength`) |
| A member is never asked, and a member's answer carrying any of them is REFUSED, not stripped (the member DTO declares them so the global `whitelist` cannot drop them silently) | `SubmitFormDto`, `guestIdentityFor(..., 'member')` |
| An anonymous form cannot ask them: refused at save with `FORM_ANONYMOUS_GUEST_IDENTITY`, judged on the form as it WILL be saved (an edit's list, else the stored one) | `judge()` in `assertFormOptionsCoherent`, beside the shared option pairs; not a pair of `form-option-rules.ts`, since the editor never sends guest fields on an anonymous form |
| **The e-mail is never asked twice**: when asked, it is the address Lydia's request goes to (`guestPayerEmail`) and the payment step asks nothing - a second `payerEmail` beside it is REFUSED (400 `FORM_GUEST_IDENTITY_NOT_ASKED`), never dropped; when not asked, the payer address is asked at the payment step and never stored, as before (PP2) | server `guestPayerEmail`; page `payerPromptNeeded`, the "Utilisé aussi pour le reçu Lydia" note under the field while the answer pays online |
| Stored on the answer: `submissions.guestLastName`, `guestFirstName` (varchar 100), `guestEmail` (varchar 254), all nullable; null on every member's answer | migration 138 |
| The fill page draws a "Vos coordonnées" block after the questions, only when the form asks one; a held send scrolls to it; "answer again" empties it (a shared device at an event) | `GuestIdentityFields.svelte`, `routes/f/[id]/+page.svelte` |
| Responses: a guest's row shows the name it gave (else the e-mail) BESIDE its reference and the "Invité" badge - never the name alone, which would pass for an account's | `submitterName` / `guestShownName` (`submissionTable.ts`), `FormSubmissionsTable.svelte`, and the pending-cash list of the association's Formulaires section (`EditFormsTab.svelte`, which named a row by account id alone until 2026-11-07, so a guest paying cash crashed the section into a 500); the manager allowlist (`submission.projection.ts`) carries the three fields |
| Export: a guest's names fill the first/last name columns, and a guest marker column (`labels.guest`, "Invité") holds each guest row's reference, written whenever a row has no account; an "E-mail" column is written when the form asks it, or an answer carries one from when it did (`labels.email`); the grid sheet's buyer is "Marie Curie (Invité 1A2B-3C4D)", else "Invité 1A2B-3C4D" (`guestLabel`) | `exportSubmissions`, `addProductGridSheets` |

**Erasure and retention.** `submissions.guestEmail` is `kept` in `ACCOUNT_ERASURE_COVERAGE`: it is
written only on rows with no account, so no account's erasure can reach it (the names are not
account-shaped columns). They live as long as the answer - the submissions rule: erased one year after
the form closes ([forms-answer-retention](../../forms-answer-retention.md)); a guest's own request is answered by hand, the row
anonymised rather than deleted ([data-subject-requests](../../compliance/data-subject-requests.md#a-guest-with-no-account-a-public-forms-answer-register-c8)).

**Older clients (P3-4 of the review of #3096).** The export's word list gained `email` and `guest`
(the guest marker column, each guest row's reference beside the name it typed, so a typed name
never reads as an account's). As with `file` before it, the server refuses an export that would
write one of those columns without its word - so a store build older than `1.6.6` gets a 400 when
it exports a form holding a guest's answer (the `guest` column) or asking the e-mail. Updating the
app is the fix; no default word is substituted ([`export-labels.ts`](../../../../apps/social-service/src/forms/export-labels.ts)). Register C8 and the privacy
policy say so. Tests: `forms.service.guest-identity.spec.ts`, `guest-identity.integration.spec.ts`
(migration 138 applied twice, the stored columns, the Lydia address), `guestIdentity.test.ts`,
`GuestIdentitySettings.svelte.test.ts`, `routes/f/[id]/page.guestIdentity.svelte.test.ts`,
`FormResponsesPanel.svelte.test.ts`.

### At most three answers waiting per visitor (WP-P3, decision PP5)

A guest's paid answer holds a seat while it waits (30 minutes online, until the cash deadline in
cash), and a public form takes any number of answers from one link - so one script could fill an
event with answers nobody pays. `submit` refuses a visitor's FOURTH waiting answer on a form with a
429 `GUEST_PENDING_LIMIT` (`guest-visitor.ts`, worded by `paymentRefusal.ts`).

- **Counted from the rows, under the form's seat lock**, like the capacity count: a guest's paid
  answer carries `guestVisitorKey` (migration 105) and the count is its rows still WAITING - an online
  one within its hold (`livePendingWhere`), a cash one not validated. A paid, cancelled or expired
  answer frees its place at once, with no job.
- **A cash answer has a deadline, always**: a public form that accepts cash is refused without
  `cashPaymentExpiryDays` (at publication and on every edit; the editor says so under the field).
  An edit that sends an explicit `null` is judged on that null, since that is what it saves. A form
  that charges nothing is not asked: it never reaches cash, so a cash flag left over from when it
  charged is not read (`chargesMoney`). Without a deadline, an unpaid cash answer would hold its seat and its visitor's place for ever, and three
  of them from one shared network would shut that network out of the form.
- **The visitor is its address** (`clientAddress`, the `X-Real-IP` nginx sets - the throttle's own
  key, one function for both). An IPv6 address counts as its **/64** (`visitorNetwork`): a host is
  routinely given a whole /64 and picks its address in it at will, so keyed on the full address one
  visitor would be 2^64 visitors to the throttle and the ceiling. An IPv4-mapped address is its
  IPv4. The key is never the address: an HMAC-SHA256 of the form id and
  the address (keyed, because a plain hash of 32 bits is reversed by trying them all; per form, so
  two forms' rows cannot be joined). Its HMAC key is DEDICATED: HKDF-SHA256 of `INTERNAL_SECRET`
  under the label `canari:guest-visitor-key:v1` (`guestVisitorHmacKey`), never the raw secret, which
  authenticates calls between services. No secret, no key: `submit` throws rather than store an
  unkeyed hash.
- **Kept only while it counts**: `forgetSettledGuestVisitors`, in the 5-minute expiry tick (its own
  `try`), clears the key of every answer no longer waiting. Register row C8 and the privacy policy
  say so.
- **The paid path keeps the free path's guards**: the honeypot drops a paid answer before any row or
  payment, and the route keeps `ClientIpThrottlerGuard` at 30 per minute (both asserted in
  `public-forms.controller.spec.ts`).
- **Known cost**: guests behind ONE address (an event hall's network) share the ceiling - three
  can wait to pay at once, the fourth waits a moment or pays later. Not measured ("to evaluate" in
  PP5).
- **Known cost, kept on purpose**: a filled honeypot answers `{ ok: true }`, which on a PAID form a
  bot can tell from a real reply (no payer page): the honeypot catches form-fillers, it does not
  deceive them. Making the two identical was weighed and refused (2026-10-22): a real online reply
  carries Lydia's payer page, which exists only once a payment request was created AT LYDIA - for a
  bot, to an e-mail it typed, which would make the honeypot a relay of Lydia's e-mails - and a forged
  URL is found out by fetching it. A bot that compares replies also reads past a hidden field, so
  the ceiling and the throttle, not the honeypot, are what bound it.

### The guest's return from Lydia: a receipt, not an id (WP-P2) - A SECURITY SURFACE

A member's return page (`/forms/success`) is authorised by the session; a guest has none, and the
submission id is no proof (it travels in URLs and logs). So `submit` mints a **receipt** for each
guest answer paid online (`guest-receipt.ts`): 32 random bytes, handed out ONCE in the Lydia return
URL `/f/:id/receipt?receipt=...`, stored only as their SHA-256 (`submissions.guestReceiptHash`,
migration 104, `select: false`). Cash needs none: the guest reads the reference on the page that
sent the answer.

- **The receipt is the only key.** `POST /api/public/forms/receipts/confirm` (receipt in the BODY,
  out of access logs) finds the row by the hash and by nothing else. A malformed receipt, an unknown
  one, a submission id or a leaked hash all answer the same 404 (`GUEST_RECEIPT_NOT_FOUND`), with no
  provider read.
- **It confirms as the member's return does**: `confirmPayment`, Lydia read server to server about the
  row's OWN request. Nothing else in the URL is read, so a forged return never marks a row paid; a
  receipt replayed after settlement only reads (no provider call, no second record). The verified
  callback settles a guest row on its own, with no return at all.
- **The answer is an allowlist** (`GuestReceiptView`): reference, form id, amount, currency, status,
  the provider state read on this call - never the submission id.
- **Throttled per receipt** (`GuestReceiptThrottlerGuard`, keyed on the HASH) at the member's
  `CONFIRM_PAYMENT_PER_MINUTE`; anything that is not receipt-shaped counts on the visitor.
- **The reference** ("1A2B-3C4D") is the id's first eight hex digits (`guestReference`). It grants
  nothing; the organiser's responses table files a paying guest under it (`toManagerView`'s
  `reference`), so the guest quotes it and the organiser finds the row. No e-mail is sent (PP2).
- **The receipt stays in the URL, ON PURPOSE**: it is the link the guest reopens while the payment
  confirms (PP2), so the page does not strip it (`history.replaceState` would leave a guest who
  closes the tab with nothing). What it would leak is cut where it is cheap (2026-10-22):
  - the front nginx's access log drops the receipt route's query (`/f/<id>/receipt?query-redacted`,
    the `$logged_request_uri` map in `Dockerfile.frontend`, asserted by
    `access-log-redaction.test.mjs` and run against a real nginx);
  - every `/f/` page is answered with the HEADER `Referrer-Policy: no-referrer` (the
    `$capability_referrer_policy` map, sent by `@ssr` and `@app_shell`, asserted by
    `static-headers.test.mjs` and run against a real nginx), so the page's own requests - its
    chunks, the confirm call, the retry link - do not carry the URL into that log's referer field.
    It has to be a header: the page boots on the client, so its first chunk requests leave before
    a `<meta>` could apply. The page still carries the `<meta>` for a shell served without that
    header (a dev server).
- **Residual risk, stated**: the receipt stays in the guest's browser history, in Lydia's copy of
  the return URL, and in any proxy in front of this container that logs full URLs (outside this
  repository's control). It does not expire. What bounds it: it only READS one answer's reference,
  amount and status, and asks Lydia about that answer's own request (throttled per receipt); it
  cannot pay, cancel, edit or reveal the answers, the payer or the submission id.

Both return pages share one poll (`lib/forms/paymentReturnPoll.ts`). Each attack above is an
integration test on a real Postgres (`guest-payment.integration.spec.ts`), with its mutation control
written beside it.

**What a priced answer may say (2026-10-22, `answer-options.ts`), for members and guests alike** -
the price is only as good as the answer it is computed from:

- **A visible question that decides a price** - one the grid prices on, or one whose options carry
  a supplement - accepts only its own declared options:
  - one id for a single choice or a dropdown, a list without duplicates for a multiple choice;
  - anything else is a 400: an unknown id would match no group and no supplement, and land on the
    "everyone else" price while reading as the choice it names.
- **The question's TYPE says whether its options charge**: only a single choice, a multiple choice
  or a dropdown. A question turned into a matrix keeps its old options as columns; its answer is an
  object that never charged, so it is not judged, and the editor stores those columns at no price
  (`itemsPayload.ts`).
- **Two questions never share an id** (`assertUniqueItemIds`): every reader resolves a question by
  its id, and two readers resolving a duplicate differently would judge one question and price
  another.
  - **When it applies:** at create, and on an edit whose questions' ids differ from the stored ones
    (a question added, removed, reordered or re-identified). The refusal names both questions, by
    position and label, so the organiser can fix them.
  - **What it never blocks:** a duplicate ALREADY STORED never blocks an edit that leaves the ids as
    they are - a title, a deadline, closing the form. The edit page resends the whole list on every
    save, converted for the API (`itemsPayload.ts`), so the list is compared by its ID SEQUENCE,
    never byte for byte.
  - **What that costs:** an edit that changes a duplicated question's CONTENT but keeps its id is
    not refused either; the next change to the ids is.
  - **It depends on no count.** For the record, a read-only count on 2026-10-22 (one SELECT over
    `forms.items`, no write) found NO form holding two items with one id: 0 of 8 on production, 0 of
    1 on dev. The guard would therefore have refused no stored form either way.
- **The stored answer is the priced one.** The answer to a question the submitter did not see
  (`visibleItemIds`) is neither charged nor required, and it is no longer stored either, nor is its
  file attached.
- **A public form that charges cannot leave the reachable "everyone else" cell at 0** (the one where
  every criterion is "everyone else"; a named option at 0 is accepted)
  (`freeFallbackCells`, checked at publication and on every edit of a public form). That cell is
  reached when a priced question can be skipped (not required), hidden (it has a condition), or
  answered with an option no group holds. The manager prices that cell or marks it unavailable; a
  required, unconditional question whose every option is grouped never reaches it, so a 0 there is
  accepted.

## The respondent's account fields (owner, 2026-11-16)

**The decision.** An organiser chooses, PER FORM, which of the respondent's fields are joined to each
answer: "Nom", "Prénom", "Promo et formation", "Statut élève / personnel", "Campus" (and, on a public
form, a guest's "E-mail", as before). Each is optional. The respondent sees, before sending, which
fields will reach the organiser; the organiser reads them as columns of the responses list and of the
XLSX export, with a filter by promo, formation and status. Whoever the form cannot read from an
account - a guest on a public form, any respondent of an anonymous form - is ASKED the fields instead,
as a guest's name was asked since 2026-11-06.

**Principle 1 of the charter ("Vos messages sont à vous", [docs/principes.md](../../../principes.md):
"chaque donnée que nous gardons est déclarée").** Nothing about a respondent leaves their account
unless the organiser ticked it AND the respondent was told before sending; the default is what every
named form already showed (the two names), so no form starts transmitting more than it did; an
anonymous form joins nothing from the account and never asks a name or an e-mail. Register C8 and the
privacy policy name the fields.

**Built on the guest block, not beside it** (owner, 2026-11-16: *"Il y a déjà ça, c'est à
améliorer"*). The editor's "Demander aux invités" became **"Qui a répondu"**
(`GuestIdentitySettings.svelte`, drawn on every form now, not only a public one): ONE set of boxes,
saved as the two lists the server keeps (`respondentSettingsPayload`,
`frontend/src/lib/forms/respondentFields.ts`):

| Column | Holds | Read for |
|---|---|---|
| `forms.respondentFields` (migration 174, jsonb, default `["lastName","firstName"]`) | what is JOINED from the account: `lastName`, `firstName`, `cursus`, `status`, `campus` | a member of a NAMED form; on an anonymous form stored `[]` or `['cursus']` and read so (`joinedAccountFields`, [2026-11-21](#an-anonymous-form-may-read-the-cursus-from-the-account-owner-2026-11-21)) |
| `forms.guestFields` (migration 138, same column, wider list) | what is ASKED: a guest's `lastName`, `firstName`, `email`, and the declared `cursus`, `status`, `campus` | a guest on a public form; EVERY respondent of an anonymous form (declared fields only) |

| Form | Offered boxes | A member | A guest |
|---|---|---|---|
| named, not public | names, promo / formation, status, campus | joined from the account, listed in the notice | - |
| named, public | the same and the e-mail | joined (the e-mail is a guest's: Canari keeps none for a member) | asked, each required |
| anonymous | promo / formation, status, campus, and the box "lue sur le compte" (cursus only) | ASKED, declared; the cursus READ from the account when the box is ticked (2026-11-21) | asked, declared (a guest has no account) |

**The snapshot** (`submissions.respondentIdentity`, migration 174,
`apps/social-service/src/forms/respondent-identity.ts`): `{ source: 'account' | 'declared', lastName?,
firstName?, cursus?: [{promo, formation}], status?: ('student'|'staff')[], campus?, fromAccount?: ['cursus'] }`, holding only the
fields the form joined or asked. For a member of a named form the values are read from the ACCOUNT AT
SUBMIT TIME, never from the request: a member's body carrying a declared field is refused
`FORM_GUEST_IDENTITY_NOT_ASKED`. **Where they are read decides what the submit depends on** (lead,
2026-11-16: the default path makes no cross-service call):

- **The names and the campus** come from the `users` table social-service shares with core-service
  (`FormsService.sharedAccountFields`, read as the responses list always read names). The default form
  (the two names) therefore submits with core-service down or older than this release; an account the
  table does not hold is joined empty, accused.
- **"Promo et formation" and the status** come from core-service (`joinsNeedCore`,
  `PricingFactsService.accountIdentity` -> `GET internal/users/:id/respondent-identity`, an
  `INTERNAL_SECRET` route beside the pricing one), and only when the form ticks one of them. Their
  columns (`cursus`, `promo`, `formation`, `posts`) ARE in the shared table; what is not is the RULE:
  every cursus is `cursusViewsOf` (D32, the well-formed entries plus the legacy promo / formation pair),
  the one reconciliation pricing reads too, and the status is derived from it. A second spelling here
  could list a promo the same person is not priced by. That read fails CLOSED (503, retry - the client
  words it "réessayez dans un instant", the form kept): an answer stored without the fields its form
  joins would say less than the form says it does; a typed 404 (`RESPONDENT_UNKNOWN`) is an answer
  (joined empty, accused), a 404 without it is a core-service older than the route
  (`RESPONDENT_CORE_BEHIND`), which only a form ticking a cursus or a status can meet. A form joining nothing reads nothing and stores
`{ source: 'account' }`, so a NULL snapshot means one thing only: an answer given before 174, whose
names are read live, as every answer's always were (`respondentNames`, `legacyNameIds` - no backfill,
no fallback: the NULL is the row's era). A payment retry that reuses its row re-reads the snapshot with
the new submit; a respondent's own edit of their answer (`editAnswer`) keeps it.

- **Promo et formation** is EVERY cursus (D32's `cursusViewsOf`, the one reconciliation pricing
  reads), so a person in two cursus shows both ("2024; 2022" / "ICM; Autre" in the export).
- **Statut** is derived, not a claim: a cursus makes a student, a post EMSE or ME makes staff, both
  at once possible (D1). An `ALUMNI` post alone is neither since the owner's decision of 2026-11-24
  (`holdsStaffPost`, the ONE staff definition the audiences read too,
  [staff is a post](../../institution-reach.md#who-is-a-student-who-is-staff)); a
  form snapshot taken before keeps the status it was answered with. **Canari reads no `school_status` claim, and needs none**: the
  "Personnel de l'école" choice became an EMSE post in the MiConnect profile (D27), which the sign-in
  stores in `users.posts` and replaces wholesale at every sign-in, so a post that disappears at the
  provider clears here too ([profiles-and-access](../../profiles-and-access.md)).
- **Campus** is `users.campus`, the person's own choice at enrolment (D6).
- **Declared** values are judged by `declaredIdentityFor`: every asked field required
  (`FORM_GUEST_IDENTITY_MISSING`), an unasked one refused (`FORM_GUEST_IDENTITY_NOT_ASKED`); a
  formation of the spaces' list with an entry year (1900..2100), or `none` (no cursus - staff) with
  none; a status `student` / `staff`; a campus of the two.

**The respondent notice** (`RespondentNotice.svelte`, member fill page): "Transmis à l'organisateur
avec votre réponse : Nom, Prénom, Promo et formation", from the form's `respondentFields` as
`GET /forms/:id` serves them (read as the submit reads them). The declared fields are drawn by
`DeclaredIdentityFields.svelte` ("À propos de vous") on `/f/:id` and on an anonymous form's fill page,
whose hint says the answer stays anonymous.

**The organiser.** `getSubmissions` serves `respondentIdentity` (the manager allowlist,
`submission.projection.ts`) and names a member by the snapshot; the responses list draws a column per
kept field after the name (`identityColumnsOf`, the server's rule mirrored: a field joined or asked
now, or carried by an answer from when it was) and, when promo / formation or status is kept, three
pickers filtering by them - promo and formation judged on ONE cursus entry together, as a price is.
The export writes "Promo", "Formation", "Statut", "Campus" in the client's words
(`ExportLabels.identity`); a store build older than the account fields sends none and gets the
columns in the default French words, logged `[LEGACY]`, never a refusal
([legacy-compatibility](../../legacy-compatibility.md#removal-once-minclientversion-passes-the-release-carrying-the-account-fields---an-export-asked-without-identity-words-2026-11-16)).
An answer from a build older than `1.7.0` to a form that asks declared fields (it cannot draw them, and
names its build on a submit through `X-Canari-Client-Version`) is taken without them and marked
`notDeclared`, read "Non déclaré" by the organiser
([legacy-compatibility](../../legacy-compatibility.md#removal-once-minclientversion-passes-170---an-answer-from-a-build-that-cannot-draw-the-declared-questions-2026-11-16)). Account
erasure clears a member's snapshot with the rest of the answer (`account-erasure.ts`).

**Reversible choices taken without the owner (2026-11-16), each a one-line change:**

1. **An anonymous form never asks a name or an e-mail**, even ticked: the decision says its fields
   are asked instead, but asking a name would break the promise the form makes
   (`FORM_ANONYMOUS_GUEST_IDENTITY`, unchanged). Promo, status and campus are asked.
2. **One set of ticks for members and guests.** A public form saved before this joined the member's
   names and asked guests only what was ticked; the editor opens on the union, so its next save also
   asks GUESTS the names if they were not asked. Unticking them stops both.
3. **The e-mail stays a guest's field**: Canari keeps no e-mail for a member, so a member is never
   asked it and it is not offered on a named form that is not public.
4. **Declared fields are required once asked**, like a guest's name; "Aucune (pas de cursus)" answers
   the promo for someone who has none.
5. **The notice lists the fields, not their values.** The values would cost a core-service read on
   every page open; the decision asks which fields.

**Rollout.** Migration 174 is additive (two columns, a constant default, no UPDATE - not held). An
unpublished revision open when it runs is told once that the form changed since it ("Publier quand
même"), as with 166: the fingerprint covers every column. An older editor's save is humoured
([legacy-compatibility](../../legacy-compatibility.md#removal-once-minclientversion-passes-the-release-carrying-the-account-fields---a-form-editor-that-sends-guestfields-alone-2026-11-16)).

Tests: `forms.service.respondent-identity.spec.ts` (the rule; the member snapshot read from the
account, a declared field from a member refused, nothing read when nothing is joined, a default form submitting with core-service down (names and campus from the shared table, core reached only for a cursus or a status); an anonymous
member and a guest asked, refused until they answer; the create default; the export's columns in the
client's words, a pre-174 answer named live, an older client's export in the default words and its
answer taken "not declared"),
`internal-users.controller.spec.ts` (the core route), `api.clientVersion.test.ts` (both submits name the build), `respondentFields.test.ts` (the editor's two
lists, the declared values, the columns, cells and filter), `GuestIdentitySettings.svelte.test.ts`,
`RespondentNotice.svelte.test.ts`, `DeclaredIdentityFields.svelte.test.ts`,
`FormResponsesPanel.svelte.test.ts` (the columns and filters).

## An anonymous form may read the cursus from the account (owner, 2026-11-21)

**The decision** (owner, 2026-11-21, asked whether an anonymous form could have "Promo et formation"
certified: *"Oui, en option, avec avis"*). On an anonymous form the organiser may tick a box, **"Promo
et formation lues sur le compte (certifiées)"**, beside "Promo et formation". A member then does not
answer that question: the server reads their cursus from the account (core-service `respondent-identity`,
the same `cursusViewsOf` rule as the named form) and the fill page tells them *before sending*, naming exactly what goes with the
answer - "Votre réponse reste anonyme : elle ne porte pas votre nom. Ce qui part avec elle : Promo et
formation, lues sur votre compte, et Statut, que vous indiquez vous-même" (`RespondentNotice`, its
`anonymous` wording, the declared fields of `askedOfMember` included; never "seules"). It is **opt-in**; the default form and every stored one are unchanged.

**Principle 1 of the charter** ([docs/principes.md](../../../principes.md), "chaque donnée que nous
gardons est déclarée"): the join is ticked by the organiser AND announced to the respondent first; a
build that cannot announce it is never joined (below). **Nothing that names the person is joined on an
anonymous form**: not the name, not the status, not the campus (status and campus stay declared when
asked), and the row keeps no `userId` (`form_respondents` is unchanged - the one-answer-per-account
guard). The register (C8) and the privacy policy name the exception.

**Small groups can re-identify, and EVERY cursus is read** (owner told, 2026-11-21): in a form
answered by ten people, "2024 ISMIN" may be one person. The join keeps **every** cursus of the account
(`cursusViewsOf`, as a price reads it), so a person with several reveals all of them; a declared answer
would let the person pick one. Decision: keep every cursus - nobody has two today, and a rule picking
"the" cursus would be a second spelling of the pricing one. The editor says both under the box ("une
personne qui en a plusieurs les révèle toutes", "dans un petit groupe, une promo et une formation peuvent
suffire à reconnaître la personne") and the organiser decides. Nothing here suppresses small cells; that
would be a separate decision.

**What the choices are, and why** (each a one-line change):

1. **ONE FIELD, ONE SOURCE, PER RESPONDENT.** The editor saves the box as `respondentFields: ['cursus']`
   and the cursus stays ticked in `guestFields` (a guest has no account and is asked it, `declared`).
   `askedOfMember` (server and client) removes the cursus from what a MEMBER is asked, so a declared
   cursus from a member is refused `FORM_GUEST_IDENTITY_NOT_ASKED` - the cursus is never joined AND
   declared for the same person. **The box implies the chip** (iPhone, `1.7.3-alpha.4`: the box ticked alone
   was dropped at save with nothing said): ticking the box ticks "Promo et formation" with it, unticking
   "Promo et formation" unticks the box (`coherentChoices`), the note under the box says so, and
   `respondentSettingsPayload` asks the cursus whenever the box is in the set - so the editor never shows
   a tick the save does not keep.
2. **The snapshot's `source` is per snapshot, so a mixed one says which key is the account's.** A member
   whose form joins the cursus only: `{ source: 'account', cursus }`. A member whose form also asks status
   or campus: `{ source: 'declared', status, campus, cursus, fromAccount: ['cursus'] }` - `source` names what
   the respondent typed, `fromAccount` the keys the account certified. A guest: `{ source: 'declared', cursus }`,
   no `fromAccount`. A reader that ignores `fromAccount` still reads the right values (the columns read keys).
3. **Typed refusals, mirrored.** Two pairs of the shared option rule (`formOptionRules.ts`, byte-copied in
   `form-option-rules.ts`, the editor never produces either - its sentences word the refusal):
   `FORM_ANONYMOUS_ACCOUNT_FIELDS` (`joinsAccountBeyondCursus`) refuses an anonymous form SAVED with
   `respondentFields` naming anything but `cursus`; `FORM_ANONYMOUS_CURSUS_NOT_ASKED` (`joinsCursusUnasked`)
   refuses one that joins the cursus without ASKING it - a guest has no account and would never be asked.
   Both are judged on the form as it WILL be saved (an edit merges onto the stored one), on create and
   update alike. An ABSENT list is not the first: the create default (the two names) is normalised away.
   **When a draft's anonymity changes in a save that sends no `respondentFields`, none is stored** (`[]`): a
   named draft's cursus must not become a join on an anonymous form nobody ticked.
4. **An older build is never joined** (`predatesAnonymousCursusJoin`, floor `1.7.3`,
   [legacy-compatibility](../../legacy-compatibility.md#removal-once-minclientversion-passes-173---an-anonymous-form-that-reads-the-cursus-from-the-account-seen-by-a-build-that-cannot-announce-it-2026-11-21)):
   it cannot tell the member, so it is asked the cursus as before, and its editor's save turns the
   join into "asked" (the safe direction, never a silent leak). The fail-closed rule is the named
   form's: core-service down is a 503, an unknown account is joined empty and accused.
5. **The admission route stays out of the profile** (owner, 2026-11-21): "Classique / Fusion / AST" is NOT
   a profile field and NOT joined; it is a question the organiser asks in the form, declared like any
   answer.

6. **A MEMBER IS JOINED ONLY TO WHAT THEIR PAGE ANNOUNCED** (review, 2026-11-21, principle 1; named
   forms too). The fill page sends the account fields it displayed (`announcedFields`, the served
   `respondentFields`); the server compares them with the form's join AT SUBMIT and, on any difference,
   refuses `FORM_RESPONDENT_FIELDS_CHANGED` before reading the account or writing a row. The page reads
   the form again, keeps what the member typed, and the notice now shows what will go; the member sends
   again. Without it an organiser ticking a box on a live form would join a member who never saw the
   notice. A build announcing nothing (older than `1.7.3`): on an anonymous form it is never joined; on a
   NAMED form it is joined as before, logged `[LEGACY]`
   ([legacy-compatibility](../../legacy-compatibility.md#removal-once-minclientversion-passes-173---an-anonymous-form-that-reads-the-cursus-from-the-account-seen-by-a-build-that-cannot-announce-it-2026-11-21)).
7. **The Source of a cursus is never mixed silently** (review, 2026-11-21). Once any answer of an
   ANONYMOUS form carries a cursus read from the account, the responses list and the XLSX export add a
   **"Source"** column after "Formation" (`showsCursusSource`, `cursusSourceOf`), per row, "compte" or
   "déclaré" in the client's words (`identity.source`, `sourceAccount`, `sourceDeclared`; a build sending none
   gets the French ones). A per-row column rather than a suffix, because the export splits promo and
   formation into columns and a suffix would break the filter on them. Named forms keep their columns.
8. **No log line pairs a person with an anonymous form** (review, 2026-11-21; Nest's default logger
   emits debug in production). On an anonymous submit social-service names the form as "an anonymous form"
   (`formTag`, `identityFormId`: the "priced on" line, the audience, grid and file refusals, the identity
   refusals and the [LEGACY] lines) and the account read (`accountIdentity` with `{ anonymous: true }`) says
   "an anonymous respondent" - no short id of either. core-service's debug line for that read carries no id (its miss warning keeps it: that one is the
   accusation), and the profile read for an audience criterion takes the same `{ anonymous }` context.
   No service log line names the account or the form on this path. **The HTTP access log no longer
   holds the pair either** (2026-11-23): both submit routes are logged as `/api/forms/redacted/submit`
   and `/api/public/forms/redacted/submit`, and the `/api/ws` line drops its whole query (the `userId`
   included) - [nginx](../../infrastructure/nginx.md#the-access-log-never-records-a-token). Not inspected: the review-cohort check. The row itself is never tied to
   an account (`userId` empty; register C8). Pinned by the log test of the anonymous join in
   `forms.service.respondent-identity.spec.ts`.
9. **Every cursus is read, and the organiser sees where each value came from** - the notice and the privacy
   policy say both, in the respondent's words.
10. **A draft that switches anonymity without sending `respondentFields` stores `[]` - in BOTH directions.**
   Anonymous to named loses the join the draft held (a named form joins the two names only if the editor
   sends them, as it always does); named to anonymous loses a named draft's cursus. Tested both ways.

Tests: `forms.service.respondent-identity.spec.ts` ("an anonymous form that reads the cursus from the
account", the rule, the create, both refusals on create and update, the draft's anonymity switch, the
announced fields, core-service down: 503 with no transaction opened, the Source column),
`respondentFields.test.ts`, `formOptionRules.test.ts`, `GuestIdentitySettings.svelte.test.ts`,
`RespondentNotice.svelte.test.ts`, `page.respondentJoin.svelte.test.ts` (the fill page hides the cursus
question and draws the notice; a form changed between load and submit is refused, read again with the
typed answers and declared values kept, and sent; a reload that fails says "rechargez la page").

### A question the form already answers (owner, 2026-11-23)

A registration form asked "Nom", "Prenom", "Adresse mail" and "Promo" while it already transmitted the
names from the account, so respondents typed twice what the organiser receives. `FormQuestionsSection`
now draws a NON-BLOCKING note under a question whose title equals (case-, accent- and trailing-
punctuation-folded, from a short synonym list per field, nothing fuzzier) a field the form transmits
with every answer: `identityDuplicate.ts`. "Transmitted" is read from the editor's LIVE ticks through
`respondentSettingsPayload`, so unticking a field clears the note at once; an anonymous form never
transmits a name or an e-mail (so "Nom" is not flagged there), and on a public form a field counts only
when members and guests both give it (an e-mail only a guest is asked still has to be typed by a
member). Tests: `identityDuplicate.test.ts`, `FormQuestionsSection.identityDuplicate.svelte.test.ts`.

## A respondent changes their own answer (owner, 2026-11-13)

A per-form switch, **"Autoriser la modification de la réponse"** (`forms.allowAnswerEdit`, OFF by
default, migration 166), lets a respondent WITH AN ACCOUNT reopen their own answer and change it.
The owner's decisions are final; the reasons below are why the code holds them.

**Who and when.**

- Only the account that wrote the row. A guest's row (`userId` NULL) is nobody's, so a guest is
  never offered it; on an ANONYMOUS form the switch is shut (`FORM_ANONYMOUS_ANSWER_EDIT`, one row of
  [the option rule](#which-options-rule-each-other-out-one-rule-in-either-order-2026-11-06), on both
  sides) and a stored `true` beside `anonymous` is refused at the edit anyway (`FORM_ANSWER_EDIT_OFF`).
- Only while the form is OPEN: after `opensAt`, before `closesAt`, not closed by hand
  (`assertFormOpen`, the submit's own check: `FORM_NOT_OPEN_YET` / `FORM_CLOSED`).
- Only a row that IS an answer (`answerHoldingWhere`: paid, free, a live pending one, pending cash,
  paid over capacity). A cancelled, expired or refunded row is `FORM_ANSWER_NOT_EDITABLE`.
- Another person's row answers exactly what an absent one does: 404 `FORM_ANSWER_NOT_FOUND`.

**The price is never moved by an edit - the LOCK RULE** (`apps/social-service/src/forms/answer-edit.ts`,
`editLockedItemIds`). No top-up and no partial refund exist, ever. So every question that can change
what is charged is LOCKED:

- a priced grid (`product_grid`): its quantities are the order;
- a question the price grid divides on (an `answer` criterion of `priceMatrix`);
- a choice question with an option supplement (`decidesPrice`; the TYPE decides, as at submit);
- CLOSED UNDER VISIBILITY: every question whose answer shows or hides a locked one (`showIf.answer`
  or the legacy `dependsOn`), transitively - hiding a priced question drops its supplement or moves
  the person to the "everyone else" cell, a price change made one question away;
- **the lead's REVERSIBLE decision (2026-11-13)**: once the answer's cotisation was GRANTED
  (`cotisationGrantedAt`), the question that decides admission on a granting form (the ANSWER
  criterion of `submitCondition`) is locked too, like a price. No question chooses the tier itself
  today (the tier is the form's `cotisationVariantKey`), and every granting form charges, so its
  priced questions are locked already; this line only closes "change the answer that let me buy".
  To reverse it, drop the `grantMade` branch in `editLockedItemIds`.
- **the lead's REVERSIBLE decisions (2026-11-13), what the ROW says**: the lock set of an answer is
  today's rule UNITED with every question the row recorded of its price (`rowLockedItemIds`, closed
  under visibility like the rest): the `itemId`s of its stored `lines` (migration 137), and its
  SNAPSHOT `submissions."priceLockedItemIds"` (migration 166), written by `submit` - and by a retry
  that re-prices the row - with the questions today's rule says the price depends on at that moment
  (`priceSnapshot`). So a grid unpriced, or a supplement REMOVED, after answers were priced with it
  still locks its question on those rows (`answer-edit.integration.spec.ts`, "keeps a question
  locked on a row priced with its supplement, after the supplement is removed"). **The residual, for
  rows written before migration 166 only** (snapshot NULL): today's rule and `lines`, so a supplement
  removed after such a row was priced unlocks that question there - the answer may then disagree
  with `totalPaid`, never the money with what was charged. To reverse: drop the third argument of
  `editLockedItemIds` (and stop writing the snapshot).

**When does the lock start - the unpaid-but-requested decision.** The owner preferred "locked as
soon as a payment request exists". The rule is STRICTER: the price-affecting questions are locked
on EVERY answer from the moment it is sent - paid, pending online, pending cash, AND free. Why:
re-pricing a free answer would read TODAY's profile and grid (a promo or a cotisation acquired since,
a cell the manager changed), and an edit from a 0 EUR cell to a paid one would be a top-up - the one
thing that may not exist. One rule for every status is also one rule a reader can predict. A free
answer to a form whose priced questions are all 0 EUR still has them locked; the hint in the editor
says so.

What an edit therefore NEVER writes: `totalPaid`, `lines`, `priceLockedItemIds`, `paymentStatus`, the payment ids, the
seat, the cotisation grant. It never reaches the payment provider.

**The server enforces it; the client only draws it.** `FormsService.editAnswer`
(`PUT /api/forms/:id/submissions/:submissionId/answers`, body `{ answers }`):

1. the switch, anonymity, openness, the answer sizes (`assertAnswerSizes`, the submit's own);
2. `judgeEdit`, outside the locks (the profile read may call core-service): grid answers normalised;
   a locked question SENT with a different value is 409 `FORM_ANSWER_LOCKED` naming it (a locked one
   repeated or omitted is fine - the stored value is carried); then the submit's own checks over the
   merged answer: the ANSWER half of `submitCondition` only (who the person is - promo, formation,
   cotisation - was judged when they answered, and a form selling a cotisation with `notCotisation`
   would otherwise refuse every buyer's edit once they hold it), declared options on the editable
   questions, `required` on the editable ones (`FORM_ANSWER_MISSING`), and an answer the person
   cannot see DROPPED as at submit - except a locked one, which is what was priced and stays whatever
   their profile says today;
3. the write, in ONE READ COMMITTED transaction: `lockFormSeats` (the form row, `FOR UPDATE`), then
   the submission row `FOR UPDATE` - the order `submit` and `markPaid` take them. The row is re-read
   there; ownership and `answerHoldingWhere` are checked again; every locked answer is compared with
   the row AS IT IS NOW (`sameAnswer`: empty spellings equal, a multiple choice a set, a grid by its
   non-empty cells), so a retry, a payment or a grant committed meanwhile refuses rather than
   overwrites; then `answers` and `editedAt = now()` - nothing else.

**Version skew.** The client always offers the switch and "Modifier ma réponse" and asks the routes below
(the capability gate was retired with the 1.12.0 floor, [legacy-compatibility](../../legacy-compatibility.md#entries-1120-retires-the-floor-raise-of-both-estates-2026-12-21)); an editor
older than the switch saving a form keeps the stored value.

`GET /api/forms/:id/my-answers` lists the caller's rows that may be changed, newest first, each with
its `lockedItemIds`; empty when the switch is off, the form anonymous or not open. The fill page
reads it, offers "Modifier ma réponse" under the sent answer (or a "Vos réponses" list on a form
taking several answers - each is changed separately), draws the locked questions disabled with one
line ("Fixe le prix payé : ne peut plus être modifiée."), hides the order bar, the payment choice and
the total, and sends the visible answers LESS the locked ones (`editedAnswers`, `fillAnswers.ts`) -
re-sending them through a read-back that might spell them differently would only risk a false 409.

**Capacity.** The model has ONE cap, `maxSubmissions`, counted in answers; there is no per-option
capacity. An edit keeps the same row, so it keeps its seat and never takes a second one: a full form
still lets its respondents change their answers, and the form lock is taken anyway so an edit is
serialised with every submit and payment. Never a second row: the single-answer guard and
`hasSubmission` read the same row as before.

**Files.** A new file id in a FILE answer is claimed as at submit (`FormFilesService.attach`, which
checks its uploader); a kept one is not claimed again, so its retention keeps counting from its first
claim. A REPLACED file stays attached to this answer and goes with the existing purge
(`fileRetentionDays`): no orphan, no early deletion.

**What managers see.** `submissions.editedAt` (null until a first change; no history kept) is in the
responses list as "modifiée le <date>" under the answer's date, and in the XLSX export as a "Modifiée
le" column - present when the form allows changes or any row was changed. No notification.

**The codes** (`libs/contracts/form-answers.json`, exported by `answer-bounds.ts`, worded by
`formCodeMessage` on the client): `FORM_ANSWER_EDIT_OFF` (403), `FORM_ANSWER_LOCKED` (409, with
`itemId`), `FORM_ANSWER_NOT_EDITABLE` (409), `FORM_ANSWER_NOT_FOUND` (404); and
`FORM_ANONYMOUS_ANSWER_EDIT` (400) at the form's save.

**Logs**: `[FORM_EDIT]` at entry, at each refusal (with its reason) and at the write (status, files
claimed); the fill page logs under `FormView`.

With the switch OFF the answer is still shown, read-only: [a respondent sees their own answer](#a-respondent-sees-their-own-answer-owner-2026-11-21).

**Schema**: migration 166 (`166_form_answer_edit.sql`), ADDITIVE and therefore plain (not held):
`forms."allowAnswerEdit" boolean NOT NULL DEFAULT false`, `submissions."editedAt" timestamptz
NULL` and `submissions."priceLockedItemIds" jsonb NULL` (the price snapshot above). Reverse: drop the
three columns (written in the file).

**Tests**: `answer-edit.spec.ts` (the lock rule, the row's own `lines` united with it, and `sameAnswer`), `answerEditGate.test.ts` (who is offered the change), `forms.service.public.spec.ts` (an older editor's save keeps the switch), `answer-edit.integration.spec.ts`
against PostgreSQL (CI's `test-social-integration`): an edit done in place, a locked question refused
on a paid answer, pending cash locked too, a full form keeping its seat, a hidden answer dropped, a
closed form, an anonymous form and a switch-off form refused, another person's answer 404, a
cancelled answer, several answers edited separately, file claims, an edit queued behind a cash
validation's row lock, and concurrent cash validations and edits with no lost write.

## A respondent sees their own answer (owner, 2026-11-21)

The owner, on an anonymous production form he had answered: *"Quand je retourne sur le formulaire
(j'ai déjà répondu), il est vide. [...] je voudrais pouvoir voir ma réponse, même si l'éditeur
m'interdit de la modifier."* Read against the owner's form decisions of the same day (the follow-ups
to the read-only survey of 21 forms: G-RESULTS and the rest planned for 1.8.0, "Non, pas maintenant"
for any open counter), this one cites **principle 1** ("chaque donnée que nous gardons est déclarée",
and an anonymous form's promise *"the server cannot tell you who answered what"*), which wins over
the convenience asked for wherever the two meet.

**What the page did before (measured in the code, 2026-11-21).**

| Form | Before | After |
|---|---|---|
| named, one answer, `paid` / `free` | drawn read-only (`GET :id/submission`) | the same, from `myAnswers`; the price-fixing questions carry the lock line |
| named, one answer, `pending_cash`, `pending` or `paid_over_capacity` | **an EMPTY disabled form** (`GET :id/submission` reads `paid`/`free` only) | drawn read-only, lock line included |
| named, several answers | nothing unless `allowAnswerEdit` and open ("Vos réponses" listed only changeable rows) | "Vos réponses" lists EVERY answer, open or closed, switch on or off, each with its payment status as a chip (`statusLabel` / `statusClass`, the responses table's own words and colours): "Voir" draws it read-only (banner with the same chip, "Fermer", no send bar), "Modifier" where the edit is offered |
| anonymous, one answer, already answered | **an EMPTY disabled form** under "Réponse envoyée" - the owner's report | no questions: "Vous avez déjà répondu" and a note that the form is anonymous and Canari keeps no link between the account and the answer |
| anonymous, several answers | a blank form (correct: it takes another) | unchanged |

The page never showed an anonymous respondent an empty FILLABLE form: `hasSubmitted` (the
`form_respondents` registry) already shut it. It showed an empty DISABLED one, which reads as "my
answer was lost".

**The server half.** `GET /api/forms/:id/check?answers=1` adds `myAnswers` to the check: every row
`answerHoldingWhere` counts as an answer of the CALLER (`userId` in the query - another account's row
is never among them, so another account reads exactly what an account with no answer reads), newest
first, each the submitter's allowlist (`toSubmitterView`) plus `lockedItemIds` (`rowLockedItemIds`,
the edit's own lock rule). Only when asked: the feed's cards call the same check and do not ask. On
an ANONYMOUS form it is always `[]` and no submission is read (`noOwnAnswerOnAnonymous`): its rows
name nobody. No new route, no migration, no version flag. A check that carries no `myAnswers` although the page asked for them is a defect and is logged
at warn (`ownAnswersOf`); the page reads it as no answer of the caller's. The `GET :id/submission` fallback and its client reader were
retired with the 1.12.0 floor ([legacy-compatibility](../../legacy-compatibility.md#entries-1120-retires-the-floor-raise-of-both-estates-2026-12-21)).

**Anonymous forms: no copy of the answer on the device - owner decision, 2026-11-21.** A device
copy written at submit (an account-scoped IndexedDB erased at sign-out) was built first and REMOVED
before review: the owner chose to wait for the planned MLS conversation with oneself ("Attendre la
discussion"), through which the answer will travel to the member's own devices, end-to-end encrypted,
instead of living in one browser's storage. So today an anonymous answer, once sent, is shown back to
nobody: the page says "already answered" from the registry's yes (`hasSubmitted`, a boolean that
names no answer and no time), and the register and the privacy policy are unchanged (nothing new is
kept anywhere). **The follow-up** is the backlog entry
[the anonymous answer copy through the conversation with oneself](../../backlog.d/forms-payments-and-shop.md#p3---an-anonymous-forms-answer-copied-to-its-sender-through-the-conversation-with-oneself).

**What an older app shows.** Nothing changes for it: it never asks `answers=1`, and `GET
:id/submission` and `GET :id/my-answers` answer as before - a pending-cash single answer and an
anonymous answer still draw an empty disabled form there.

**Code**: `FormsService.hasSubmission(formId, userId, withAnswers)`, `ownAnswerViews` (shared with
`myEditableAnswers`), `OwnAnswerView` (`submission.projection.ts`); `frontend/src/lib/forms/ownAnswers.ts`,
the fill page's `shownAnswer`, `readOnly`, `answeredAnonymously` and `answerRows`. **Tests**:
`answer-edit.integration.spec.ts` (the switch off, a pending-cash row read back with its lock,
another account reading none, a closed form still read, several answers newest first, an anonymous
form answered with none served), `forms.service.anonymous.spec.ts` (no row read on an anonymous form,
one or several answers), `page.ownAnswer.svelte.test.ts` (each row of the table above, and an older
estate). **Logs**: `[FORMS] own answers ...` (social-service), `FormView` on the page.

## The file question (2026-10-15)

A question of type **`file`** asks the member for one file (a CV, a certificate). Unlike every other
attachment in the app, **it is NOT end-to-end encrypted**: the form's managers read it, so the
server must be able to hand it to them. That one fact decides the whole design.

| Step | Where | What holds |
|---|---|---|
| Pick | `FormQuestion.svelte` | PDF, JPEG, PNG or WebP, 8 MiB at most - the per-request budget under the host WAF ([host-waf-body-limit](../../infrastructure/host-waf-body-limit.md)) (`fileQuestion.ts`); checked before upload to say it in the reader's language. A file with an EMPTY `type` (some Android pickers) is judged by its EXTENSION (`pickedFileType`), and `accept` lists the extensions too; **HEIC is refused with its own sentence**, not converted - only Apple's engine decodes it, so a conversion would work on one phone in two |
| Upload | `POST /api/forms/:id/files` (social-service, `FormFilesService.upload`) | the member must be ELIGIBLE to answer (`assertMayUploadAnswerFile`: the form's `submitCondition`, the same audience check as submit); the TYPE is read from the bytes, never from the name or the claimed type; the form must exist, be open, NOT public, and the item must be a file question (an `itemId` over 64 characters is a 400); at most 10 unsent uploads per member per form (429), counted again under a `pg_advisory_xact_lock` on (form, uploader) in the transaction that inserts the row, so twelve parallel uploads keep exactly ten - a loser's blob is taken back. Sent through `fetchUpload` (XHR): the card shows the percentage and offers a cancel, and the page REFUSES to send the answer while any file is still travelling (`form_file_wait_upload`) - an optional file question would otherwise go out empty |
| Store | `POST /media/internal/form-file` (media-service, secret-gated) | retention class `form-file`, the uploader as owner, **no contentType recorded**, an image's EXIF/GPS removed by re-encoding (a PDF is untouched). The STORED size never exceeds 8 MiB - a re-encode can grow a low-quality photo, so the quality steps down - and the manager's download is bounded by that same 8 MiB. An image that does not decode, declares over 40 Mpx, or cannot fit is a 400 "send it as a PDF" - see [media-service](../../services/media-retention.md#the-form-file-class). The member's own bearer token is forwarded so media-service dates the upload; its `410 OWNER_ERASED` reaches the question as a final "account deleted" refusal ([erased owner](../../services/media-reclaim-and-erasure.md#an-erased-owner-registers-nothing-2026-11-24)) |
| Submit | `FormsService.submit` -> `FormFilesService.attach` | the answer is the file's id; one `UPDATE ... RETURNING` inside the submission's transaction claims the `form_files` row, matching id, form, question, UPLOADER, not purged, and either unsent within one day or already this submission's. No row = the whole submission is refused. `attachedAt = GREATEST(NOW(), submission.createdAt)`: a pending submission reused later keeps its old `createdAt`, and the retention must count from the claim. A transaction whose `NOW()` was read just before the one-day edge may claim a file the purge is deleting at that instant - benign: the manager's first download reads "Fichier supprimé" and marks the row purged |
| Read | `GET /api/forms/:id/files/:fileId` | `assertFormManager` FIRST, then the bytes from `GET /media/internal/form-file/:id` with their own Content-Type, `Content-Disposition: attachment` (ASCII + RFC 5987 name), `nosniff`, `no-store`. Never through `GET /media/:id`, the push proxy's `GET /media/internal/:id` (no per-object ACL - both refuse the class) nor `/media/public` |
| Purge | `FormFileRetentionScheduler`, hourly at :37 | see below |

**Refused at save**, with the sentence on the save bar (the shared option rule,
`FORM_ANONYMOUS_FILE`, on both sides; `FORM_PUBLIC_FILE` was dropped on 2026-12-17 when a guest
file was built, [below](#a-guests-file-on-a-public-form-2026-12-17)):

- **an anonymous form**: the `form_files` row and the blob's owner name the uploader, which would
  re-join an anonymous answer to its author (confirmed by the user 2026-10-15; "a file without an
  account" is a future work package);
- **an ANSWER criterion in `submitCondition`** (`assertFileQuestionConfigValid`, and
  `form_file_submit_condition_answer` on the page): the upload is judged on the form's audience
  BEFORE any answer exists, so such a criterion would refuse every upload. A profile criterion
  (promo, formation, cotisation) is known at upload and stays allowed.

**Cancelling an upload is client-side only.** The card aborts the request, but a file the server had
already stored keeps its blob and its unsent `form_files` row until the one-day purge, and that row
holds one of the member's 10 unsent slots meanwhile. Accepted: a member reaching 10 by cancelling
waits a day, which the 429 sentence says.

**The answer reads as a word, never as its id.** `answerText` (and its declared duplicate
`answer-text.ts`) takes the reader's `AnswerWords` - "Fichier" / "Fichier supprimé" - and THROWS on
a file answer without them, so no screen or spreadsheet can print an id by omission. A file is never
a table column (`COLUMN_TYPES`); the responses panel offers a download under the uploader's cleaned
name (`Submission.fileNames`, sent with the list because a native shell cannot read
`Content-Disposition` cross-origin), or "Fichier supprimé" once purged (`deletedFileIds`).

### Retention: `forms.fileRetentionDays` and the purge

`forms.fileRetentionDays` (migration 085, default **7**, CHECK **1..30**) is a row in "Paramètres
avancés", shown only when a question asks for a file. The purge (`purgeOnce`) has two passes, both
drawn ONLY from `form_files` rows - that table is the allowlist; nothing else is a candidate:

1. **Answer files** whose `attachedAt + fileRetentionDays` has passed: blob deleted, then `purgedAt`
   set. The answer stays and reads "Fichier supprimé".
2. **Unsent uploads** older than one day (the attach window is `createdAt > NOW() - 1 day`, the
   purge `<=`, so the two never overlap): blob deleted, then the row deleted.

**ONE clock, the database's.** A run reads `SELECT NOW()` once and passes it as a parameter to both
selections AND to the re-check of each row, and every interval is counted in hours
(`make_interval(hours => 24 * days)`) like the app's own arithmetic. A box clock a few minutes off the
database's would otherwise select a row the re-check calls "not due", an ERROR line every hour.

**Lowering the retention applies at once, without confirmation** (user decision 2026-10-15): the
next run deletes every file already older than the new delay. The settings hint says so.

**The state is the row.** The blob goes first and the row changes only once media-service says the
blob is gone (or was already absent), so a crash in between leaves a row the next run picks up again.
A blob that fails to delete leaves its row untouched, logged, retried next hour; within one run it is
excluded so the run terminates. media-service checks a second allowlist on its side: it deletes only
an object of class `form-file` OWNED by the named uploader, and refuses anything else even when its
id sits in an answer. One log per deleted file and per failure (`[FORM_FILE_GC]`).

**For reuse (bookings):** `purgeExpiredFiles` in `apps/social-service/src/forms/file-retention-purge.ts`
takes each candidate's START date as data (`{ fileId, ownerId, start, retentionDays }`), so a caller
whose clock starts somewhere else - a booking slot's end - passes that instead of `attachedAt`.

## A guest's file on a public form (2026-12-17)

Built from [the abuse design](../../decisions/2026-12-17/a-guests-file-on-a-public-form-the-abuse-design.md),
accepted by the owner the same day. A public form may now ask for a file. A guest has no account, so the
member rules (an uploader, ten unsent files) cannot bound it; four things do.

| Piece | What holds |
|---|---|
| Route | `POST /api/public/forms/:id/files` (`PublicFormsController.uploadFile`), `ClientIpThrottlerGuard`, **6 a minute** per address (the answer's 30 is far too high for a 5 MB body). The form must be public, open, NOT anonymous (a file names its sender), and the item a file question; a form that is not public is a 404, as `getPublic`. The page is the member's own `FormQuestion` with another `uploadFile` and a 5 MB cap (`uploadPublicFormFile`, `xhrUpload`: no session) |
| Bytes | 5 MB at most (`GUEST_FILE_MAX_BYTES`; the member's path stays 8 MiB). The type is read from the bytes (PDF, JPEG, PNG, WebP; HEIC refused), never the name; media-service re-encodes an image, so a polyglot is stored as the encoder's output or refused `422` (`media.service.form-file.spec.ts`). The blob is stored under the synthetic owner `guest-form:<formId>` (`guestFileOwnerId`): media-service deletes a `form-file` object only on the owner it was stored under, and a guest has no account id to name |
| Claim | the upload answers `{ fileId, claim, fileName, sizeBytes, contentType }`; `claim` is 128 random bits, shown ONCE, and only its SHA-256 is stored (`form_files."claimHash"`). The submit names `fileClaims: [{ fileId, claim }]` (a bounded list of at most 20, declared on `GuestSubmitFormDto`: a map would be an object with no declared size, which the request-body budget refuses) and `attachGuest` adds `"uploaderId" IS NULL AND "claimHash" = sha256(claim)` to the member rule's one `UPDATE`: a file id alone, another guest's, or a member's file attaches nothing. A claim of any other shape is the same refusal, never a 500. The claim lives in the page's memory only, like the guest's receipt, and is never logged |
| Limits | counted from the `form_files` rows of **guests' files not yet purged, SENT OR NOT**, under ONE advisory lock for every guest upload, so twelve parallel uploads cannot overshoot any of them (`assertGuestRoom`): 3 UNSENT per address and form and 30 STORED (429 `GUEST_FILE_LIMIT`; the address is the keyed `guestVisitorKey`, kept while the file is stored and cleared by the purge), 200 files and 400 MB stored per form (429 `GUEST_FILE_FORM_QUOTA`), 2 GB stored overall (503 `GUEST_FILE_GLOBAL_QUOTA`, logged at ERROR with the totals and no address or form). **A sent file counts until its retention purge**: a file leaves the unsent state at submit and lives `fileRetentionDays` more, so counting unsent rows only let one address upload three, submit and repeat for tens of gigabytes a day (review of #5025). The first check runs BEFORE the bytes are stored, so a refused flood stores no blob; the locked re-check is the gate. The numbers are constants in `guest-file-limits.ts`, pinned by its spec (the 30 is the reviewer's, not the owner's). No clock decides: a row counts until the purge takes its blob. **An address shared by many people** (a school network at an event) shares its places: one address can keep 30 stored files per form, and those places free up as the files are purged (the answer's retention, at most 30 days) |
| Purge | the member path's unsent pass, unchanged: a guest's unsent file is deleted (blob under its synthetic owner, then the row) after the one-day window, which IS the owner's 24 h; its answer file keeps the form's `fileRetentionDays` like a member's. The two purge queries name the owner as `COALESCE("uploaderId", 'guest-form:' \|\| "formId")` (`formFileOwnerSql`) |
| Schema | migration 223: `form_files."uploaderId"` nullable, `claimHash` and `guestVisitorKey` columns, CHECK `form_files_one_identity` (a member has an uploader and neither guest column, a guest has a claim hash and no uploader), a partial index of the guest rows not yet purged. Additive: migrate first, deploy second |
| Manager | the download is the member's (`attachment`, `nosniff`); the responses panel adds one line under a guest's file, `form_responses_guest_file_note` (*"Fichier envoyé par un invité, non analysé."*): Canari never opens it, the manager's own reader does |
| Erasure | no account's erasure reaches a guest row: the map's statement is `WHERE "uploaderId" = $1` and a guest's is NULL (asserted against the real statement). `claimHash` and `guestVisitorKey` hold no account id (classified `NO_ACCOUNT` in `account-erasure.ts`); the key, a keyed per-form hash of an address, lives as long as its file is stored (at most `fileRetentionDays`, 30) and is cleared by the purge |

**What it does not promise.** A guest replacing or removing a file keeps the old one counted against the
three until the purge (a day): the card removes the id, not the blob, as for a member. A room of guests
behind one address shares the three. A determined person can fill one form's 400 MB for a day; it costs
that form one day and no other form or the platform.

**Mind the order in `submit`.** A guest's FREE answer returns early, so the file attach is one function
(`attachAnswerFiles`) called on that path and at the end of the others: a free guest answer with a file
is the commonest case, and the first draft of this skipped it (`forms.service.file.spec.ts` asserts it).

## A question's image (2026-11-06)

The owner asked for it on 2026-11-06: *"pouvoir joindre une image a une question, au meme titre
qu'une description"*. Half of it already existed and nobody saw it: an upload route
(`POST /api/forms/:id/items/image`), `items[].imageUrl` and its render in `FormQuestion` - but only
on the EDIT page (the create page had no form id to upload against), as a dashed box below the
description, stored at the 256 px logo bound and cropped to 192 px high. The URL field took any
string, and nothing ever deleted a replaced or removed image.

| Piece | What holds |
|---|---|
| Media path | a PUBLIC asset (`POST media/upload/public`, `size=content`): no session reads it, so a guest on `/f/:id` sees it. Not the encrypted post path - a guest holds no key - and not the avatar route, whose URLs are signed per viewer since phase 1 ([backlog](../../backlog.d/avatars-and-media-credentials.md#p2---signed-avatar-urls-phase-2-refuse-an-avatar-request-that-carries-no-token-once-the-measurement-says-the-old-builds-are-gone)); `/api/media/public/` is unsigned and stays so. Re-encoded to WebP by the media service, EXIF and GPS dropped |
| Size | the device resizes with the post preset (`IMAGE_COMPRESS_PRESETS.post`, 1600 px / 0.85, `questionImage.ts`) and the media service stores it inside 1600 px (`PUBLIC_IMAGE_BOUNDS.content`); a result still over the public route's 2 MiB is refused on the device with its own sentence |
| Stored as | `items[].imageUrl` = `/api/media/public/<uuid>`, the ONLY shape the DTO accepts (`@Matches`, empty string = none), and an optional `items[].imageAlt` (300 characters) |
| Who may cite it | `form_item_images` (migration 136), one row per image: uploaded on an existing form, the row names it; uploaded from the create page (`POST /api/forms/items/image`), the row is UNBOUND and only its uploader's next save may cite it, which binds it. A save citing any other id is a 400 `QUESTION_IMAGE_NOT_YOURS` (`claimForSave`, inside the save's transaction). An id is not a secret: without this a manager could cite another form's image and then have it deleted by removing it |
| Release | when no form cites it any more: the blob through `media/internal/public-asset-delete` (public assets only), then the row - each id in its own transaction under its advisory lock, the citation re-read there (`items @> [{"imageUrl": ...}]`). Called after an edit drops an image and after a form's delete; an ARCHIVED form still cites its images and keeps them |
| Reconciliation | hourly at :19, every row older than 24 h that no form cites: an upload never saved, a form removed with its association, a release that failed |
| Respondent | `FormQuestion` draws it under the label and the help, WHOLE (`object-contain`, at most 384 px high), lazy, its src through the public media base (`associationLogoSrc`, so a native shell reaches the API); alt = `imageAlt`, else "Illustration de la question « label »" - never empty, since the picture is usually what the question is about |
| Editor | "+ Ajouter une image" beside "+ Ajouter une description" on BOTH pages; then a thumbnail, the alt field, "Remplacer l'image" and "Supprimer l'image". The old image is not deleted by the editor: the server releases it when the SAVE leaves no question citing it |

**A duplicated question cites the same image** (same id, same form): it is claimed once, and the
release keeps it while either copy does - asserted in `form-item-images.integration.spec.ts`.

**A booking space's question carries no image**: its questions reuse `FormItemDto`, so they would
take the same URL shape, and a space citing a form's image would lose it with that form - the
citation check reads `forms` only. `assertSettingsValid` refuses an image the edit INTRODUCES (400
`item-image`); one the stored space already holds is kept and logged at WARN, so an older space
still saves its rename. No booking screen uploads one.

**Nor does an association's logo**: `logoUrl` takes our own `/api/media/public/<id>` reference by
hand, so a logo naming a question image would vanish with that form's question. A NEW value whose id
is a row of `form_item_images` - relative or absolute, any host - is a 400
`ASSOCIATION_IMAGE_IS_QUESTION_IMAGE` (`assertNotQuestionImage`, `association-image-url.ts`); a
stored value is kept. No lock is needed: the row is written before the upload's URL is returned.
No client sends a typed `logoUrl`, so no sentence is mapped.

**No backfill**: before 136 `imageUrl` took any string, so a stored value of the public shape may
name an association logo or a form banner pasted into a question. A row is a licence to delete, so
136 writes none; such a form is refused on its next save until the image is removed and uploaded
again (production, read 2026-11-06: no form cites one). Asserted in
`form-item-images.integration.spec.ts`.

**Submissions and exports are unchanged**: an image is part of the question, never of an answer.

## Text and image blocks, between the questions (owner, 2026-11-21)

**The ask.** *"L'editeur du formulaire ne permet actuellement pas de mettre un texte (description) ou
un media (affiche, logo), hors d'une question."* A production survey the same day (21 forms, read
only, counts): 17 forms carry a description averaging ~700 characters - programmes, rules and
instructions squeezed into the one block above the form - and 1 a cover image.

**The design: a new item KIND in the same ordered list.** `forms.items` is one JSON array, so a block
is an item whose `type` is `text_block` or `image_block`; order, drag, the arrows, duplication and
removal come for free, and **no migration** is needed. A block reuses fields a question already has,
which is also what an older app understands:

| Kind | Fields | Rendered by |
|---|---|---|
| `text_block` | `label` = optional heading, `description` = optional paragraph; one of the two | `FormBlock.svelte`: an `h2`, then `ProfileBioMarkdown` - the renderer of the FORM's own description, so the two read the same |
| `image_block` | `imageUrl` (required), `imageAlt`, `label` = optional caption | `FormBlock.svelte`: the picture whole (`object-contain`), the caption as `figcaption`; alt = `imageAlt`, else the caption, else "Image du formulaire « titre »" - never empty |

**The image is a question image in every respect but its place**: uploaded through
`POST /api/forms/:id/items/image` (or `/api/forms/items/image` from the create page), stored as a
PUBLIC asset a guest on `/f/:id` can read, re-encoded to WebP with EXIF dropped, at most 1600 px and
2 MiB, cited through `form_item_images`, released when no form or revision cites it and swept by the
hourly reconciliation - all of it keyed on `items[].imageUrl` whatever the item's type
([a question's image](#a-questions-image-2026-11-06)). Only a form MANAGER uploads one, so the
guest-upload abuse design ([a guest's file](#a-guests-file-on-a-public-form-2026-12-17))
does not apply; no E2E path is involved, a public form being unencrypted.

**What makes a block not a question - one module per side** (`apps/social-service/src/forms/form-blocks.ts`,
`frontend/src/lib/forms/formBlocks.ts`):

- **At save** (`normaliseFormBlocks`, called by `create` and `update`, so the publication of a
  revision too): a block is STORED with a block's fields alone and `required: false`. Refused with the
  typed 400 `FORM_BLOCK_INVALID` (`itemId` names the item): a block `required`, carrying options,
  rows, a priced grid or a condition; a text block with no text; an image block with no image; a
  question whose condition (`showIf.answer` or the legacy `dependsOn`) names a block. Dropped as
  inert: an empty option or row list, `scale`, `requireEveryRow` - what an older editor adds to every
  card. `FormItemDto.label` may be empty on a block only (`ValidateIf`). The editor says the empty
  cases on the card before the save (`formBlockProblem`, through `formItemsProblem`). A revision is
  stored as typed and judged only at its publication, as before.
- **At submit and at an answer edit** (`withoutBlockAnswers`): a key naming a block is dropped,
  logged at WARN, before anything reads the answers - so nothing below ever sees one.
- **A booking space takes none**: `item-block` 400 (`booking-spaces.service.ts`); its editor does not
  offer them (`offerBlocks={false}`).
- `FORM_MAX_QUESTIONS` (100) counts every item, blocks included: the bound on an answer's keys stays
  true and the form stays answerable in full.

**Every consumer of the item list, and why a block is inert in each** (enumerated 2026-11-21):

| Consumer | Why a block changes nothing |
|---|---|
| Submit validation, `required` (`submit`, `judgeEdit`, `isQuestionAnswered`) | `required` is forced false at save; its answer is dropped first |
| Grid answers (`withNormalisedGridAnswers`), file answers (`fileAnswersOf`), `answerSelections` | typed on grid / file / declared id; the block's key is already gone |
| Pricing (`assertDeclaredOptionAnswers`, `calculateModifiers`, the price matrix, `decidesPrice`, priced grids, `form-quote.ts`) | each reads choice options or `product_grid`; a block has neither |
| Conditions (`visibleItemIds`, `profileHiddenItemIds`, `normaliseCondition`, `assertAudienceConditionValid`) | a block carries none and no question may name one |
| The edit lock (`editLockedItemIds`, `priceSnapshot`) | only price-deciding questions and their parents |
| Options ruling each other out (`form-option-rules.ts`) | options only |
| Anonymity, account fields, guest identity | form-level, never per item |
| Notifications (opening, reminder, organiser alert) | name the form, never an item |
| XLSX / CSV export | one column per QUESTION (`questionItemsOf`); grid sheets read `product_grid` only |
| Responses screen (`FormResponsesPanel`: table, search, choice results, grid totals) | reads `questionItemsOf(form.items)` |
| Fill pages (`/forms/:id`, `/f/:id`, the preview) | a block is drawn by `FormBlock`; `initialSelections` and `visibleAnswers` skip it; numbers and the progress bar count questions only (`questionNumbers`) |
| Editor (save bar summary, "n questions" badge, card numbers) | count questions only; the card's type menu never offers a block, the add wizard inserts one at once |
| Question images (`form_item_images`) | keyed on `imageUrl`, any type - an image block is covered as is |

**An older app** (the client floor is `1.7.0`, which knows neither kind) draws a block with its
`FormQuestion`: the heading or caption as a label, the paragraph as help, the image, and its
"Mettez à jour l'application pour répondre à cette question" line - no crash, and since a block is
never required, nothing blocks the send (`firstMissingAnswer` stops only on a REQUIRED unknown type).
Its EDITOR shows a block as a question card of an unknown type, with an options list and a required
switch it would not otherwise show; a save that sets either is refused `FORM_BLOCK_INVALID`, worded
by that build's generic line. Asserted in `FormBlock.svelte.test.ts` ("an older build").

**A question's help text is rendered with the same Markdown** (coordinator, 2026-11-21: 30 of 108
questions carry one, and it was plain text while the form description was Markdown). `FormQuestion`
now hands `description` to `ProfileBioMarkdown`, small and muted through an ancestor override. One
Enter is still one line break (`normalizePostLineBreaks`), so a help text typed as plain lines reads
as before; what changes is that `**x**`, `- item` and a bare domain now format. The renderer draws
no `{@html}`: raw HTML becomes inert components with attributes sanitised, and link schemes are
allowlisted (`http`, `https`, `mailto`, `tel`, relative) by `@humanspeak/svelte-markdown` - the
posture the form description and every post already have. Asserted in `FormQuestion.svelte.test.ts`.

Two more block kinds joined the list on 2026-12-24: a page break and the confirmation message ([below](#pages-a-confirmation-message-and-date-and-time-answers-g-sections-g-confirm-g-date-2026-12-24)).

## A draft's association may change; a published form's may not (owner, 2026-11-09)

**The report.** *"Dans les formulaires, la sauvegarde auto empeche de modifier le proprietaire du
formulaire (comme l'asso), pas modifiable. Il faut relacher."* The cause was two locks, both written
before drafts existed and both meeting the autosave of 2026-11-08:

- the create page shut its picker the moment the first autosave sent the draft's create
  (`disabled={createSent}`, `routes/forms/create/+page.svelte`), so a builder who typed a title
  before choosing - or changed their mind - could not choose any more;
- the server refused every `associationId` on an edit that differed from the stored one
  (`FormsService.update`, user decision 2026-08-23: "the association link is fixed at creation"),
  so even a revision carrying another association would have been refused at its publication, and
  the editor of a draft showed it read-only.

The 2026-08-23 decision guarded a real thing - MANAGE_FORMS is a right over an association's forms,
so a manager who could cut the link could walk off with a form, and re-pointing it would hand a form
to a third association - but it was written when every form was published at its first save. A
draft has no answer, no payment, no refund, no cotisation granted, no reminder (`/remind` 404s on a
draft) and no post or event naming it (`FORM_IS_DRAFT`): nothing is tied to its link yet.

**The rule (`FormsService.associationAfterEdit`, the only place it is decided):**

| The edit sends | A DRAFT | A PUBLISHED form |
|---|---|---|
| nothing (`associationId` absent) | left as it is | left as it is |
| the stored value (`''` and `null` both mean personal) | no change, no check | no change |
| another association, or none | moved, when the actor holds MANAGE_FORMS in the association it leaves AND in the one it joins (the creation rule, `mayAct`, applied to both sides; a global admin always) - else `403 FORM_ASSOCIATION_NOT_YOURS` | `400 FORM_ASSOCIATION_FIXED`, global admin included |

The id must name an association, for a global admin too: one that is no UUID, or names none
(`forms."associationId"` has no foreign key), is `400 FORM_ASSOCIATION_UNKNOWN` before any
membership is asked. A MOVED draft's cotisation settings are judged on what it carries INTO the new
association - the stored `grantsCotisation`, `cotisationVariantKey`, grid, condition and payment
switch whenever the revision leaves them out - so a granting draft cannot reach another association
without that association's MANAGE_MEMBERS and tier (review of #3198: a revision omitting
`grantsCotisation` carried the stored grant past the check). And a move outside a publication
re-reads the status under the form's row lock in its write: a publication committing between the
edit's checks and its write is refused `FORM_ASSOCIATION_FIXED`, never a published form moved (the
publication itself holds that lock already). The editor of a PUBLISHED form reads its association
from the form, never from a revision naming another.

Both refusals are typed and logged (`[FORMS] draft <id> not moved` / `edit of <id> refused: a
published form stays put`), and a move is logged with both sides and the actor. Membership of the
OLD side is what keeps the walk-off closed: a co-manager through MANAGE_FORMS who is no member may
edit the draft, never take it out (`form-association-move.integration.spec.ts` proves it on
PostgreSQL). Every rule `update` runs after the decision - the grids, the kind that may price, the
payment readiness, the cotisation tiers and who may grant them - reads the association the form
WILL have, never the stored link.

**Why a published form stays put.** What is tied to its association by then: its answers and the
payments routed to that association's collection account (Lydia, refunds from its treasury), the
cotisations it granted (a TIER of that association), its opening reminders, the posts and agenda
events of that association naming it (`assertFormBelongsToAssociation`), the engagement chantier's
openings for followers when they are built (WP-4 `opening_reminders`: an opening is the
association's), and who may read its answers (MANAGE_FORMS of that association). Moving any of these
silently would re-route money and hand answers to people they were not given to; moving them all is
a migration of a form's history, not an edit. The editor shows the association read-only with the
reason and the way out ("créez un nouveau formulaire", `form_association_locked_hint`), and a
refusal reaching it is worded by `draftRefusalMessage`.

**How a draft moves: in its revision, applied at publication.** The association rides in the
autosaved document like every other field - the create page always sends it (`''` for personal:
the revision is an edit, where an absent field means "leave it"), the draft's editor too
(`buildPayload`, drafts only; a published form's payload leaves it out). `publishChanges` applies the
document through `update`, so the move and the publication are ONE transaction: refused, nothing
moves and the revision stays. Until then the draft's ROW keeps the association it was created under,
which is what lists it (`GET /forms`, the association's "Formulaires" tab) and who manages it; the
picker says so when the choice differs ("Le changement d'association prendra effet à la publication
du formulaire", `FormAssociationPicker.svelte`). Writing the row at every autosave was rejected: the
autosave stores a document AS TYPED, with one compare-and-set statement, and an authorization
refusal there would fail every later save of the page until the choice was undone.

**The tier retag follows the revision's association.** A revision naming an association grants
THAT association's tier, so `followRetagInRevisions` matches a revision by the association it will
give the form (`REVISION_ASSOCIATION_SQL`: the document's, else the form's own; compared as text,
since a stored document is unvalidated and one garbage value must not fail the statement).

**The create's replay still names what it was sent with.** The create page remembers the association
its FIRST create named (`createAssociation`) while that create may have landed; its replay - by the
page, or by the background resend from a device copy (`createAssociationId`, `draftResend.ts`) -
names the same one, or the server would refuse it `FORM_CREATE_KEY_REUSED`. The device copy's
document carries the builder's latest choice, which the revision then applies.

**The edit screen of a published form** shows the association as read-only text rather than a
disabled picker - a disabled control suggests someone with more rights could change it, and there is
no such someone.

Tests: `forms.service.draft.spec.ts` ("the association of a draft"), `forms.service.cotisation.spec.ts`
("the association link of a published form is fixed"), `form-association-move.integration.spec.ts`
and `form-draft-revision.integration.spec.ts` (PostgreSQL), `routes/forms/create/page.returnNoRoute`
("the association of a draft being built": changed after the first autosave, two quick edits keep it,
the replay names the sent one), `routes/forms/[id]/edit/page.draft` ("the association").

**The create screen dropped the choice for a free form (fixed 2026-09-19).** `associationId` was
sent to the server only when `requiresPayment` was also true - so picking an association for a
FREE form was accepted by the picker, shown in the summary, and then silently dropped from the
payload: the form saved with no owner, and never appeared in that association's `EditFormsTab`.
Nothing server-side ever required payment for an association to own a form
(`formRequiresStripeReadyAssociation` only gates the STRIPE-readiness check, not whether the field
may be set at all), so the restriction was the create page inventing a rule the API never asked
for. `EditFormsTab` now also carries a "create a form" button
(`/forms/create?association=<id>&returnTo=<back to this tab>`), which is what surfaced it: every
free form created that way would otherwise have vanished from the list that opened it.

## What `/forms` lists

Two sources, merged by id and sorted newest-first: forms the caller owns, and forms linked to an
association where they hold `MANAGE_FORMS`. `assertFormManager` has always accepted that second set,
so those forms were editable and exportable by API while appearing in no list on any screen -
reachable only by someone who already knew the URL.

It was three until 2026-08-26: a per-form co-manager list (`forms.coOwners`) named a third set. It
answered the same question as `MANAGE_FORMS` on a second axis and never agreed with it, so the edit
screen offered the section to association managers whose every click 403'd - `assertFormManager`
admitted them, but only the OWNER could change the list. Migration 053 drops the column; the answer
to "who may manage this form" is now the owner plus the association's form managers, one axis, set
in one place.

Each row therefore says whose form it is, by NAME (`Form.associationName`, resolved server-side;
null for a personal form and for a form whose association has since been deleted). That line used to
print the raw form id, which told a person nothing.

### ONE list for `/forms` and for an association's tab (owner, 2026-11-13)

*"Les interfaces /associations/[slug]/edit/formulaires et /forms sont tres differentes, on ne
pourrait pas homogeneiser tout ca, et avoir le meilleur des deux mondes ?"* They were two products:
`/forms` had six icon-only buttons and the responses accordion; the tab had three text buttons, the
price line, the cash strip and the payments banner. **Both now draw `FormsManagerList`**
(`components/forms/FormsManagerList.svelte`), which carries the UNION. Scope is data, not a fork:

| | `/forms` | the tab (`EditFormsTab`) |
|---|---|---|
| Source (`load`) | `getForms()`: forms the caller owns, plus those of associations where they hold `MANAGE_FORMS` | `listAssociationForms(asso.id)`: `GET /associations/:id/forms` |
| `scoped` | no: each row names its association, or says "Personnel" | yes: the association is implied, the name is omitted |
| Header and "Nouveau formulaire" | the page's `PageHeader`, `/forms/create` | the tab's header, `/forms/create?association=<id>&returnTo=<this tab>` |
| `paymentsReady` | absent (rows span associations): no warning | the association's: a PAID row carries "Paiements non configurees" |
| `notice` snippet | none | the paid-forms banner (it is about the association, so it stays the tab's) |
| Row heading | `h2` (an `h1` above) | `h3` (an `h2` above) |

**The tab's source is the association's route, which returns the WHOLE form.** `GET
/associations/:id/forms` is the authority on which forms belong to it - it also admits a global
admin or a super-admin holding no `MANAGE_FORMS` flag, who are in no `GET /forms` list - and
`listFormsByAssociation` returns the same row `FormsService.list` does (every column, plus
`associationName` and `hasUnpublishedChanges`, archived forms excluded). One read, no per-form
follow-up: a first version read each missing form by id, which was an N+1 where one deleted form
sank the tab, and whose rows lacked the unpublished flag (so a global admin saw no badge and "view"
opened the published page instead of the preview).

**What a row is, everywhere.** The name has the whole width (two lines, `min-w-0`). Under it, the
price ("Gratuit" or the amount, "Paiement sur place accepte") and the states, which read the same in
both places: **Brouillon** (the managers' alone, nobody links it believing it live) and
**Modifications non publiees** on a published form. An archived form (a form with answers that was
deleted) is in neither list: the server's `deletedAt` filter drops it, so there is no archived
badge to draw. Then ONE row of actions, the same at every width:

- **"Modifier" and "Reponses", labelled.** They are what a manager does most; a word costs less
  than guessing a glyph. Under the row's own `md` (a CONTAINER query, `@container`, so the narrow
  settings column and a phone both count) the two share the width equally and the "..." keeps its
  square; from `md` they sit beside the name.
- **Everything else behind one "..."** (`FormRowMenu`: `FloatingSurface` holding `MenuList`, a sheet
  on a phone and a popover on a wide window, the shape of the profile's "..." and the editor's
  menus): the respondent view (the live page, or the preview of a draft or of unpublished edits),
  copy the link, the QR code, the exports, the delete in the error colour. **A draft is offered no
  link and no QR code**, which nobody could open.

*Why this pattern.* Six icon buttons wrapped a phone's row and made every glyph a riddle; three
text buttons crushed the name to a sliver of letters on an iPhone (2026-11-08); two labelled
buttons and a menu fit a 390 px row beside nothing, leave the name its width, and keep every
capability one tap away. The export menu is no longer a second dropdown: its entries (`exportEntries`
in `forms/exportEntries.ts`, workbook plus the two grid CSVs on a priced-grid form) are a section
of the same menu, and `downloadFormExport` is the one place that writes the file.

**Cash awaiting validation: a strip on the tab's rows, the accordion everywhere.** The strip
(validate or cancel a payment, with the same guest naming, `submitterName`, as the responses
screen) is the tab's: one association's forms, a handful of reads. `/forms` spans every association
the caller manages, so a strip there would fire one `pending-cash` read per cash form on every open;
it validates cash in the responses accordion, which holds the same actions (no capability lost).
Validating from the strip re-reads an open accordion, and the accordion's payment actions re-read
the strip (`reloadResponses`).

**Two in-flight guards.** A delete is guarded from the moment its confirmation OPENS (two quick
selections would queue two confirmations and the second delete would 404), and an export disables
the row's "..." with a spinner until the file is written, so a second tap starts no second export.
The empty state draws a create button only when the screen has none of its own (`createHref`): the
tab's header has one.

**A failed read says so** (`common_load_error`) in both places; `/forms` used to render an empty
list for a failed `GET /forms`, which read as "you have no forms".

`/forms?responses=<form id>` (the organiser alert for a payment over capacity) works through the
list, so it opens the accordion on either screen the form is on.

### The responses accordion shows the ANSWERS, and the form decides its own layout (2026-09-20)

The accordion printed four fixed columns - date, name, status, amount - and not one answer, so the
thing a manager opens it for was the thing it did not show. **Nothing was missing from the browser**:
`getSubmissions` has always returned `answers`, and `getForms` returns the whole form, questions
included. The page simply never read them.

A column per question is not the fix either. A form has as many questions as it likes, and three of
the eight types - `long_text`, `multiple_choice`, the two matrices - have no bounded length, so one
paragraph would set the height of every row. **So the layout is derived from the FORM**
(`forms/submissionTable.ts`), not from the viewport and not from a setting:

| | What decides it |
|---|---|
| Becomes a column | `short_text`, `single_choice`, `dropdown`, `linear_scale` - the bounded types - capped at `maxAnswerColumns()` (3 on a paid form, 4 on a free one, measured against the 1024px `tool` width) |
| Never becomes a column | anything conditional (`dependsOn`, `showIf`), whatever its type: it is asked of a subset by construction, so its column is blanks with a few values in it |
| Reads in the row's panel | everything, in the form's own question order |

A form of three short questions therefore lays itself flat; a form of twenty paragraphs keeps its
four columns and puts everything in the panel. Neither needed a decision from anybody.

**The panel lists what the person ANSWERED, not what the form asked.** It is driven by `form.items`
(so a value whose question has since been deleted has no label and is not shown - the export
iterates the items for the same reason) and drops the blanks: a list of what somebody did not say is
longer than the list of what they did.

**The page moved from `reading` to `tool`** (680px -> 1024px). It is the responses TABLE, which
`pageWidth.ts` names as the shape that width exists for, and it is what its own two editor pages
already used. Below `sm` the rows are cards instead: the table overflowed a phone at five columns
before any answer was added to it, and a horizontal scrollbar is not a reading of anything. The two
layouts share every piece through snippets, so the status pill, the panel and the two controls have
one definition each.

### A COLUMN OR A CONTROL THAT CANNOT CARRY INFORMATION IS NOT DRAWN (2026-09-21)

The section above derived the ANSWER columns from the form and left the four fixed ones alone. Two
reports from the user, a day after it shipped, are the same objection applied to what was left:

> *"Pourquoi mettre 'Statut' et 'montant' pour un formulaire gratuit ? Et le fait de mettre a la
> fois un volet pour derouler fait doublon si la reponse est deja sur la ligne."*

**A FREE FORM DRAWS NEITHER STATUS NOR AMOUNT.** When `requiresPayment` is false every status reads
`free` and every amount reads `-`, down the whole table - two columns of one repeated value, costing
about 180px each out of the 1024 the page has. `requiresPayment` is not a new notion: it is the one
predicate `summary.ts` already reads to print the free label, and the one `itemsPayload.ts` zeroes
every price modifier on. **It is passed from the page, never inferred from the submissions** - a paid
form whose responses are all still `pending` would infer as free, and a column must not appear the
day somebody finally pays.

The freed width is not left blank: `maxAnswerColumns(false)` is **4**, so a free form draws one more
question than a paid one. That is the same rule as the cap itself - a column is worth its width or it
is not drawn.

**AND A CHEVRON THAT OPENS A PANEL HOLDING NOTHING NEW IS A CONTROL A READER MUST CLICK TO DISCOVER
IT WAS POINTLESS.** The redundancy the report names is not "inline answer AND panel" - for a form
whose purpose is comparing proposals across rows, the inline answer is the scannable thing, and
removing it would mean opening every row to read a table. What is redundant is the CONTROL, on the
rows where it adds nothing. So `panelAddsNothing(answered, columns, isClipped)` disables it when:

- every question this person answered is already a column, **and**
- every one of those cells is showing its answer IN FULL.

A form of one short question therefore loses its chevron on every row, which is the outcome the
report asked for; one paragraph, one conditional question or one clipped answer brings it back on the
rows that have one, which a blanket removal would not have. **The predicate is asked with the columns
the CALLER draws, never with the ones the form would allow** - the card layout below `sm` draws no
answer column at all, so it passes an empty list and keeps its control wherever there is an answer.
The control is disabled rather than removed, so the columns of a table whose rows differ still line
up under their headers.

#### The second half of that report: what "fits its cell" is, and who is allowed to say it (2026-09-22)

The first implementation answered it with a constant - `COLUMN_CELL_CHARS = 25`, `max-w-48` less its
gutter divided by an average glyph at `text-sm` - and the user came back with the obvious question:

> *"pourquoi certaines lignes sont depliables et d'autres non ?"*

**There is no character count that is right, because whether a string fits a box is a fact about a
font, a zoom level and a browser.** Two answers of the same length land on either side of any
threshold, so the table showed a reader rows that expanded next to rows that did not with no visible
rule between them. `reportClipped` replaces it with the browser's own answer, `scrollWidth >
clientWidth`, reported by each cell through a `ResizeObserver` into a `SvelteSet` the control reads.
It re-measures on mount, on resize **and on text change**, the last because a clipped element's
border box does NOT move when its content does.

**AND THE CELL WAS NEVER ACTUALLY BOUNDED.** `max-w-48` on a `<td>` is a *suggestion* under auto
table layout: the browser widens the cell to fit its content anyway, so `truncate` never fired, the
answer was fully visible on the row, and the panel repeated it word for word - the same doublon the
report opened, one step removed. The width now lives on a `<div>` inside the cell, where `max-width`
is honoured, which is also what makes the measurement mean anything.

The lesson generalises past this table: **a threshold that stands in for a measurement the platform
will make for you is a guess, and it is a guess a user meets before you do.**

The colspan is the case neither file shows on its own: it is a number written beside a header list
that now has two lengths, and a short one leaves the panel ending mid-table. `answers.svelte.test.ts`
asserts it equals the rendered header count on both.

### The sheet is named after the title, made acceptable to Excel (2026-11-13)

ExcelJS THROWS at `addWorksheet` on `* ? : \ / [ ]`, a quote at either end, an empty name or
`History`, so a form titled "Service ... 19/11" made every export of it a 500 in production.
`safeWorksheetName` (`apps/social-service/src/utils/worksheet-name.ts`) turns a refused character
into `-`, cuts at 31 characters and trims after the cut; the form and booking exports both call it.

### THE XLSX IS WRITTEN IN WORDS THE SERVER DOES NOT HAVE (2026-09-22)

The same report that asked about the chevrons carried a second half:

> *"Au niveau de l'export excel, les en-tetes sont en anglais et Amount Paid et Status apparaissent
> quand meme sur un formulaire gratuit."*

Both are the same defect seen twice: **the export was built where none of the decisions live.**
`FormsService.exportSubmissions` runs in a NestJS service with no Paraglide, no locale and no request
language it could trust, so it wrote its own English - `Timestamp`, `First name`, `Amount paid` - and
the raw `free` enum into the status column, into a file a French manager opens. And it had never been
told about `requiresPayment`, so the two columns the table had just learned to drop were still there,
one repeated value down the whole sheet.

**THE FIX IS NOT A TRANSLATION TABLE ON THE SERVER. It is that the server owns no word at all.** The
client sends `ExportLabels` - the five fixed headers and every payment status label it knows - as a
URL-encoded JSON query parameter, built by `exportLabels()` from Paraglide. `parseExportLabels`
validates it at the boundary and **refuses when it is absent or incomplete**: there is no default,
because the only thing this side could substitute is the English that was the defect, and a silent
fallback ships a wrong file that looks right. A status the client had no word for is written AS
STORED and logged at `warn` - the row is telling the truth about itself, and a blank would hide the
one case worth seeing.

The free/paid rule is now the same predicate on both sides, `requiresPayment`, the one `summary.ts`
reads and the one `itemsPayload.ts` zeroes every price modifier on. `forms.service.export.spec.ts`
asserts it by **parsing the workbook back** rather than by reading a header constant, and
`export-labels.spec.ts` covers every way the parameter can be wrong.

The payment status labels themselves moved out of `FormSubmissionsTable.svelte` into
`frontend/src/lib/forms/paymentStatus.ts` on the same day, for the reason the duplicate reader below
exists: the screen and the file answer one question, and a second copy of the mapping is one added
status away from them disagreeing about the same row.

### Configurations the API refuses

`FormsService.assertCotisationConfigValid` runs on create AND update, and rejects every setting that
would look saved and then do nothing:

- a grant with no beneficiary association, or a price grid divided on a cotisation tier without one;
- a grant on a form that does not require payment - a zero-total submission is stored `free` and
  never reaches `markPaid`, so the grant could not fire;
- either of those on an association with no cotisation;
- a `variantKey` the association does not sell;
- a base-tier grant on an association that sells named tiers only.

A file question is refused on a public or an anonymous form, and `fileRetentionDays` outside 1..30
([the file question](#the-file-question-2026-10-15)).

## Sharing a form: the link, and the same link as a QR code

Both the list's "..." menu (`FormRowMenu`) and the detail screen offer two entries: copy the public
link, and show it as a QR code. The modal (`shared/QrCodeModal.svelte`) knows nothing about forms - the caller hands
it an already absolute URL (`publicAppUrl`), the label the plate and the file name are built from, an
optional owner line, and the sentence saying what scanning it opens. That is what lets whatever comes
next reuse it without a prop naming a feature.

The PNG is rendered ONCE per opening and the preview `<img>` and the download read that SAME blob, so
what a person sees is byte-for-byte what they save. `downloadDecryptedFile` does the saving, as
everywhere else in the app.

### The style is measured, not decorated

`utils/qrCode.ts` does not use `qrcode`'s renderer: it takes the raw module matrix at error
correction `H` and paints it on a canvas sized FROM an integer module pixel size, so the grid never
lands between pixels. Modules are CONNECTED strokes with rounded corners, never isolated dots - a
corner is rounded only where both modules sharing it are light (`moduleCorners`), and the whole grid
is accumulated into ONE path and filled once, so no antialiased seam splits a stroke. The three
finders are stacked rounded squares, the ink is a diagonal gradient between two DARK brand colours,
and the colours are fixed dark-on-light: a QR inverted by a theme is a QR a phone refuses.

Isolated dots were tried first and measured, by decoding the actually painted pixels in a browser
across seven sizes: a 0.84 dot fill decoded 6 times out of 14 combinations against 12 out of 14 for
connected strokes. Adaptive binarisation is the reason - a scanner thresholds a neighbourhood, and a
dot leaves it less dark to find. The look that was asked for and the look that decodes were the same
look. The one remaining failure, a long URL under 160px, is a pure resolution limit: the BARE square
symbol fails at the same threshold, so neither the style nor the badge costs anything there.

The bird sits in a rounded badge over the middle at 22 percent of the side, which
`logoBadgeDamageRatio` keeps under a tenth of the symbol - well inside the 30 percent `H` recovers,
asserted at all 40 versions.

### The plate carries the name

An exported code is read off a poster, where a bare grid says nothing about what it opens. So the PNG
is a taller white plate: the code, then the form title in Fredoka and, when the form belongs to one,
the association name in Nunito - the app's own two faces in its own two text colours. The title wraps
to two lines and then ellipsises. `document.fonts.load` is awaited before drawing, or the canvas
falls back to a system face without saying so. The file lands as `canari-qr-<slug>.png`.

### It encodes the ordinary URL, so the deep link is the app's, not the code's

There is no scheme of our own in the payload: it is the same `https://canari.emse.fr/forms/<id>` the
copy button hands out, which the Android manifest claims with an `autoVerify` intent-filter
(`pathPrefix="/forms/"`) backed by `/.well-known/assetlinks.json`. A scan that lands in a browser
rather than in the app therefore says something about App Link verification on that device, never
about the code - `adb shell pm get-app-links fr.emse.canari` is what settles it, and a scanner that
renders the page in its own webview never consults the resolver at all.

## A choice question's free comment and its "Autre" (owner, 2026-11-21, 1.8.0)

**Decision** (owner, 2026-11-21, on a read-only survey of production: 21 forms, 668 answers - *"Oui, en 1.8.0"*).
In one anonymous survey, 6 of 18 questions were a `long_text` "Commentaire" placed right after a yes/no, answered
20-57% of the time, while only 1 of the 42 choice questions offered an "Autre". So a **single choice, a multiple
choice and a drop-down** may now carry (1) an optional **free comment** per question, and (2) ONE **"Autre"
option** whose picker may type what they mean. Charter: principle 2 (the essential is never lost - what a
person says beside a choice is kept, and a build that cannot draw the new boxes still sends its choice), principle 1
(an anonymous form stays anonymous: both texts are free text stored in the answer's own record, no new identity),
principle 7 (one toggle each, nothing else to configure).

**Model.**
- Question: `allowComment?: boolean`. Option: `other?: boolean` (at most one per question). Both on choice types only;
  `normaliseChoiceNotes` (`forms/choice-notes.ts`) corrects anything else at save and LOGS it, because the editor can
  never draw such a payload (an old editor round-tripping a question turned into text; a hand-made call).
- Answer: the choice stays an option id (or a list), so pricing, conditions and results are untouched. The two texts
  ride in the same record under `<id>#comment` and `<id>#other` (`answer-text.ts`: `commentKey`, `otherKey`,
  `noteKeyOwner`). They are NOT questions: `answerSelections` never sees them, so a condition keyed on the option
  chosen treats "Autre" like any other option (its id is in `showIf.answer.optionIds` as usual) and ignores the text.
- **Decision: the "Autre" text is ALLOWED, never required.** A client built before this draws "Autre" as a plain
  option with no box and could not satisfy a requirement; requiring it would lock those clients out of the form.

**Submit and edit** (`settleAnswerNotes`, run where hidden answers were already dropped). A text is stored, trimmed,
only when its question is visible and (comment) the question takes one or (other) the answer really picks the "Autre"
option; otherwise it is dropped and logged at debug. A text of a question the form does not declare is dropped. An
empty text is the absence, like every unanswered question. The DTO counts the texts apart from the questions' cap
(100 + 100). On an answer EDIT the `#other` of a price-locked question stays with its locked choice; the comment is
free to change.

**Every consumer of an answer, enumerated (2026-11-21).**

| Consumer | What it does with the texts |
| --- | --- |
| XLSX export (`exportSubmissions`) | "Autre" reads `Autre: text` INSIDE the answer cell (one value per row to count); a comment gets its own column `<label> - <comment word>`, written when the question takes one or an answer holds one from when it did. The word is the client's (`ExportLabels.comment`, required like `file`: an app older than this one exporting such a form is refused with a clear 400 until updated). |
| Responses table / panel (`submissionTable.ts`, `FormSubmissionsTable`) | the cell reads `Autre: text`; the comment shows under the answer in the detail panel, which opens whenever a comment exists (`panelAddsNothing`). A person who left ONLY a comment is listed. |
| Responses search (`responsesView.ts`) | searches both texts. |
| Results summary (`choiceResults`) | counts "Autre" as an option; the texts are not aggregated. |
| Pricing / `calculateModifiers` / price grid / `answerSelections` / conditions | unchanged: they read the option id only. |
| Organiser alert, guest receipt, payment, reminders | read no answer. |
| Own-answer page and edit | the fill pages bind both texts; `selectionsFromAnswers` passes them through; `editedAnswers` leaves a locked question's `#other` out. |
| Booking spaces | not offered (`offerChoiceNotes={false}` in the space editor): bookings answers are not stored by this service. |
| Account erasure / retention | the texts are free text of the same class as a long answer, in the same record. |

**Editor.** `ChoiceNotesEditor.svelte`, under a choice question's options (the card, not the add wizard): a switch
"Option Autre" that adds or removes the one `other` option (the option stays editable in the options list; the
switch reads whether one exists), and a switch "Commentaire libre". The fill card draws "Autre" last whatever its
stored place, shows the text box only while "Autre" is picked, and sends neither text when it is empty or when
"Autre" is no longer the answer.

**Old clients.** An old app FILLING a form with these: draws "Autre" as a plain option, no comment box - nothing is
lost, nothing blocks. An old app EDITING such a form round-trips both marks (its editor spreads unknown fields),
so they survive its save. A new editor on a server older than this change (a store build reaches phones before
production deploys): the whitelist drops both fields, the toggles read off again after the save - the same
visible, harmless failure as any new field; no estate gate was added for it.

## Answer formats on a short text question, and the empty answer stored as absent (owner, 2026-11-21, 1.8.0)

**Decision** (owner, 2026-11-21, read-only production survey: *"lancer maintenant"* for answer formats, G-VALID of
[the audit](../../forms-capability-audit-2026-11-06.md#5-the-other-gaps-ranked)). Of 419 short answers in production, 18%
were a bare 1-3 digit number, 6 looked like phone numbers, 18 were "oui", "non" or "x" typed by hand, and 93 skipped
optional answers were stored as `""`. Charter: principle 2 (the essential is never lost - a refused answer keeps what
was typed and says why; an old app is never locked out), principle 7 (one picker, bounds only for a number).

**Model.** A `short_text` question carries `format?: 'number' | 'phone' | 'email'` (absent = free text) and, for
`number`, `min?`, `max?` (inclusive) and `allowDecimals?`. **Decision: whole numbers by default, decimals on request**
(ages, counts and quantities are the production cases; a decimal comma is accepted and stored as a point).
`normaliseAnswerFormats` (`forms/answer-format-rules.ts`) drops the settings from any other type, drops bounds/decimals
from a phone or e-mail, and refuses a minimum above the maximum (`FORM_FORMAT_RANGE_INVALID`).

**One judgement, two sides.** `answer-format.ts` / `answerFormat.ts` is a declared byte-for-byte copy (like
`answer-text.ts`): `judgeAnswerFormat(rule, raw)` returns the NORMALISED text to store or a `problem`
(`not_a_number`, `not_an_integer`, `ambiguous_separator` (more than one `.`/`,`), `below_min`, `above_max`, `not_a_phone`, `not_an_email`). Number: optional minus,
digits, `.` or `,` decimals, at most 15 digits, stored as canonical decimal text, never an exponent (`3,50` -> `3.5`, `007` -> `7`, `0.0000001` stays as typed). Phone: optional `+`,
7-15 digits, spaces/dots/dashes/brackets allowed, stored as typed (trimmed). E-mail: shape only (one `@`, dotted domain,
254 characters) - the page cannot know more, and the existing guest e-mail check is unchanged.

**The server is authoritative and the error is typed.** `settleAnswerFormats`, at `submit` and at an answer edit
(visible, editable questions only), re-judges what the page judged and stores the normalised text; a refusal is
`400 { code: FORM_ANSWER_FORMAT_INVALID, itemId, problem, min?, max? }`, worded by the page from the code and `problem`,
never from the English sentence. The fill page (`firstMissingAnswer`, kind `format`) holds the send on the first fault,
required or not, and says the bound it broke; a blank optional answer is never judged, a blank required one is "missing".

**The empty answer is stored as absent.** `dropEmptyAnswers` removes `""`, `null` and `[]` at submit and edit. Readers
checked before the change: `isQuestionAnswered` and `hasValue` (both read "" as unanswered), `canonical` in
`answer-edit.ts` (absent = `""`, so a locked answer compares equal), `answerText` (`""` and absent both read empty),
the responses table (`answeredItems` drops empty text), the export (empty cell), conditions (`answerSelections` ignores
both), `selectionsFromAnswers` (absent keeps the empty shape). No reader needed `""` itself. **Rows already stored with
`""` stay readable; no data is rewritten.**

**Export.** A `number` question writes a real number cell (`Number(text)`), so the sheet can sum and sort it; a phone
stays text (a spreadsheet would eat its leading zero); a stored answer that is not a number (written before the
format) stays the text it was.

**Editor and fill.** `ShortTextFormatEditor.svelte` under a short text question (not in a booking space:
`offerChoiceNotes={false}`): a picker (Texte libre / Nombre / Telephone / E-mail), min and max inputs and a decimals
switch for a number. The input asks the keyboard for its pad (`inputmode` numeric/decimal, `type=tel`, `type=email`;
a number stays `type=text`, because `type=number` swallows a typed comma in some locales).

**Old clients.** An old app FILLING such a form draws a plain text box and sends text; the server judges it and
refuses a bad one with `FORM_ANSWER_FORMAT_INVALID`, which that app words as its generic answer error (it has no
sentence for the code) - the person keeps the page and corrects. An old app EDITING round-trips the unknown fields.
A new editor on an older server loses the settings at save (whitelist), no gate.

**Not built, on purpose: the yes/no hint.** Suggesting a choice type when a short text label reads like a yes/no
question was judged not cheap enough to be quiet (a label heuristic in French and English, shown while typing); the
production signal is better served by the new choice comment and "Autre" above.

## Pages, a confirmation message, and date and time answers (G-SECTIONS, G-CONFIRM, G-DATE, 2026-12-24)

Three gaps of [the audit](../../forms-capability-audit-2026-11-06.md#5-the-other-gaps-ranked), built with the
cheapest reversible design each; none needs a migration.

**Pages: a `section_block`** (G-SECTIONS). One more block kind in the same `items` list
([blocks](#text-and-image-blocks-between-the-questions-owner-2026-11-21)): `label` is the page's title,
`description` an optional Markdown intro, and it may hold no text (a plain break). `formPages.ts`
(`pagesOf`) cuts the VISIBLE items at each section: the items before the first section are page one, a
section starts its page, a form with no section is ONE page and is drawn as ever. **Every item stays
mounted** - a page not shown is `hidden` - so answers, prices, conditions and the send read the whole form;
paging is presentation only and no server rule changed (visibility was already judged there). `FormPager`
draws "Page n sur m" with the way back and the way on. "Page suivante" judges the page's own required
questions first (`firstMissingAnswer` on that page's items) and says the fault on its card; the real
send judges the whole form and, when the first fault sits on another page, shows that page before
scrolling to it. The submit bar (signed-in page) and the guest page's identity, payment and send block
show on the last page only (a read-only submitted answer keeps its bar on every page). A page with
no visible item is DROPPED (a section whose items a condition hid, or that has none - its heading alone is no page),
so a reader never meets an empty page. The reader is tracked by the page's KEY (`pageTracker.svelte.ts`: a condition
adding or removing an EARLIER page does not move them; `clampPage` keeps them in range when their own page is gone),
and goes back to the first page on a send, on entering edit mode and on another form. After "Page suivante" or "Page
precedente" the page's container takes focus (the "next" button vanishes on the last page), the progress is a polite live
region, the nav is labelled, and the scroll respects `prefers-reduced-motion`. A server 400 naming one item
(`FORM_ANSWER_FORMAT_INVALID`, `FORM_BLOCK_INVALID`) shows that item's page. A priced shop form keeps its order bar (the
running total) on every page and its send on the last only. Not built: "go to
section" jumps (branching by page) and conditions on a grid answer - a question's `showIf` already hides
questions, which covers the branching the audit's trips and recruitment forms asked for.

**A confirmation message: a `confirmation_block`** (G-CONFIRM). `description` is the Markdown text, `label`
an optional heading; at most ONE per form (`FORM_BLOCK_INVALID` on a second, and on one with no text). It
is stored in `items`, so duplication, drafts and revisions carry it with no column. The fill pages never
draw it in the body (`pagesOf` skips it): it appears once the answer is sent - the guest page's "sent"
card and the signed-in page under the bar, for as long as the person has an answer. Decision: **no push and
no e-mail** (the audit's "push to members" half is left out; e-mail stays out by PP2). An older app draws it
as a text-like question in the body (never required, so nothing blocks).

**Date and time answers: formats of a short text question** (G-DATE, G-TIME). Not two new types: `date`
and `time` join `number`, `phone` and `email` in `ANSWER_FORMATS` ([formats](#answer-formats-on-a-short-text-question-and-the-empty-answer-stored-as-absent-owner-2026-11-21-180)),
so the judgement, the typed refusal, the editor's picker and every reader of a short answer are already
there. The fill page draws the native `type=date` / `type=time` input; the judgement (both copies of
`answer-format.ts`) accepts a real calendar day `YYYY-MM-DD` (from 1900, never `2026-02-30`) or a time
`HH:MM` (`H:MM` is padded), stored as that text so it sorts; problems `not_a_date`, `not_a_time`. An older
app draws a text box and the server judges it. Export keeps the text.

**Not built: G-DATEPRICE** (the early-bird, a price that changes at an instant). It needs a new dimension
kind shared with the audience conditions, the DB clock in `PricingFacts`, and an answer to "the price on the
screen changed between the display and the send" that the quote mechanism does not have; it stays in the
[backlog entry](../../backlog.d/forms-payments-and-shop.md).

## A group made from a form's respondents (owner, 2026-11-19)

**Decision** (owner, 2026-11-19, from a user's request): a "Créer un groupe" button on the responses screen
creates a group conversation with everyone who answered, the same effect as creating a group and adding each
respondent by hand. Charter: principle 1 (an anonymous form's group would reveal who answered, so it is never
offered there).

- **Who has it:** whoever reads the named answers (`assertFormManager`: the creator and the managers). The route
  is `GET /forms/:id/respondents` (`form-respondents.ts`, `FormsService.respondentsForGroup`).
- **Where it is refused, on the SERVER:** an anonymous form (`409 FORM_RESPONDENTS_ANONYMOUS`) and a public form
  (`409 FORM_RESPONDENTS_PUBLIC`, a guest has no account). The button is not drawn there either
  (`respondentGroupOffered`), but the refusal never depends on it.
- **Who counts:** each account once, in first-answer order; a guest row, a `cancelled` and an `expired` answer
  name nobody. A waiting-list answer counts, the person answered. The signed-in account is never one of its
  own members.
- **The button only fills the picker** (`groupDraft.svelte.ts`, memory only, named by the account that made
  it): the chat page's sidebar opens the new-discussion panel with the respondents chosen
  (`SidebarNewChatModal`'s `initialMembers`), and the member names the group and presses create. The invitation,
  the admission and the outcome it tells are exactly a manual add's: the button grants no new power.
- **No ceiling exists to share.** The "same group-size ceiling" of the decision is vacuous today: the panel and
  the invitation path hold no member limit (production's largest group conversation is 42 people,
  [dm-vs-community-encryption](../../protocols/dm-vs-community-encryption.md)). If one is added to the invitation path,
  the button inherits it and must say the count it refused, never truncate (not built, nothing to refuse).
- **Respondents who left** (no `users` row) are skipped and COUNTED: a toast names how many. Fewer than two other
  people is refused in a toast (one person is a direct conversation).
- **Read on the Mi 9T (1.8.2-alpha.7, 2026-11-26):** the panel opens with the other respondents chosen and the group is made with every member admitted.

## Note on form management

Association admins reach the same list, scoped to their association, through the associations
module (`edit/EditFormsTab.svelte`, [one list](#one-list-for-forms-and-for-an-associations-tab-owner-2026-11-13)).
Building and configuring a form happens in the two admin routes above.

## Tests

`apps/social-service/src/forms/forms.service.cotisation.spec.ts` (the config refusals, the
`MANAGE_MEMBERS` gate, link immutability, granting on payment) and `forms.service.list.spec.ts` (both
sources, dedup, ordering, naming). The unified list is tested in `FormsManagerList.svelte.test.ts`
(the row, both scopes, the menu, the responses link, cash), `EditFormsTab.svelte.test.ts` (what is
the tab's own) and `associations.service.list-forms.spec.ts` (its source). The forms module had no test at all before 2026-08-23.

The matrix carries its own: `pricing/audience.spec.ts` (`matchesCondition`, every criterion shape),
`pricing/price-matrix.spec.ts` (cell resolution, the `others` bucket, completeness), `validate.ts`'s
refusals through `forms.service.matrix.spec.ts` (an incomplete grid, a double-counted question, a
condition with no criterion), `forms/visibility.spec.ts` (memoisation, cycles, the legacy pair
ANDed with `showIf`) and `frontend/src/lib/pricing/priceMatrix.test.ts` (the cross product and the
payload). What the boutique does with the same grid is covered by `products.service.spec.ts` - see
[cotisations](../../cotisations-checkout-and-closing.md#a-product-prices-on-the-same-grid-a-form-does).

**The reading of a stored answer is a DECLARED DUPLICATE**, and the two suites over it are why.
`frontend/src/lib/forms/answerText.ts` and `apps/social-service/src/forms/answer-text.ts` are the
same file byte for byte, declared in `.github/scripts/lib/declared-duplicates.mjs` so a gate refuses
them drifting; `answerText.test.ts` and `answer-text.spec.ts` assert the same cases on each side.
They answer ONE question - what did this person answer - asked by the responses table and by the
XLSX an hour later, and those two must not be able to disagree. The copy exists because there is no
TS library between `frontend/` and `apps/` ([libs](../../libs.md)). `submissionTable.test.ts` covers
which questions become columns, and `FormSubmissionsTable.answers.svelte.test.ts` mounts the
component for the part neither file can prove: that a column arrives as a header AND a cell, that the
panel is shut until opened, and that its `colspan` still spans the whole header.

The file question has its own suites: `form-files.service.spec.ts` (every upload refusal - wrong
type read from the bytes, too big, closed/public form, not a file question, too many pending - the
ownership statement at submit, the download's 404/410), `forms.service.file.spec.ts` (refused at
save on a public or anonymous form, attached inside the submit transaction, the manager list),
`forms.controller.files.spec.ts` (a non-manager download refused before any byte is read; the
headers), `form-file-retention.scheduler.spec.ts` (a stateful fake database and media service: the
purge run twice, a blob that fails, a file of another class whose id sits in an answer left alone),
and media-service's `media.service.form-file.spec.ts` (the class refused on every client route and
by `DELETE /media/:id`, the purge allowlist, EXIF/ICC stripped with the orientation applied, a PDF
byte-identical). Front: `fileQuestion.test.ts` (empty type, HEIC), `FormQuestion.svelte.test.ts`
(progress, cancel, the busy signal), and the file cases of `answerText.test.ts` and
`FormSubmissionsTable.answers.svelte.test.ts`.

**What a mock cannot prove runs on a real Postgres**: `form-files.integration.spec.ts` applies
migration 085 to a throwaway schema and drives the real service and scheduler - a claim past the
window, by another uploader, of a purged row, from another form, two submissions racing for one
file (exactly one wins), `attachedAt` on a reused submission, twelve parallel uploads (exactly ten
kept), the purge run twice and a lowered retention. It is the ONLY test guarding the `GREATEST(...)`
on `attachedAt`, the advisory lock and the claim SQL as Postgres executes it, and **it runs in CI on
every pull request touching social-service** (`test-social-integration`, against production's
PostgreSQL, failing on any skipped test - [cicd](../../cicd.md#package-1-opening-a-pull-request-ciyml)).
Locally:

```sh
docker run -d --rm --name formfiles-pg -e POSTGRES_PASSWORD=it -p 55432:5432 postgres:18-alpine
cd apps/social-service && SOCIAL_IT_DATABASE_URL=postgres://postgres:it@localhost:55432/postgres \
  bun run test -- src/forms/form-files.integration.spec.ts
```

`frontend/src/lib/utils/qrCode.test.ts` answers the QR claim on PIXELS rather than on the badge's
arithmetic: it rasterises a symbol in pure JS through the SAME exported geometry the canvas draws
(`moduleCorners`, `moduleContains`, `finderShapes`, `badgeShape`) and hands the buffer to `jsQR`, a
real decoder that knows nothing about how the image was made - with no badge, with it, and on a link
far longer than a form URL. happy-dom has no 2D context, which is why the canvas itself is not under
test and the geometry is exported instead of inlined: a retuned radius moves the test with it.

## The paid half: what it needs, scoped 2026-09-30

Found while scoping it, so it is not re-derived (Lydia is live in production since 2026-11-06, [backlog](payments.md); the paid half itself is its own work packages):

- **The payer's e-mail IS Lydia's `payerRecipient`** - the Lydia payer-address blocker resolves itself for a
  guest form, since the guest types an e-mail. It does not for a logged-in boutique purchase.
- **`social-service` calls `core-service`'s `create-checkout-session` WITH the shared internal
  secret** (`internalCoreRequestConfig()`, `apps/social-service/src/internal/core-request.ts`), and
  the route has accepted it since 2026-10-07 (`apps/core-service/src/payment/payment.controller.ts`
  documents the 401 it used to answer). This line said "no credential" until 2026-10-15, which was
  stale. A guest needs no `X-User-Id` for the checkout itself; what is still NOT verified is one
  observed paid form on dev.
- **Fulfilment works without a `userId`** since WP-P1: the purchase record takes NULL and the
  cotisation grant is skipped (and refused at save).
- The scope widened on 2026-10-15 (PP1): price, ANSWER grid, supplements and cash; never a grid on
  the profile nor a grant.

## Four defects found on dev v1.1.2-alpha.2 (2026-10-07)

- **Deleted form = `404`, not an empty `200`.** `FormsService.get` returned `null` and Nest sent a
  `200` with no body, which `getForm` could only call "Empty response from server" in raw English.
  It now throws `NotFoundException`; `getForm` throws the typed `FormNotFoundError` on a 404 and the
  view and edit pages render `form_view_not_found` (Paraglide).
- **A global admin who is not a member** arrived from an association's Formulaires tab with no
  selector (the builder lists MEMBERSHIPS) and a preselected id that matched nothing.
  `lib/associations/requestedAssociation.ts` fetches the requested association when the memberships
  lack it; the server stays the authority (it lets a global admin create for any association).
- **A paid form's refusal reason** now carries the same "Le prestataire de paiement a refuse ce
  paiement" sentence as the shop toast: `submitForm` throws a `SocialApiError` (typed `code`), and
  `providerRefusalMessage` (`lib/associations/paymentRefusal.ts`) words it for both surfaces.
- **No Stripe copy anywhere in the form UI (2026-10-07, user: only Lydia "Paiement Canari" and
  cash).** `lib/associations/paymentProviderCopy.ts` `onlinePaymentCopy`: the form editor shows ONE
  non-selectable online line ("Paiement Canari", paid on Lydia's secure page) and the cash toggle.
  A leftover `stripe` or `disabled` provider shows an explicit "unavailable" line, an unknown one a
  neutral line without description - never a default. Saved cards stay Stripe-only via
  `supportsSavedCards` until the backend batch (see [payments](payments.md)).

## Closing a form by hand, and the closing date (owner, 2026-11-16)

*"Il faudrait un bouton pour clore le formulaire."* The form already had `closedAt` (`isFormOpen`,
`assertFormOpen`, the refusal `FORM_CLOSED`, the fill page's "Ce formulaire est ferme", the link
preview's "Ferme"); only the manager's way to write it was missing.

- **Close / reopen**: `POST /forms/:id/close` and `POST /forms/:id/reopen`
  (`FormsService.setClosed`), gated by `assertFormManager` - the owner of a personal form, a member
  holding MANAGE_FORMS on the association, a global admin; the creator of an association's form who
  does not hold the flag is refused (2026-11-14 rule). Both are idempotent: closing a form already
  closed keeps its first end date, closing one whose end is still to come ends it now, reopening
  clears the column whether the end is past or to come. Not a draft's action (the menu hides it).
- **Not in the revision**: `closedAt` is excluded from the draft fingerprint
  (`FORM_FINGERPRINT_SQL`), and the two routes write the column alone, so closing never shows
  "Modifications non publiees".
- **An edit no longer reopens a form** (found while building it): `update` used to store `null`
  whenever the payload carried no `closedAt`, so publishing any edit reopened a closed form. Absent now
  KEEPS the stored end and `null` clears it. The editor sends `closedAt` only when its field differs
  from the published form's (`closedAtPayload`), so a revision never repeats a stored value and undoes
  a close made since; a manager who types a date in the field AND closes from the list before
  publishing still publishes the typed one (rare, visible in the field).
- **The date field**: "Date de cloture" after "Date d'ouverture" in the advanced settings, the same
  `DateTimeField` with `min` set to the opening. An end that is not after the opening
  (`formWindowInvalid`) is said under the field and refused at "Publier"; the server refuses it too,
  typed (`FORM_CLOSE_BEFORE_OPEN`, `form-window.ts`), on create and on edit, judged on the values the
  save will store.
- **The list**: a closed form (its end has passed; a future end is a scheduled close and shows
  nothing) carries a "Ferme" badge and its menu offers "Rouvrir" instead of "Clore le formulaire".
  Closing asks a confirmation, reopening does not.
- **THE SERVER DECIDES WHETHER A FORM IS OPEN, NEVER THE DEVICE CLOCK** (read on the Mi 9T,
  2026-11-17; owner directive "deterministe, pas de pansements"). `formWindowState`
  (`form-window.ts`) is the ONE rule - `not-yet` before the opening, `closed` from the end instant on,
  else `open` - and `isFormOpen` / `assertFormOpen` (the refusals `FORM_NOT_OPEN_YET` /
  `FORM_CLOSED`) are built on it. `GET /forms`, `GET /forms/:id`, `GET /public/forms/:id` and the
  close/reopen answer all carry its verdict as `windowState`. The client's `formWindowState` /
  `isClosedForm` / `opensLater` (`formWindow.ts`) read that field, so the list badge, the public
  page and the member page share one implementation and a phone whose clock is behind the server no
  longer reads a just-closed form open (after the close answer, and after a refetch). The old
  `<=` (client) against `<` (server) mismatch is gone: the end INSTANT is closed on both sides (`<=`),
  so a close, which writes `closedAt = now`, answers `closed` from the very instant it stored - the
  answer is computed from that same `now`, never from a second clock read.
  - **Additive**: an older server sends no `windowState`; the client then falls back to comparing the
    dates with its own clock and logs ONCE at warn that the server sent none (reaching it means the
    server is older than the client: a signal, not a path). An older client ignores the field.
  - **Every screen reads it**: the list, both fill pages and the link-preview card
    (`formStateLabel`, "Ouvre le ...") call `formWindowState`; none compares `opensAt` / `closedAt`
    with `Date.now()` any more (a phone behind the server drew an already-open form as "opens on
    ..." and locked it). The two fill pages share `useFormWindow` (`useFormWindow.svelte.ts`).
  - **The link-preview cache is acceptable as is**: the label it keeps is the server's verdict AT THE
    READ (`windowState` of the fetched form), held for the session, like the rest of the card. It is a
    snapshot of a past server answer, not a clock judgement that drifts - a form closed afterwards
    shows its old card until the next session, and the page behind the card says the truth.
    `FormCard` (a post's own form card) still takes its "opens on" from the post's `opensAt`; it
    does not decide whether the form takes answers.
  - **The member page** shows "Ce formulaire est ferme.", locks the questions and disables send; and
    `handleSubmit` and `saveEdit` each refuse a closed form without a request.
  - **While the page stays open**: a typed `FORM_CLOSED` / `FORM_NOT_OPEN_YET` refusal of a send or a
    changed answer is the server's NEWER verdict (`windowRefusalState`): the page takes it
    (`useFormWindow.adopt`) and redraws closed (or not-yet) at once, on the public page as on the member
    page. A not-yet refusal on a form loaded with no `opensAt` draws "Ce formulaire n'est pas encore
    ouvert." (no date) and disables send; a successful read of the form clears the adopted state. That covers a manager closing the
    form, or a scheduled end coming, while a respondent has it open. **No timer switches the page at
    the scheduled end**: the refusal path alone is judged sufficient - nothing is lost (the refused
    answer is not stored) and a timer or a `closesInMs` countdown would be a second clock to keep
    right for what the typed refusal already says.
- **A form not open yet cannot be closed** (lead, 2026-11-16, during the owner's absence; reversible,
  option (a) of the PR review). Closing writes `closedAt = now`, which would fall BEFORE a future
  `opensAt`: every later edit was then refused `FORM_CLOSE_BEFORE_OPEN` over a date the manager
  never typed. `setClosed` now refuses it, typed (`FORM_CLOSE_NOT_OPEN_YET`, `form-window.ts`,
  "Ce formulaire n'est pas encore ouvert..."), and the list hides "Clore le formulaire" while the
  opening is to come (`opensLater`); such a form takes no answer yet, so its opening is what to move
  or clear. "Rouvrir" is unchanged. The other option, judging the window only on bounds an edit
  writes, was not taken: it keeps a state the invariant calls impossible.
- **A close is never written back by an edit that did not carry it**: absent, `closedAt` is left out
  of `update`'s whole-entity save, so a close committing between an edit's read and its save stands.

### A payment in progress when the form closes

`assertFormOpen` has TWO call sites: `submit` (a new answer) and `editAnswer` (a respondent changing
one). `myEditableAnswers` reads `isFormOpen` to offer nothing. Nothing else reads `closedAt`: the
payer's return (`confirmPayment`), the provider's callbacks, `markPaid`, a cancellation and the expiry
job settle a row through the row's own state. So when a form closes with a payment started:

- the pending row keeps its seat for its 30 minutes and is paid normally (`markPaid` -> `paid`);
- if it is never paid, the expiry job moves it to `expired` and the seat is released;
- a late payment on an expired row is decided by capacity as before, closed or not;
- no NEW answer is accepted (`FORM_CLOSED`), and an answer already stored cannot be edited.

Tests: `forms.service.close.spec.ts` (who may, what is written, the edit keeping the end, the window)
and `forms.service.seat-hold.spec.ts` ("a form closed while a payment is in progress").

## An archived association's form is closed by its link (2026-11-14)

`respondentFormWhere` carries one more clause: the form's association, when it has one, is not
ARCHIVED (`associationArchivedSql`). So every respondent path above answers a form of an archived
association exactly as it answers a draft - 404, or the absent-form shape on `check` - and
`GET /forms/:id` serves it to its managers alone, judged by that same `where`. A submit and an answer
edit read the association again `FOR SHARE` before the form's seat lock. A submitter's own answer,
its cancellation, `confirm-payment` and the payment callbacks never read the archive, so money issued
before it settles. The rule, the defaults taken and the proof are in
[associations](associations.md#what-an-archive-closes).

## A form with submissions is archived, never removed (2026-10-11)

`submissions.formId` had no foreign key, so deleting a form orphaned its submissions (29 on prod and dev, 5 paid: the payers' records, nameless). Migration 081 adds `forms."deletedAt"` and `submissions_form_fk` (`ON DELETE RESTRICT`, never CASCADE: a cascade would delete paid rows). No tombstone rows exist.

- **One removal path**, `retireForms(manager, { formId } | { associationId })` in `apps/social-service/src/forms/retire-forms.ts`: a correlated `EXISTS` on `submissions` decides per form - archive (`deletedAt = now()`) when it holds any, hard delete when it holds none. `FormsService.delete` and the association delete (inside its one transaction) both call it; a bare `remove` or `manager.delete(Form, ...)` would now be refused by the key.
- **Respondents and lists never see an archived form**: `list` (admin, owned, association scan), `get`, `getPublic`, `submit` (member and guest), `hasSubmission` and `subscribeReminder` filter `deletedAt IS NULL` and answer 404 / no right to submit.
- **Staff still do**: `assertFormManager` and `getSubmissions` do not filter, so an archived form's submissions stay readable by id (owner, global admin, MANAGE_FORMS of the association). An archived form keeps its `associationId`; deleting the association archives rather than detaches it, and it appears in no list, so it cannot show as "Personnel".
- **The migration refuses to run while orphans exist**: it RAISES with their count, so it cannot deploy before the data is cleaned. The 29 orphans were backed up and deleted on both estates on 2026-10-11, and the migration shipped in `v1.2.4` (first on dev in `v1.2.4-alpha.1`). It is idempotent (`IF NOT EXISTS`, a `pg_constraint` check).
- **Every call was a SQL syntax error from `v1.2.4` to its fix (found 2026-10-19)**: TypeORM's `getQuery()` returns a bare `SELECT ...`, so `EXISTS ${sub}` produced `EXISTS SELECT ...`. Form deletes and association deletes both failed. The unit spec's mock returned the parentheses itself, so it passed; the spec now mocks the bare string, and `retire-forms.integration.spec.ts` runs it against PostgreSQL.
- **Still owed (carried over when the backlog entry was closed, 2026-10-18)**: an integration run of migration 081 on a real database (none was reachable when it was written), and the purchase-history name of a paid submission of an archived form (the form row still exists, so it is nameable; not exercised).


## An online payment holds its seat for 30 minutes, and a late one is decided from the row (2026-10-15)

Measured on `main` before this: `submit` counted `pending` toward `maxSubmissions` and nothing ever released it, so an abandoned checkout kept its seat for ever (cash had its own expiry, `expireStalecashPayments`). Decisions PP3 and PP4 of the paid public forms chantier (`public-paid-forms-chantier.md`, planning), for ALL forms, then D1-D3 (user, 2026-10-15) after the adversarial review.

- **The hold is read from the row.** `apps/social-service/src/forms/seat-hold.ts` holds the one constant (`PENDING_PAYMENT_HOLD_SECONDS`, 30 min, from which the Lydia request's shorter lifetime is derived, D1 below) and the one SQL fragment (`PENDING_HOLD_CUTOFF_SQL`, on the DATABASE clock: the column is a `timestamp` written by the database's `now()`, and the service process does not run in the same zone - measured +2 h against a UTC session). The hold counts from **`paymentRequestedAt`** (migration 084), the instant the row's CURRENT payment request was issued, not from `createdAt`: `submit` reuses a live pending row and issues a new request, and the hold restarts with it. `seatHoldingWhere` counts `paid`, `free`, `pending_cash` and a `pending` younger than the hold; the seat count, `get`, `getPublic`, `hasSubmission` and the reuse in `submit` all read it, so a seat is free the moment the hold passes, whether or not any job ran.
- **A retry is not a new answer.** `submit` looks the person's live pending row up BEFORE the capacity check: it already holds their seat, so a retry on a form it filled is reused instead of being refused as "Form is full" (which it was on `main`).
- **The job only makes the row say it.** `FormReminderScheduler.expireStalePendingPayments` (every 5 min, a `running` flag against self-overlap) first reads at Lydia every `pending` row whose request has ended and settles it on a verified answer (the reconciliation sweep, [lydia-api](../../lydia-api.md#7-reconciliation---the-sweep-lydias-documentation-asks-for)), then moves what is left `pending` past the hold to `expired` - both by ONE hold cutoff read from the database clock at the start of the tick (`pendingHoldCutoff`), so no row is expired that the read did not select - never a delete, the row is the trace a late payment is matched against. Its `WHERE` names the only state it leaves, so a second run moves nothing. `paymentMethod` tells an online `expired` (null) from a cash one (`cash`).
- **A late payment (`markPaid`) is decided under the form's row lock** (`lockFormSeats`, `SELECT ... FOR UPDATE` on `forms`, READ COMMITTED). A row still holding its seat becomes `paid`; one that holds none (`expired`, `cancelled`, `pending` past the hold) becomes `paid` while the cap has room, else **`paid_over_capacity`**, logged at WARN with the submission, the form and the amount. It grants no cotisation (no seat was given) but keeps its purchase record (the payer's trace). It is refunded from Canari like any confirmed form payment ([payments](payments.md#refunds-from-canari-enrolment-lot-4)): a total refund turns it `refunded`.
- **What a payment buys runs from durable flags.** The cotisation grant and the purchase record run after the payment's commit; `cotisationGrantedAt` and `purchaseRecordedAt` (migration 084) are CLAIMED by a conditional `UPDATE` only one caller can win, and released if the effect failed. A replay of the same payment (a repeated Lydia callback, or the callback and the payer's return - `confirmPayment` - both landing in `markPaid`) finishes only what is still NULL: before this, each call re-granted and wrote another purchase record, and a failed grant was lost for good. The migration sets both flags on every row already `paid`, because the old code ran both effects on every call.
- **The row names its current request by BOTH of Lydia's ids.** `request/do` answers a numeric `request_id` (what the callbacks and `request/cancel` carry) and a `request_uuid` (what `request/state` and the return URL carry), measured on the sandbox 2026-10-15 ([payments](payments.md)). `submit` stores the first in **`paymentRequestId`** (migration 084) and the second in `stripeSessionId`, by named-column `UPDATE`: the whole-entity `save` it replaced wrote the pre-transaction `paymentRequestedAt` back and silently undid the hold restart of a reuse (measured on Postgres 18).
- **`markPaid` never decides by id, but accuses a foreign one.** One payment can reach it under TWO ids (the callback's `request_id`, `confirmPayment`'s `request_uuid`), and the row now stores BOTH, so idempotence still comes from the row alone (a settled status is a no-op, the two flags) and a replay by either id is silent. The id that settled the row goes in **`paymentSettledBy`** (migration 084) and `stripeSessionId` is no longer overwritten. A confirmation on a settled row naming NEITHER stored id is a second request paid for one answer: logged at ERROR with both sides, status unchanged (the money landed; refusing would hide it). A row written before 084 names only its uuid, so its own callback's numeric id is not accused.
- **One answer per person, at submit (2026-10-21).** A submit after a PAID answer on a single-answer form inserted a new row and issued a new `request/do`, and a second paid purchase was recorded for one answer. `submit` now reads the person's rows UNDER THE FORM LOCK (`answerHoldingWhere`: every seat-holding row plus `paid_over_capacity`) and refuses ANY such row other than the live pending one it reuses - every row is read, not the newest, so an older paid answer behind a newer pending one still refuses (review of #2215) - with **409 `ALREADY_ANSWERED`** (Paraglide `form_already_answered` via `paymentRefusal.ts`) before anything is issued: it is checked FIRST, before the settle that would cancel a pending request at Lydia, and again under the lock. `hasSubmission` reads the same predicate, so the page shows such an answer as answered - and, reading every such row as the guard does, shows the most decided one (`pickShownAnswer`: paid or paid over capacity, then free or cash, an online `pending` last), so a legacy older paid row behind a newer pending one no longer shows "pending" with a retry the server refuses. Logged at INFO: a second tab or a back button is expected, not an accusation. A `cancelled` or `expired` row (declined, cancelled or expired request) is no answer, so the retry after it goes on. Anonymous forms keep their registry, guests and multiple-answer forms are untouched. Tests in `forms.service.seat-hold.spec.ts`. Controls, each run by deleting the check: the lock-held check alone fails one test, two simultaneous FREE answers by the same person (both pass the early check before either row exists, and only the check under the lock stops the second insert); the early check alone fails two, an older paid answer behind a live pending row (the lock-held check still refuses, but only after the settle has cancelled the request at Lydia); both together fail seven; the newest row picked again in `hasSubmission` fails three.
- **One answer per person, also for a late payment.** On a single-answer form, a late payment whose payer already has another row holding a seat or paid lands `paid_over_capacity`, logged at ERROR: never a silent second `paid`.
- **Two decisions of the lead session, 2026-10-22 (decided as lead, not by the user's own word).** (1) A refund done OUTSIDE the app, or a manager deleting a paid answer, does NOT free the single-answer slot: `ALREADY_ANSWERED` stays. A TOTAL refund through Canari (enrolment lot 4, [payments](payments.md#refunds-from-canari-enrolment-lot-4)) does: it turns the answer `refunded` under the form lock, which no longer holds a seat nor counts as an answer. (2) A person holding a `pending_cash` answer who then submits online stays REFUSED; a manager converts or cancels the cash answer first.
- **`cancel-pending` applies only to the row's CURRENT request.** core-service names the request it reports (the callback's `requestId`), and `cancelPendingSubmission` compares it to the stored id under the row lock: another id leaves the row as is, logged, and a report naming none is refused. A row with no stored id matches no report and leaves `pending` through the expiry job. Since #1910 (merged 2026-10-15) the multipart callbacks are parsed, so every cancel or expiry is reported; the comparison and the settled-row no-op are what make that safe. **And the report is a trigger, never the verdict (2026-10-18):** a current, payee-matching report then reads the row's `request_uuid` at Lydia (`settleFromProvider`), and only `declined` or `cancelled-or-expired` (`SETTLED_REFUSED_REQUEST_STATES`) releases the seat - under the lock, while the row still names the uuid read; `paid` records the payment; `open`, an unmeasured state or a failed read keeps the seat (`unreadable` is core's retryable 503) ([payments](payments.md#what-confirms-a-payment-2026-10-16)).
- **What confirms a payment: the callback, and the payer's return when the callback has not (2026-10-15).** It was claimed here that "every payment reaches `markPaid` twice", the callback and `verify-session`. **False, measured on the sandbox** ([payments](payments.md#what-requeststate-answers-and-what-it-does-not-2026-10-15)): `verify-session` took the submission from the `order_ref` it expected `request/state` to echo, and no variant of that call echoes it, so it could never name a submission; and no page reached it anyway, since Lydia does not fill `{CHECKOUT_SESSION_ID}` and the return URL carries `submission_id` instead. The callback was the ONLY confirmation, and a payment whose callback was lost stayed `pending` until the job expired it. `verify-session`, `cancel-session` and `retrieveSession` are deleted. **`POST forms/submissions/:id/confirm-payment`** (submitter or manager) replaces them: on a `pending` row - and on an `expired` or `cancelled` one that names a request, since a payment made at the end of the hold whose callback is lost leaves the row released with no seat (`CONFIRMABLE_PAYMENT_STATUSES`) - it reads the row's OWN `request_uuid` through core-service `payments/request-state` with the Business's vendor token and, on `paid`, calls `markPaid` with that uuid, which decides it like any late payment (`paid` while the form has room, else `paid_over_capacity`) and re-checks UNDER THE ROW LOCK that the row still names the uuid read (`onlyIfRowNames`: a retry that replaced it settled it itself, so nothing is written, at WARN); on `declined` (the payer refused, state 5) or `cancelled-or-expired` (6) it RELEASES a `pending` row to `cancelled` under the row lock, only while the row still names that uuid (`releaseSettledRefusedRow`), so the payer may retry at once (see [a declined payment](#a-declined-payment-releases-the-answer-2026-10-21)); `open` and `unknown` answer the row unchanged, a failed read at WARN. A row whose id is not a Lydia uuid (32 hex digits, `LYDIA_REQUEST_UUID_RE`) - a Stripe-era `cs_...` - is not asked about at all, one INFO line, since core would refuse it with a 400 on every poll. It is throttled per user and submission (`UserResourceThrottlerGuard`, `CONFIRM_PAYMENT_PER_MINUTE` = 12, above the return page's 10-read poll), since each call spends the platform's tokens on Lydia; a 429 ends the poll on "awaiting confirmation". `1 = paid` and `5 = declined` were measured on dev on 2026-10-21 ([payments](payments.md#what-requeststate-answers-and-what-it-does-not-2026-10-15)). The success page polls it instead of the plain read, so a payment reaches `markPaid` once (callback, or return) or twice (both, in either order). Nothing comes from the client but the submission id it may already read - unlike the public `mark-paid` deleted on 2026-08-22. The same measurement found `payments/request-state` refusing every real request: it validated the uuid as the dashed RFC 4122 shape, and Lydia issues 32 hex digits with no dash, so every settle that reached the state read (D2 below) answered 409 on `main` from #1906 until this fix, before any release carried it. Fixed (`SESSION_ID_RE`), with a test that fails on the old shape.
- **What confirms a payment since 2026-10-16: Lydia's answer about the row's OWN request, on either trigger.** The callback is verified with the Business private token of the association that owns the payment, over every received field but `sig` (measured on the sandbox), and is then only a TRIGGER: `provider-confirm` checks the verifying Business is the one the row's request was ISSUED to (`lydiaVendorToken`, never the payee resolved now, so a list's delegation revoked or moved meanwhile loses nothing - [payments](payments.md#who-refunds-a-delegates-payment-the-account-that-took-it-owner-review-of-2967-2026-11-03); an authentic callback of one association never settles another's row) and runs the same `settleFromProvider` read as `confirm-payment` - `markPaid` only on Lydia's `paid`, never on the callback's word or amount. An association with NO key stored has its callbacks refused (one 400, the same as a bad signature) and its form payments confirmed only on the payer's return - the designed state, shown in the Lydia panel as "callbacks cannot be verified yet" until a payout manager enters the key. Mechanism, key storage and the boutique gap: [payments](payments.md#what-confirms-a-payment-2026-10-16).
- **The cancel page tells the payer what happened.** It reads the row first and shows a payment the callback already confirmed as paid (or over capacity), never as cancelled; a cancel that found the request PAID at Lydia (`alreadyPaid`) shows the same; the 409 `PREVIOUS_PAYMENT_OPEN` is an answer, shown with its own title and `form_previous_payment_open`, logged at info rather than as an error; anything else says the cancel is not confirmed and when the answer is released. `paymentCancelView` in `paymentReturn.ts` is the one mapping.
- **Every status move is one locked step.** `submit` takes the form lock too (its REPEATABLE READ transaction prevented neither race its comment named: measured on Postgres 18, four concurrent submits on a 1-seat form took 4 seats on `main`, 1 now). `cancelPendingSubmission`, `validateCashPayment` and `cancelCashPayment` go through `moveLockedSubmission` (row lock, check, write), so a cancel or expiry callback of an old request cannot overwrite a `paid` committed in between.
- **The manager sees it first.** `getSubmissions` and the XLSX put `paid_over_capacity` rows on top (`overCapacityFirst`); `frontend/src/lib/forms/paymentStatus.ts` labels both new words (the XLSX takes them from the client, as above) and colours an over-capacity pill as refused, not settled. The return page (`paymentReturn.ts`) keeps waiting on `expired` (a late payment may still land) and says "payment received, form full" on `paid_over_capacity` - it says the payment is at the top of the organiser's responses and to contact them about a refund, and promises neither a notification (D3) nor a refund, which stays the organiser's decision (made from the Achats tab).

### A declined payment releases the answer (2026-10-21)

Measured on dev (sandbox): a payer who DECLINES on Lydia's page leaves the request in state `5`, Lydia sends **no callback** and shows its own error page with **no link back**. core-service read `5` as an unmeasured `other`, so the answer stayed `pending` and a retry answered 409 `PREVIOUS_PAYMENT_OPEN` for up to 30 minutes, with no button on the form.

- **The state is a TYPE, classified once at the provider boundary**: `CheckoutRequestStateKind` (`payment-provider.interface.ts`) is `open | paid | declined | cancelled-or-expired | unknown`, from `LYDIA_REQUEST_STATES` (`lydia-payment-provider.ts`: 0 / 1 / 5 / 6). `unknown` - any other code, logged at WARN - is never paid and never settled. social-service reads the wire value through `toRequestState` (`seat-hold.ts`); a word it does not know (an older core's `closed` mid-deploy) is `unknown` too, so a deploy in either order refuses rather than releases.
- **`declined` and `cancelled-or-expired` are `SETTLED_REFUSED_REQUEST_STATES`**: a retry's settle frees the row on them, and `confirmPayment` releases a `pending` row to `cancelled` on them. `confirmPayment` answers `requestState` (the typed state read on that call), from which `paymentReturnVerdict` (`paymentReturn.ts`) derives `declined` / `ended`: the success page says so (`form_success_declined_*`, `form_success_ended_*`) with a retry link.
- **The form page asks once on load.** `GET forms/:id/check` now answers the caller's own `submissionId`; when it is `pending` the page calls `confirm-payment` once, and on a dead request it re-enables the pay button (the retry) with `form_view_payment_declined_note` / `form_view_payment_ended_note`. The same mechanism covers an expired or cancelled request whose callback was lost (state 6 while the row still reads `pending`).
- **A stale state is never answered** (review of #2210): a retry may replace the request between `confirmPayment`'s read and its answer (two tabs, the success page polling while the payer retries). `requestState` is answered only while the row still names the uuid that was read, and the client never derives `declined` / `ended` from a row still `pending`: either would offer a retry that cancels the request being paid.
- **An answer whose request is still `open`** (the payer closed the tab) is retried, see [below](#an-open-request-is-retried-not-waited-out-2026-12-12).

### An open request is retried, not waited out (2026-12-12)

A payer who leaves Lydia's page without paying or declining (tab closed, back button) leaves the request in state `0` and Lydia sends nothing back, so the page cannot tell it from a request still being paid. It used to read "En attente" with the pay button disabled until the request expired or the 30-minute hold ended.

- **The rule is the row's, not a clock** (`resumeRowRefusal`, `payment-resume.ts`): a `pending` row within its hold is `PAYMENT_IN_PROGRESS` ONLY while it names no request (one is being issued, or an issue whose outcome is unknown). A row that NAMES its request is an open one, and `POST forms/submissions/:id/resume-payment` settles it first (`settleOpenRequest`: cancelled at Lydia, found paid and recorded with no new request, or `PREVIOUS_PAYMENT_OPEN` when it cannot be established), then issues the new one. The route logs the retry over an open request.
- **The page offers "Payer à nouveau" beside a pending answer whose request the SERVER named settleable** (`openRetryable` of `GET forms/:id/check`, `openRetryableOf`: the row names a request AND `oldRequestSettleable`; a pre-084 or Business-less row is never offered, the fact is carried, not learned by a refusal; then `openPaymentRetryOffered`, `paymentResume.ts`: not while editing, closed, paused or a preview), with `form_view_payment_retry_open_*`; the tap is `resumePayment` on the pending answer's id. The server judges, as for the cash switch beside it.
- **The two-tab hazard is accepted and bounded**: the retry cancels the request another tab may be paying. A payment that lands first is found PAID by the settle (recorded, `alreadyPaid`), never charged twice; two simultaneous taps are still refused (the lock re-reads the row: `PAYMENT_IN_PROGRESS`). A second sequential tap is now a retry, not a refusal.
- **Capacity is decided BEFORE the settle, and the answer's own live pending row is its own seat.** On a capped form the caller's live pending row is counted by `countSeatsTaken` against itself, so both the advisory check ahead of `settleOpenRequest` and the locked decision treat a live pending row (`holdLive`) like a live `payment_due` one: it needs no free seat. When no seat is held and the form is full, `FORM_FULL` is thrown before any call to Lydia, so a refusal never costs the payer's open request. The own-seat fact is read ONCE, before the settle, and the locked decision reuses it (a hold lapsing during the Lydia call is never "own seat" before the cancel and `FORM_FULL` after it). Two concurrent taps issue exactly one new request (the row lock and the `changed` id comparison).
- **Why the hold restarting on each retry is not capped**: the hold counts from `paymentRequestedAt`, and each retry is the payer's own deliberate act on the ONE answer that already holds ONE seat; the previous request is cancelled first, so no two live requests exist and no second seat is ever taken. A cap would only turn a payer who is still trying into a released answer with a fresh form; nobody else is blocked more than by the single seat the answer already held.
- **A payment landing after a reported cancel**: if the payer paid the old request in the Lydia app after our cancel was reported (cancel answered `already-settled`), the settle reads the request state and records it PAID with no new request. A payment that arrives later still is matched by the row's trace and decided by `markPaid` (`paid` while there is room, `paid_over_capacity` otherwise); a callback naming a request id the row no longer carries is ignored.
- **Reading owed: none** - nothing here needs a device beyond the pending state the page already shows.

### A released payment is resumed on the same answer (owner decision of 2026-11-21)

**Why.** A read-only production survey (2026-11-21) found 24 of 120 paid answers cancelled or expired
(20%), concentrated on three forms, and nothing let the member pay them again: the form came back
empty and the organiser saw a `cancelled` row and nothing else. The owner's answer of 2026-11-21:
launch now, "payment resume" (and "Non, pas maintenant" for an opens counter, so nothing here counts
who looked). It serves principle 2 ("L'essentiel ne se perd pas", [principes](../../../principes.md)):
an answer given is not lost to a payment that did not go through.

**What the member sees.** On the form page, a card "Votre paiement n'a pas abouti" with the answer's
amount and "Reprendre le paiement" - when the server names a resumable answer (`resumable` of
`GET forms/:id/check`) and the page knows nothing newer (`offersPaymentResume`, `paymentResume.ts`: no
answer sent or payment started on this screen, no edit open, the form not closed meanwhile, payments
not paused, not a preview). The tap asks the payer's address (Lydia), calls
`POST forms/submissions/:id/resume-payment` and hands the payer to Lydia exactly as a new answer's
checkout does (the in-progress block, the read on return). The return pages (`/forms/success`,
`/forms/cancel`) keep their "Réessayer le paiement" link to the form page, where the card is; there is
no other list of a member's own answers to carry it.

**What may be resumed** (`payment-resume.ts`, one rule for the offer and the route): the caller's OWN
answer, online (`paymentMethod` null), charged (`totalPaid > 0`), and `expired`, `pending` past its
hold (its request died with D1; the five-minute job has not said so yet), or `cancelled` by an origin
on the ALLOWLIST (`RESUMABLE_CANCEL_ORIGINS`: `member`, `provider`, `unissued`). A request the row
names must be settleable (`oldRequestSettleable`: issued to a Business the row records, migration
120, on a form with an association); one that cannot be is never offered, and the route answers
`PAYMENT_NOT_RESUMABLE` rather than a `PREVIOUS_PAYMENT_OPEN` that would never clear. The offer also
needs a form taking ONE answer (a form taking several is refused by the route as well), open, with a
free seat, online payment accepted and nothing else answering for the person. A cash answer is the
manager's (`validate-cash` / `cancel-cash`) and is never resumed.

**Who cancelled is recorded** (`submissions.paymentCancelOrigin`, migration 179, `PaymentCancelOrigin`):
`member` (the submitter's own cancel), `manager` (a form manager's cancel or delete - a DECISION, never
offered back as a payment that failed), `provider` (Lydia read or reported the request declined,
cancelled or expired), `unissued` (refused before Lydia created anything) and `issue-unknown` (below).
**A NULL origin fails closed** (re-review of #3949): a row cancelled before 179, or by an older image
during the rolling deploy, may be a manager's decision, or an issue that timed out with its request
still payable at Lydia and named nowhere - resuming that one would issue a second payable request for
one answer. Nothing durable tells them apart, so a `cancelled` row with no origin is NOT resumable
(not offered, `PAYMENT_NOT_RESUMABLE`); its member answers anew, as before this feature. An `expired`
row needs no origin: only the expiry job writes that status.

**A resume sells only what a fresh submit would** (review of #3949, superseding the first draft's "the
stored amount, never repriced"): before anything is cancelled at Lydia, the stored answer is judged
again for this person NOW (`assertResumeQuote`) - the audience rule (`assertMaySubmit`), then the
submit's own whole price (`priceAnswer`, extracted from `submit`, one implementation). A combination
closed since is the submit's `FORM_COMBINATION_UNAVAILABLE`, a required question added since is
`FORM_ANSWER_MISSING`, and a quote that differs from what the answer stored is
`PAYMENT_PRICE_CHANGED` (409): the total (`totalPaid`), the grid lines (`lines`) and the questions
that fix the price (`priceLockedItemIds` against `priceSnapshot(form)`), compared in one canonical
spelling - so a price moved between lines at the same total is refused too, and a row with no snapshot
(before migration 166) is refused rather than guessed. The check runs the same judgement, so such an
answer is not offered; a refusal the page meets anyway is worded and the page reads the offer again,
leaving the empty form to fill. An equal quote means the request sells exactly what the answer says.

**An issue whose outcome is unknown is not resumed.** `issueOnlineRequest` records whether the
issuing call was SENT: a failure before it, or a refusal core ANSWERED WITH A TYPED CODE, created
nothing and releases the row `unissued`; everything else may have left a request at Lydia the row does
not name, and releases it `issue-unknown` (logged at WARN), which is resumed only once the
request is READ at Lydia by its order_ref (below) - resuming it blind would make a second payable
request for one answer repeatable. **The decision reads a
CODE, never a status class** (`coreRefusedRequest`, `CHECKOUT_REFUSAL_CODES` in
`apps/social-service/src/common/core-payment-error.ts`, review of #3949): only `PAYMENT_PROVIDER_REFUSED`,
`LYDIA_BUSINESS_NOT_VALIDATED`, `LYDIA_BUSINESS_BLOCKED`, `LYDIA_PROVIDER_UNKNOWN` (error 104), `AMOUNT_OUT_OF_RANGE` and
`CHECKOUT_REQUEST_INVALID` (core refused the payload, the payer e-mail, the lifetime or its own
configuration BEFORE calling Lydia) - each a 400 core answers on a fact it holds - mean "nothing
created". A 401/403 (the internal secret: a misconfiguration, left unknown because that reading fails
closed), any 5xx, an answer with no URL and a transport failure are `issue-unknown`. The frontend's
`normalizePayerEmail` uses core's own `PAYER_EMAIL_RE` and length cap (a spec compares the two), so the
client never sends an address core refuses. Core used to answer a `request/do` whose answer never
came (a timeout, a reset, a Lydia 5xx) as an untyped **400** `Payment error: ...`, which a "any 4xx"
reader took for a refusal while Lydia held a payable request; it now answers **502**
(`PaymentController.createCheckout`), and the boutique's `openCheckoutAttempt` reads the same
classifier, so its attempt stays open on such an answer. **Settling a row that may hold an unnamed request (1.8.5).** `issueOnlineRequest` writes the
request's order_ref and its Business (`lydiaOrderRef`, `lydiaVendorToken`, existing columns of
migration 120 - no schema change) on the row BEFORE the call, conditionally on the row still being
`pending` and naming no request; when that write matches no row the call is NOT sent (WARN accusing).
The post-call write overwrites them. **Every update that clears the request ids clears these two**
(the resume's reopening, a submit that reuses the row, a waiting-list join, a typed refusal), so a
stored order_ref on a row naming no request can only be the CURRENT attempt's - never an earlier,
settled request's. A form with no collecting account records none (nothing could be read with it).

**The read is decided by that order_ref, never by the origin**: a crash between the call and the
write that names the request leaves a `pending` row with an order_ref and no origin, and is read the
same as an `issue-unknown` one. A resume of such a row, `pending` past its hold or `expired`
(within its hold: `PAYMENT_IN_PROGRESS`), reads Lydia FIRST (`settleIssueUnknown`, before the
form-window, audience and price guards, so a payment made is never refused into a charge nothing
records), through core `payments/request-state` by `orderRef`. Core accepts Canari's own grammar: the
`form:<submission>:<8 hex>` of every request since the per-request order_ref, and the legacy
`form:<submission>` (still parsed by `parseLydiaOrderRef`) as well as the product one. `not-found`,
`declined` or `cancelled-or-expired` frees the row and a new request goes out; `paid` records the
answer paid (settled by the order_ref, origin cleared) and issues nothing (`alreadyPaid`); `open`,
`unknown` or a failed read is `PREVIOUS_PAYMENT_OPEN` and a counted WARN
(`[ISSUE-UNKNOWN-STUCK]`, naming the row and the minutes since its payment started) - an open
request is never cancelled here (the read names no request id), it dies within
`PAYMENT_REQUEST_LIFETIME_SECONDS`, shorter than the hold.

**The switch to cash reads it too.** `switchToCash` and the guest receipt's "Payer en direct" offer load
the stored order_ref (`select: false` otherwise) and, on a row naming no request but holding one,
read Lydia first (`settleIssueUnknown` / `readByOrderRef`): `free` switches, `paid` is recorded and
answered `alreadyPaid`, anything else is refused (`PREVIOUS_PAYMENT_OPEN` within the hold, `PREVIOUS_PAYMENT_UNVERIFIED` past it). A switch over a request that may be paid would double-charge the day a callback is lost.
The age in the `[ISSUE-UNKNOWN-STUCK]` WARN is computed on the database clock.

**Known and harmless: the guest offer and the switch can disagree.** `guestCashSwitchOffered` never
asks Lydia (the receipt page polls it), so it offers "Payer en direct" on a past-hold row whose
request the switch will then refuse (`PREVIOUS_PAYMENT_UNVERIFIED`) or answer `alreadyPaid`. The click
is refused with a typed 409 and nothing is switched or charged; aligning them would put a Lydia read on
a polled route. A fresh submit finding an older row paid still settles (D2) the caller's own live
request before answering `alreadyPaid`, and the two live/held reads run `live` first so a hold lapsing
between the two statements puts a row in both sets, never in neither.

**A fresh submit reads the person's older rows first.** On a one-answer form, before a submit opens
another payment (`settleOlderUnnamedRows`), EVERY older row of the same person naming no request but
holding an order_ref - `expired`, `cancelled`, or `pending` **past its hold, enforced in the query
itself** (`PENDING_HOLD_CUTOFF_SQL`) - is read at Lydia: one cannot hide another. A row still LIVE
(a double submit: the other press created it after this one read `previous`, its call possibly not
landed yet) is never read nor dropped - a read then finds nothing and dropping its ref would lose the
only way to find what that call may leave - and refuses with `PREVIOUS_PAYMENT_OPEN`. A payment found
made is recorded and the submit answered `alreadyPaid` (it wins over an open sibling); a row still
open, unknown or unreadable refuses with **`PREVIOUS_PAYMENT_UNVERIFIED`**; a row read dead has its
order_ref, Business and `issue-unknown` origin dropped in ONE conditional statement, so it is never
read again. The switch to cash drops the same way, but only past the hold; a resume clears them with
the ids it clears. An unreadable read (core or Lydia unreachable) is ONE line,
`[ISSUE-UNKNOWN-UNREADABLE]`, and is not reported as a request stuck open.

**Blocking forever, and the way out.** Past its hold, a request that still cannot be verified is not
a wait of "at most 30 minutes": the member is told, through `form_previous_payment_unverified`
(fr + en), that a previous payment could not be verified and to contact the form's organisers, and a
counted WARN `[ISSUE-UNKNOWN-STUCK]` names the row and its age (database clock). **There is no manager
notice for it**: the only organiser notice of forms is the over-capacity alert (`form_paid_over_capacity`),
whose type and wording mean "a refund is owed" and which is claimed on its own flag; a new type would
be a new channel (client floors, [legacy-compatibility](../../legacy-compatibility.md)) and was not
invented. The manager's way out is the responses table: once the row is `expired` (the expiry job
moves a `pending` one past its hold) they check at Lydia and delete it, which ends the block. The
switch to cash reads a `pending` row still within its hold only for a payment made and says
`PREVIOUS_PAYMENT_OPEN` (wait), never the stuck report. **Not covered by the submit-time read:**
multi-answer forms and guests - only the confirm callback reports a payment found there. The guest
receipt page POLLS `cashSwitchOffered`, so Lydia is never asked there: a row holding an order_ref is
offered once PAST its hold (not while still being issued) and the switch route reads it once - dead,
it is dropped and the guest pays in person; open or unknown, it refuses. **A manager deleting an
`expired`/`cancelled` row reads its order_ref first** (`deleteSubmission`): paid is recorded and the
delete refused as a paid answer (`FORM_ANSWER_PAID`), open or unreadable refuses with
`PREVIOUS_PAYMENT_OPEN`.

**The confirm callback finds a payment the member never resumes.** On a row naming no request, in a
status the confirmation settles, `confirmPaymentFromCallback` reads the stored order_ref the same way
(`readByOrderRef`) and records a payment found made. A payment Lydia says was made that this service
cannot record is an ERROR ("paid, nothing records it, refund owed"), rethrown so core's callback is
retried. A cancel callback now writes the origin that cancelled even on such a row: `provider` is
resumable again (the order_ref is read before any resume), `manager` stays a decision.

A row written before this change records no order_ref and stays not resumable (fail closed). The
`not-found` answer of Lydia's `request/state` by order_ref is the error code the boutique already
relies on (`LYDIA_STATE_NOT_FOUND`); that it behaves the same for a form's order_ref is read on dev.

**The premise an orphan rests on**: a request Lydia created that the row does not name dies at Lydia
before the hold that issued it ends - its lifetime is the hold minus `PAYMENT_REQUEST_EXPIRY_MARGIN_SECONDS`
(120 s, `seat-hold.ts`), and core's `request/do` is bounded by `LYDIA_CALL_TIMEOUT_MS` (60 s) - but
the forms' issuing call to core (a bare `axios.post` with `internalCoreRequestConfig`, which sets no
timeout) and core's calls back to social-service (`internalSocialRequestConfig`) carry NO axios
timeout, so nothing on the Canari side bounds the forms' wait end to end. (The boutique's call goes
through `HttpService`, registered with a 120 s timeout in `associations.module.ts`.) The follow-up that writes the order_ref before the call removes the dependence on that
premise.

**The state machine of an online answer** (`resumePayment`, `submit`, `markPaid`, the callbacks):

| From | Event | To |
|---|---|---|
| (none) | submit, paid online | `pending`, names request R1 |
| `pending` within its hold | Lydia reads R1 paid (callback or return) | `paid`, or `paid_over_capacity` |
| `pending` | Lydia reads R1 declined / cancelled / expired | `cancelled` |
| `pending` past its hold | the expiry job | `expired` |
| `cancelled` / `expired` / `pending` past its hold | resume, R1 read dead at Lydia (or never issued) | `pending` naming NO request, hold restarted; then names R2 |
| same | resume, R1 read PAID | `paid` or `paid_over_capacity` (`markPaid`); answers `alreadyPaid`, no R2 |
| same | resume, R1 open or unreadable | unchanged, 409 `PREVIOUS_PAYMENT_OPEN` |
| same | resume on a full or closed form, or the person answered again since | unchanged, `FORM_FULL` / `FORM_CLOSED` / `ALREADY_ANSWERED` |
| `pending` within its hold (another click, another tab) | resume | unchanged, 409 `PAYMENT_IN_PROGRESS` |
| `pending` naming no request | R2 refused before the call, or by core with a typed refusal code (nothing created) | `cancelled`, `unissued` (`releaseUnissuedRow`), resumable again |
| `pending` naming R2 | a late callback about R1 | unchanged: a cancel is `other-request`, a confirm is accused at ERROR and reads R2 |
| any resumable row | resume, the person no longer admitted, or the answer no longer priced at `totalPaid` | unchanged, 403 audience code / `FORM_COMBINATION_UNAVAILABLE` / 409 `PAYMENT_PRICE_CHANGED` |
| `pending` naming no request | the issuing call fails after it was sent with anything but a typed refusal | `cancelled`, `issue-unknown`: never resumed |
| `pending` | a manager cancels it | `cancelled`, `manager`: never resumed |
| `paid`, `free`, `refunded`, `paid_over_capacity`, any cash row | resume | unchanged, 409 `PAYMENT_NOT_RESUMABLE` |

**Never two payable requests for one answer.** R1 is settled at Lydia BEFORE anything else
(`settleOpenRequest`, D2): cancelled, or read final, it can never be paid; read paid, it is recorded and
no R2 is issued. Then, under the form lock (`lockFormSeats`, READ COMMITTED), the row must still be the
one read - same status, same request ids - and is moved to `pending` naming no request with
`paymentRequestedAt = now()`. **Idempotence is that row**: a second click reads a `pending` row within
its hold and is refused `PAYMENT_IN_PROGRESS` (the first checkout is the one to pay; the page reads the
offer again), two simultaneous clicks queue on the lock and the second finds the ids changed. No clock,
no in-memory flag. The capacity is counted as a fresh submit counts it (`seatHoldingWhere` under the
lock; the released row holds no seat), and so is one answer per person (`assertNoOtherAnswer`, before
the settle and again under the lock). R2 is issued through the submit's own `issueOnlineRequest`
(extracted from `submit`, one implementation), so its lifetime, return URLs, Business and order_ref are
the submit's.

**The organiser already sees it**: the responses table and the export show the row's status
(`statusLabel`), so a resumed answer goes `Expiré` / `Annulé` -> `En attente` -> `Payé` on the same row.
Nothing was added for them.

**Tests**: `forms.service.seat-hold.spec.ts`, "a payment resumed on the same answer" (the new request
for the same row after the old one settled, a row never issued, a stale pending, the old request found
paid, the old request still open, a second click and two simultaneous ones, a live hold, every
non-resumable status, another person's answer, a closed and a full form, an answer given since, a failed
issue then a resume, the webhook race - an old cancel and an old confirm after R2 exists, then R2 paid
once across replays - and what `check` offers). Controls, each run by deleting the guard: the settle
before the issue (4 fail), the re-check under the lock (1), the capacity count (1). Client:
`paymentResume.test.ts` (the states the action shows in) and `page.paymentResume.svelte.test.ts` (the
card from `check`, none from an older server, the hand-off to Lydia, a typed refusal re-reading the
offer).

**Old clients**: a build without the card ignores `resumable` and the route; its member re-fills the
form as before. A new client on an older server reads no `resumable` and shows nothing. **Old rows**:
a payment cancelled before 179 (no origin) is never resumed, an `expired` one is.

**Not covered**: a guest (no account owns the answer), a form taking several answers (the check offers
nothing there, and the route refuses it `PAYMENT_NOT_RESUMABLE`), and an answer whose request is still OPEN, which stays pending until
its hold ends - then it is resumable. On a form taking cash, the same answer may instead be settled
in person ([cash switch](#a-failed-card-payment-is-settled-in-person-instead-owner-decision-of-2026-11-23)).

### A failed card payment is settled in person instead (owner decision of 2026-11-23)

**Why.** A member or a guest whose Lydia payment failed (declined, cancelled, expired, or still stuck on
Lydia's page) had one way forward: pay online again. On a form that ALSO takes cash, the owner wants a
second one, "Payer en direct": the SAME answer, no re-fill, now waiting for the association to validate
the cash by hand, exactly like an answer given in cash from the start.

**What the person sees.** On the form page the failed-payment card offers "Reprendre le paiement"
([resume](#a-released-payment-is-resumed-on-the-same-answer-owner-decision-of-2026-11-21)), "Payer en
direct", or both, from what `GET forms/:id/check` names (`resumable`, `cashSwitchable`;
`failedPaymentOffer`). Paused online payments drop the resume, never the cash (cash reaches no account).
Beside a payment still in progress the page offers "Payer en direct" when the form takes cash, and the
server judges the rest. A guest finds the same button on the receipt page when `receipts/confirm`
answers `cashSwitchOffered: true`; a refusal there reads the offer again (a request still open at Lydia
is transient), it does not hide the button for good. Every return page reads `pending_cash` as the new
verdict `cash`.

**Routes.** `POST forms/submissions/:submissionId/switch-to-cash` (member, own answer only, 404
otherwise) and `POST public/forms/receipts/switch-to-cash` (guest, by RECEIPT alone, throttled like
`receipts/confirm`). Both run `switchToCash` (`forms.service.ts`); the row rule is
`cashSwitchRowRefusal` (`payment-cash-switch.ts`), one rule for the offer and the route.

**What may be switched**: an ONLINE, charged answer that is `pending` (within or past its hold, naming
its request), `expired`, or `cancelled` by an origin the resume also accepts (`member`, `provider`,
`unissued` - never `manager`, `issue-unknown` or a NULL origin), on a form that is open and whose
`allowCashPayment` is on, priced today at what the answer paid (`assertResumeQuote`, as a resume), and -
for a member on a single-answer form - with no other answer since (`assertNoOtherAnswer`). A guest needs
`cashPaymentExpiryDays` set, as a direct guest cash answer does. **The route accepts a form taking
several answers; the page offers it only on a single-answer form** (`check` names one answer, as for the
resume) - the route needs it for guests, whose public forms usually take several, and a member reaching
it on such a form by another page is served the same rule.

**The state machine** (who: the answer's owner, a member by session or a guest by receipt; nobody
else):

| From | Event | To |
|---|---|---|
| `pending` within its hold, naming a request | switch, the request settled dead under the row lock, the hold still running after the call | `pending_cash`, the seat KEPT throughout (no count) |
| `pending` past its hold / `expired` / `cancelled` (member, provider, unissued), or a hold that ended DURING the call | switch, the request settled dead or never issued | `pending_cash`, a seat RE-TAKEN under the form lock - or unchanged, 409 `FORM_FULL` |
| same | switch, the request read PAID | `paid` / `paid_over_capacity` (`markPaid`); answers `alreadyPaid` |
| same | switch, the request open or unreadable | unchanged, 409 `PREVIOUS_PAYMENT_OPEN` |
| `pending` naming NO request (being issued), or a row a resume / a submit's retry reopened since it was read | switch | unchanged, 409 `PAYMENT_IN_PROGRESS` |
| `pending_cash` | switch again (a replay, a second tab) | unchanged; answers the same `cashExpiresAt`, no Lydia call |
| `paid` / `paid_over_capacity` online | switch (a second press after `alreadyPaid`) | unchanged; answers `alreadyPaid` again, no Lydia call |
| `pending_cash` (switched) | a VERIFIED late Lydia confirmation of the old request | `paid` online (`paymentMethod` reset to NULL), once, accused at ERROR |
| `paid` online (was switched) | a manager validates the cash | unchanged, 409 `CASH_ALREADY_PAID_ONLINE`, accused at ERROR |
| `pending_cash` | the association validates the cash / the cash deadline passes | as any cash answer |
| `free`, `refunded`, a cash row, `cancelled` by `manager` / `issue-unknown` / NULL | switch | unchanged, 409 `PAYMENT_NOT_SWITCHABLE` |
| any | switch on a form not taking cash (or a guest form with no cash deadline) | unchanged, 409 `FORM_CASH_NOT_OFFERED` |
| any | switch on an ANONYMOUS form | unchanged, 409 `PAYMENT_NOT_SWITCHABLE` |
| any | closed form, price changed, answered again, a guest over the ceiling | unchanged, `FORM_CLOSED` / `PAYMENT_PRICE_CHANGED` / `ALREADY_ANSWERED` / 429 `GUEST_PENDING_LIMIT` |

**No double payment.** The Lydia request is settled BEFORE the row moves (`settleRequestAtProvider`, the
conversation `settleOpenRequest` has, writing nothing): cancelled or read final, it can never be paid;
read paid, it is recorded (`markPaid`; a write that fails answers `PREVIOUS_PAYMENT_OPEN`, as
`settleOpenRequest` answers it, never a bare 500) and the switch answers `alreadyPaid`; open or
unreadable, the switch is refused. **Under every lock the row must be the one
read**: the same request ids, and not `pending` naming none. Those two checks catch every move INTO
`pending` since the read (a resume, a submit's retry), because each one CLEARS the ids: a row read naming
a request now names none or another, and a row read naming none is now `pending` naming none - or names
the new request, which differs. Without them a switch could land on a row a resume was about to hand to
Lydia (review of #4019). **And the other side is closed too**: `issueOnlineRequest` names the request it
created ONLY on a row still `pending` naming none (a conditional `UPDATE`); a row that moved meanwhile
never gets a payable request written onto it - the new request is cancelled at Lydia, its URL withheld,
all accused at ERROR (`withdrawOrphanRequest`), and the issue answered for its path: a resume
`PAYMENT_NOT_RESUMABLE`, a fresh submit `PAYMENT_ISSUE_WITHDRAWN` ("your answer changed while its payment
was being prepared, nothing was charged"). **A cancel that fails does not leave a log line only**: the
request may still be paid (Lydia also sends it to the payer's app), so it is NAMED on the row,
conditionally on the row naming none - the only way that row can have moved, since every path moving a
row that names no request refuses or settles first. The row's own machinery then owns it: the confirm
callback reads a row by the request it names, and a resume or a switch settles it at Lydia before
anything else. A row naming another request by then is accused at ERROR, the one case nothing records.
The move is
then written with named columns: `paymentStatus = pending_cash`, `paymentMethod = cash`,
`cashExpiresAt` (now + `cashPaymentExpiryDays`), the member's `cashReminderDueAt`. **The request ids are
KEPT**: they are what a late callback is matched against.

**A late Lydia confirmation is decided, not raced.** A request cancelled at Lydia cannot normally be
paid; if a verified confirmation still arrives for it, `confirmPaymentFromCallback` reads it for a
`pending_cash` row too (`CALLBACK_CONFIRMABLE_PAYMENT_STATUSES`) and `markPaid` records the answer
`paid` ONLINE, resetting `paymentMethod` to NULL: the money is at Lydia, so the cash hold ends. It is
accused at ERROR, since cash may ALSO have been handed over: a manager who then presses "validate" is
answered `CASH_ALREADY_PAID_ONLINE` (worded "already paid online, any cash goes back", the row leaves
the cash list), never a silent "already processed". If the association had ALREADY validated the cash
(settled status, method cash) the callback finds a row it does not move and logs an ERROR naming TWO
PAYMENTS - the refund is a human's, from the Achats tab. The payer's own poll (`confirmPayment`) never
reads a `pending_cash` row: only a verified callback can.

**The seat, kept continuously** (the owner's rule: held until `cashExpiresAt`, the reminder included; a
`pending` answer still within its 30-minute hold never loses its seat for an instant) - **with NO
database lock held across the call to Lydia** (second review of #4019: a row lock held for a provider
call, up to two calls of 60 s each at core, made every path that takes the form lock and then that row
- a submit's retry, a resume, `markPaid` from a callback - queue behind it with the FORM lock held, so
every submit of the form waited, ten waiters exhausted the pool and the whole service failed; and the
expiry `UPDATE` blocked on it while holding rows of other forms. A timeout would only have bounded it).
The switch runs as a durable CLAIM instead (`submissions."cashSwitchClaimId"`, migration 184):

1. **Claim** (`claimCashSwitch`, one short row-locked write): a row still `pending` within its hold -
   the one whose seat a release would take - gets a token of this press. A row ALREADY claimed
   (another press still mid-call, or a crash's leftover) is ADOPTED, never overwritten: this press
   re-drives it but owns no claim (third review of #4019, D1 - an overwrite let a second press whose
   settle was refused clear the first press's claim mid-call, and the cancel callback then released
   its seat). A row already released (`expired`, `cancelled`) or past its hold has no seat to
   protect: no claim, it is settled as is.
2. **Call Lydia with no lock held** (`settleRequestAtProvider`). While the claim stands, every path
   that would release the row's seat leaves it: Lydia's cancel callback and the return poll
   (`moveLockedSubmission` answers `claimed`, logged), the reconciliation's release (the same function),
   a resume and a submit's retry (refused, `PAYMENT_IN_PROGRESS` / `PREVIOUS_PAYMENT_OPEN`), and the
   payer's own cancel (`PAYMENT_IN_PROGRESS`). The seat is counted by the hold rule as before
   (`seatHoldingWhere` is unchanged): a third submit on a full form is refused `FORM_FULL`.
3. **Finish** (`finishCashSwitch`, one short transaction in the one lock order - association, form,
   row - with nothing external inside): the row as read, one answer per person, then the seat - KEPT
   when the hold still runs AT THE WALL CLOCK (`livePendingAtClockWhere`, `clock_timestamp()`: the
   transaction began after a call of unknown length, so the instant asked about is now), else re-taken
   with the capacity check a submit makes (`FORM_FULL`; a hold that lapsed mid-call already let its seat
   go by its own rule) - and the guest ceiling, under the form lock. The write clears whatever claim
   is there, adopted or not. `paid` is recorded by `markPaid`, which clears the claim with the payment
   (a crash between the settle and the release leaves none on a paid row). A refusal clears only a
   claim THIS press created, by its token; an adopted one stays with its owner.

**The retry of a card answer uses the same claim** (`claimRetrySettle`, review of #2210): `submit`
on a live `pending` row cancels the old request at Lydia before its transaction re-reads the row, and
until then the row still names that request. Lydia's cancel callback and a success page left open in
another tab (`confirmPayment` reads the request dead) both release a row that names it, so a
single-seat form could be filled in between and answer "Form is full" to the payer who was retrying.
The retry therefore claims the row first (a row already claimed, by a switch or another retry, is
refused `PREVIOUS_PAYMENT_OPEN`), calls Lydia with no lock held, and its transaction accepts only its
OWN token and clears it with the new request's reset of the row; every refusal on the way clears it, and
a crash's leftover ends with the hold as above. **One owner per claim**: the column is a `uuid`, so the
owner rides in the token (a retry's token has version nibble `8`, a switch's is a plain v4; `isRetryClaimToken`)
and a switch to cash REFUSES a retry-owned claim (`PREVIOUS_PAYMENT_OPEN`) instead of adopting it. Tests: `forms.service.seat-hold.spec.ts` ("keeps the
seat of a retry ...").

**How a claim ends, from durable state.** Every outcome of the switch clears it. A claim a CRASH leaves
(the process dies during the call) ends in one of two ways, neither a new clock: the next press
re-drives it (it adopts the claim and finishes, the finish clearing it - the cancel at Lydia is
idempotent; a refused re-drive leaves it), or the row's own hold ends and the expiry job
(`expireStalePendingPayments`) expires it AND clears the claim in the same `UPDATE` - the end every
`pending` row already had. A claim therefore never outlives the hold it protects, and the seat it
protects is the hold's, so no dead claim holds a seat for ever: after the hold the row holds none and
is an ordinary released answer (resumable, switchable). Until then the release paths leave it and its
seat stays held - which is what the claim was for. The expiry job does not skip a claimed row: past its
hold it has no seat left to protect, and a switch still running then finds it `expired` and re-takes a
seat like any released answer.

**Every refusal that would come after the irreversible cancel is judged before it**: the guest
ceiling and the association's archive are read before the claim and the call, and again in the finish.
Answers created DURING the call can still fill the visitor's ceiling or the form: the finish then
refuses, the claim is cleared, and the payer keeps the row as it was (its request now cancelled) - the
one refusal after the cancel, and it is a race with other people, not a check skipped. When the form
filled up after a hold that ran at the claim lapsed mid-call, or the form or its association closed
mid-call, the refusal is told as what happened to the payer (`CASH_SWITCH_LOST_AFTER_CANCEL`, words
`form_cash_switch_lost_after_cancel`: the card payment was cancelled, the cash one could not be kept,
nothing was charged), not as the bare `FORM_FULL` or 404 a fresh submit reads.

**Guests.** The receipt is the only credential (its SHA-256 is looked up; unknown is
`GUEST_RECEIPT_NOT_FOUND`), the form must still be public, and the ceiling (`GUEST_PENDING_CEILING`, the
row itself excluded) answers 429 `GUEST_PENDING_LIMIT`. **The visitor key is NOT rewritten while the row
still has one**: the visitor who answered stays the one counted (a waiting row already counts under its
key, so the switch cannot change that count), and a receipt opened from another network must not move
an answer into a different visitor's bucket. Only a row whose key was forgotten
(`forgetSettledGuestVisitors` clears it once a row stops waiting) gets the switching visitor's key,
counted against that visitor's ceiling first - before the call, and again under the form lock in the
finish, a live row included. A guest gets no reminder (no account).

**Anonymous forms are refused** (`PAYMENT_NOT_SWITCHABLE`): a cash payment is validated by the
association matching the person in front of it to the answer, which an anonymous form exists to make
impossible - the responses table does not name the payer. Its card offers only the resume.

**Idempotence comes from the row**: a second press reads `pending_cash` and answers the recorded
deadline, or reads a paid-online answer and answers `alreadyPaid` (before any lock and again under it);
two simultaneous presses: the first claims, the second adopts its claim, both settle (Lydia's cancel
is idempotent), and the second finish finds the row moved and answers the same. No clock, no flag.
Every decision logs (`[Forms] switchToCash ...`).

**Tests**: `forms.service.seat-hold.spec.ts`, "a failed card payment settled in person" (in-hold kept,
released re-taken, never-issued, full, cash not offered, paid meanwhile and the second press after it,
a paid request whose recording fails, open and unreadable, a request being issued, replay, simultaneous
presses, every non-switchable status, the anonymous form, another person, closed, price changed,
answered again, **the cancel callback, the return poll and a third submit run DURING the call on a full
form - each completes while the call is pending, and the seat is never released**, **another submit and
the expiry sweep complete while the call is pending** (the sweep even on this row, whose hold lapses
mid-call), **a second press whose settle is refused while the first is mid-call** (it adopts the
claim, clears nothing, and the callback and a third submit still find the seat held), a resume and a
submit's retry of the claimed row, the payer's own cancel, **a claim a crash
left** (the callback leaves it, the next press finishes it; or the hold ends and the sweep clears it),
the guest ceiling re-read in the finish, a hold that lapses during the call, a switch on a row a resume
reopened, a request created for a row that moved (a resume's code, a submit's own code, and an orphan
whose cancel failed named on the row and settled first by the next resume), an archived association, a
late confirmation paid online once and the cash validation it refuses, the TWO PAYMENTS accusation,
guests and their ceiling and key, what `check` and `receipts/confirm` offer). The in-memory store holds
real ROW locks to the end of a transaction and makes the expiry `UPDATE` wait on them, as PostgreSQL
does. Controls, each run by deleting the guard (failing tests), fourth round: a claim adopted, never
overwritten (1), a refusal clearing only a claim it created (1), `markPaid` clearing the claim (1),
the refusal after the cancel worded (2); third round: the claim before the call
(7), the release paths honouring it (3), the payer's cancel of a claimed row (1), the resume refusing it
(1), the submit's retry refusing it (1), the sweep clearing it (2), the claim cleared on a refusal (1),
the guest ceiling in the finish (1), a failed paid write typed (1), the submit's own withdrawn code (1),
an uncancelled orphan named on the row (1); second round: the in-lock check of a row naming none (2),
the conditional naming in `issueOnlineRequest` (1), the guest ceiling before the cancel (1), the archive
read before the call (1), the hold re-read after the call (2), the paid-online replay (3), the typed
cash validation (1), `markPaid`'s ERROR (1); first round: the settle before the move (6), the capacity
count (2), `pending_cash` among the callback statuses (1), `markPaid`'s method reset (1), the one-answer
check (1). The store cannot tell `clock_timestamp()` from `now()` (one fake clock serves both); that
choice rests on the reasoning above. Client: `paymentResume.test.ts`, `paymentReturn.test.ts`,
`paymentReturnPoll.test.ts`, `page.paymentResume.svelte.test.ts`, the receipt page's test (the re-read
after a refusal), `FormsManagerList.svelte.test.ts` (an answer already paid online) and
`paymentRefusal.test.ts` (the submit's withdrawn code).

**Old clients** ignore `cashSwitchable`, `cashSwitchOffered` and the routes; a new client on an older
server reads neither field and offers only what it did. **Migration 184** adds the one nullable column
(additive, no backfill: no row is being switched before the image that writes it runs); an older image
ignores it.

### A cash hold is announced once before it expires (owner decision of 2026-11-21)

A `pending_cash` answer holds its seat until `cashExpiresAt` (the form's `cashPaymentExpiryDays`); the
hourly job then moves it to `expired`, and nothing told the member. Survey of 2026-11-21: 15 cash
answers, 8 still waiting, 3 expired.

- **When, from the row**: `submit` writes `cashReminderDueAt` beside the expiry (migration 179,
  `cash-reminder.ts`): the expiry minus the shorter of 24 hours and half the hold, so a one-day hold is
  not announced the moment it is taken. The hourly cash tick (`expireStaleCashPayments`) first reads the
  answers due (`dueCashReminders`: still `pending_cash`, a member's, `cashReminderDueAt <= now()` and
  `cashExpiresAt > now()` on the database clock, not told, form not deleted), then expires - the same
  tick and clock the expiry reads, so an answer due is told before the run that expires it. An answer
  an older image wrote during the rolling deploy carries no due date; the query reads it as due 24
  hours before its expiry (`COALESCE`, the backfill's value), so none is missed.
- **Once, from durable state**: each answer is CLAIMED (`claimCashReminder`, a conditional `UPDATE` of
  `cashReminderNotifiedAt` that exactly one run wins, and only while the answer still waits for cash),
  then its bell row is written; a failed write RELEASES the claim at ERROR so the next hour retries. A
  try per answer.
- **One notice, not a nag** (principle 3, "Votre attention n'est pas à vendre"): one bell row of type
  `form_cash_expiring` (the association as actor, the form's title as text, a tap opens the form), and
  NO push: a push key needs the native tables, and a deadline days long is read in the app. Its push
  category is therefore `null` (`NOTIFICATION_TYPE_CATEGORY` files a type's push, and there is none),
  and its bell row is always written (`BELL_ROW_GATE` withholds only suggestion and engagement
  content): it is about the reader's own answer, and it comes once. The client floor is `1.8.0`
  (`notification-client-floor.ts`): no older build is sent a type it cannot draw.
- **Backfill**: the answers already waiting get a due date 24 hours before their expiry; an expiry less
  than a day away is told at the first hourly run after the deploy.
- **The organiser** sees the status change as before (`En attente (espèces)` -> `Expiré` or `Payé`);
  the notice is the member's alone.
- **Tests**: `cash-reminder.spec.ts` (the due rule), `forms-reminder.scheduler.spec.ts` (told once with
  no push, before the expiry; a claim lost tells nobody; a failed write released at ERROR, the others
  told; the expiry runs when the read fails), `cash-reminder.integration.spec.ts` on PostgreSQL
  (migration 179 twice and its backfill, the due query's every exclusion, the claim won once and
  refused on a validated answer, again after a release).

### The managers are told cash waits (owner, 2026-12-01, migration 191)

Cash answers (`pending_cash`) wait for a manager to validate them, and nothing said so but the
responses' pill. The owner's answer, "Oui, sobrement" ([decisions](../../decisions/owner-decisions-of-2026-12-01.md)):

- **Who**: the form's managers as `managesForm` admits them - the owner of a personal form, the
  association's members whose OWN rights carry `MANAGE_FORMS` - minus the super-admins and global
  administrators (`formManagerRecipients`, `stale-open-forms.ts`, the set the question put to a form
  left open uses).
- **What**: ONE bell row of type `form_cash_pending` per form, actor `system` / `Canari`, the form's
  title as text, `meta.toldAt` the claim it belongs to ("des réponses en espèces attendent votre
  validation sur ..."). No number: one written in the row would be frozen while the queue moves (review
  of #4346). A tap opens the form's responses. **No push**: the bell's unread count is
  the badge. Push category `null`, bell gate below.
- **At most once per Paris day, from durable state**: `forms."cashPendingToldAt"` (migration 191). The
  existing daily sweep at 09:30 Paris (`PaymentQueueNoticeScheduler`, `payment-queue-notice.scheduler.ts`)
  reads the forms due (`CASH_PENDING_DUE_SQL`, `cash-pending-notice.ts`: not deleted, its association
  not archived, cash waiting, and either never told, or told on an EARLIER Paris day AND an answer waits
  that was not waiting then - the claim records the waiting set in `forms."cashPendingToldIds"`; an
  answer's `updatedAt` is NOT used, since the member's cash reminder and its release move it),
  then claims each with a conditional `UPDATE ... RETURNING` (`FOR UPDATE SKIP LOCKED`) in the same
  transaction as its rows: two sweeps at once tell it once, a failed write rolls the claim back. A try
  and a transaction per form, and a try per queue: a cash queue that cannot be read costs the
  delegation backfill nothing, and the reverse. A queue nothing arrived in is not announced every
  morning.
- **It leaves when the queue does**: the bell gate (`BELL_ROW_GATE.form_cash_pending`,
  `bell-row-gates.ts`) draws a row only while the form is not deleted nor its association archived,
  still has cash waiting, the row
  is the LATEST written (`cashPendingToldAt = meta.toldAt`), and the reader still manages the form.
- **Floor** `1.8.5` (`PAYMENT_QUEUE_NOTICE_MIN_CLIENT_VERSION`).
- **Tests**: `payment-queue-notices.integration.spec.ts` on PostgreSQL (the recipients and the count, once
  a day and only when an answer arrived - not when one was merely written again -, one row drawn at a
  time, two concurrent sweeps, cleared when the queue empties, a deleted form and an archived
  association ignored, one queue's failed read leaving the other); `NotificationRow.svelte.test.ts`,
  `notificationTarget.test.ts` (the responses link).

### The native payer's return: read on resume, and an https return on Android (2026-11-13)

**What broke (owner, production, Android store app 1.6.10).** "Payer" opened Lydia's payer page in the phone's DEFAULT BROWSER (`navigateExternal`, the opener plugin); the owner paid THERE, and the browser never brought him back to Canari. He switched back by hand to a form page exactly as he had left it: nothing said the payment was in progress or done. The payment was recorded by the confirm callback 43 s later - only the payer's view was wrong.

**What is measured, what is inferred.** Measured: Lydia redirects to an **https** `browser_success_url` after a payment (sandbox, from the dev web page, 2026-10-21, [lydia-api](../../lydia-api.md#4-where-the-payer-goes-back)). Never measured: a redirect to the **custom scheme** `fr.emse.canari://payment/success` the native builds sent - the hand-typed deep link of [device-verification](../../device-verification.md) proves the router, not Lydia. Inferred, not separated: either Lydia does not follow a non-https return, or the browser refuses to leave for an external scheme on a redirect with no fresh gesture.

**Which half depends on that cause.** The read on return does NOT: it needs no return URL at all. The https return DOES: if the browser is what refuses (no gesture), the same rule can keep a verified App Link in the browser too, and the payer lands on the web return page instead of the app - the browser half below is what makes that landing say the right thing. If Lydia is what refuses, https fixes it outright. A phone reading of an Android payment separates the two.

**The fix, in three parts.**

- **The form page reads the answer when the payer comes back** (`checkoutReturn.ts`). After `navigateExternal`, the submit keeps the answer's id and Lydia's page (`pendingCheckout`, with its own `PaymentReader`), and the page switches to `paymentPending`: "Paiement en cours sur Lydia" with a "Rouvrir la page de paiement" button. While it is pending, `watchReturnsToApp` listens to the app's ONE screen-transition source (`onAppScreenChange`, `appForeground.ts`: `canari:foreground` on the phones, `visibilitychange` elsewhere) and each return to the screen reads the answer ONCE through `confirm-payment` - the read `/forms/success` polls, which asks Lydia itself, so a lost callback is still caught. No timer.
  - **One read at a time, and only about the checkout shown.** The load-time read, the return read and the desktop tap all go through the checkout's reader, which answers `null` without asking while a read is in flight. The reader's IDENTITY is the checkout's generation: a read that lands after its checkout ended (released, then paid again under the SAME answer id; or the page moved from form A to form B, which reuses the component and resets everything per form, the reminder bell included) is dropped (`page.paymentReturn.svelte.test.ts`, with a control that fails without the check).
  - **The outcome** goes through `returnOutcomeOf` (`paymentReturnPoll.ts`), the mapping the return pages' poll uses: paid shows `form_success_confirmed_*` in the success banner, over capacity the `form_success_over_capacity_*` sentence, declined / ended the existing retry path, a final unpaid state (cancelled elsewhere) leaves the in-progress block and re-reads whether the person answered, and anything that can still change keeps "pending". A 429 is "pending" (`isConfirmThrottled`, shared with `/forms/success` and the guest receipt page); a failed read decides nothing and the next return asks again.
  - **Desktop.** A window switch fires no return edge there, so the desktop note promises nothing (`form_view_payment_in_progress_note_desktop`) and offers "Vérifier le paiement", the same single read on a tap.
- **Android returns on an https App Link** (`formCheckoutCallbacks`): `https://<public origin>/forms/success?...` instead of the custom scheme. `/forms/success` is under the `/forms/` prefix both platforms claim (`MOBILE_UNIVERSAL_LINK_PATHS`), and the server's allowlist (`isAllowedCheckoutCallbackUrl`) already accepted it - no server change. **iOS keeps the scheme** until a reading says otherwise (Safari prompts for a custom scheme rather than dropping it). The router keeps the `payment` host for builds already installed.
- **A browser landing never accuses.** When the https return stays in the phone's browser - a redirect the browser does not hand to the app, and ALWAYS on a pre-release build, since `dev.canari-emse.fr` is not an App Link host - `/forms/success` is read with whatever session that browser has. With none, the boot sends it to `/login` with the return behind it, and the login page now says "Paiement transmis à Lydia - retournez dans l'application Canari pour voir sa confirmation" with an "Ouvrir Canari" link (`paymentReturnSubmissionId`, `formPaymentReturnDeepLink`: the app's own `payment/success` link, which a TAP may open where a redirect could not). With a session that may not read the answer (401 / 403, `isConfirmUnreadableHere`), `/forms/success` says the same instead of "Paiement introuvable".

**The shop follows the same mechanism (2026-11-13).** `ProductPurchaseButton.svelte`, on a native phone, keeps the attempt after `navigateExternal` (`checkoutId` from `createProductCheckout`), says "Paiement en cours sur Lydia" with "Rouvrir la page de paiement", and reads it ONCE per return of the app to the screen through `createShopCheckoutReader` (`lib/shop/checkoutReturn.ts`, over the same `createOnceReader` / `readUnlessThrottled` the form page's reader is built on): the read is `confirmProductCheckout`, the call `/shop` already polls, worded by `checkoutReturnText`, which the shop page's banner now uses too. 429 stays "waiting", 404 says "introuvable", another failure keeps the note. The reader is the attempt's identity (a read landing after a newer purchase is dropped). Android now returns on the https `/shop` link (`shopCheckoutCallbacks`; `/shop` is an App Link path), iOS keeps the scheme. The watch starts BEFORE `navigateExternal` (here and on the form page): the browser may open and the call still reject, or resolve after the app already returned. A paid read says so in the button's own line and disables the button for a product that cannot be repeated; it does not reload the product listing. A buyer left in the phone's browser with no session sees, on `/shop` or behind `/login`, the same "Paiement transmis à Lydia" + "Ouvrir Canari" notice as a form payer (`PaymentHandedNotice`, `paymentReturnAppLink`).

**Not covered.** The public form (`/f/:id`) hands the guest to Lydia the same way but has NO read to use: its only key is the receipt, minted by the server and handed once in the Lydia return URL (`/f/:id/receipt?receipt=...`); the submit reply carries only `checkoutUrl`. Reading on return would need the receipt in that reply, a change to the security surface above that is a server decision, not taken here. `dev.canari-emse.fr` is not an App Link host, so a pre-release's https return always stays in the browser - adding it is a separate change. A WebView killed while the payer is in the browser reloads the form, whose load-time read covers it but without the reopen button (the shop button, being component state, loses its note the same way). Also not covered: no load-time read for a shop purchase (a page opened fresh after the browser was left reads nothing until the next return), the button's read does not share its in-flight guard with `/shop`'s own poll (two reads of one attempt may overlap; both are replays), and a remount on the same route loses the note. The https return's effect on Android is INFERRED from the sandbox measurement for forms, not measured for `/shop`; the landing notice is written for the case where it does not reach the app. Lydia's page inside the app is [the next section](#lydias-payer-page-opens-inside-the-app-2026-12-12).


### Lydia's payer page opens inside the app (2026-12-12)

Owner's question of 2026-11-13, answered YES on 2026-12-12 ([backlog entry](../../backlog.d/forms-payments-and-shop.md#p2---lydias-payer-page-inside-the-app-not-in-the-system-browser-owners-question-2026-11-13)). On a native phone, `navigateToPayerPage` (`lib/utils/paymentPage.ts`) replaces `navigateExternal` at the five checkout call sites (form submit, form reopen and resume, public form, shop submit and reopen); web and desktop keep the redirect / system browser.

- **Surface.** `tauri-plugin-customtabs` (already shipped for the sign-in) gained two commands: `open_payment_page` and `close_payment_page`. Android: a Chrome Custom Tab, the same surface as the sign-in tab, answered `handedOff`; the OS ends it when the https App Link return (or the payer's back gesture) brings the activity forward. iOS: a `SFSafariViewController`, NOT the authentication session (that one is for sign-ins: it asks consent to "sign in" and only ends on a redirect to our own scheme). It answers `dismissed` when the page goes away.
- **What cannot be removed.** A Lydia-account payment still leaves for the Lydia / Sumeria app to confirm; only the card path now never leaves Canari.
- **The return is deterministic, no timer.** The page never infers the state from how the surface closed: each end is an edge that triggers ONE read of Lydia's answer (`confirm-payment`). Android: the foreground edge the watch already reads. iOS: a sheet closed in-app raises no foreground edge, so the plugin's answer `dismissed` is re-announced as `canari:payment-page-ended` (`PAYMENT_PAGE_ENDED_EVENT`) and `watchReturnsToApp` reads on it as on a return to the screen. When the payment's own return (`fr.emse.canari://payment/...`) reaches the app while the sheet is still over it, `appLinkRouter` calls `closePayerPage` -> `close_payment_page`, which dismisses it and settles the pending open as `dismissed`.
- **Not awaited.** On iOS the open command answers at the sheet's END, minutes later, so `navigateToPayerPage` does not wait for it on a phone (a held submit button would be a stuck form).
- **A page that cannot open is not papered over** with the system browser (a fallback is a signal): it is logged at ERROR and told to the payer (`payer_page_open_failed`), who still has the pay / reopen button.
- **Only a Lydia https page opens (review of 2026-12-13).** `customtabs:allow-open-payment-page` is granted to the whole webview, so a script that got into it could otherwise open ANY page in a Canari-branded in-app browser (worse than the old system-browser redirect, which looked foreign). The accepted hosts are the backend's two Lydia base URLs (`lydia-payment-provider.ts`): `lydia-app.com` and `homologation.lydia-app.com`, https only, no credentials, no port. The list is enforced by FOUR independent copies, each refusing with a typed error logged at ERROR (the URL itself is never logged): `isLydiaPayerUrl` (TypeScript, `inAppBrowserAllowlist.ts`), `url_gate.rs` (Rust, in front of both platforms), `UrlGate.kt` and `UrlGate.swift` (each platform's own gate); `inAppBrowserAllowlist.test.ts` fails when the four lists differ or a native entry point stops calling its gate. The two payer commands are NOT in the plugin's `default` permission set: `capabilities/default.json` grants them explicitly. There is no Kotlin or Swift test harness in the plugin (`ios/Tests` is an unwired scaffold, Android has no test source set), so those two gates are covered by the parity test and the Rust unit tests of the same algorithm only; they are COMPILED by the PR jobs `compile-android-app` and `compile-ios-app` ([cicd](../../cicd.md)).
- **The sign-in tab is allowlisted on the build's own identity provider (review of 2026-12-13).** `open_custom_tab` is granted by `customtabs:default` to the same webview, and its two callers (`auth.ts`: the login page and the end-session) only ever open the identity provider. The allowed host is NEVER written in code: it is the host of the build-time `VITE_AUTHENTIK_URL` (the secrets `AUTHENTIK_URL` / `DEV_AUTHENTIK_URL`), https only, no credentials, no port, so moving the provider is one secret and nothing else. TypeScript: `isSignInUrl` reads the SAME accessor the auth store builds the sign-in URL from (`authentikUrl()`, `utils/authentikUrl.ts`, re-exported by `auth.ts`), and `openCustomTab` throws a typed `SignInPageRefusedError` (logged at ERROR, plugin never called). Rust: the plugin's `build.rs` reads the same variable (process env, else `frontend/.env`, which every release workflow writes) and embeds the host as `CANARI_SIGN_IN_HOST`; **a phone build (android, ios) where it is missing or not an https origin FAILS TO COMPILE**, so no build can ship an empty allowlist (desktop and host tests keep an empty one: the gate refuses everything there). `compile-android-app` exports a placeholder, `compile-ios-app` writes one into `frontend/.env`. **The Rust gate (`check_sign_in_url`) is the authority** and runs before the native call on both platforms (the Kotlin and Swift commands are reachable only through it), so Kotlin and Swift hold NO sign-in gate and no copy of the host: a third copy could only drift. The legacy `auth.canari-emse.fr` alias is not accepted unless the build names it.
- **One read per return, per watcher.** One return of the payer raises up to two signals on iOS (the foreground edge, the sheet's end); the payment deep link is not a third, since closing the sheet for it answers the open call `completed` (and only `dismissed`, the payer's Done, announces the end). `watchReturnsToApp` keeps ITS OWN memory of the return it read, keyed by `currentPayerPageEpoch()` (`paymentPage.ts`, bumped when a payer page opens): two pending payments (two purchase buttons, a form page and a shop) each read once per return and none is starved, a deep link with no watcher leaves nothing claimed, and a page opened since the last read makes the next end a new return. The app leaving the screen again also starts a new return. No shared flag, no clock. A page replaced by a newer one answers `cancelled`, which announces nothing.
- **Tests.** `paymentPage.test.ts` (phone vs web, not awaited, end announced only for `dismissed`, the epoch, failure toast with no fallback, close), `checkoutReturn.test.ts` (the second source and its unsubscribe, two watchers each read once, a late watcher, a new page = a new return), `customTabsCommands.test.ts` (the sign-in gate before the plugin, on a stubbed build host), `nativePluginCommands.test.ts` (the Rust / ACL / permission contract of the commands, the Kotlin `@Command` / Swift `@objc` names), `models.rs` (the `dismissed` wire name), `url_gate.rs` (both allowlists; the sign-in one against an explicit host), `inAppBrowserAllowlist.test.ts` (the four copies of the payer list agree, each native entry calls its gate, the sign-in host has one source and no native copy), `appLinkRouter.test.ts` (the payment deep link closes the page).
- **Unverified on hardware** (compiled-only, like every native piece): the reading procedure is in the pull request that shipped this.

### D1-D3 (user, 2026-10-15) and where each stands

| # | Decision | What it changes | State |
|---|---|---|---|
| D1 | The Lydia request dies with the hold | `submit` sends `expireAfterSeconds: PAYMENT_REQUEST_LIFETIME_SECONDS` = hold - `PAYMENT_REQUEST_EXPIRY_MARGIN_SECONDS` = 1800 - 120 = **1680 s** to `create-checkout-session`, and `lydia-payment-provider.ts` puts it in `request/do` as `expire_time` (whole seconds; a value that is not a positive integer is refused there, since Lydia reads 0 as "never"). The margin: Lydia's expiry sweep fired 61-79 s after the deadline on the sandbox, plus the callback's latency, so the request is dead before the seat is released | **DONE** (2026-10-15). A payment landing after the hold anyway is decided from the row like any late payment |
| D2 | Single-answer form: REUSE the pending row and SETTLE the previous Lydia request first (one row, one payable request) | `settleOpenRequest`, BEFORE the transaction and while the row still names its request: core-service `payments/cancel-request` (numeric `request_id` + vendor token). `cancelled` -> free. Error 2 (`already-settled`) was measured only on cancelled and expired requests and very probably answers a PAID one too, so it is followed by `payments/request-state` (uuid + vendor token, measured): `cancelled-or-expired` (6) or `declined` (5) -> free; **`paid` (1) -> the row is marked paid (`markPaid`) and the retry STOPS with `alreadyPaid`** (the payer paid in the app without coming back; a second request was a second charge). Anything else - a failed call, `open`, `unknown`, a row naming NO request (its request is being issued right now), a row written before 084 that names only its uuid and is still open - refuses with **409 `PREVIOUS_PAYMENT_OPEN`** (Paraglide `form_previous_payment_open` on the client) rather than leave two payable requests. **How long a refusal lasts:** at most until the row's hold ends, 30 minutes after `paymentRequestedAt`; past it the row is no longer live, is not reused, and the retry writes a new answer. For a row written BEFORE migration 084, `paymentRequestedAt` was backfilled from `createdAt`, so the bound is 30 minutes after the answer was CREATED - not 30 minutes after the deploy (as #1906's description said), and already over for any answer older than that when 084 ran. The client sentence names that bound ("au plus tard 30 minutes après son lancement"), not "in a moment". Only after a free answer does the transaction clear the ids, re-reading the row under its lock: it must still name the settled request, and a row its own request's cancel callback cancelled meanwhile is taken back (capacity re-checked). A request that is never issued (refused, failed, payments off) releases its row at once (`releaseUnissuedRow`). The submitter's own cancel (`cancelSubmission`) settles by the same rules | **DONE** (2026-10-15). A row past the hold is not reused (left for the job, a new row written); its request died with D1. Lydia's answer to `request/cancel` on a PAID request is not measured - the state read is what makes that unknown harmless |
| D3 | Notify the organiser actively on `paid_over_capacity`, plus the durable "cotisation granted" flag | the flag is built (`cotisationGrantedAt`); the notification is its own type under the EXISTING `forms` category | **BUILT, SWITCHED ON** (2026-11-20, the 1.7.0 floor): [the organiser alert](#the-organiser-is-told-when-a-payment-lands-over-capacity-d3-built-2026-10-22-switched-off). The return page's over-capacity sentence promises no notification, and still does not |

### The organiser is told when a payment lands over capacity (D3, built 2026-10-22, SWITCHED OFF)

A row that `markPaid` settles `paid_over_capacity` owes a refund nobody was told about: the WARN line and the pill at the top of the responses were the only trace. The alert tells the form's managers, once.

- **At most once, from the row.** `fulfilPayment` runs on every settle AND every replay; for a `paid_over_capacity` row it claims `organiserNotifiedAt` (migration 102, schema only) through the same `claimFulfilment` / `releaseFulfilment` pair as the two flags of 084 - a conditional `UPDATE ... WHERE "organiserNotifiedAt" IS NULL` exactly one caller wins - then writes the notice, and RELEASES the flag if writing it threw, so the next replay of the same payment retries it. A replayed callback, the payer's return racing the callback, or two settles at once write it once. No clock anywhere. The money path itself is unchanged: the status decision and the two older effects are as they were, the alert is a third effect after them.
- **P3, residual and accepted: a released flag is retried ONLY when the SAME payment confirmation is replayed.** Nothing sweeps `paid_over_capacity` rows with a NULL `organiserNotifiedAt`, so when the write fails and no replay of that confirmation ever comes, the alert is lost and the one trace is the ERROR line `alertOrganisersOnce` writes ("not written - released for the next replay"). The WARN of `markPaid` and the pill on the responses are still there.
- **Who can refund is told to refund it (owner, 2026-12-01, "Les deux, texte adapté", [decisions](../../decisions/owner-decisions-of-2026-12-01.md)).** The members of the association whose Business TOOK the payment (the answer's `lydiaVendorToken` against `HELD_BUSINESSES_SQL`, so a delegate's payment names the receiver) whose own rights carry BOTH `MANAGE_PAYOUT_ACCOUNT` and `MANAGE_PRODUCTS` (`REFUNDER_FLAGS`, `refundersOfBusiness`) get `form_paid_over_capacity_refund` ("remboursez ce paiement"), `postId` = the taker, `meta {formId, submissionId, delegated}` (`delegated` = the taker is the receiver of the form's association's delegation), one row per person and payment; a tap opens the taker's purchases, or its delegation section for a delegate's payment ([the refund button there](payments.md#who-refunds-a-delegates-payment-the-account-that-took-it-owner-review-of-2967-2026-11-03)). The row leaves once the answer is no longer `paid_over_capacity` or the taker no longer holds the Business (the bell gate). Same push key as the managers', opening the notifications list. The managers below keep their notice, reworded "un remboursement est dû, voyez avec la trésorerie", written to EVERY manager with `meta.submissionId`; **a person in both sets sees the refund notice only** on a `1.8.5` build (`withoutSupersededManagerRows`, `frontend/src/lib/notifications/supersededRows.ts`), the managers' row on an older one, and is pushed once. Both sets are written in ONE transaction, so a throw leaves neither and the claim is released. A Business no association holds, or a taker with nobody holding both rights, is said at WARN and the managers are still told. Floor `1.8.5` for the refund type.
- **Who: the owner, plus the association's members whose OWN rights carry `MANAGE_FORMS`** (`AssociationsService.listFlagHolders`). **Decided by the user (2026-10-22, #2228): the BDE super-admins are NOT included, and neither is a global administrator as such** - minimisation: a notification must lead to a page its recipient can open, and the tap opens `/forms`, which lists the reader's own forms and those of associations where they hold `MANAGE_FORMS` themselves (`FormsService.list`). If a BDE supervision is wanted later, it is a separate summary, not this notice. Not the payer.
- **What: the form's title, nothing else** - no payer, no amount (a lock screen is read by whoever holds the phone). One bell row per recipient, type `form_paid_over_capacity`, `postId` = the form, actor `system` / `Canari`; one push per recipient, `contentKey` `form_paid_over_capacity` with the title as its only argument, filed under the EXISTING `forms` category (`push-category.ts`: a new category id is a switch older clients cannot draw), no icon. `FormOrganiserAlertService` (`apps/social-service/src/forms/organiser-alert.service.ts`) owns the who and the what; the claim is `FormsService.alertOrganisersOnce`.
- **Where a tap lands: that form's responses.** They are an accordion on `/forms`, not a page, so the server writes the explicit deep link `fr.emse.canari://form-responses/<formId>` (`FORM_RESPONSES_TARGET` in `push-target.ts`, checked BEFORE the plain `form/<id>` that opens the page answering the form), `appRouteForDeepLink` and `notificationHref` both answer `/forms?responses=<formId>` (`frontend/src/lib/forms/responsesLink.ts`), and the list opens that accordion once it has loaded and scrolls to it. A form the list does not hold is said by `Log.i('forms.responsesLink', ...)` (so it reaches the in-app log a device reading sees) and nothing opens.
- **A push only fails a push.** The bell rows are what the claim covers; the pushes are LAUNCHED WITHOUT BEING AWAITED once the rows are written (bounded, best-effort), so a failed one is logged per recipient (`[FORM-ALERT] push failed`), the bell row stays, and the claim is not released - re-sending the whole notice to retry one push would tell the others twice.
- **THE SWITCH: `FORM_ORGANISER_ALERT_ENABLED = true` since 2026-11-20 (the `1.7.0` floor on both estates, owner decision of 2026-11-18; #2228 shipped in `v1.4.0`); the constant stays as the kill switch, and its phone reading is owed on the next alpha ([reading](../../device-verification.md)). What follows is the rule it was held under.** A client older than #1911 draws an unknown notification type as a COMMENT linking to `/posts/<formId>`, so a new type ships only once the floor covers that fix ([legacy-compatibility](../../legacy-compatibility.md#no-date-yet---a-notification-type-the-client-does-not-know-from-any-new-server-type)). #1911's first stable is `v1.2.9`; the floor reads `1.2.7` since 2026-10-17. **The switch stays ONE one-line constant (user, 2026-10-22).** **The exact precondition to set it to `true`:** `minClientVersion` at or above the version that CARRIES #2228 (its first stable, not merely `1.2.9`), on BOTH estates (production and dev each hold their own row in `/admin/platform`), once BOTH Play AND the App Store serve that version. **The flip is a follow-up pull request** that changes the constant AND the spec pinning it (`organiser-alert.service.spec.ts`, "ships switched off"), and nothing else; someone else runs it. While it is off, a row settled over capacity is NOT claimed (`organiserNotifiedAt` stays NULL) and a debug line says so; the WARN of `markPaid` is unchanged. **Why `1.2.9` is not enough:** a build between `1.2.9` and the release carrying #2228 would show the bell row as the neutral "cannot show" row of #1911, and on Android drop the tap's link (the host `form-responses` is declared in `tauri.conf.json` and the manifest only from #2228 on), so the app would open where it was. The precondition above is what removes both.
- **Tests and controls.** `forms.service.seat-hold.spec.ts` (the claim around a stubbed service: off, once, replays sequential and concurrent, a failed write released then retried, a seated payment never told), `organiser-alert.service.spec.ts` (recipients, the row, the push payload, a failed write throws, a failed push logged), `organiser-alert.integration.spec.ts` against real Postgres (migration 102 applied to a `synchronize`d table and re-run, the real `markPaid`, `listFlagHolders` and `post_notifications`, every case above). Each guard was removed and the tests failed, then restored byte for byte: the switch check (2 fail), the claim (8), the release (2), the over-capacity condition (2), the `MANAGE_FORMS` holders (6), the responses deep link (1), the switch flipped on (1). On the client: the bell href, the deep-link host, the row sentence and the list's link handling each fail their test when removed.

Tests: `forms.service.seat-hold.spec.ts` runs the service on an in-memory store that evaluates its own `where` clauses and refuses any transaction that is not READ COMMITTED (the boundary one second either side of the hold, two simultaneous submits on the last seat, the reuse restarting the hold on a full form, the job twice, a late payment with and without room, two simultaneous late payments on the last seat with a real per-form mutex, replays, a failed grant retried, one payment confirmed under both ids in both orders, a cancel against a paid row, a cancel naming another request (not even read at Lydia), a verified cancel whose request Lydia reads open, unmeasured, paid or not at all (the seat kept, or the payment recorded) and one whose request a retry replaced during the read, the request lifetime (1680 s), the old request settled before the new one with the row still naming it, an old request found PAID stopping the retry, a failed cancel / open state / failed state read / request being issued each refused with `PREVIOUS_PAYMENT_OPEN`, the old request's cancel callback landing DURING the retry and taken back, the submitter's cancel settling the request, a confirmation naming another request accused at ERROR, a late payment on a one-answer form whose payer already has a seat or a payment, the payer's return (`confirmPayment`) recording a payment no callback confirmed, then a late callback as a silent replay, and leaving an open/unknown/unreadable request pending, and the bodies core-service posts entering through `InternalFormsController`: webhook confirm and the payer return's uuid in both orders and at once, a cancel or expire callback after the payment, one between the two confirmations, a payment after its own expiry - one transition, one grant, one purchase each). Controls (each makes it fail): the lock removed from `markPaid`; REPEATABLE READ put back in `submit`; the cancel comparison removed; error 2 read as cancelled without the state read; a failed settle carried past; the one-answer check removed; the foreign-id accusation removed; the take-back of a self-caused cancel removed. The core half is in `lydia-payment-provider.spec.ts` (`expire_time`, `request_id`, `request/cancel` and its error 2, `request/state` and its codes) and `payment.controller.spec.ts` (`request-state` takes the uuid as Lydia issues it, 32 hex digits; it fails on the old dashed pattern). **Real Postgres is NOT in CI**: the Postgres 18 runs quoted on this page (concurrency, migration 084 twice, the hold restart surviving the id write, the real core controllers wired to the real internal route) were throwaway scripts on the pull request, not committed tests - the committed proof is the in-memory store above. `paymentStatus.test.ts` and `paymentReturn.test.ts` (with `paymentCancelView`) on the client.

## A waiting list on a limited form (owner decision of 2026-11-23, 1.8.0)

Asked by an association for its sign-ups: past the capacity, an answer waits in line, and a freed
place registers the first in line by itself. The four choices are the owner's
([decisions](../../decisions/owner-decisions-of-2026-11-23.md), items 15-18); everything below is how
they are kept.

**Opt-in, per form, off by default.** `forms.waitlistEnabled` (migration 183). The list applies only
where a line means something (`waitlistApplies` in `apps/social-service/src/forms/waitlist.ts`, mirrored
by `waitlistSettable` in `frontend/src/lib/forms/waitlist.ts`): a capacity, named answers (an anonymous
answer has nobody to promote) and one answer per person (a second answer is not a place in line, so a
public form, which takes several, never has one). The editors always draw the switch (the `formWaitlist` capability gate went with the 1.12.0 floor), and
a save sends `false` under a setting that rules it out. Turning the switch off stops NEW arrivals only:
answers already in line keep their place and are still promoted.

**The schema: a status, an order, two stamps.** An answer in line is a `submissions` row with
`paymentStatus = 'waiting'` and a `waitlistOrder` (bigint, `MAX + 1` per form under the form's seat lock,
so it is the arrival order and never a clock); `promotedAt` says when it became a registration, and
`promotionNotifiedAt` is the claim of its one notice. A waiting row holds NO seat
(`seatHoldingWhere` never counts it) but IS the person's answer (`answerHoldingWhere` counts it, so a
second answer is refused as for any other). Migration 183 is additive and NOT held; the new forms column
changes every draft fingerprint (`FORM_FINGERPRINT_SQL` covers every column), so the migration re-bases
the drafts that were based on the form as it stood, in the same transaction.

**Joining.** Only a member, only when their page asks (`joinWaitlist: true`, sent by the fill page when
the server says the list is open and the form full): `submit` then keeps the answer as `waiting`,
charges nothing, issues no request, and answers `{ waiting: true, waitlistRank }`. Without the wish - an
older client, a guest - a full form refuses `FORM_FULL` exactly as before, list or no list. The
answer is priced and stored at submit like any other (its `totalPaid` and `paymentMethod` say what it
will owe), so a promotion needs nothing from the person.

**The promotion is one function, under the existing lock.** `promoteFromWaitlist(manager, formId,
trigger)` runs in the caller's READ COMMITTED transaction, which holds the form's `FOR UPDATE` seat lock
(`lockFormSeats`): it counts the free places (capacity minus `seatHoldingWhere`), takes that many waiting
rows in `waitlistOrder` with a row lock, and registers each by a conditional `UPDATE ... WHERE
"paymentStatus" = 'waiting'` that must move exactly one row. Two freeings serialise on the lock and
promote two people; a submit takes the same lock and PROMOTES BEFORE IT COUNTS, so a newcomer cannot
take a place someone is waiting for - it is put in line behind them. A promoted answer becomes exactly
what a fresh answer of its kind is: `free` when it owes nothing, `pending_cash` with its cash window and
its one reminder (`cash-reminder.ts`), or **`payment_due`** for an online payment: a registration holding
its seat for the online hold (`PENDING_PAYMENT_HOLD_SECONDS`) from its promotion (`livePaymentDueWhere`), paid through
"Reprendre le paiement" (`payment-resume.ts` accepts it, open or closed form, since the seat is its own),
and `expired` past the hold by the same five-minute job as a `pending` - which frees the place for the
next in line. A promotion by hand (the manager's "Inscrire") is the same step on one chosen row, above
the capacity if the form is full, logged with the count.

**The frozen list: no payment path, no promotion.** A waiting answer owes what it was priced at, by the
mode it chose; that mode may since have become unpayable. Promoting it would make a registration
nobody can pay (`payment_due` is paid through the resume, which a cash-only form, or an association
that cannot collect online, refuses; `pending_cash` is a manager taking cash). So `promotionPayable`
(`waitlist.ts`) is checked for each answer in turn: an online answer needs online accepted AND the
association able to collect now (`collectsNow`, through `onlineCollectsThrough`; a personal form
always can), a cash one needs cash accepted. That readiness is read ON THE PROMOTING TRANSACTION'S
OWN CONNECTION (`collectsNow(associationId, manager)`): the promotion holds the form's seat lock (a
refund also its purchase-record lock), so a read taking a second pooled connection would, with the
pool exhausted, make every promoter wait on itself (`lydia-readiness.integration.spec.ts`, "a pool of
one"). The FIRST that cannot pay STOPS the promotion there:
nobody behind it is promoted past it, since the line is never reordered (item 18). Without the
association's readiness in that rule, a paused Lydia account would hand the place on one person per
hold - promoted, unable to pay, expired - until the line was empty. Logged at WARN with the form and
the answer; the managers' section shows "Liste bloquée" (`waitlistFrozen`, the same rule on the client,
reading the server's `paymentsPaused` for the account); a promotion by hand of such an answer is a typed
409 `WAITLIST_NO_PAYMENT_PATH`. **It lifts by the event that makes the mode payable again, never by a
timer.** The editor's mode: ANY save of a published form promotes while someone waits (`update` and
`publishChanges`, in the save's transaction - not only a capacity raised), so switching the mode back on
lifts it in that very save. The association's account: the transaction that makes it collect again
promotes the lists of its forms and of the forms of those collecting through it
(`promoteWaitlistsOfCollectors`, `waitlist.ts`) - `setLydiaReadiness` going ready (the holder when it
collects on its own account, and its approved delegates: the very set its release of withheld products
names) and `approvePaymentDelegation` (the child, onto a receiver proven ready). Those are every write
that turns `collectsNow` true: the readiness flag has ONE writer, an association's kind is fixed at its
creation, a switch back only stops an account, and linking a Business sets no readiness. The
transaction has PROVEN the readiness under its locks, so that proof is what the promotion reads (the
row it just wrote is invisible to `collectsNow` on another connection); each form is locked in id order
after the association, as `submit` locks them, and a failure rolls the readiness back with it (the
webhook or the admin action fails visibly and is retried). What was promoted goes to `afterCommit`
after the commit. Removing that answer lifts the list too. A free answer is never frozen.

**Every freeing promotes IN ITS OWN TRANSACTION, and there is no sweep.** Each event that frees a place
takes the form's seat lock FIRST (then the row, the order `submit`, `markPaid` and an answer edit take)
and calls `promoteFromWaitlist` before it commits, so the freeing and the promotion commit together or
not at all: a failed promotion rolls the freeing back with it, and a place is never left free with
someone waiting. The events: a member or manager cancel (`moveLockedSubmission` to `cancelled`, which
covers a refused payment and a withdrawn `payment_due`), a manager's deletion (`deleteSubmission`), the
cash and online expiries (`expirePerForm`, one form per transaction, a try per form: a failed form keeps
its rows for the next run), and every save of a published form while someone waits or its capacity
is raised or cleared (`update`, `publishChanges`, inside their save; `capacityFreed` covers an answer
joining the line concurrently, which does so under the seat lock the save then waits for). The ONE
exception is a refund
(`refunds.service.ts`): the money has already gone back at Lydia and its record must not be lost to a
promotion, so its promotion sits behind a SAVEPOINT - a failure there is said at ERROR and the place
waits for the form's next capacity event (every submit promotes before it counts). A heal-by-timer
(`promoteEveryWaitlist`, removed after the review of #4022) is a defect by the standing rule: it would
make the failure invisible. `promoteWaitlist` (its own transaction) remains only for a submit or a
resume whose transaction promoted and then rolled back on a refusal; it throws after logging at
ERROR. Idempotence is the row's status, never a clock.

**A failed card payment switched to cash (#4019) meets the list as a submit does.** The switch's finish
(`finishCashSwitch`) re-takes a seat only when its row no longer holds one; it then promotes the first
in line into every free place BEFORE it counts one (`promoteFromWaitlist`, trigger `cash-switch`), so a
released answer never overtakes the people waiting. On a form then full, the switch answers
`FORM_FULL` - with a list, the person joins it by the ordinary submit path (decision of 2026-11-24 taken
by the lead, reversible, [decisions](../../decisions/owner-decisions-of-2026-11-23.md) items 15-18). A
refusal rolls the promotion back with it, so the places are promoted again on their own
(`promoteWaitlist`). The switch's claim (`cashSwitchClaimId`) is honoured BEFORE anything is freed: a
release of a claimed `pending` row returns `claimed` from `moveLockedSubmission` before any cancel or
promotion. A claim ends with the hold it protected: the online expiry (`expirePerForm`, trigger
`online-expiry`) moves `pending` AND `payment_due` rows past their hold to `expired`, clears the claim in
the same write, and promotes the next in line in that transaction (`waitlist.integration.spec.ts`, "a
claimed row expired by the sweep").

**What a waiting answer is elsewhere.** It is not a person's answer in the results (`COUNTED_ANSWER_SQL`
counts a live `payment_due` like a live `pending`, never `waiting`); a tier's delete is refused while a
form granting it has a live `payment_due` or a charged waiting answer (`assertNoOpenTierFormPayment`);
the fill page reads the form FULL once its free places are no more than the answers waiting
(`isFormFull`: a place free while people wait is theirs, never a newcomer's). The account erasure
DELETES the account's waiting answers before anonymising its other answers, under the forms' seat lock
(`submissions_waiting_forms_locked`, `submissions_waiting` in `account-erasure.ts`), as leaving the list
does (principle 1): anonymised, a waiting row would later be promoted into a registration nobody holds.
**A late payment on an old answer of a person who has since joined the line** (`markPaid`, decision
of 2026-11-23 taken by the lead, reversible, [decisions](../../decisions/owner-decisions-of-2026-11-23.md)
item 18): landed `paid` (a seat was free), it takes that person's waiting answer off the line under the
same lock - nobody is both registered and in line. Landed **`paid_over_capacity`** (no seat), the person
KEEPS their place in line: when their turn comes, the promotion converts that paid answer to `paid`
(`planPromotion`, `promoteWaitingRow`) - no second charge, no `payment_due` - and deletes the waiting
answer, under the same exactly-one-row rule. What the payment buys (the cotisation it could not grant
over capacity) runs right after the commit of WHICHEVER promoter converted it, a refund or an association
collecting again included: every promoter hands what it promoted to
`FormWaitlistNoticeService.afterCommit`, which runs the conversions' fulfilment
(`FormsService.fulfilConvertedPromotions`, registered there by `FormsService`, whose module imports the
notice's - claimed on the row's own `cotisationGrantedAt`) and then the notices. The five-minute form job
runs the same step with no ids only as the durable retry of a process stopped between a commit and its
`afterCommit`, or a grant that gave its claim back (WARN), like `tellPending`. The refund stays owed
only if they are never promoted, and that is what is SAID: the WARN of `markPaid` and the managers'
alert (`FormOrganiserAlertService.tell(form, { payerInLine })`: the bell row carries
`meta.payerInLine` and reads `notif_form_paid_over_capacity_waitlisted_text`, the push its own key
`form_paid_over_capacity_waitlisted`, native strings shipped with the list) say the place is kept and a
refund is due only if they are never promoted; the payer's own pages say it too (`waitlisted` on the
submitter's answer, `overCapacityDescription` in `paymentReturn.ts`: `/forms/success`, `/forms/cancel`
and the form page read `form_success_over_capacity_waitlisted_desc` - the place is kept, nothing more
charged at the promotion; a guest never waits, so its receipt keeps its own sentence). The retry runs the grant with the row's OWN payment
method (a cash promotee validated by hand says cash). Confirmed by the owner on 2026-11-24. Before, the late payment
deleted the waiting answer: the person who had paid lost their place AND was owed a refund.

**A promotee never loses its place to Canari's failure.** A `payment_due` answer resumed and whose
request is then refused before Lydia created anything (`releaseUnissuedRow`, `unissued`) goes back to
`payment_due`, not `cancelled` - its hold counted from its PROMOTION again (`paymentRequestedAt =
"promotedAt"`, in SQL: the first is a `timestamp`, the second a `timestamptz`), never from the resume,
so the place is held until a fixed time however often the person retries. One whose issuing call failed after it
was SENT (`issue-unknown`: a request may exist at Lydia that the row does not name) is not cancelled at
once either, for any answer: it STAYS `pending`, holding its seat until its hold lapses (the expiry job
then frees it and promotes the next), marked `paymentCancelOrigin = 'issue-unknown'`, which it keeps
through a later cancel or expiry and which `resumeRowRefusal` refuses - so the next in line is never
promoted into a place a payable request may still claim, and no second request is issued.

**One notice, from the row, told by the event that promoted.** Every promoter - a form event in
`FormsService`, a refund in `RefundsService`, an association collecting again in `AssociationsService` -
collects what it promoted and calls `FormWaitlistNoticeService.afterCommit` right after its commit
(never about a promotion that rolled back). The
service is provided by `AssociationsModule`, which `FormsModule` imports, so both reach one instance
(the reverse import would be a cycle). The CLAIM of `promotionNotifiedAt` (a conditional `UPDATE`, the
one winner writes) and the BELL ROW are written in ONE transaction: a crash or a failed write between
them rolls both back, the claim stays free, and the five-minute `tellPending` - the only retry, of a
NOTICE and never of a promotion, logged at WARN when it finds any - tells it. The push follows the commit
on the existing forms channel (the association's name and logo, `type: 'form_reminder'` so it files
where the form reminders file); a failed push fails only the push. Two types: `form_waitlist_promoted`
("registered", for a `free` or `pending_cash` promotee) and **`form_waitlist_promoted_payment_due`** for
a `payment_due` one, whose sentence says the place is HELD until it is paid, or goes to the next in
line (Paraglide, Android, iOS and the NSE carry both). NO DURATION in either text: a notice may arrive
late (a phone offline, one retried by `tellPending`), and "within 30 minutes" would promise time the
hold no longer has; the form page shows the hold as it stands. The bell row is written by
`PostNotificationsService.createNotification`, the one bell-row writer, ON the claim's transaction (its
`manager` option, which requires `skipPush`: a push sent from inside a transaction would announce a row
that may still roll back); the push is the notice's own, after the commit. Moving up in rank is never announced. Both types are
new, so both are gated on the `1.8.0` client floor (`NOTIFICATION_TYPE_MIN_CLIENT`,
`PUSH_KEY_MIN_CLIENT`; [legacy-compatibility](../../legacy-compatibility.md)).

**What each person sees.** The waiting member's page (`GET forms/:id/check`, `waitlist: { open, rank }`)
shows "3e sur la liste d'attente" (`waitlistRankText`) and "Quitter la liste", which deletes the waiting
row (`POST forms/submissions/:id/leave-waitlist`; a 409 `WAITLIST_ANSWER_NOT_WAITING` once promoted, a
404 for another person's row) - everyone behind moves up with no write, the rank being a count. A
promoted member owing a payment sees "Une place s'est libérée pour vous" with the payment, through the
resume. The managers see the line apart from the registrations on the responses screen
(`FormWaitlistSection.svelte`), in arrival order, never reordered, with "Inscrire" (`POST
forms/:id/submissions/:submissionId/promote`) and "Retirer" (the ordinary deletion). Every count, filter
and total of that screen counts registrations only; the server's list and export put the waiting rows
last, in arrival order, each labelled "Liste d'attente" (`paymentStatus.ts`).

**Tests.** `waitlist.integration.spec.ts` against real PostgreSQL: migration 183 twice and the draft
re-based, the list off (and a client not asking) refused as before, arrival order and no seat held, a
manager removal promoting and telling once, two concurrent freeings promoting two, a submit queued behind
a freeing's lock never jumping the line, a cash expiry giving `pending_cash` with its window, an online
expiry giving `payment_due` (told with its own type) then its own expiry and its withdrawal promoting the
next, a promotion refused by the database rolling back a delete, a cancel and an expiry, a failed bell
row rolling its claim back then told by `tellPending`, a promotee's refused request restoring
`payment_due` with its promotion's clock, an `issue-unknown` keeping its seat until its hold lapses and
never resumable, a late payment over capacity keeping its payer in line and converted to `paid` at their
turn (no second request, its cotisation run, nothing left for the retry), the frozen list (nobody
promoted, the form full, the promotion by hand refused, lifted by turning online back on), a frozen list
lifted by a plain save of the form that reopens online, an association that cannot collect freezing the
list (and a save once it can promoting), a conversion committed by another promoter fulfilled by its
`afterCommit` with nothing left for the retry, the account erasure deleting a waiting answer, leaving
(own, another's, promoted), the promotion by hand (and refused to a non-manager), a capacity raised by
`update`. `refunds.integration.spec.ts` proves the refund's promotion, a conversion, and both handed to
`afterCommit` after the refund's commit. `lydia-readiness.integration.spec.ts` proves the frozen lists of
a holder and its delegate promoted by the readiness transaction alone, no form saved, and a replay
promoting nothing.
On the client: `waitlist.test.ts` (with `waitlistFrozen`), `paymentResume.test.ts`,
`page.waitlist.svelte.test.ts` (the join, the rank, leaving, the payment due),
`FormWaitlistSection.svelte.test.ts` (the manager's list and the frozen notice) and
`NotificationRow.svelte.test.ts` (both notices).

## What a client reads of a submission is an allowlist (2026-10-15)


**The rotation of the payment-provider and document-vault secrets that were readable before this allowlist is DONE, per the user, 2026-10-22** (relayed by the lead session; the exposure windows stay in the private notes).
`GET /api/forms/submissions/:id` (the submitter or a manager, read by the payment return pages)
answered a payment-provider account credential that no client field read. The two submitter reads and the two
manager lists (`:id/submissions`, `:id/submissions/pending-cash`) also answered the whole row:
the provider ids (`stripeSessionId`, `paymentRequestId`, `paymentSettledBy`), the hold clock and
the fulfilment flags.

`apps/social-service/src/forms/submission.projection.ts` now decides, as an ALLOWLIST, so a column
added later is private until someone adds it there:

- the submitter's view: `id`, `formId`, `answers`, `lines` (a priced grid's charged lines,
  [below](#the-priced-grid-product_grid-wp-g1-2026-11-06)), `totalPaid`, `paymentStatus`,
  `paymentMethod`, `cashExpiresAt`, `createdAt`. `GET submissions/:id` answers `id`, `formId`, `totalPaid`,
  `currency` and `paymentStatus` only.
- the manager's view adds `userId` and `email`. Both lists use `userId` to name the submitter
  (`submitterName`, the pending-cash list), and a manager already reads both on member pages.

`submission.projection.spec.ts` fills every private column (and the vendor token) with a
recognisable value and fails if any client read carries one, by value or by key name. Control: it
fails 4/4 against the previous service.

**The association reads had the same leak, closed the same way (2026-10-15).** `GET
/api/associations` and its siblings answered the same payment credential and other private columns, through a denylist rather than an allowlist.
`apps/social-service/src/associations/association.projection.ts` (`toAssociationView`) is now an
allowlist on every route that answers a row: `GET /`, `slug/:slug`, `:id`, `me/list`, `POST /`,
`PATCH :id` and both logo routes. The token and the dashboard URL have their own read,
`GET /api/associations/:id/payout-account`, behind `canManagePayoutAccount` (MANAGE_PAYOUT_ACCOUNT,
the permission the onboarding and the disconnect already ask; a BDE super-admin does not inherit
it), and the Lydia panel (`LydiaBusinessOnboardingForm.svelte`) is its only reader.
`associations.controller.spec.ts` fills the token, the dashboard URL, the vault key and the notes
with recognisable values and fails if any of the eight routes answers one, by value or by key name;
a member without the flag gets a 403 from the payout read. The token was readable by every member
until this shipped, so whether it can be rotated is a question for Lydia
([backlog](../../backlog.md)).

## The priced grid (`product_grid`, WP-G1, 2026-11-06)

**Server side built (WP-G1), the fill page (WP-G2, [below](#the-fill-page-wp-g2)) and the editor
(WP-G3, [below](#the-editor-wp-g3)); the client half of the export (WP-G4) builds on it.** Decided by the owner on 2026-11-06; design, use cases and the work
packages: the forms capability audit of 2026-11-06 (`docs/wiki/forms-capability-audit-2026-11-06.md`),
section 4.

**The builders offer the type since WP-G3.** `QUESTION_TYPES` (frontend) lists it, because a form
may hold it and the server's `SUPPORTED_QUESTION_TYPES` must equal that list; the two pickers
(`FormBuilder.svelte`, `FormQuestionsSection.svelte`) read `AUTHORABLE_QUESTION_TYPES`, an explicit
list of the types whose editor exists (`questionTypes.ts`, asserted by `questionTypes.test.ts`),
which gained `product_grid` with its editor. A builder whose answers never pay - a booking space
(`SpaceEditor.svelte`) - passes `offerPricedGrid={false}`: every grid there would be refused
`PRODUCT_GRID_REQUIRES_PAYMENT`. The fill page reads its own list, `FILLABLE_QUESTION_TYPE_VALUES` (`fillAnswers.ts`
`isKnownQuestionType`), which holds `product_grid` since WP-G2: an older build draws a priced grid
"update the app" and blocks the send.

A new question type - NOT a mode of the survey grids (`matrix_single`, `matrix_multiple`): an
order, rows x columns ("Vert" x "M"), each cell a quantity, each unit at the price of the payer's
category. No stock (a pre-order); no total cap per order (the cap per cell is enough); a second
order is a second answer (`allowMultipleSubmissions`), never an edit.

**Each grid has its own "Obligatoire" switch, OFF by default (owner, 2026-11-13, for `1.6.12`).**
A merch form holds one grid per article (sweat capuche, sweat col rond, sweat zippé, veste softshell)
and a buyer orders whichever they want, so a grid is optional unless its manager switches it on;
switched on, a VISIBLE grid demands at least ONE unit of its own (no configurable number). A grid
hidden by an audience or an answer condition is never demanded. **No rule spans the grids**: a form
whose grids are all optional accepts an answer with no article at all, which the owner intends
(*"Avoir des règles globales interdit des formulaires moins conventionnels, il faut éviter les
règles globales"*). History in one line: a per-grid rule of WP-G1 (every article demanded) became on
2026-11-06 a rule over the whole order (`PRODUCT_GRID_EMPTY`, one unit across the visible grids,
`required` stored `true` and meaningless), which this switch replaced.

**One predicate, both sides.** A grid is answered when it holds >= 1 unit: `productGridOrdered` in
the shared contract, read by the fill page (`isItemAnswered`, `firstMissingAnswer`) and by the submit
(`FormsService.submit`). A required grid left empty is refused like every other required question:
`FORM_ANSWER_MISSING` with the grid's `itemId` on the server, `MissingAnswer { itemId, kind: 'grid' }`
on the page, said on the grid's own card ("Commandez au moins un article de 'Sweat'"), which is
scrolled into view. An order in another grid does not rescue it.

**The stored flags were turned off by migration 164** (held, a backfill): every grid saved before the
switch held `required: true`, and honouring that as it stood would have demanded one of EVERY article -
the defect of 2026-11-06. 164 sets `required: false` on every stored grid, keeps every other question
and key, and moves the base of an open revision built on the form (so its publication is not refused
`FORM_CHANGED_SINCE_REVISION`); `product-grid-required.integration.spec.ts` proves it, the idempotence
and the ROLLBACK statement of its header.

**An editor older than the switch** (native `1.6.6`..`1.6.11`) sent `required: true` on every grid, meaning nothing; the floor passed it (`1.12.0`) and the server now stores `required` as sent (`productGridRequiredOnSave`, the contract). `gridRequiredSwitch` is no longer sent or read (the whitelist pipe strips it from any client still sending it). An older FILL
page still holds a send on "Commandez au moins un article" across the grids (stricter than the server)
and does not mark a required grid's card - the server's `FORM_ANSWER_MISSING` then words it.

**A newer app reaching a SERVER older than the switch** was the reverse hazard (that server refused a grid sent
optional, `PRODUCT_GRID_NOT_REQUIRED`, and an empty order, `PRODUCT_GRID_EMPTY`): a client gate read
`gridRequiredSwitch` from `/api/version` for it. Both estates now serve past the 1.12.0 floor, so the gate, the
empty-ORDER rule and the two codes' words were retired ([legacy-compatibility](../../legacy-compatibility.md#entries-1120-retires-the-floor-raise-of-both-estates-2026-12-21)); core-service
still says `gridRequiredSwitch: true`.

**An empty send on a once-only form is that person's answer.** A send with every grid optional and
empty is stored `free` at 0, and `answerHoldingWhere` counts `free`: on a form with
`allowMultipleSubmissions` off, that person's later real order is refused `409 ALREADY_ANSWERED`,
exactly as a once-only form sent without an article always was. Adding a grid turns "plusieurs
reponses" on in the editor, so a manager reaches this only by turning it back off.
`product-grid.integration.spec.ts` pins it.

### One contract, copied byte for byte

`apps/social-service/src/forms/product-grid-contract.ts` = `frontend/src/lib/forms/productGridContract.ts`
(declared duplicate, `exact`; its spec sits beside the server copy). It holds the stored shape, every
refusal code, the structural rule a definition obeys (`productGridItemRefusal`), the rule an answer
obeys (`parseProductGridAnswer`) and how a quantity becomes a priced line (`productGridLines`). The
editor refuses what the save refuses and the fill page totals what the submit charges, by the same
code - and the server recomputes every amount anyway.

The definition is nested under `item.productGrid` (not flat on the item as the audit sketched): the
DTO's `rows?: string[]` already belongs to the survey grids and cannot also hold objects.

```ts
item = { id, type: 'product_grid', label, required, showIf?, productGrid: {   // required: the switch
  rows: [{ id, label }], columns: [{ id, label }],     // ids /^[A-Za-z0-9][A-Za-z0-9_-]{0,35}$/
  maxPerCell: 1..99,                                    // 1 = a checkbox, more = a stepper
  closedCells: ['rowId:colId'],                         // "no Creme in XS": cannot be ordered
  pricing: { mode: 'single' | 'per_row' | 'per_column',
             tiers: null | Dimension,                   // ONE cotisation, promo or formation criterion
             prices: { [tierId]: { [axisKey]: cents } } } } }
answer = { 'rowId:colId': quantity }                    // zero cells omitted when stored
```

`tierId` is a bucket id and `_others` ("everyone else", where every guest lands), or `_all` when
`tiers` is null; `axisKey` is `*`, a row id or a column id by the mode. No row + column surcharge.

### The save (`FormsService.create`/`update` -> `normaliseProductGridItems`, `forms/product-grid.ts`)

Each refusal is a 400 `{ code, message, itemId }`: `PRODUCT_GRID_DEFINITION_MISSING`,
`_REQUIRES_PAYMENT` (a grid charges, so `requiresPayment` - which also makes an
anonymous grid form impossible), `_AXIS_INVALID` (1..40 rows, 1..15 columns), `_ID_INVALID`,
`_DUPLICATE_ID`, `_LABEL_INVALID` (empty or over 100), `_DUPLICATE_LABEL` (per axis, trimmed and
case-folded - the survey grids' row rule should match it), `_MAX_PER_CELL_INVALID`,
`_CLOSED_CELL_INVALID`, `_ALL_CELLS_CLOSED`, `_PRICE_MODE_INVALID`, `_TIER_INVALID` (not a profile
criterion, or refused by the price grid's own `parseDimension` - a tier the association does not
sell, a promo that is no year - or two categories that can hold one person, or a cotisation on a
personal form), `_GUEST_PRICE_MISSING` (a public form without the price a guest pays, named before
the rest of completeness), `_PRICES_INCOMPLETE` (exactly one price per category x axis key),
`_PRICE_INVALID` (integer cents, 0..1 000 000). The grid is STORED normalised: known fields only,
labels trimmed, the tier criterion as the parser returned it, `required` as
`productGridRequiredOnSave` reads (the manager's switch, as sent). An edit that only opens the link or
switches payment off is judged against the stored grids. A `productGrid` sent on another type is
dropped. The prices enter `priceFingerprint`, so a list moving a grid price meets
`assertKindMayPrice` like any other price.

### What a page is told

`GET /forms/:id/check` and the public read carry `productGridPrices: { [itemId]: { tierId,
tierLabel, prices } }`: each grid's prices for THIS viewer, the category resolved on the server
(`viewerPricesFor`, the price grid's `bucketFor`; a guest's facts know nobody, so `_others`). The
public read serves the grid without its price lists (`respondentItems`). `GET /forms/:id` still
serves the whole form - the editor reads it, as it reads the whole price grid.

### The submit (`FormsService.submit`)

For each VISIBLE grid, before the `required` check every other type takes: `priceProductGridAnswer`
judges the answer - 400 `PRODUCT_GRID_ANSWER_MISSING` (a non-object - a string, a list: an app that
cannot draw the type, which a newer client words "mettez a jour l'application"), `_UNKNOWN_CELL`,
`_QUANTITY_INVALID` (not an integer in 0..maxPerCell), `_CELL_CLOSED` - then prices it at the
viewer's category. An ABSENT answer, `{}` or all zeros is an untouched grid: 0 units, no line, and
nothing stored under its id (a `{}` sent is dropped from the stored answers). A grid switched
"Obligatoire" holding 0 units refuses the submit `FORM_ANSWER_MISSING` with ITS `itemId`
(`productGridOrdered`), before any row is written - member and guest alike. The stored answer is
the judged one; the lines' sum joins `totalCents` with the base price
(or the price grid's cell) and the choice supplements. A grid order whose total exceeds
`PROVIDER_MAX_AMOUNT_CENTS` is refused `AMOUNT_OUT_OF_RANGE` BEFORE any row is written, cash
included. Nothing else changes: the total is the ONE `unit_amount` sent to core-service, the
payable-range check, the 30-minute seat hold, the reuse of a pending row (its answer, lines and
total rewritten together), the D2 settle, cash, `markPaid` and refunds (a total refund frees the
seat; the lines stay). A hidden grid is neither required, charged nor stored.

**`submissions.lines`** (migration 137, `jsonb NULL`, additive, not held): per ordered cell
`{ itemId, itemLabel, rowId, rowLabel, colId, colLabel, quantity, unitCents, lineCents, tierId,
tierLabel }`, null on an answer without a grid. In the submitter's and the manager's views. It
holds no account id, so an account erasure leaves it as it is (`NO_ACCOUNT` in
`internal/account-erasure.ts`, which the coverage spec requires of every jsonb column).

**The answers validator is ONE function**, `isAcceptedAnswerValue` in `forms/answer-bounds.ts`
(WP-G0's, which `IsValidAnswers` calls): a flat object whose values are ALL numbers is a priced
grid's answer - at most `PRODUCT_GRID_MAX_CELLS` (40 x 15 = 600) keys of at most 73 characters,
finite numbers - and any other flat object is a survey grid's (50 rows of strings or string
lists); a map mixing the two is refused. Both bounds are in `libs/contracts/form-answers.json`
(`maxProductGridCells`, `maxProductGridCellKey`). `withNormalisedGridAnswers` passes a
`product_grid` answer through untouched to `priceProductGridAnswer`, the only judge of what it
means; a number map on any other question is still `FORM_GRID_ANSWER_INVALID`.

### The fill page (WP-G2)

Both fill pages hand a `product_grid` question to `ProductGridQuestion.svelte` instead of
`FormQuestion.svelte` (its own card: the product photo across the top, the title and the
viewer's price - "des X" when rows or sizes differ - and the description as the spec line). The
design is the owner's mockup of 2026-11-06 (`Fill-Desktop`, `Fill-Mobile`, `Fill-Guest-Mobile`),
drawn with the app's tokens.

- **Two drawings of one answer, picked by CSS alone (`sm`, 640px).** From 640px a table with
  alternating rows: each open cell a "+" that becomes a - n + stepper (+ disabled at `maxPerCell`),
  a checkbox when `maxPerCell` is 1. Below it a card per row, its sizes as pills that wrap - a tapped
  pill becomes "M x1" with - and + (a toggled pill at a cap of 1) - so nothing scrolls sideways. A
  closed cell is struck through and has no control. The pill stepper's - and + are `h-11` themselves:
  `h-full` inside the bordered `h-11` pill was 42px, under the touch floor (fixed in WP-G3). A grid of ONE row has no row label anywhere.
  `per_row` writes the price on each row (both drawings), `per_column` under each size (and in each
  pill).
- **The answer** is `{ "rowId:colId": quantity }` holding only the cells ordered
  (`productGridFill.ts` `withCellQuantity`: clamped to 0..`maxPerCell`, a cell at 0 dropped, a new
  object per write so `bind:value` sees it), sent through the unchanged submit path.
  `initialSelections` starts it `{}`; `isItemAnswered` / `firstMissingAnswer` want one unit of a
  REQUIRED grid (`kind: 'grid'`). The card draws the asterisk of a required grid. The fill page draws it because `FILLABLE_QUESTION_TYPE_VALUES` holds
  `product_grid` (`questionTypes.test.ts` asserts the fill page draws every canonical type).
- **The total.** `fillPriceState` takes `productGridPrices` and returns `gridLines` (every visible
  grid's lines, `productGridOrderLines` -> the contract's `parseProductGridAnswer` +
  `productGridLines`) and `gridCents`; its `total` is base + supplements + lines, the sum
  `FormsService.submit` charges. It is a PREVIEW. A grid the server sent no prices for, or an answer
  the contract refuses, adds no line and logs at error level - never a total the submit would
  contradict.
- **The bar.** `ProductGridOrderBar.svelte`: "Total : 84 EUR", the article count, and a recap that
  unfolds line by line ("Sweat capuche Noir M x1 28 EUR"; a one-row grid's line has no row), beside
  the page's own pay button (one `{#snippet}` per page, shared with the plain bar). A member form
  holding a visible grid keeps its bar `sticky` from the start (the `reachedEnd` latch still governs
  every other form); the guest page sticks its footer the same way.
- **Who pays what.** `FormViewerTier.svelte`, at the foot of `FormHeader`: "<display name> - Tarif
  applique : <category>" for a member, "Tarif applique : Tous les autres" and a sign-in link
  (`/login?returnTo=/forms/:id`) for a guest. The category is `productGridPrices[id].tierLabel`, or
  `form_criterion_others` for `_others`; a grid with one list (`_all`) names none, and the line is
  absent when no visible grid prices by category.
- **Refusals.** A REQUIRED grid with no unit holds the send on its own card ("Commandez au moins un
  article de ...", `MissingAnswer` `{ itemId, kind: 'grid' }`), scrolled into view like any required
  question; an optional grid is never a fault, and nothing is said for the form as a whole. The
  server's four answer codes are worded by `productGridRefusalMessage` (`PRODUCT_GRID_ANSWER_MISSING`
  -> reload or update; the three cell codes -> "an item is no longer offered"), reached through the
  ONE entry point both pages call, `formSubmitRefusalMessage` (`answerBounds.ts`), whose
  `formCodeMessage` falls through to it for any code that is not a form's own; a required grid the
  server finds empty is its `FORM_ANSWER_MISSING`. An untouched grid is left out of the answer sent
  (`visibleAnswers`).

Tests: `productGridFill.test.ts` (clamping, lines and total across two grids, a hidden grid, missing
prices, the category words, every code), `ProductGridQuestion.svelte.test.ts` (stepper bounds,
closed cells, the checkbox, the phone pill path, a one-row grid, both price modes, the error
state), `routes/forms/[id]/page.productGrid.svelte.test.ts` (the bar's total and recap across two
grids, the category line, a send held on the grid).

### Responses and export (server half of WP-G4)

`answerText` (both copies) reads a grid `Vert / M x2; Noir / L x1`, from the row's `lines` (what
was charged, so a renamed or deleted row keeps its old label) before the grid's labels. The XLSX
adds two sheets (`forms/product-grid-export.ts`): **Articles**, one line per ordered cell (date,
buyer - a member's name, or the guest word and its reference -, question, row, column, category,
quantity, unit price, line total, status); **Totaux**, per grid, quantities per row x column with
row totals, column totals and amounts, counted over `paid` + `free`, then the same block for
`pending_cash` (money not yet received). The words come from the client's
`ExportLabels.productGrid` (16 keys); a grid form exported without them is refused
`EXPORT_LABELS_PRODUCT_GRID_MISSING`.

Tests: `product-grid-contract.spec.ts` (every code, every mode), `forms.service.product-grid.spec.ts`
(the save, both reads, the charge per mode and category, a guest, forged answers and amounts, cash,
the total bound, the real `ValidationPipe`), `product-grid-export.spec.ts` (the three sheets read
back), `answer-text.spec.ts`, and against PostgreSQL `product-grid.integration.spec.ts` (migration
137 twice, lines through jsonb, the reused row rewritten, the seat held then freed) and
`refunds.integration.spec.ts` (a total refund of a grid order).

### The editor (WP-G3)

`ProductGridEditor.svelte`, drawn by `FormBuilder.svelte` inside the question card when the type is
`product_grid`; the model and every rule are in `forms/productGridEditor.ts`, so the component only
draws them. Built from the owner-approved mockup of 2026-11-06 with the app's tokens.

- **The table is the editor.** Columns are chips in the header row (renamed in place, removed by
  their x), rows a narrow first column of inline inputs, "+" adds a column and "Ajouter une ligne"
  a row (the new blank label takes the focus); the table itself is `GridAxesTable.svelte`, shared
  with the "Grille de choix" since 2026-11-07. **"Coller une liste"**, under the table, takes one value per line
  (commas, semicolons and tabs also split) and appends them as rows or as columns; a label already
  on the axis (trimmed, case folded - the save's own comparison) is refused and named, and what
  passes the axis maximum (40 rows, 15 columns) is counted, never dropped silently. A new grid's
  one blank row or column gives way to a pasted list. Two labels of one axis that collide are
  marked as they are typed (`collidingLabelKeys`).
- **Reordering**: each row and column has a grip, dragged onto another entry (its drag events stop
  at the grid, so the question card does not move) or moved with the arrow keys (up/down for a
  row, left/right for a column). **No HTML5 drag reaches a touch screen**, so on a coarse pointer
  or below `sm` each row has up/down buttons beside its label and each column left/right buttons
  under its chip (`ui-icon-button`, 44px, labelled with the entry: *"Monter la ligne Vert"*), the
  way the question list moves on a phone (#3083); the grips are hidden on a coarse pointer. Focus
  follows the entry to the same button, or to the other one at the end of the axis.
- **On a phone (below `sm`) the table fits the screen**: measured at 390px, a grid of six sizes
  draws in the 304px the question card leaves, with no sideways scroll. The table takes the full
  width; each size column is 32px (`max-sm:w-8 min-w-8`), its chip stacked (label, x, then the
  left/right arrows under it, as wide as the column with `tap-target` hit boxes); the row label
  column takes the rest (at least 104px), its label a `textarea` that wraps and
  grows (`fitLabel`: on input, and on a WIDTH change only, so the height it sets never feeds the
  observer back; a typed or pasted line break becomes a space), the row's x 32px beside it and its
  up/down arrows under it. A cell shows its state without its price (a closed one an x); the
  header "+" gives way to an "Ajouter une colonne" button beside "Ajouter une ligne", both now
  under the table rather than in its footer so a scrolled table never carries them away. **A grid
  too wide to fit** (more than six sizes, or a per-row / per-column price) scrolls inside its own
  box, never the page, with the row labels and the corner `sticky` on the card's surface. From
  `sm` up nothing changed.
- **Touch targets**: the chip's x keeps the chip's drawing and is widened to 44px by `tap-target`
  (the chip still sizes it, so `iconButtonScale.test.ts` keeps its exemption); the price-mode and
  criterion-kind buttons take `tap-target`; the price inputs, which no `::before` can widen, grow to
  44px (`pointer-coarse:min-h-11`).
- **Ids**: `crypto.randomUUID()`, which the contract's id pattern accepts. Renaming a label never
  changes an id - answers, prices and closed cells are keyed by it.
- **Closing a cell**: a click closes the combination (struck through, "Fermee") and a second
  reopens it. The last open cell cannot be closed (`PRODUCT_GRID_ALL_CELLS_CLOSED`), and neither
  can a row or column be REMOVED when every cell left would be closed (`removalClosesEveryCell`;
  `removeAxisEntry` answers `closes_every_cell` and touches nothing): the gesture is refused under
  the table (*"Impossible de supprimer..."*), before any orders confirm, and nothing reopens the
  manager's closed cells behind their back.
- **Prices**: *Un prix pour tout / Par ligne / Par colonne*; the inputs appear where the mode puts
  them (one field, a price column beside the rows, a price row under the headers). EUROS in the
  editor, typed with a comma or a dot; a blank stays `null` and is LEFT OUT of the payload, so the
  contract names the list incomplete instead of the save charging 0. `parseEuroInput` accepts digits
  and one separator only (`1e3`, `0x10`, a sign are unreadable, hence blank) and rounds to the cent
  ON THE DIGITS (`1,005` is 1,01; a float round would give 1,00), and the field is rewritten with what
  was stored, so the field, the cell and the cents sent never disagree. A price above 10 000 EUR is
  kept and refused by name (`PRODUCT_GRID_PRICE_INVALID`), never clamped. A key the new mode needs
  starts at its category's single price, else the last price of the mode, else any price the list
  holds, so switching modes or adding "XXL" changes nothing until the manager edits it. Keys of
  another mode stay in the editor and never reach the wire.
- **Categories**: a *Prix par categorie* switch. On, it takes the registration price grid's profile
  criterion when the form has one (`profileTierCriterion`: the first cotisation, promo or formation
  dimension holding a category - never an answer, which a grid cannot price on), else a new
  cotisation criterion (promo when the association sells no cotisation); *Selon* switches the kind,
  and the categories are edited with the price grid's own `CriterionEditor`. One TAB per category,
  "Autres" (`_others`) always last; each tab is a complete price list, a new category starting as a
  copy of "Autres". On a public form the hint says a guest pays "Autres", and the save names that
  price first (`PRODUCT_GRID_GUEST_PRICE_MISSING`). **Leaving a criterion asks first** when it
  would lose input (owner, 2026-11-07): another *Selon*, the registration grid's copy, or the switch
  turned off keep only "Autres"'s list, so `tierSwitchLosesInput` asks when a group names anyone or
  a group's prices differ from "Autres"; a criterion still as it started is left at once.
- **Cap per cell**: a stepper, 1..99, default 5; at 1 the hint says the buyer gets a checkbox.
- **Preview**: the fill page's own `ProductGridQuestion.svelte`, inert, toggled *Ordinateur /
  Telephone* through its `layout` prop (`desktop` / `phone` force one drawing at any width; the fill
  pages keep `responsive`, the 640px switch). It is handed what a buyer would be: `editorGridView`
  (the payload less its price lists) and `editorViewerPrices` (the tab on screen's list, in cents,
  a blank price absent) - so the preview cannot draw a grid the fill page would not.
- **The "Obligatoire" switch**, the card's asterisk button like every question's (owner,
  2026-11-13): a new grid (or a question turned into one) starts OFF; the folded row of a required
  grid wears the asterisk. `toFormItemsPayload` sends the flag as the card holds it, and every
  payload carries `gridRequiredSwitch: true` (see "Each grid has its own Obligatoire switch" above).
  `productGridItemProblem` never flags a grid for its flag. Adding a grid also calls the page's `onPricedGridAdded`, which switches
  `allowMultipleSubmissions` on (a second order is a second answer, decision Q3) - the manager may
  turn it off. **It goes back off only if the editor turned it on**: the page keeps
  `multipleTurnedOnByGrid` (`GridMultipleSubmissions`, `multipleSubmissionsAfterGridAdded` /
  `...AfterGridGone` in `productGridEditor.ts`), set only when a grid switched it from off;
  removing a grid or changing its type calls `onPricedGridGone`, which switches it off when that
  flag is set AND no grid remains. Any write through the switch's binding - the manager's toggle,
  or the public switch forcing it on - clears the flag, so the choice is theirs from then on.
- **The wire** (`itemsPayload.ts`): `toFormItemsPayload` sends `productGrid` as
  `productGridPayload` builds it - the contract's exact shape, cents, one price per category x
  axis key, closed cells of live entries only - and drops it from any other type; `fromFormItems`
  reads cents back as euros (`editorProductGrid`; a broken stored grid opens as a new one).
- **Validation**: `firstProductGridProblem` runs the contract's own `productGridItemRefusal` on that
  payload before the save, so the page refuses what the server refuses and in the same words. The
  page shows the question's title and the sentence in its banner, opens the card through `reveal`,
  and the card repeats the sentence under the table (`gridFault`). The server's coded 400 is worded
  by the same `productGridDefinitionMessage`, reached through `formCodeMessage`'s default branch.
  **A refusal only the server can make** (`PRODUCT_GRID_TIER_INVALID` for a cotisation tier the
  association does not sell, or any definition code the local check missed) is drawn the same way:
  its body carries `itemId` (`ProductGridRefusalBody`, `product-grid.ts`), the forms client keeps it
  on `SocialApiError.itemId`, and `refusedProductGridFault` (`questionFault.ts`) turns it into the
  page's `gridFault` and opens the card. A grid code naming no grid of the form is logged at error
  level and leaves the banner alone.
- **Duplicating** (`questionDuplicate.ts`): the copy's rows and columns get FRESH ids
  (`withFreshProductGridIds`), its closed cells and price keys following them; two questions
  sharing a row id would read as one article in the export's totals.
- **Removing an ordered row or column** (edit page): the server does NOT refuse it (an answer keeps
  its `lines`, so its export still names what was charged). The edit page reads the form's answers
  once when a grid has any (`getSubmissions` -> `orderedProductGridCells`), and removing a row or
  column an answer ordered asks first (*"Des reponses contiennent cet article..."*). A failed read
  is logged and leaves removals unwarned; it never blocks editing.

Tests: `productGridEditor.test.ts` (every edit, the payload judged by the contract, modes,
categories, a guest's price, the wire trip, fresh ids, every code worded, ordered cells, colliding
labels, a removal refused for closing every cell, "Plusieurs reponses" switched back),
`ProductGridEditor.svelte.test.ts` (add, rename, remove with and without orders, paste, arrows,
the touch arrow buttons and 44px targets, a removal refused under the table, closing a cell, the
three modes, the cap, category tabs, the preview),
`FormQuestionsSection.svelte.test.ts` (offered on a form and not on a booking space, added required
and opened, a refused save drawn under its grid, the page told when a grid goes), `itemsPayload.test.ts`, `questionDuplicate.test.ts`,
`questionTypes.test.ts`, `questionFault.test.ts` (a server refusal mapped to its grid),
`api.refusal.test.ts` (`itemId` carried), `routes/forms/create/page.pricedGridMultiple.svelte.test.ts`
("Plusieurs reponses" back off with its grid and never against the manager; a server-only refusal
drawn under a folded grid).

### Adding a question, the "Grille de choix" and the editor's menus (owner, 2026-11-07)

The owner's reading: *"A l'ouverture d'un menu, ou l'ajout d'une question, il faut absolument
mettre un wizard et rendre les choses simples et bien ordonnees"*, and the three grids had three
editing looks. Three decisions, layout and grouping only - no feature removed, no server change.

- **Adding a question is two steps** (`AddQuestionWizard.svelte`, a `Modal`: a bottom sheet on a
  phone, a dialog wider up). Step 1, *"Quel type de question ?"*, lists the authorable types by
  family - TEXTE (short, long), CHOIX (single, multiple, dropdown, scale), GRILLES (Grille de
  choix, Grille d'articles), AUTRE (file) - icon left, label left-aligned, one line of
  description each; the layout is `editorQuestionFamilies()` in `forms/questionTypes.ts`, and a
  family with no offered type is dropped (a booking space offers no priced grid). Step 2 asks only
  the type's essentials, through the SAME editors the card uses: the title, then the options
  (`ChoiceOptionsEditor`), the scale (`ScaleEditor`), the rows and columns with the switch
  (`MatrixGridEditor`), or the rows, columns and prices (`ProductGridEditor` with `essentials`,
  which hides the cap per cell and the preview); a text or file question gets "Obligatoire". The
  back arrow returns to step 1 with the chosen type focused; "Annuler" and Escape insert nothing
  and give the focus back to the opener; "Ajouter" inserts the filled card (`insertQuestion` in
  `forms/questionDraft.ts`) at the end, or right after the card whose "..." menu asked for it, and
  opens it. Image, description and display conditions stay in the card.
- **One "Grille de choix"** replaces "Grille unique" and "Grille multiple" in every list (the
  wizard, the card's type menu). The stored types do not change: the switch *"Plusieurs reponses
  par ligne"* writes `matrix_multiple` when on and `matrix_single` when off
  (`setMatrixMultiple` in `forms/matrixEditor.ts`), and an existing `matrix_multiple` opens with it
  on. Its rows and columns are edited in the priced grid's own table, `GridAxesTable.svelte`
  (extracted from `ProductGridEditor`, which now draws its prices through that table's snippets):
  chips, inline rows, drag and arrows, touch buttons, "Coller une liste" under the table. A cell
  shows what the respondent ticks there, a radio or a checkbox. On a phone a column is the priced
  grid's narrow 32px column, so a long column label truncates there exactly as it does on the
  priced grid - the two grids behave alike, which is what was asked.
- **The menus are sectioned** (`MenuList.svelte`: titled sections, icon first, text left-aligned,
  44px rows, arrow/Home/End keys). The card's type menu uses the families above; the card's "..."
  menu holds "Ajouter" (insert a question after this one, duplicate) and "Retirer" (delete). The
  rare settings of a card - "depends on" and the audience condition - fold under **"Plus
  d'options"**, opened by itself when the card already uses one. `FormAdvancedSettings` was left
  as it is: it already groups its settings under titles folded behind "Parametres avances".
- **"Selon" carries an "i"** (`InfoTip.svelte`, a 44px icon button opening a `FloatingSurface`,
  keyboard and touch): a grid varies by ONE criterion; to combine two, make two questions and show
  each according to the other criterion. It appears wherever the priced grid's price section is
  drawn, the wizard's step 2 included.

Tests: `AddQuestionWizard.svelte.test.ts` (step 1 order and alignment, step 2 per type, Ajouter at
the end and after a card, Annuler, Escape, back, the switch both ways), `questionMenus.test.ts`,
`matrixEditor.test.ts`, the "i" in `ProductGridEditor.svelte.test.ts`.

### The responses screen (client half of WP-G4, 2026-11-06)

The `/forms` accordion is now `FormResponsesPanel.svelte`, the owner-approved mockup reproduced with
the app's tokens. Everything is derived from `getSubmissions` (no new read); the rules are pure
functions in `lib/forms/responsesView.ts`.

- **Summary cards**: answers (and how many are a guest's), and on a paid form paid, unpaid cash
  (with the amount still to collect), amount collected (`paid` + `paid_over_capacity`, the money
  that landed) and refunded. **A partial refund leaves its answer `paid` with `totalPaid` whole**
  (only a refund of the whole payment writes `refunded`), so the amount it gave back is read from
  the payment's refund standing (`RefundStanding.refundedCents`) and moved from collected to
  refunded; a manager the refunds list refuses (403) cannot read it, and the card says the amount
  is gross of partial refunds rather than show a net it does not know.
- **"Réponses"**: a search over the name, a guest's reference and every answer's text (case and
  accents folded), and five filter chips - *Toutes*, *Payées* (`paid`, `paid_over_capacity`), *Non
  payées* (`pending_cash`: the unpaid state a manager acts on; an online `pending` within its hold
  is the payer's to finish and reads under *Toutes* only), *Abandonnées* (see below), *Remboursées*
  (`refunded`). The table is
  `FormSubmissionsTable`, which now marks a guest's answer **Invité** (no account on a non-anonymous
  form; its name is the reference it was given), says how a paid answer paid (*Payé · Lydia* /
  *Payé · espèces*), strikes a refunded amount, and draws two row actions: **Marquer payé** on a
  `pending_cash` answer (the existing `validate-cash`) and **Rembourser** on a paid answer of an
  association form, which opens the association's own `RefundDialog` on the payment that paid that
  answer. The purchases list now carries `submissionId` for that; a manager without
  `MANAGE_PRODUCTS` + `MANAGE_PAYOUT_ACCOUNT` gets a 403 there and simply sees no refund control.
- **"Toutes" counts the answers that count, and a capped form shows its seats (owner,
  2026-11-23).** A paid form capped at 50 held 50 rows - 47 `paid`, 2 `cancelled`, 1 `expired` -
  and the chip read "Toutes · 50" while the server counted 47 seats (3 free, form still open): the
  organiser read "full" and turned people away. Now *Toutes* (chip, list and the "Réponses" card)
  holds only answers that hold a seat; an online payment that was `cancelled`, `expired` or is
  `pending` past its 30-minute hold sits under *Abandonnées*, so nothing disappears. **One
  definition of "holds a seat":** `getSubmissions` serves a per-row `holdsSeat`, read with the very
  `seatHoldingWhere` the capacity checks use (the hold's clock included), and the client never
  re-implements the 30-minute rule (`isAbandoned`, `isCounted` in `responsesView.ts`). The field is
  additive: an older server sends none and a `pending` row then stays under *Toutes*. *Remboursées*
  keeps its own chip and is NOT under *Toutes*: a total refund gave the seat back (`seatHoldingWhere`
  excludes `refunded`), so counting it would again exceed the seats taken. `paid_over_capacity`
  STAYS under *Toutes*: it holds no seat, but the money landed and the organiser owes a refund, and
  it is listed first for that reason. On a form with `maxSubmissions` a card reads "47 / 50 places"
  (`seatsTaken`: the rows flagged `holdsSeat` plus the anonymous answers still held, which the list
  does not carry yet) - the same number as `submissionCount`, from the same predicate.
- **"Totaux"** (a form with a priced grid): one row x column table per grid with row, column and
  grid totals, a grand total in pieces, and the switch **Compter les réponses non payées** (on by
  default). **The counting rule is ONE implementation**: `PRODUCT_GRID_RECEIVED_STATUSES` (`paid`,
  `free`), `PRODUCT_GRID_AWAITING_CASH_STATUSES` (`pending_cash`), `productGridLinesOf` and
  `productGridTotals` moved into `product-grid-contract.ts` (copied byte for byte), and the export's
  "Totaux" sheet calls the same functions. A refunded, cancelled, expired or still-pending answer is
  in neither list, so it never counts (owner).
- **"Résumé"**: since 2026-11-21 the SERVER's per-question results, not a count in the browser -
  see [the per-question results summary](#the-per-question-results-summary-g-results-owner-2026-11-21).
  **Managers only** (owner): the whole screen is - `getSubmissions` answers a form manager and
  nobody else - and the tab says so.
- **Exporter**: the row's export control is now a menu (`FormExportMenu.svelte`): *Excel* (the
  workbook), and on a grid form *CSV · Articles* and *CSV · Totaux*. A CSV is written by the server
  from the SAME sheet the workbook carries (`GET /forms/:id/export?format=articles-csv|totals-csv`,
  `sheetAsCsv`: `;`-separated with a byte-order mark, which a French spreadsheet opens as columns,
  and every text cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return prefixed with
  `'` - a buyer's name or a row label is typed by someone else, and a CSV cell has no type to stop
  a spreadsheet running it as a formula);
  a CSV of a form without a grid is refused `EXPORT_FORMAT_NEEDS_PRODUCT_GRID`, an unknown format
  `EXPORT_FORMAT_UNKNOWN`. `exportLabels()` now sends `productGrid` (16 Paraglide strings) on every
  export, and `refunded` joined `PAYMENT_STATUSES`, so the file names that status in words too.

Tests: `FormResponsesPanel.svelte.test.ts` (filters, search, the guest badge, the cards, the totals
with and without unpaid cash, a closed cell, the Résumé tab fed by the server, the refund control),
`FormExportMenu.svelte.test.ts`, `product-grid-contract.spec.ts` (the counting rule) and
`product-grid-export.spec.ts` (both CSVs read back, both refusals).

## The per-question results summary (G-RESULTS, owner, 2026-11-21)

**Decision.** Owner, 2026-11-21, on a read-only production survey of 21 forms and 668 answers (four
forms with 101-126 answers, 2091 single-choice answers in all, every count rebuilt by hand in a
spreadsheet): *"Oui, en 1.8.0"* for the per-question results summary, moved up from 1.10.0. The
same answers refused an opens counter (*"Non, pas maintenant"*): **nothing here counts views**.
The charter principle it touches is the FIRST, *your messages are yours* ([principes](../../../principes.md)):
see the floor below.

**What it is.** `GET /api/forms/:id/results`, answered by `FormsController.getResults` after
`assertFormManager` - **the same rule as the responses list** (`getSubmissions`): a global admin, the
holder of `MANAGE_FORMS` on the association, the owner of a personal form, and nobody else; a
member who answered reads nothing. The "Résumé" tab (`FormResultsSummary.svelte`) draws it. The tab
used to count choice questions in the browser from every answer the list had shipped; that function
(`choiceResults`) is deleted.

**Computed by SQL, never shipped.** `forms/form-results.ts` runs at most eight statements, each
over the ids of ONE family of question, each one `jsonb_each(s.answers)` pass with a `GROUP BY`:
the payload is a number per option, cell or scale step whatever the number of answers.

| Question | What comes back |
| --- | --- |
| single choice, dropdown | a count per option, and `unlisted` (picks naming no declared option: an old label that matches nothing, or the "Autre" write-in another change adds - it needs no change here) |
| multiple choice | a count per tick; `answered` is the people, so the percentages may pass 100 % |
| linear scale | the count per step of `scale.min..max` (empty steps at 0), and the mean over the answers inside the scale |
| matrix (single / multiple) | a rows x columns table of counts |
| product grid | pieces per cell, the grid's total, and how many answers ordered anything; a closed cell nobody ordered stays struck through |
| short / long text | the number of answers, and a link to the responses table. No word cloud |
| file | nothing (it has no results) |

**What counts** (`COUNTED_ANSWER_SQL`): paid, free, waiting for cash, paid over capacity, and an
online payment still inside its 30-minute hold - the seat-hold rule. A refunded, cancelled or
expired answer is not a person's answer now, so it never counts (what the browser tab already did).

**The denominator is always said.** Every question carries `answered`, the counted answers that
gave THAT question an answer, and a percentage is over it - never over the form's total, since a
question behind a condition is answered by few. A single choice's `answered` is the sum of its own
picks and a scale's the sum of its own in-range steps, so a stray stored shape (a number where a list
belongs) can never make the bars disagree with the denominator they are divided by. The card says it
in words; a multiple choice adds that the total may pass 100 %.

**The anonymity floor** (`ANONYMOUS_MIN_ANSWERS = 5`, charter principle 1). On an ANONYMOUS form a
question is detailed only once at least five answers gave it an answer; below that it arrives
`suppressed: true` with no figure at all - not its count either, because a count of one says
"somebody skipped it" about the only person who answered. The floor is per QUESTION, because that is
the unit a stranger would read: a form of 40 answers where 2 people filled the optional comment has a
thin comment question, and only that one is hidden.

**There are NO cross-tabs.** No question split by another, none by promo, formation or status. A
cross-tab is the way a floor of five over the whole becomes a cell of one, so the rule is not
"apply the floor to each cell" (a suppressed cell reads as a missing number a subtraction recovers)
but that the summary offers no cut that could reach one. If one is ever built it must name its own
floor and the test that pins it.

**The table keeps listing every answer (owner, 2026-11-22).** On an anonymous form the responses
TABLE lists each answer to a manager, without a name or a time (`getSubmissions`), and it stays so:
organisers need the table for orders and sign-ups, and the form is anonymous by account, not by
content. The floor of five therefore applies to the SUMMARY only - the view that is quoted,
screenshotted and shared - under principle 1 ([principes](../../../principes.md)); it does not
restrict the table and must not be read as doing so.

**Performance.** Measured on production, read-only, 2026-11-21: each statement over ALL 690 counted
answers of every form (a form of 1000 answers is the same order) runs in 7-17 ms. The first draft
looked answers up per question (`answers -> id`) and paid a function scan per row per question; the
single `jsonb_each` pass removed it. **The survey-grid statement was compiled by the JIT** - the
planner prices a nested `jsonb_each` at 1000 rows per level - taking 430-500 ms to run a 7 ms query,
so `FormsService.getResults` runs in a read-only transaction with `SET LOCAL jit = off` (it ends with
the transaction, the pooled connection is left as found). Production holds no linear-scale or
survey-grid question yet, so those two statements are proven by `form-results.integration.spec.ts`
(real Postgres, in CI) and by the same statements run over literal rows in a read-only session; the
priced grid's totals were checked equal to the sum of the stored `lines` quantities (35 and 124).

**Old clients.** The route is new and read by the tab only; an app older than this release does not
call it and keeps its own client-side tab, which cannot disagree with the server since both exclude
the same statuses. Nothing stored changes - **no migration**.

Tests: `form-results.spec.ts` (every family's shape, the floor's boundary at 4 and 5, what counts),
`form-results.integration.spec.ts` (the SQL on a real database), `forms.controller.results.spec.ts`
(managers only), `resultsView.test.ts`, `FormResponsesPanel.svelte.test.ts`.

## The order bar rests on the bottom of the screen (2026-11-07)

Measured on dev 1.6.6-alpha.4: the grid's order bar (`ProductGridOrderBar`) floated at 65-80 % of the height with the next card visible under it. Cause: `position: sticky; bottom: 0` stops at the scroll container's PADDING edge, and `.page-scroll-wrap` reserved `--bottom-nav-reserve` (4rem + safe area) on every page, including `/f/:id` which renders no bottom navigation. `pageScrollPaddingClass` (`$lib/components/layout/pageScrollPadding.ts`) now applies the reserve only where `routes/+layout.svelte` mounts the app chrome (`!isLoginPage`). The guest wrapper clears the home indicator with `max(0.75rem, var(--safe-area-inset-bottom))`. **A bar that must stay on the tab bar while the page scrolls is `sticky bottom-0`, NOT `bottom-(--bottom-nav-reserve)`** (measured in the shell at 390 x 844, 2026-11-28: the wrapper's padding edge is already the tab bar's top, so a reserve offset counts the bar twice; `fixed` is not an option, the wrapper's `will-change: transform` is its containing block). Add `-mb-(--page-column-top)` to rest on the bar at the END of the page too. Inside the app the member page's bar rests on the reserve's edge, and since 2026-11-07 that edge IS the navigation's top (owner: "la coller a la navigation"): the reserve had stayed 4rem after #648 cut the bar to 3rem, so it was 1rem of nothing; both now read `--bottom-nav-height` (`app.css`), the reserve adding the bar's 1px border and the safe area. Pinned by `pageScrollPadding.test.ts` and the wrapper test in `f/[id]/page.productGrid.svelte.test.ts`.

## The question put to a form left open (owner, 2026-11-21, migration 180)

**Why.** A read-only survey of production on 2026-11-21 (21 forms, 721 answers): 17 forms (81%) had no
closing date, 9 of them had had no answer for 14 days or more and 3 never got one; only 4 forms had a
closing date. Nothing ever told their managers. **The owner's answer** (2026-11-21, to the lead's
questions): launch a stale-open-form nudge now, with the other launch-now forms; no opens counter.
**Charter, principle 3 (your attention is not for sale)**, which is why this is ONE notice: a single
bell row per manager per question, **no push**, no counter, never re-sent on a timer, told to the
`MANAGE_FORMS` holders of an association's form (the owner of a personal one) only - an association's
creator who does not hold the flag is not a manager (`managesForm`) - and it clears for all of them the moment one of them answers.

### Two things

1. **At publication** the editor OFFERS a closing date when the form has none (`FormSaveBar`,
   `forms/closingSuggestion.ts`): "Sans date de clôture, ce formulaire restera ouvert jusqu'à ce que vous
   le fermiez." with "Fermer le <date>" and "Laisser ouvert". Either button publishes, so keeping the
   form open is one tap and nothing is forced; the offer is made once per page (a publication refused
   afterwards is pressed again without asking twice), only at the FIRST publication of a draft (a
   published form's edits are not asked), and never when a date is already there. The default comes from
   the form's nature, read off the same survey: **quick** (capped or anonymous: every answer within 3
   days) **7 days**; **charges money** (payments settle after the answer; two paid forms lived 8 and 56
   days) **21 days**; **anything else** (answered over 1 to 16 days, median 5; the managers who set an end
   chose 7 to 11) **14 days**. Counted from the opening when it is still to come, else from now, ending
   at 23:59.
2. **Afterwards** a daily sweep asks the managers of a published form with no closing date and no
   answer for **21 days** "Ce formulaire est toujours ouvert. Le fermer ?" - **why 21**: the longest gap
   between two answers of a form that went on living was 17 days (p99 13.8, every other form under 13), so
   14 would have asked a living form in the middle of its own rhythm. The card on the managers' list
   (`FormStaleOpenCard`, the landing of the bell row `/forms?responses=<id>`) offers **Fermer** (the list's
   own close, confirmation included), **Garder ouvert** and **Fixer une date** (`POST /forms/:id/closing-date`,
   future instants only, `FORM_CLOSING_DATE_PAST` otherwise).

### The memory is two columns, and the sweep's claim is its only write

`forms."staleAskedAt"` (when the question was last asked) and `forms."staleKeptAt"` ("Garder ouvert"),
both `select: false`, NULL on every form. `stale-open-forms.ts` holds the predicate (`STALE_OPEN_WHERE`),
the claim (`STALE_OPEN_CLAIM_SQL`: ONE due form `FOR UPDATE SKIP LOCKED`, stamped in the SAME transaction
that writes its bell rows, so two replicas or a re-run cannot ask a form twice and a process dying mid-way
loses no question) and the read both the card and the bell row's gate
use (`staleOpenAskedSql`, so they clear together).

**Neither stamp is part of a draft's fingerprint** (migration 185, 2026-11-25). `FORM_FINGERPRINT_SQL`
excludes both: the job and "Garder ouvert" write them, never an edit, and while they were hashed a stamp
landing under an open edit draft made it read "the form changed since" (409 `FORM_CHANGED_SINCE_REVISION`)
with no content changed. The migration is data only: a draft whose base is the OLD-rule fingerprint, with
each stamp either as it is or as NULL (the four combinations), takes the new one; a draft whose content
really moved stays reported. `form-draft-revision.integration.spec.ts` proves both.

- **Asked once.** A form with `staleAskedAt` set is never asked again by the passing of time.
- **"Keep open" silences it until a new answer arrives** (decided: "for good" would silence a form that
  later dies, a timer would re-ask what was just answered). It is re-armed ONLY by an answer on or after
  the day of the last question (UTC day granularity: an anonymous form stores the UTC day of its answers)
  AND the whole window of silence again. "Keep open" therefore needs no state for the sweep - the question
  is already spent; `staleKeptAt` only hides the card and the bell row. Closing or dating the form sets
  `closedAt`, which is not the predicate.
- **"Silent"** is the newest of the form's creation, its last edit and its last answer: a manager editing
  is a sign of life, and a draft published today is not asked about on its first day.
- **Claim and rows are one transaction** (as `BirthdayNotifier`): a notice that cannot be written, or a
  process dying between the two, rolls the claim back and the form is asked at the next sweep. There is no
  release path to forget.
- **Closing, reopening or dating a form clears the memory** (`staleAskedAt`, `staleKeptAt`, on `setClosed`,
  `setClosingDate` and an edit that moves the end). Each bell row names the `staleAskedAt` it was written for
  (`meta.askedAt`) and the gate shows it only while that is the form's current one, so a re-asked form never
  brings back the rows of its first question.
- **"Fixer une date" is a conditional write** (`closedAt IS NULL`, published, not deleted): a close landing
  since the read is refused 409 `FORM_CLOSING_DATE_NOT_OPEN`, and a missing or malformed date is a 400
  validation, never read as a past one.
- **The trigger is the app's own scheduled-job mechanism**: `StaleOpenFormScheduler`, a `@Cron('30 9 * * *')`
  (Europe/Paris) of social-service, like the other sweeps of `forms/` (not a workflow: `scheduled.yml` holds repository
  jobs, not service jobs; no fifth workflow).

### The notice, and how an old app renders it

A NEW bell type, `form_stale_open` (`postId` is the FORM, `text` its title), a bell row only: no push key,
so none of the native tables. Its floor is **`1.8.0`** (`FORM_STALE_OPEN_MIN_CLIENT_VERSION`): the bell
read serves it only to a build that draws it, so **an older app is never sent it and renders nothing
unknown** ([legacy-compatibility](../../legacy-compatibility.md)). The bell row's gate (`BELL_ROW_GATE`)
shows it while the reader is one of the recipients (`staleOpenRecipients`) AND the question is still put AND
the row names the current question. **The card and the bell row need a client >= 1.8.0**: a 1.7.3 alpha
draws neither (the card is the new `staleOpenAsk` field), so the sweep's first reading is on a 1.8.0 build. An older app
still gets the new `staleOpenAsk` field on the list and ignores it; an old server sends none and the card
never draws; the publish offer needs no server support (it writes the ordinary `closedAt`).

### Measured on production, read-only, 2026-11-21 (what the first sweep will do)

The same predicate (with the day-one stamps all NULL) selects **7 forms** (4 personal, 3 of 2
associations; 3 never answered, 4 silent 30 to 62 days), i.e. **20 bell rows for 12 people** (the owners
plus the `MANAGE_FORMS` holders), and none of them before they run a `1.8.0` build. **Why "9 forms silent
14+ days" became 7:** the window is 21 days, not 14. The existing `form_reminders` table has 0 rows
because migration 152 moved it into `opening_reminders` (72 rows for forms): the feature is used - it
is the "Me prévenir" bell on a form's OPENING - and **no reminder about a form's CLOSING ever existed**,
which is the gap this fills.

### Proven by

`stale-open-forms.integration.spec.ts` (the predicate over every exclusion, the window to the instant,
the claim, idempotence across clocks, two concurrent sweeps, the re-arming by an answer incl. the UTC-day
case, the release on a failed notice, "keep open" and the card's read; runs in CI only, like every
integration file), the bell gate in `bell-target-rows.integration.spec.ts`, `forms.service.close.spec.ts`
(the two routes), `closingSuggestion.test.ts`, `FormSaveBar.svelte.test.ts` and `page.draft.svelte.test.ts`
(the offer, once, either answer), `FormStaleOpenCard.svelte.test.ts`, `FormsManagerList.svelte.test.ts`.

## A capped form may hold a seat for 10 minutes behind "Reserver ma place" (owner, 2026-11-17, migration 186)

A seat of a capped form is counted at submit, under the form's lock, so a person filling a long form could
lose the last seat to a faster submitter. A signed-in person may now ASK for the seat first.

**The mechanism.** `form_seat_holds` (migration 186): one row per account and form (`formId`, `userId`,
`heldAt`), schema only. Charter principle 1 (your messages are yours) and the anonymity promise decide its
shape: a hold is an INTENTION of one signed-in person, so it exists on a named form only (an anonymous form
refuses it `SEAT_HOLD_NOT_AVAILABLE`, as does an uncapped one), and a guest of a public form submits as before.

- **Counted, not swept.** `countSeatsTaken` (`seat-hold.ts`) = the rows `seatHoldingWhere` names + the live holds
  (`heldAt` younger than `SEAT_HOLD_SECONDS`, 10 minutes) of everybody but the caller. It is the ONE count the
  capacity checks of a submit, a resume, a switch to cash, a hold and a promotion read, so a hold that expires
  frees its seat with no sweep. A person's hold never counts against themselves; the page's `formFull` and the
  public count read it the same way (`countActiveSubmissions`), and a waiting list never makes the form full to
  a person holding a live hold (`isFormFull`): the seat they see free IS their hold, which every promotion
  counts as taken, so the answers behind them wait for another one. A late payment (`markPaid`) does NOT count holds:
  a hold is an intention, the money is already received.
- **One per person and form, a second press is the same hold.** `POST forms/:id/seat-hold` answers
  `{ secondsLeft }` from the database clock and keeps the clock of a live hold (an upsert whose conflict
  branch restarts only a lapsed one). `DELETE forms/:id/seat-hold` gives it back (idempotent).
- **Under the form lock, after the waiting list.** The hold takes the seat lock, lets the first in line take every
  free place (`promoteFromWaitlist`, as a submit does), refuses `FORM_FULL` when none is left, and refuses a
  person who already answers a one-answer form (`ALREADY_ANSWERED`).
- **The submit spends it**: in the transaction that stores the answer, after the capacity check, the caller's
  hold row is deleted (a refusal rolls the delete back). A lapsed hold whose seat was taken meanwhile finds the
  form full, like anyone.
- **The sweep only tidies and promotes.** `expireLapsedSeatHolds` (5-minute tick of `forms-reminder.scheduler.ts`,
  its own `try`) deletes the dead rows one form at a time under the seat lock and promotes the waiting list into
  the places they freed in the same transaction (`hold-expiry`; a release by the person is `hold-release`).
  It is not load-bearing for capacity.
- **The page** (`seatHold.ts`, `routes/forms/[id]/+page.svelte`): the hold is taken AUTOMATICALLY at the person's
  first answer input (amendment of 2026-12-07 below), then a countdown card with "Libérer ma place", then the
  expired state. The countdown runs on `performance.now()` from the seconds the server answered, never from a wall
  clock. `check` carries `seatHold: { secondsLeft } | null`.
- **Erasure**: `form_seat_holds.userId` is deleted with the account (`account-erasure.ts`).

**Tests.** `seat-hold.integration.spec.ts` (PostgreSQL; CI's `test-social-integration`): migration 186 twice and
the cascade, a second press, the holder against everybody else, the submit spending it, expiry with no sweep and
the sweep, a lapsed hold restarting, the release, two presses for the last seat, the sweep promoting the first in
line, the refusals, the erasure statement; the mocked service specs answer the hold count 0; `seatHold.test.ts`
for the offer rule, the due rule and the countdown; `page.seatHold.svelte.test.ts` for the page wiring. The
reading on a phone is a backlog entry.

**Amendment, 2026-12-07 (owner): the "Réserver ma place" button is removed.** Where a hold is available
(`seatHoldOffered`: capped, named, signed in, not answered, not full), the page takes it at the person's FIRST
answer input, through the same `POST forms/:id/seat-hold` (idempotent, a live hold keeps its clock); sending
stays the only gesture. Decisions, all in `seatHoldDue` and the page:

- **The trigger is the input event, never a clock and never page open.** `input`, `change` and a click on a
  button of a question (a product grid's +/-) bubble to the questions container. A restored local draft and a
  prefill write the state directly and fire no DOM event, so only the person's own edit holds a seat.
- **Once per hold.** `holdTaken` is set when a hold is adopted; no second request while it lives. A lapse clears
  it, so the next input takes the seat again; the server refuses `FORM_FULL` when it went, the page re-reads
  `check`, shows the form full (or the waiting list) and offers nothing more: no retry loop, one request per
  input at most (`holdBusy` guards the flight).
- **A refusal other than FORM_FULL asks once.** `holdRefused` is set after the toast and the re-read, so typing against
  a failing server makes one request and one toast. It is re-armed only by `connectivity.onReconnect` (a proven
  reconnect, never `navigator.onLine`) or a lapse. A re-read naming no hold (`adoptSeatHold(null)`) clears `holdTaken` and
  shows the expired line if one was drawn; only the page load reaches it today (the submit-refusal reread reads the form, not the hold).
- **A release is respected.** "Libérer ma place" leaves `holdTaken` set: the next keystroke does not undo it.
- **Texts.** Kept: the countdown line and its note, "Libérer ma place". The expired line now says it is taken
  again at the next input. Deleted: `form_seat_hold_title`, `_note`, `_button`, `_again_button`.

## "Tester l'envoi" in the preview (owner, 2026-11-17; built 2026-11-26)

**Why.** An organiser who wanted to try a form moved its opening to "now", and everyone who had pressed
the bell was told it was open ([engagement](../../engagement.md), L30). The preview shut the send button, so
the only way to try the send was to open the form. Charter: principle 1 (the bell is the reader's, a
test must never ring it) and principle 3 (no notification for the organiser's convenience).

**What it is.** In a PREVIEW (`isPreview`: a draft, or the unpublished revision of a published form) a
secondary "Tester l'envoi" button sits beside the shut send button. It runs the send's own client-side refusals, each ONE
implementation in `routes/forms/[id]/+page.svelte`: `refusedWhileUploading` (a file still travelling) and
`answerHoldsNothingBack` (required questions, the order across the grids, an anonymous form's declared fields).
It does NOT judge what the preview cannot mean (the opening window, the sign-in) nor what only the server knows.
It then says, in the sticky bar,
"Test reussi ... Rien n'a ete enregistre ... personne n'a ete prevenu", with the total the answer would be
charged. The report disappears the moment the answer changes (it is keyed on the answer as the send
would carry it). The form is NOT opened and nothing is sent: `submitForm` is never called.

**Decision (reversible, lead): no marker row, no migration.** The entry proposed a `submissions` column
marking a TEST row, which every reader of the table (seats, exports, the list, the organiser alerts, the
payment callbacks, the refund sweep, the reconciliation) would have to skip: one missed reader counts a
test as a real answer. And the preview of a DRAFT or of unpublished edits would need the server to judge
the REVISION, which the submit path reads from the published row only. The same observable promise - no
seat, no export, no alert, no notification, nobody told - is kept by sending nothing at all, so no
reader can miss it. What it does not test: the rules only the server knows (capacity, audience, a closed
combination) and a sandbox payment. If the owner later wants a sandbox payment tried from the preview, the
marker design above is still the way, and its audit must enumerate every reader of `submissions` first.

**Tests.** `routes/forms/[id]/page.preview.svelte.test.ts` (offered in a preview only; a complete answer
passes and sends nothing; a required question left empty is refused as the send refuses it).
The reading on a phone is a backlog entry.

## Duplicating a form (G-DUP, owner, 2026-11-30)

**Why.** Every yearly event rebuilt last year's form by hand, prices and grid included
([audit](../../forms-capability-audit-2026-11-06.md), G-DUP). Charter: principle 7 (simplicity: one
action, no rebuilding) and principle 2 (nothing of the original is touched).

**What it is.** "Dupliquer" in the "..." menu of a row of the management list (`FormRowMenu`, so `/forms` and an
association's "Formulaires" tab alike) calls `POST /api/forms/:id/duplicate` and opens the copy's editor. The
copy is a DRAFT: nobody can answer it before its manager publishes it. The editor itself has no duplicate
action (a decision of the lead, reversible: the list is where a manager looks for what to do with a form).

**Who.** Exactly whoever may edit the original: `assertFormManager` (a global admin; MANAGE_FORMS on the
association; the owner of a personal form), else 403. The copy belongs to the CALLER, in the original's
association (`createNew` then asks MANAGE_FORMS on it as for any create). An archived original is 404.

**What is copied (decision of the lead, reversible).** Every question and block with NEW ids (questions and
options; a matrix's rows are labels), and the references that point at them follow: `dependsOn` / `dependsValue`, `showIf`,
`submitCondition` and a pricing dimension naming a question or its options. The prices (`basePrice`, the
price matrix), the priced grids (a grid's own row and column ids are scoped to it and kept, a price key is
built from them), the audience, anonymity, the open-by-URL switch (`isPublic`), payment configuration and methods, cotisation grant,
quota and waiting-list switch, "answer several times", "edit an answer", the guest and respondent fields,
the cash expiry and the file retention.

**What is never copied.** Answers, payments, seat holds, waiting-list rows, results, bell subscribers and every
per-answer state: the copy reads no `submissions` row at all (`forms.service.duplicate.spec.ts` asserts it).
The dates (`opensAt`, `closedAt`) are cleared, last year's dates being the wrong ones by construction. The
banner (its own route, its own media id, cleared on its own) is not copied; the manager sets one on the copy.

**The source is what the manager sees.** When the editor holds an unpublished revision (a draft's work
lives there), that revision is copied, validated as its publication would; otherwise the form as stored.

**The title** is written by the CLIENT (`duplicateTitle`: "{title} (copie)" / "{title} (copy)"), because
only it knows the reader's language; the original is shortened, never the mark, past 255 characters. The body
also carries a `clientCreateId` minted per click, so a duplicate whose answer was lost, sent again, answers the
copy it made (the create's own idempotence, `formCreatedWith`); a duplicate of an unchanged source is otherwise a new copy.

**Validation.** The copy is built as the CREATE a manager would have sent and goes through `create`, hence
the same rules as any save (shape, options, public and cotisation configuration, grids): a form that is no
longer valid is refused with the save's own coded error, never cloned silently. The payment readiness
(Lydia) is judged at publication, as for any draft.

**Images: each question image is COPIED, not shared (decision of the lead, reversible).** An image is a public
media asset cited from `items[].imageUrl`, and `form_item_images` is the allowlist of what a form may cite:
a save may cite only an image bound to ITS form. Its release is counted by citations, so sharing the blob
would not have tied the two lifetimes together (it is deleted only once no form cites it) - but the copy's
FIRST later edit would be refused (`QUESTION_IMAGE_NOT_YOURS`: the row is bound to the original), which is
a defect, and loosening the allowlist is a worse trade than a copy. So `duplicate` reads each distinct image
from the media service (`FormItemImagesService.fetchPublic`), uploads it again as an asset of its own, records
it unbound for the caller (the create binds it), and cites the copy. A failure on any image deletes the copies
already made and refuses the whole duplicate with 503 `FORM_DUPLICATE_IMAGE_COPY_FAILED` (the page says
nothing was created): a copy that silently lost a picture is found a day late. A refused create releases the
copies the same way, and so does a create that answered ANOTHER form (two requests sharing a
`clientCreateId`: the loser's create returns the winner's form, whose copies are the winner's, so the loser's are
released - `releaseUncited` re-reads the citations under the lock and never takes one a form cites).

**An image that cannot be copied is a REFUSAL naming its question, not a skipped image (decision of the lead,
reversible).** An image the media service no longer holds (404, 410), that is not an image, or is above
`QUESTION_IMAGE_COPY_MAX_BYTES` (the re-upload's own cap: 2 MiB plus the envelope; `fetchPublic` reads under
that `maxContentLength`) is a fact about THAT image, so retrying never helps: the duplicate answers 422
`FORM_DUPLICATE_IMAGE_UNAVAILABLE` with the question's id in the ORIGINAL (`itemId`), the page names the
question and says to remove the image from the original and duplicate again. Skipping it would hand the manager a
copy that silently lost a picture; the 503 `FORM_DUPLICATE_IMAGE_COPY_FAILED` ("try again") is kept for the
failures that are worth a retry (the media service down, the upload refused).

**Ids are rewritten by field, not by value.** `remapIds` rewrites a string only in a field that carries an id of
a question or option (`id`, `dependsOn`, `dependsValue`, `questionId`, `optionIds`, a bucket's `values`), and
only when it is in the map; ids are whatever the client minted (a UUID today, a short token in an older
form), so a label or a description that happens to equal one is never touched. The title sent is trimmed, and
cut by whole characters.

**Tests.** `forms.service.duplicate.spec.ts` (new ids and same questions and prices; a draft with no date; a
non-editor and a global admin; the unpublished revision as source; no submission touched; image copied and cited; an image failure
creates nothing, a gone image names its question; the copies released when the create is refused or lost a race to its key; a repeated key answers the copy), `form-duplicate.spec.ts` (id remapping at depth, a grid
left alone, a label never rewritten, no old id left in a rich fixture, the exact columns read, the create's input), `form-item-images.fetch.spec.ts` (the bound, the typed unavailable image), `forms/duplicate.test.ts` and the "duplicate" block of
`FormsManagerList.svelte.test.ts` (the action, one copy for two taps, the refusal branch). The reading on dev PASSED on `1.8.5-alpha.3` (2026-12-02, [sitting](../../device-verification.md)).

**The fill page's Back arrow returns to where it was opened (2026-12-13).** In the native shell `openFormView(href, from)` and the editor's "Voir le formulaire" navigate in place with the opening page as `?redirect=` (`formViewHrefFrom`), which `leaveForm` in `routes/forms/[id]/+page.svelte` already honoured; without it Back landed on the feed. Test: `openFormView.test.ts`.

## A quota per option (G-QUOTA, 2026-12-17)

"Navette : 50 places", "menu vegetarien : 30". A CHOICE question's option may carry `quota`, a whole number from 1
to 100000 (absent: no limit). It is a second ceiling beside `maxSubmissions`, counted by the SAME writers under the
SAME lock (`lockFormSeats`), so two people cannot take the last place of an option any more than the last seat of
the form. The rule is `apps/social-service/src/forms/option-quota.ts`; the client reads it through
`frontend/src/lib/forms/optionQuota.ts` and never counts.

- **Stored in `forms.items` (jsonb): no migration.** `FormOptionDto.quota` (`@IsInt @Min(1) @Max`); the save
  (`normaliseOptionQuotas`, beside `normaliseChoiceNotes`) drops it, with a warn line, from a non-choice question,
  an "Autre" option, an option with no id or a value out of range: the editor cannot draw those, so it is a
  correction and not a refusal.
- **Which answers hold a place of an option** (`QUOTA_COUNTED_SQL`): the rows that hold a seat (`seatHoldingWhere`:
  paid, free, cash waiting, an online payment within its hold, a promoted one within its hold) AND the rows on the
  waiting list (they are promised a seat, so a pick of a limited option is theirs) - EXCEPT a waiting answer whose
  person also has a `paid_over_capacity` answer on the form (below), which holds no phantom place. A `paid_over_capacity`,
  cancelled, expired or refunded row frees its pick. The hold's own clock (`PENDING_HOLD_CUTOFF_SQL`) is read in the
  statement, so a lapsed hold frees its place with no job. Single choices and multiple choices are both counted
  (`jsonb_array_elements_text`, one pick per element).
- **Three writers, one count.** `submit` (after the form's own capacity check, the row a retry reuses excluded by
  id, so a person never counts against themselves), `editAnswer` (only a pick the row did NOT already hold takes a
  place: lowering a quota below the picks that exist never locks anybody out of correcting another question) and
  `markPaid` (a late payment whose option was filled meanwhile lands `paid_over_capacity`, ERROR line "refund
  owed", the outcome of a full form). A refusal is `400 OPTION_FULL` naming the question (`itemId`); **a full
  option refuses, it never joins the waiting list** (the list queues for seats of the FORM; an option has no queue).
- **ONE DOOR for a row that re-enters the count** (review of #5002). A row that holds no place (expired, cancelled,
  over capacity, a lapsed hold) counts again the moment a write makes it `pending`, `pending_cash`, `paid`, `free`
  or `payment_due`. Every such write asks `option-quota.ts` first, UNDER `lockFormSeats`, with the row itself left
  out of the count: `optionsOverbookedByRow` (answers the options that would be overbooked) and its refusing twin
  `assertRowReenters` (`OPTION_FULL`). Every transition from a NOT counted status to a counted one, and who checks:

  | Transition | Writer | Checked by |
  | --- | --- | --- |
  | (none) -> `pending` / `free` / `pending_cash` / `payment_due` | `submit` (a new row, or the reused pending one, itself excluded) | `assertOptionPlaces` |
  | counted -> counted, a changed pick | `editAnswer` | `assertOptionPlaces`, only for a pick not already held |
  | `expired` / `cancelled` / lapsed `pending` or `payment_due` -> `pending` | `resumePayment` | `assertRowReenters`, before the settle at Lydia AND under the lock, capped form or not |
  | `expired` / `cancelled` / lapsed -> `pending_cash` | `switchToCash` | `assertRowReenters`, before the cancel at Lydia AND under the lock (`finishCashSwitch`), capped form or not |
  | `expired` / `cancelled` / lapsed -> `paid` | `markPaid`, so the Lydia callback, the return page, the reconciliation sweep and the late-payment path | `optionsOverbookedByRow` in the `!holdsSeat` branch: lands `paid_over_capacity` |
  | `paid_over_capacity` -> `paid` (its waiting twin deleted) | `planPromotion`, the choke point of the automatic AND the manual promotion | `optionsOverbookedByRow`, the waiting twin excluded too: a filled option leaves it over capacity (WARN, refund owed) and the waiting twin STAYS waiting (see below) |
  | `pending` -> `payment_due` (restore, a resume of a promoted answer that could not issue its request) | `releaseUnissuedRow` / `moveLockedSubmission` | nothing: the row counted while `pending`, and comes back with its hold counted from the PROMOTION, so a lapsed one is simply no longer counted - it never re-enters |
  | a pick moved OFF a limited option (frees a place) | `editAnswer` | promotes the waiting list in the SAME transaction (`promoteFromWaitlist`, trigger `answer-edit`), told after the commit, like every freeing that writes a row |
  | `waiting` -> `free` / `pending_cash` / `payment_due` | the promotion | nothing: `waiting` already counts (QUOTA_COUNTED_SQL) |
  | `pending_cash` -> `paid`, `pending` -> `payment_due`, any counted -> `cancelled` / `expired` / `refunded` | manager actions, the expiry job, refunds, account erasure | nothing: counted to counted, or only a release |

  There is no manager "mark paid" and no "refund undone" write. A new writer of `paymentStatus` that moves a row
  INTO the counted statuses calls the door, or the quota is oversold. **Judgement calls**: `waiting` rows count
  toward a quota (they are promised a seat); and a `paid_over_capacity` answer whose option filled stays over
  capacity when its turn comes (a refund stays owed) instead of overbooking. **Its waiting twin then STAYS
  waiting** (`planPromotion` answers null): promoting it to `payment_due` would ask the person to pay twice, and
  `resumePayment` would refuse it as an answer already given while its seat sat held for nothing. It keeps its rank,
  but it holds NO place of any option while its twin is over capacity (`QUOTA_COUNTED_SQL`): it only converts when a
  place exists, and `planPromotion` asks the one door for the twin's picks (the waiting row and the twin left out)
  before it converts, so the conversion cannot overbook. The same check guards a plain waiting answer: one whose own
  option filled meanwhile (a quota lowered, a refunded twin whose pick counts again) stays waiting too. The
  automatic promotion passes to the NEXT in line (the list is read again past the answers that stayed, so the head
  never blocks it); the promotion by hand answers 409, in two words: `WAITLIST_PAID_TWIN_FULL` (the person already paid, a refund is owed) or `WAITLIST_OPTION_FULL` (no place is left on its option, nothing was paid) - `planPromotion` returns which (`PromotionStay`), the client words each (`form_refusal_waitlist_paid_twin_full`, `form_refusal_waitlist_option_full`) and moves nothing; nobody is told, since the notice follows a promotion. **The state is accused ONCE, where
  it is entered**: `markPaid` logs the refund owed at ERROR when the payment lands over capacity; each promotion
  pass only logs at debug that the answer stays. **The manager's list says it**: `getSubmissions` marks such an
  answer `paidTwinOverCapacity` and the status pill reads "En attente · a deja paye, remboursement du".
  It leaves the list when the refund is made (the twin becomes `refunded`, the waiting answer counts again) or
  when a place exists and a later promotion converts it.
  **The pre-settle checks** of `resumePayment` and `switchToCash` skip a row that holds its own seat (a quota lowered
  by a manager after the pick was taken never locks that person out of paying). **The settle speaks first**: a `FORM_FULL` or
  `OPTION_FULL` raised before the settle of a row that names a request first READS that request (read-only,
  `paidBeforeFullRefusal`): read paid, it is recorded like a callback (`markPaid`, over capacity when nothing is
  left: a refund is owed) and the payer is answered `alreadyPaid`; read open, declined or cancelled, the refusal
  stands; a read that fails NOW or answers `unknown` is `PREVIOUS_PAYMENT_OPEN`, as the settle itself answers an unknown
  state; a request that can NEVER be read (no `request_uuid`, written before migration 084, or no recorded Business)
  is `PREVIOUS_PAYMENT_UNVERIFIED` (accused at WARN: no promise of a wait, the payer is sent to the organisers, as for
  any earlier request that stays unverifiable) - never "no place left" over money that may have left the account. **The hold is judged again under the
  lock** (`resumePayment`, database clock): one that lapsed during the call to Lydia asks for the form's capacity
  AND the option's places again, so it cannot re-enter over a full quota (the old "decided once" rule, which
  let it, is gone; a refusal then comes after the request was cancelled, nothing charged, the answer retryable). The person and the managers are told
  of a `paid_over_capacity` by the same channels whatever its cause (return page, responses list, organiser bell,
  guest receipt), and since #5002 those texts name "the form or an option" instead of "the form".
- **Not on an anonymous form**: its answers wait in `form_answer_held` for their batch, outside the rows counted.
  One more pair of the shared option rule, `FORM_ANONYMOUS_OPTION_QUOTA` (`anonymous` with `hasOptionQuota`), both
  copies byte for byte, so the editor shuts the switch and the save bar says why, in either order of clicks.
- **The page is told which options are full**: `fullOptions: [{ itemId, optionId }]` on `check` (`hasSubmission`) and
  on the public read (`getPublic`, on the allowlist). `FormQuestion` greys a full option, badges it "Complet" and
  suffixes it in a drop-down; the member page keeps open a full option the person already holds while changing their
  answer (`isOptionShutFor`). A refusal `OPTION_FULL` re-reads the list (the option filled while they typed) and says
  "Cette option est complete" (`form_option_full_refused`).
- **The editor**: a "Places" field per option in `ChoiceOptionsEditor`, offered where the forms service stores the
  answers (`offerChoiceNotes`: not a booking space), never on "Autre"; `quotaPayload` sends no key for an empty,
  zero, fractional or huge field.
- **[LEGACY]** An app older than this sends a full option's answer like any other and reads `400 OPTION_FULL` as the
  generic "answer refused" sentence (the code is unknown to it); an old editor round-trips `quota` through its
  `...option` spread, so it never erases one.

**Tests.** `option-quota.spec.ts` (the pure rules), `option-quota.integration.spec.ts` (PostgreSQL: each status,
single and multiple choice, a lapsed hold, a retry's own row, three concurrent submits taking ONE place, an edit
that keeps and one that switches, a late payment over and under the quota; mutation-checked: the submit call, the
edit call, the late-payment block, the waiting rows, the resume check, the cash-switch check and the promotion
check each removed makes it fail; also a hidden conditional answer counted nowhere, an update of an anonymous form
carrying a quota refused, a duplicate keeping the quota, `fullOptions` asking the database nothing with no quota), `optionQuota.test.ts`,
`itemsPayload.test.ts`, `FormQuestion.svelte.test.ts`, `ChoiceOptionsEditor.svelte.test.ts`,
`formOptionRules.test.ts`. **Not read on a phone or on dev.**

## The accounting columns of the export (G-EXPORT, 2026-12-17)

A paid form's sheet gains two columns after "Statut": **how it was paid** and **the Lydia reference**, so a
treasurer reconciles the sheet with the statement row by row. A free form has neither column. **The method is
DERIVED from the row** (`payment-method.ts`, review of #5002), because the database stores `'cash'` for cash alone:
an online payment leaves `paymentMethod` NULL and names `paymentRequestId` / `stripeSessionId`, a free or fully
discounted row names nothing. So: ONLY where money landed (`paid`, `paid_over_capacity`, `refunded`): `cash` -> cash; a request id on the row, or
`totalPaid > 0` -> `online`. Every other status (pending, expired, cancelled, cash expected, free) is blank, even when
the row still names a request: nobody paid by it. The reference is the Lydia request id, written for an online row only. The
words travel as every other (the server owns none): `ExportLabels.method`, `.reference` and `.methods` (derived
method to word), built by `exportLabels()`. A build older than the columns sends none, and the export is then
written without them, with a `[LEGACY]` debug line (never a refusal). A method with no word is written as its key
and accused at warn, like a status. The per-option totals of the audit's G-EXPORT already exist for a priced grid
(the "Articles" and "Totaux" sheets) and as the managers' summary (G-RESULTS). The responses table's "Payé · Lydia" pill reads the same rule (`frontend/src/lib/forms/paymentMethod.ts`): a
paid row that is not cash and charged something was paid online (the list carries no request id). Tests: `forms.service.export.spec.ts` (fixtures with the real stored shape), `payment-method.spec.ts`,
`export-labels.spec.ts`, `exportLabels.test.ts`.
