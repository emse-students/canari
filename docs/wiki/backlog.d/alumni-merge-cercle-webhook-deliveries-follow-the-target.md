## P2 - The Alumni merge: a Le Cercle top-up still owed to the duplicate follows the real account

target: 1.8.5

Found 2026-11-29, reading the Le Cercle half of the merge
([Le Cercle](alumni-merge-le-cercle-transfers-then-erases-the-duplicate.md)). Canari's merge does NOT
move `webhook_deliveries.userId` (social-service, the Le Cercle top-up deliveries) onto the target.
When the merge completes, Canari erases the duplicate's own account (D48), and the erasure ANONYMISES
that column (`account-erasure.ts`, `webhook_deliveries`). A delivery still
owed at that moment (`pending`, `parked` or `failed`) is then re-sent by `sendCercleWebhook`, which
reads `delivery.userId`, under an anonymised id that names nobody at Le Cercle:

- a payment Le Cercle had already PARKED, or credited, is safe: Le Cercle answers it by its payment
  intent first (`202` duplicate, or `200` duplicate once the target's sign-in applied it; !45);
- a payment that never reached Le Cercle before the merge is parked under the anonymised id, where
  no sign-in will ever claim it. The member paid, and no balance shows it.

What it builds: in the transaction where `complete` closes a merge (core-service), or in
social-service when it is asked (the site-jobs pattern), every Le Cercle delivery not yet `delivered`
whose `userId` is the duplicate's Canari id is re-pointed to the target's id BEFORE the duplicate's
erasure runs; a delivery already delivered keeps its anonymisation. The design names which service
writes it (social-service owns the table; core-service owns the order), and its rule is written in
[profiles-and-access](../profiles-and-access.md#the-alumni-merge-extended-d52-d58-planned-for-183).

The tests that prove it: a merge with a `parked` and a `failed` Cercle delivery under the duplicate
leaves both under the target, and the next sweep sends the target's id; a `delivered` one is
anonymised as before; a merge with no delivery changes nothing; the erasure that follows finds no
owed delivery naming the duplicate.
