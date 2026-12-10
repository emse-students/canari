## Reading owed - "Payer en direct" after a failed or cancelled card payment holds the seat until the organiser validates

target: 1.10.1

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
