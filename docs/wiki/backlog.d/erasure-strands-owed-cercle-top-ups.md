## P2 - An erased account's Le Cercle top-ups still owed are stranded under `[deleted]`

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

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

**Three windows the merge's successor (D52) leaves open, recorded here** (review of #4271):

- **A send already in flight when the duplicate's erasure moves the rows** goes out under the
  duplicate's id. Whether that money reaches the target depends on Le Cercle: a CREDIT lands on the
  duplicate's Le Cercle account, and only its D53 transfer (Le Cercle !45), in an order this side
  does not prove, carries it; a PARK under the duplicate's id is answered by payment intent on
  Canari's next re-send, which names the target, and whether the park moves is Le Cercle's to show.
  What closes it: Le Cercle's test that a credit or park landing under a merged-away subject, before
  or after its transfer, ends on the target's balance.
- **The target's erasure committing while the duplicate's social call carries `?successor=<target>`**
  moves the owed rows onto the target's id after the target's own social pass may have run: they
  then wait for the target's final pass, or stay under an erased person's id if that pass ran first.
- **A restore replay** (`replayAfterRestore`) re-erases without the successor: the journal export
  carries none, so a duplicate's owed rows the backup brought back are anonymised, not moved.

- **A release that deploys core-service before social-service** (review of #4271): during the window
  where the new core sends `?successor=` and the old social ignores it, a merge's erasure fails loudly
  (`SUCCESSOR_NOT_APPLIED`), but the top-ups were already anonymised by then. Either the release deploys
  social before core, or the old social refuses an unknown parameter; the test is a contract test that
  an unknown erasure parameter is refused.
