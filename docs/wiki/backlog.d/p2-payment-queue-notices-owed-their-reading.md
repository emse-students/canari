## P2 - Reading owed - The payment-queue notices: built, owed their reading

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: dev seats: association with MANAGE_PRODUCTS holders, a form with 2 cash answers, an over-capacity paid answer, refund-right accounts; dev DB backdating (allowlist)
reading-procedure: Only what is left: the tap target of the delegation bell row (it opens the delegation section), clicked on a web seat on dev.

_2026-12-12: owner rule (a) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the over-capacity paid answer (refund or treasury wording and its push) is dropped: it needs a real paid payment path with a held business, which the dev Lydia sandbox does not give without the owner's Lydia console._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

**What is built** ([decisions](../decisions/owner-decisions-of-2026-12-01.md)): three bell rows, no new
push key, floor `1.8.5`, migration 191 - the refund notice to who can refund a payment over capacity
(`form_paid_over_capacity_refund`) beside the managers' reworded one, the delegation request told to
the receiver (`delegation_requested`), and the cash answers waiting told to a form's managers at most
once a day (`form_cash_pending`).

**Owed, on the first 1.8.5 pre-release (dev, test accounts, ids to the allowlist):**
- a list requests a delegation from an association: each `MANAGE_PRODUCTS` holder of the receiver sees
  ONE row naming the list, a tap opens the delegation section; accepting (then, on a second request,
  refusing) takes the row away. The requests pending at the deploy are told at the first 09:30 sweep,
  and a second sweep tells nothing.
- a form with two cash answers waiting: at 09:30 its managers see ONE row "des réponses en espèces
  attendent votre validation"; validating both takes it away; the next morning with no new answer
  writes nothing, even after the member's own cash reminder went out.
- a paid answer over capacity: who holds both refund rights sees "remboursez ce paiement" and lands on
  the purchases; a `MANAGE_FORMS` holder without them sees "voyez avec la trésorerie" and lands on the
  responses; someone in both sees the refund row only, and ONE push - and on a `1.8.4` build the same
  person sees the managers' row instead. Refunding takes the refund row away.

A fail is a push, a second row, or a row surviving its queue.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev with test accounts: a list requests a delegation from an association. PASS: each `MANAGE_PRODUCTS` holder of the receiver gets ONE bell row, its tap opens the delegation section, accepting then refusing (second request) removes it; the second 09:30 sweep tells nothing.
2. A form with two cash answers waiting: PASS at 09:30 its managers see ONE row; validating both removes it; next morning with no new answer writes nothing.
3. A paid answer over capacity: PASS the holder of both refund rights sees "remboursez ce paiement" and lands on the purchases, a `MANAGE_FORMS`-only holder sees "voyez avec la tresorerie", ONE push only; refunding removes the row.
4. A fail is a push, a second row or a row surviving its queue. Read the bell on the Mi 9T; delete the entry on PASS.

**Taken on dev, 2026-12-12.** Taken on dev: a list's request wrote ONE delegation_requested row per MANAGE_PRODUCTS holder, served only while pending (gone after approve or reject, a re-request writes fresh rows), backfill sweep told 0; a form with two cash answers told each manager ONE form_cash_pending row, cleared by validating both, a second sweep told 0. Verdicts: [device-readings-1-10-1-web-fixtures-2](../device-readings-1-10-1-web-fixtures-2.md).
