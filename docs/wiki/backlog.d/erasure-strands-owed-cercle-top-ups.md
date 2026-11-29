## P2 - An erased account's Le Cercle top-ups still owed are stranded under `[deleted]`

target: 1.8.5

Found 2026-11-29 by the review of the Alumni merge fix
([the merge's half](alumni-merge-cercle-webhook-deliveries-follow-the-target.md)). Any erasure of an
account that has not been merged (a person deleting their own account, an admin's erasure) anonymises
`webhook_deliveries.userId` (`account-erasure.ts`) with the rows still `pending`, `parked` or
`failed`: the sweep then sends those top-ups to Le Cercle for `[deleted]`, which no sign-in claims,
so money the person paid is credited to nobody. The rows also stay on the re-send ladder for ever
(a parked one is re-sent every step), which is noise in both services' logs.

Only a merged duplicate names a successor ([account-erasure](../account-erasure.md#the-mechanism)).
What it needs: a decision on what an owed top-up becomes when its payer erases the account - for
example refused at the erasure confirmation while one is owed, delivered first, or refunded through
the payment provider - then the test that an erasure leaves no owed row under `[deleted]`. Measured
2026-11-29 on production: none such today (0 rows).
