## The Lydia enrolment and cashier chantier - decided 2026-10-30, lots 1-4 shipped, what is left (audited 2026-11-19)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**Shipped:** lot 1 (signed outgoing calls, the key captured at creation, the webhook, re-run refused, existing Businesses migrated), lot 2 (the step-by-step screen, the Responsable, readiness from the webhook and from error 5 / 2701, the enrolment-in-flight marker `lydiaEnrolmentStartedAt`, migration 118), lot 3 (the Tresorier and Vendeur cashiers: adding, changing a role and the Responsable's number change are ON since 1.7.1, owner 2026-11-18) and lot 4 (total and partial refunds, migration 120). Mechanism and every decision of the chantier (the three roles, the sealed phone, `lydia_cashiers`, register entry C23, the revoke counted only on "0 rights"): [payments](../frontend/modules/payments.md#enrolment-goes-through-canari-and-only-through-it-2026-10-23), [the cashiers](../frontend/modules/payments.md#the-cashiers-enrolment-lot-3), [refunds](../frontend/modules/payments.md#refunds-from-canari-enrolment-lot-4), [lydia-api](../lydia-api.md).

**Closed 2026-12-12 (owner):** the SUCCESS path of a refund is measured - production holds 4 refunds with status `confirmed` and outcome `refunded`, dated between 2026-11-24 and 2026-12-03 (read-only count). The payer's refund notice (`LYDIA_REFUND_NOTIFICATIONS_ENABLED`) is switched ON: its floor (`1.5.3`) is under `minClientVersion` on both estates ([legacy-compatibility](../legacy-compatibility.md)). Nothing is owed on this chantier.

**Not in scope, decided:** payouts to people (`payment/send`); ease of payment (instalments), a question to Lydia first (still offered, instalments, fees, who bears non-payment). A total refund withdraws the membership or frees the seat, except a Cercle top-up, never reversed automatically (the manager is told); the statement is Canari's own records only, no `transaction/list`.

