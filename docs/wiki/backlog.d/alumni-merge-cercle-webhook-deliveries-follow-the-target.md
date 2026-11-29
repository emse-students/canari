## Reading owed - The Alumni merge: a Le Cercle top-up still owed to the duplicate follows the real account

target: 1.8.4

Found 2026-11-29, reading the Le Cercle half of the merge
([Le Cercle](alumni-merge-le-cercle-transfers-then-erases-the-duplicate.md)); a money defect on a
live path. Canari's merge did not move `webhook_deliveries.userId` (social-service, the Le Cercle
top-up deliveries) onto the target. When the merge completes, Canari erases the duplicate's own
account (D48), and the erasure ANONYMISES that column (`account-erasure.ts`), so a top-up the
duplicate paid that had not reached Le Cercle was re-sent by `sendCercleWebhook` for `[deleted]`, an
id no Le Cercle sign-in ever claims. The member paid, and no balance shows it.

**Built.** `AlumniMergeService.complete` (core-service) calls social-service's
`POST /internal/payments/cercle-deliveries/move` BEFORE it requests the duplicate's erasure, and
requests nothing until it answered 200 (`AlumniMergeCercleDeliveriesNotMovedError` otherwise: the
row stays open, the next push or reading runs it again). Social-service re-points every delivery not
`delivered` under the duplicate's Canari id to the target's SUBJECT (Le Cercle's key for the target)
in one conditional `UPDATE`; a replay moves 0, a `delivered` row is untouched and anonymised by the
erasure as before. The rule and what it does not close are in
[profiles-and-access](../profiles-and-access.md#the-alumni-merge-extended-d52-d58-planned-for-183) (D52).
Tests: `alumni-merge.service.spec.ts` (the move precedes the erasure, a failed move erases nothing
and leaves the row open, a replayed push moves nothing), `products.service.spec.ts`, and
`cercle-delivery.integration.spec.ts` against PostgreSQL (a never-delivered top-up is sent for the
target by the next sweep, a delivered one stays the duplicate's, the erasure then finds no owed row).

**The reading that closes it.** On dev, after the next merge completes there: the core-service log
carries `[ALUMNI_MERGE] ... owed Le Cercle top-up(s) moved to the target` BEFORE
`[ERASURE] requested user=` for the same duplicate, and the social-service log
`[CERCLE_MERGE] ... moved` or `nothing owed`. On production, the read-only query
`SELECT status, count(*) FROM webhook_deliveries WHERE "userId" = '[deleted]' AND status <> 'delivered' GROUP BY status`
(social database) answers no row created after the stable ships. Rows created BEFORE it are the
defect's past victims, attributed through the payment provider's metadata (`userId` on the payment)
and settled by hand at Le Cercle.
