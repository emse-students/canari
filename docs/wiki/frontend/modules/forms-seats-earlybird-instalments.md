# Seats per answer, an early-bird price, and payment in instalments (2026-12-25, G-DEPOSIT built 2026-12-26)

Decided by the owner on 2026-12-25 ([decisions](../../decisions/2026-12-25/forms-seats-earlybird-instalments.md)); the audit
gaps G-SEATS, G-DATEPRICE and G-DEPOSIT ([audit, section 5](../../forms-capability-audit-2026-11-06.md#5-the-other-gaps-ranked)).
All three change what is charged or counted under the form's seat lock (`lockFormSeats`), so each rule below is the
SERVER's, and every capacity read changes together. The module is [forms](forms.md).

## G-SEATS: a +1 is a seat

- **Form**: `forms."maxSeatsPerAnswer"` (smallint, default 1, 1..10). 1 = today's form, nothing changes. Refused on an
  anonymous form (its answers wait in batches counted by rows) with a typed 400.
- **Answer**: `submissions."seats"` (default 1) and `submissions."seatNames"` (jsonb array of the OTHER guests' names, length
  `seats - 1`, each 1..80 characters). The respondent is seat 1; every other guest has a name (the "one name per guest").
  The menu per guest at a gala is a later slice (2026-12-27): see "A menu per guest" below.
- **Capacity is a SUM of seats, never a count of rows**: `countSeatsTaken`, `countActiveSubmissions`, the late-payment
  check of `markPaid`, `isFormFull`, the waiting list's promotion and the option quotas all read `SUM(seats)` over the
  SAME predicate (`seatHoldingWhere`). A submit fits when `taken + seats <= maxSubmissions`; with `seats = 1` that is
  exactly the old `taken < max`.
- **The waiting list holds seats too**: a waiting answer keeps its `seats`; a promotion needs ALL of them free. The line
  is never reordered (owner, 2026-11-23): when the head does not fit, **nobody behind is promoted past it** (a quiet
  DEBUG decision line: a party waiting for its seats is the expected state, so it does not accuse on every release; the
  manager sees it and may promote by hand above capacity).
- **A party can never exceed the WHOLE capacity**: a submit asking more seats than `maxSubmissions` is a typed 400
  (`FORM_SEATS_INVALID`), a form save with a capacity under `maxSeatsPerAnswer` or under the seats of an answer already
  waiting is a typed 400 (`FORM_SEATS_CONFIG`), so no head can be unable to ever fit. Both judgements run UNDER the form's seat lock: a save lowering the capacity takes it before reading the waiting parties, and `submit` re-reads the form under it and re-validates the seats, so a save and a join never interleave into a party the line could not promote. A waiting row that nonetheless
  exceeds the capacity (the two refusals failed) is SKIPPED by the promotion loop with a WARN each run (a signal, never a
  path) and the line goes on; a manager must act on it. A newcomer is told "full" when its seats do not fit.
- **Price**: the whole answer total (`priceAnswer`) is multiplied by `seats`, in ONE seam shared by `submit` and
  `resumePayment`, from the STORED `seats` on a resume - a resume never re-prices a different order. One Lydia request for
  the total.
- **Not editable after the send** (answer edits keep seats and names: G-EDIT is closed). A refund frees all the seats.

## G-DATEPRICE: an early-bird price

- **Form**: `earlyBirdEndsAt` (timestamptz) and `earlyBirdPercent` (1..90), both or neither (CHECK). The discount applies to
  the answer's WHOLE total, supplements and grid lines included, before the seats multiplier.
- **Frozen at the send**: `submit` reads the DATABASE clock once, in its transaction (`now() < earlyBirdEndsAt`), and writes
  the applied percent on the row (`submissions."earlyBirdPercent"`, NULL when not applied). `resumePayment` and every later
  quote use the STORED percent, so a late payment, a resume or a retry never moves the price, and a form edited
  afterwards changes nothing already sent.
- **A waiting row keeps the percent frozen at the JOIN** (the send): promoted later, it pays that price, never the
  full price of the day it is promoted. A payment retry of the SAME answer (`resumePayment`, the Lydia return) re-quotes
  from the STORED percent and seats, so the amount never moves under the payer; only a NEW answer (after a cancel or an
  expiry) is judged again at its own send.
- **The page says when it ends** and shows the reduced total while it runs; the page's quote is only a display, the send
  is judged by the server. A payer who sent after the instant is charged the full price and told (the answer's total is
  what the payment shows). No re-quote at the send is needed because the SEND is the freeze.

## G-DEPOSIT: payment in two times (built 2026-12-26, migration 256)

**What a form says.** `depositCents` (PER SEAT, at least 50 cents, the provider minimum) and `balanceDueAt`, both or neither
(`forms_deposit_chk`). The editor sends them cleared unless the form is one the plan fits; the server is the backstop and
refuses a bad plan with the typed 400 `FORM_DEPOSIT_CONFIG` (`assertDepositConfig`, `form-instalments.ts`): an association's
form only, named answers (not anonymous), not public, online payment on and cash off (a cash part cannot be matched to a
deposit), no cotisation granted, and a form that charges. A guest never has a plan (no account to ask the balance from).

**What an answer freezes.** At the send the answer stores `depositCents = min(total, formDeposit * seats)` (null for one payment,
and null when either part would fall under 50 cents). The total already carries the seats and the frozen early-bird price
(G-DATEPRICE), so the plan applies to THAT total; the balance is `totalPaid - depositCents`. A resume of an unpaid first request
asks the deposit again, never the total. The balance DATE is read live from the form and may be moved by the organisers.

**The state machine.** `pending` -> (deposit lands) `paid_deposit` -> (balance lands) `paid`. `paid_deposit` HOLDS the seat and
counts everywhere `paid` counts (capacity, option quotas, results, waiting-list notices, the product-grid totals); it is NOT a
settled status for the answer-edit lock. A deposit that lands over capacity stays `paid_over_capacity`; its later conversion
by the waiting list goes to `paid_deposit` while a balance is owed. **Nothing cancels an unpaid balance**: the association
sees `paid_deposit` rows, past the date, in the responses and decides (cancel or refund by hand).

**The balance is asked on the member's demand** (`POST /forms/submissions/:id/pay-balance`, `payBalance`): ownership, the
answer is `paid_deposit`, else the typed 409 `FORM_BALANCE_NOT_ASKABLE` (not askable: paid in full, refunded, or never a plan); the claim is stamped by `balanceRequestedAt` (database
clock) and held for the same 30 minutes as any pending request (`PENDING_HOLD_CUTOFF_SQL`); an open or unknown-outcome request is
read at Lydia before a new one is issued, exactly as a resume. Callbacks settle from the row's OWN stored request; a deposit
request is never settled as a balance (`lydiaRequestToRead`).

**A refund and the balance request are ordered by the database** (`RefundsService` -> `FormBalanceSettlement` ->
`FormsService.settleBalanceBeforeRefund`). The refund's claim LOCKS the answer's row and writes its `pending` refund in ONE
commit; `payBalance`, under the same row lock, refuses (409 `PAYMENT_IN_PROGRESS`) while a refund of any of the answer's
payments is pending (`pendingRefundOf`). So the order is: claim (pending row) -> settle the open balance request at Lydia ->
the Lydia refund -> the seat is freed. A press that committed BEFORE the claim is the settle's: cancelled and the claim cleared,
or read PAID and recorded (both parts are then held), or - the request being issued this very moment - the refund is
withdrawn (its pending row deleted, nothing was sent) and refused with 409, to be repeated. Nothing is stamped and nothing
needs clearing: the mark IS the pending refund row, so a crash leaves exactly what the abandoned-call sweep already resolves
(`sweepAbandoned`: `no-answer` until a manager reads Lydia when the call had started, `not-sent` and refused at once, the payment free again, when no call ever started), never a clock guess. A press that meets a pending refund gets its own typed 409 `FORM_BALANCE_REFUND_PENDING` (contact the association), not the generic resume refusal. The row lock is never held across the
Lydia call. Should money arrive anyway on an answer that left `paid_deposit`, the callback, the return and the
reconciliation sweep (which also reads `refunded` rows still carrying a balance request) find it, and `markPaid` says it at
ERROR AND records it as the balance payment it is (`balancePaidAt`, a purchase record), so the association refunds it from the
purchases list and the row leaves the scan; the answer stays `refunded`. The seam is a registration (`balance-settlement.ts`)
because the forms module imports the associations module, not the reverse. The reconciliation sweep also reads open balance
requests of `paid_deposit` rows past their 30-minute hold, so a lost balance callback is found; a dead request gives only its
claim back, the seat is kept. The deposit's numeric request id is kept (`depositRequestId`) so Lydia repeating the deposit's
callback after the balance was asked is a replay, not an accusation.

**One request, one record, one refund per part.** The deposit's `order_ref` and vendor token are copied to
`depositOrderRef` / `depositVendorToken` in `markPaid`'s transaction before the balance overwrites the row's current pair.
`fulfilPayment` records each landed part under its own claim flag (`purchaseRecordedAt` for the deposit or the whole,
`balanceRecordedAt` for the balance), each `purchase_records` row carrying its own `lydiaOrderRef`. `RefundsService.targetsOf`
refunds a record through ITS request; `withdraw` frees the seat only with the LAST received part refunded
(`part-refunded-seat-kept` otherwise; `part-refunded` when a late balance record is refunded after the deposit already was: no seat changes, nobody is promoted), counted from the LOCKED row's paid stamps as well as the records, so a balance paid but
not yet recorded still counts as held.

**The reminder.** One bell notice `form_balance_due` per answer, 3 days before `balanceDueAt`, from the hourly scheduler
(`remindBalancesDue`, claim by `balanceReminderNotifiedAt`, released on a failed write). No push (client floor 1.12.6, free of
the engagement cap); a balance paid or a date moved past the lead stops it.

**What the screens show.** The editor (Advanced settings) types the deposit in euros per seat and the date; the member's fill
page says "deposit X per seat now, balance before DATE", and, on their own `paid_deposit` answer, a "Pay the balance" button
(the amount is the server's, never computed on the client); the responses table shows the deposit and whether the balance
came; the export has two columns (deposit, balance left) on a form with a plan.

**Decisions taken here, reversible** (the entry left them open): the deposit is per seat; the balance is asked by the member
from the answer and not pushed to them; one reminder, 3 days before; the balance date is movable and read live; a plan needs an
online-only association form.

## Status (2026-12-25)

**Built**: G-SEATS and G-DATEPRICE, in one pull request.

- Migration `255_forms_seats_and_early_bird.sql` is purely additive (constant defaults, CHECKs that hold on every
  existing row): it rewrites nothing and takes only a short lock.
- One seat is one unit everywhere a row was counted: `countSeatsTaken` is a `SUM(seats)` under the form's row lock,
  `seatsFit` decides a join, the waiting list promotes by FREE SEATS and its head that does not fit BLOCKS the line (a
  small later answer never jumps it: `submit` sends it to the line too while anyone waits), `markPaid` of a late payment
  checks the seats, option quotas count the seats of the party picking an option.
- The Lydia request amount stays the stored total (seats and discount included); a resume re-quotes from the STORED seats
  and percent, never from the form as edited since.
- The seat names are personal data of third parties: they are NULLed by an account erasure and by the guest procedure
  ([register](../../compliance/register-canari-associations-payments.md), [requests](../../compliance/data-subject-requests.md)),
  and only the form's managers and the respondent read them (`submission.projection.ts`).
- The responses table names the party; the editor has the seats and early-bird fields in "Advanced settings".
- Tests: unit specs for the pure rules and each service path; `forms-seats.integration.spec.ts` runs against a real
  PostgreSQL (seats counted, concurrent parties never exceeding the capacity, the line blocked by its head, a late payment,
  the early-bird freeze). **Integration specs need `SOCIAL_IT_DATABASE_URL`: they run in CI, not on a workstation.**

**The export (2026-12-27)**: a form taking several seats per answer (or holding such an answer) gets a seats column and,
unless it is anonymous (guests are third parties' personal data), a guest-names column; a form with an early bird (or an
answer that got one) gets the percent applied. The words come from the client (`seats`, `seatNames`, `earlyBird` of
`ExportLabels`); a build older than them gets the export without those columns, logged `[LEGACY]`.

**Nothing of G-SEATS is left unbuilt** (the menu per guest: next section).

## A menu per guest (G-SEATS leftover, built 2026-12-27, no migration)

Owner, 2026-12-27: "a name per guest (and their menu at the gala)". A party of three at a gala wants three menus, and
"vegetarian: 30" must count GUESTS, not parties. Charter: principle 2 (a wrong caterer count is lost money) and 7 (one switch per question).

**What a form says.** A single-choice or drop-down question may carry `quotaPerGuest: true` (in the `forms.items`
jsonb: no migration, like the option quota). Default absent: the whole party picks ONE option, as every form did, and
that pick takes `seats` places of a limited option. Marked: the answer names one option PER SEAT.

**The answer shape.** A list of option ids of length `seats`, in seat order (the respondent first, then the guests in
`seatNames` order), ALWAYS a list (a plain string from a client that predates this, valid for ONE seat only, is
stored as a one-element list), so every reader sees one shape. `settleGuestMenus` (`guest-menu.ts`) judges it at submit and
at edit on the VISIBLE questions: a wrong length, an unknown option or a string for a party is the typed 400
`FORM_ANSWER_NOT_AN_OPTION` naming the question. Seats never change in an edit, so the length is fixed by the row.
Results read a marked question as a list of picks (`isPickList` in `form-results.ts`): one pick per guest. The
responses table and the export read the list like a multiple choice (joined).

**Counting** (`option-quota.ts`, the one door of the quota, unchanged in shape). `placesTakenBy` is the one pure reading of "how many
places does this answer take of this option", and it reads the SHAPE STORED and the question's TYPE, never the mark's
present state: a string is the whole party's pick, `seats` places; a list on a single-choice or drop-down question is
one pick per seat, one place per element; a list on a multiple choice is a set for the party, `seats` places. So
switching the mark on or off over stored rows can neither overbook nor overcount (a legacy string on a 3-seat row counts 3
either way; a list stored while the mark was on counts its elements after it went off). The count statement
(`OPTION_PICKS_SQL`) says the same: `1` per element when the value is an array on a question id of `$4` (single-choice or
drop-down), else `seats`, over the SAME rows (`QUOTA_COUNTED_SQL`: paid, deposit paid, free, cash waiting, an online payment within its
hold, and the waiting list), under the SAME form lock (`lockFormSeats`) by the SAME writers, so concurrent
parties cannot both take the last places. Every re-entry (resume, cash switch, late payment, promotion of a paid-over-capacity
answer, the waiting list's own pre-check) calls `optionsOverbookedByRow`, which now judges the list's places.

- **Edit.** An option is refused only for places BEYOND those the row held (`placesTakenBy` after > before): a
  pick already held stays whatever the quota says now, swapping two guests' menus or moving a guest OFF a full option
  is always allowed, moving one ONTO it is `OPTION_FULL`. A stored answer the edit leaves unchanged is not re-judged
  (`settleGuestMenus` `stored`), so a legacy string never blocks the edit of another question. Whether an edit FREES a
  place is also counted in places (`freesAPlace`), not by membership: moving one guest off an option another seat still
  picks promotes the waiting list in the same transaction.
- **Refund.** There is no refund of one seat: a refund (or a cancellation, an expiry) is of the whole answer, whose
  status leaves `QUOTA_COUNTED_SQL`, so ALL its guests' places are freed in the same instant, with no job. A deposit
  paid answer (`paid_deposit`) holds its places like a paid one; an unpaid balance cancels nothing (G-DEPOSIT).
- **Waiting list.** A waiting answer counts its list as places (promised a seat), and `planPromotion` asks the door
  with the stored list before converting, so a promotion cannot overbook a menu either. A party whose guests do not
  all fit stays waiting (the form's own head-blocks-the-line rule is unchanged).
- **A full option refuses, it never queues** (G-QUOTA): the page greys an option with no place left, but a party
  of three with two places left sees it open and the server answers `OPTION_FULL` naming the question.

**Judgement calls, reversible.** (1) NEVER PRICED in v1: a marked question refuses an option supplement, an "Autre" (its
text is one per answer) and a role in the price grid, at save, `400 FORM_GUEST_MENU_CONFIG` (`assertGuestMenuConfig`); the
editor shuts the switch while either exists and sends the mark only where it holds (`guestMenuPayload`). A price per guest would
break `unit price x seats`. (2) A MULTIPLE-choice question cannot carry it (a set per guest has no shape in the list): the save
drops the mark with a warn line. (3) Switching the mark on a form that already holds answers does not rewrite them, and does not change any count (above). (4) An
anonymous form has one seat, so the mark is a list of one.

**The screens.** The editor offers "One choice per guest" under a single-choice or drop-down question
(`ChoiceNotesEditor`). The fill page (member and public) draws, for a marked question, one drop-down per seat labelled
"Choice for You / <guest name>" (`FormQuestion` `seatLabels`, `guestMenu.ts`); the list follows the seats stepper, and a
half-filled menu is no answer (it blocks a required question and is never sent). An answer being changed draws the seats and
names it was sent with.

**Tests.** `guest-menu.spec.ts` and `option-quota.spec.ts` (pure rules and the count arithmetic, asserting the `$4`
parameter and the SQL's per-element branch), `option-quota.integration.spec.ts` "a menu per guest" (PostgreSQL: one place
per guest, the stored shape, the refusals, three parties racing for the last two places, the edit rules, refund and
waiting rows), `guestMenu.test.ts` (the page). Mutation-checked on the unit specs: reading `seats` for a marked option
(`placesTakenBy`) and summing `s.seats` in the SQL's per-guest branch each make `option-quota.spec.ts` fail.
**The PostgreSQL spec needs `SOCIAL_IT_DATABASE_URL`: it was written beside the unit specs and runs in CI, not on the
workstation that built this slice** - read its first CI result before trusting the concurrency claim.
