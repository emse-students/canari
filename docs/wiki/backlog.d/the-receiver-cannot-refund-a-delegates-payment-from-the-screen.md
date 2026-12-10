## P2 - the receiver cannot refund a delegate's payment from the screen

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Found while building the refund notice of 2026-12-01 ([decisions](../decisions/owner-decisions-of-2026-12-01.md)).
The association whose Business took a delegate's payment is the one that refunds it
([payments](../frontend/modules/payments.md#who-refunds-a-delegates-payment-the-account-that-took-it-owner-review-of-2967-2026-11-03)),
and the refund API accepts it. But its purchases section lists only its own records, and the delegation
section's view of a child's purchases is read-only: no button reaches the refund. The refund notice of a
delegate's payment therefore opens the delegation section, where the payment is visible but not
refundable.

**The fix:** a refund action on the delegated child's purchase rows, behind the same rights as the
receiver's own (`MANAGE_PAYOUT_ACCOUNT`), with a component test that the button is drawn and calls the
existing refund route, and a service test that a former receiver still refunds and a new one is refused
(the rule above).
