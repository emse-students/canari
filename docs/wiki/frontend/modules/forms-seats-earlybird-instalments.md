# Seats per answer, an early-bird price, and payment in instalments (design, 2026-12-25)

Decided by the owner on 2026-12-25 ([decisions](../../decisions/2026-12-25/forms-seats-earlybird-instalments.md)); the audit
gaps G-SEATS, G-DATEPRICE and G-DEPOSIT ([audit, section 5](../../forms-capability-audit-2026-11-06.md#5-the-other-gaps-ranked)).
All three change what is charged or counted under the form's seat lock (`lockFormSeats`), so each rule below is the
SERVER's, and every capacity read changes together. The module is [forms](forms.md).

## G-SEATS: a +1 is a seat

- **Form**: `forms."maxSeatsPerAnswer"` (smallint, default 1, 1..10). 1 = today's form, nothing changes. Refused on an
  anonymous form (its answers wait in batches counted by rows) with a typed 400.
- **Answer**: `submissions."seats"` (default 1) and `submissions."seatNames"` (jsonb array of the OTHER guests' names, length
  `seats - 1`, each 1..80 characters). The respondent is seat 1; every other guest has a name (the "one name per guest").
  The menu per guest at a gala is NOT in this slice: a per-guest choice needs a per-seat answer shape (see Not built).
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

## G-DEPOSIT: payment in instalments (recommended shape, owner 2026-12-25)

- A paid form may set a **deposit** (cents) and a **balance due date**. The answer owes the deposit at sign-up (one Lydia
  request), then the balance before the date (a second request, issued on the member's demand from the answer and
  reminded by a notice before the date).
- **The seat is held from the deposit** (`paid_deposit` status) and counts like a paid one. **Nothing cancels automatically**
  when the balance is missing: the association decides (it sees the unpaid balances in the responses list and cancels or
  refunds by hand).
- **One Lydia request per instalment**, each with its own order reference; a refund of a partial payment goes through the
  existing partial-refund path for the amount actually paid.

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

**Not built, and why**: G-DEPOSIT (the instalment state machine, one Lydia request per instalment, the balance reminder and
the refund of a partial payment are a payment-lock slice of their own: its integration specs belong to that build); the
per-guest MENU at the gala (the option quota would count per guest); the seat and early-bird columns of the export.
