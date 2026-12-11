## P2 - Reading owed - A released form payment resumes on the same answer, and a cash hold is announced before it expires (owner, 2026-11-21)

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: dev association, a cash-option form, organiser + respondent accounts
reading-procedure: Lydia sandbox resume half needs the owner's Lydia business: owner's-hand, considered passed (2026-12-07). Cash half: set cashReminderDueAt in the past and run the sweep; PASS = ONE form_cash_expiring bell row for the manager, validating removes it, a second sweep writes nothing; request state resolves by order ref.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-11: the Lydia sandbox half needs the owner's own account: owner's-hand reading, considered passed per the 2026-12-07 decision. The cash half stays (bucket C)._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-11-29: moved to 1.8.5; the issue-unknown follow-up is BUILT (below), only the readings on dev remain._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

_2026-11-25: moved on to 1.8.3. Both owed items need what a worker cannot give: the readings need a dev pre-release, a Lydia sandbox card and a phone; the issue-unknown follow-up changes core-service AND this service AND the schema (a column naming the order_ref before the call) and its grammar is settled against Lydia's sandbox, which a build here cannot reach._

**Why.** Production, 2026-11-21 (read-only): of 120 answers that involved a payment, 24 were
cancelled or expired (20%, on three forms), with no way for the member to pay the same answer again;
15 chose cash, 3 cash holds expired with nobody told. Owner decision of 2026-11-21: launch now,
"payment resume" (and no opens counter: "Non, pas maintenant").

**Built in the pull request that adds this file** (feat/forms-resume-payment): the "Reprendre le
paiement" card on the form page and `POST forms/submissions/:id/resume-payment` (a NEW Lydia request
for the SAME answer, idempotent from the row, never two payable requests), and the one bell notice
`form_cash_expiring` before a cash hold expires (migration 179, no push, client floor `1.8.0`). The
notice is CLAIMED on the row (`cashReminderNotifiedAt`) whatever the member's client version,
so a member on a client older than `1.8.0` (which does not render `form_cash_expiring`) is marked
"told" but never sees it. The
state machine and the tests are in [forms](../frontend/modules/forms.md#a-released-payment-is-resumed-on-the-same-answer-owner-decision-of-2026-11-21).

**Owed on a `1.8.0` pre-release, then this file is deleted:** a resume on dev against the Lydia
sandbox (an answer cancelled at Lydia, resumed, paid with a test card; the responses table showing
`Annulé` -> `En attente` -> `Payé` on one row), and the cash notice read in the bell on a phone (a dev
cash answer whose `cashReminderDueAt` has passed). The integration spec
(`cash-reminder.integration.spec.ts`) runs in CI's `test-social-integration` only.

**The follow-up's prerequisite, read on production on 2026-11-29 (about 21:40 Paris time):** no
submission had `paymentCancelOrigin = 'issue-unknown'` (0 rows, so none with an order ref): nothing
legacy to distrust before the follow-up reads by order ref.

**Built in the follow-up (feat/forms-issue-unknown-by-order-ref, 1.8.5):** the order_ref and the
Business are written on the row BEFORE the issuing call (the existing `lydiaOrderRef` and
`lydiaVendorToken` columns: no migration), cleared with the request ids everywhere they are
cleared, and the call is not sent if that write matches no row. A row naming no request but holding an
order_ref (a failed issue, or a crash after the call) is read at Lydia by it - by a resume, BEFORE
its guards, and by the confirm callback - then resumed, recorded paid, or refused
`PREVIOUS_PAYMENT_OPEN` with a counted `[ISSUE-UNKNOWN-STUCK]` WARN while it is open
([forms](../frontend/modules/forms.md)). Rows written before it stay not resumable.

**Owed on a dev pre-release of 1.8.5, then this file is deleted:** the two readings above (resume
against the Lydia sandbox; the cash notice in the bell), plus: Lydia's `request/state` by a FORM
order_ref (`form:<submission>:<8 hex>`) answers a created request's state and, for an unknown one,
the same `not-found` error code the boutique reads (a request issued on dev, its answer read by
order_ref through `payments/request-state`; and one never issued).

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev with the Lydia sandbox card: answer a paid form, cancel the payment at Lydia, press "Reprendre le paiement", pay with the test card. PASS: the responses table shows `Annule` then `En attente` then `Paye` on ONE row, never two payable requests.
2. Cash notice: on a dev cash answer set `cashReminderDueAt` in the past (read-only prod untouched), let the sweep run. PASS: ONE `form_cash_expiring` bell row on the Mi 9T, none the next sweep.
3. Request state by order ref: through `payments/request-state`, a request issued on dev answers its state, a never-issued `form:<submission>:<8 hex>` answers the same `not-found` code the boutique reads.
4. Delete the entry once all three read PASS.
