## Reading owed - The Alumni merge: a Le Cercle top-up still owed to the duplicate follows the real account

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Found 2026-11-29, reading the Le Cercle half of the merge
([Le Cercle](alumni-merge-le-cercle-transfers-then-erases-the-duplicate.md)); a money defect on a
live path. Canari's merge did not move `webhook_deliveries.userId` (social-service, the Le Cercle
top-up deliveries) onto the target. When the merge completes, Canari erases the duplicate's own
account (D48), and the erasure ANONYMISES that column (`account-erasure.ts`), so a top-up the
duplicate paid that had not reached Le Cercle was re-sent by `sendCercleWebhook` for `[deleted]`, an
id no Le Cercle sign-in ever claims. The member paid, and no balance shows it.

**Built.** `AlumniMergeService.complete` (core-service) names the target's subject as the
SUCCESSOR of the duplicate's erasure (`account_erasure_jobs.successorId`, migration 034, written
only while the target is live and cleared by the target's own erasure); social-service's erasure
re-points every delivery not `delivered` to it in the same transaction that anonymises the rest. A
target subject unknown to the row, the push and MiConnect erases nothing and leaves the row open; one
row's failure never stops the admin page's reconciliation of the others. The rule, and the window
that remains, are in
[profiles-and-access](../profiles-and-access.md#the-alumni-merge-extended-d52-d58-planned-for-183) (D52).
Tests: `alumni-merge.service.spec.ts`, `account-erasure.service.spec.ts`, `account-erasure.spec.ts`,
`internal-erasure-successor.spec.ts`, and against PostgreSQL `account-erasure.integration.spec.ts`
(the successor written, never written after the target's erasure, cleared by one that follows) and
`cercle-delivery.integration.spec.ts` (an owed top-up re-sent for the target and credited, a
delivered one anonymised, nothing owed to `[deleted]`). Production measured 2026-11-29: no
top-up lost so far (0 owed rows under `[deleted]`; 2 merges completed of 3).

**The reading that closes it.** On dev, after the next merge completes there: the core-service log
carries `[ERASURE] requested user=<dup> successor=<target>`, and the social-service log
`[INTERNAL_DELETE] starting social data ... owed Cercle top-ups follow <target>` with
`webhook_deliveries_moved` in its `rows=`. On production, the read-only query
`SELECT status, count(*) FROM webhook_deliveries WHERE "userId" = '[deleted]' AND status <> 'delivered' GROUP BY status`
(social database) answers no row whose payment (the provider's metadata carries the original
`userId`) was a merged duplicate's; a row from an ordinary erasure is
[the other entry's](erasure-strands-owed-cercle-top-ups.md). It answered 0 rows on 2026-11-29.
