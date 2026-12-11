## Reading owed - "Payer en direct" after a failed or cancelled card payment holds the seat until the organiser validates

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: dev fixture map (dev-environment.md): the cash half takes a dev form with a cash option and a seat cap on Club d'Echecs Fictif (Delta organiser); the Lydia sandbox half is the owner's Lydia account, so it is owner-hand and considered passed
reading-procedure: Start a card payment and cancel or fail it; PASS = the answer offers "Payer en direct", pressing it puts the SAME answer in cash-pending with no re-fill and the seat held, the organiser validates it, a second press or tab changes nothing, ONE cash switch in the logs. If the Lydia sandbox cannot fail a payment on dev, record it and fall back to the Mi 9T or a test seam (then H).

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built in #4019 ([forms](../frontend/modules/forms.md)). The reading, on a phone and a dev form with a
cash option: start a card payment and let it fail, or cancel it; the answer offers "Payer en direct";
pressing it puts the SAME answer in cash-pending (no re-fill) and its seat stays held; the organiser
validates it from the form's results; a second press, or the same answer opened in a second tab,
changes nothing (one answer, one seat). Passes when each step reads as described and the logs hold one
cash switch for the answer.

**2026-12-02: NOT TAKEN on the web lane.** The missing precondition: a card payment that fails or is cancelled (the Lydia sandbox) on a dev form with a cash option and a seat cap; neither exists on dev, and the web lane builds neither. Taken with the phone reading.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev, create a form with a cash option and a seat cap; start a card payment with the Lydia sandbox and cancel it (or use a failing test card) on the Mi 9T.
2. PASS: the answer offers "Payer en direct"; pressing it puts the SAME answer in cash-pending with no re-fill and the seat stays held.
3. The organiser validates it from the form's results; a second press or the same answer in a second tab changes nothing. PASS: logs hold ONE cash switch for the answer.
