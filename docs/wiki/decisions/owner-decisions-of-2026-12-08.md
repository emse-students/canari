# The owner's decisions of 2026-12-08: a historical Lydia account counts towards the flux, and the MiConnect console

Recorded so no question answered here is asked again. Charter principle 7, simplicity
([principes](../../principes.md)): one flux, one definition, no filter on which Business took a payment.

1. **Payments collected on an association's HISTORICAL Lydia account since the partnership was signed
   COUNT towards the contract's yearly flux target.** Lydia confirmed it to the owner on 2026-12-08.
   This SUPERSEDES the 2026-11-14 rule that excluded them. Every Lydia payment Canari issued and Lydia
   confirmed within the contract year counts, minus the refunds executed in the year, whichever Business
   took it. Mechanism and the fate of the `excluded` category:
   [lydia-contract-flux](../lydia-contract-flux.md#enrolled-or-historical-the-discriminator).
2. **The contract anniversary IS the start date.** The window stays the contract year from
   `lydia_contract_anniversary`: no new setting and no migration.
3. **The breakdown still shows the historical share**, per association, as information (already
   counted), so the admin can see where the flux comes from.
4. **Unchanged:** a payment no row ties to a Business is counted nowhere and logged at ERROR.
   Migration 168's ledger and the enrolment are untouched.

The contract itself stays confidential: no value of it is written in this repository.

## The MiConnect console in Canari (owner, 2026-12-08)

Owner (French): *"Il faut que tout ce qui est dans MiConnect soit gerable via Canari, groupes, edition
d'user etc. Meme s'ils ne se sont jamais connectes sur Canari."* Charter principles 1, 2, 4 and 7
([principes](../../principes.md)); the design is [miconnect-console](../miconnect-console.md).

5. **Who: Canari admins only.** No BDE-moderator reach.
6. **MiConnect stays the source of truth.** Canari is a console writing through MiConnect's API, every
   write audited; no second copy. Changes reach the apps at their next sign-in and the nightly sync.
7. **Scope**: profile (names, promo and cursus, formation, campus, status), groups (create, add or
   remove members, never-signed-in people included), account activation and deactivation, CAS and
   Alumni links and merges.
8. **Version: 1.10.0.** Entry: [miconnect-console-in-canari](../backlog.d/miconnect-reform-sync-and-console.md#p2---the-miconnect-console-in-canari-groups-people-and-activation-for-people-who-never-signed-in).
   Trigger: an alumni account enrolled with a mistyped promo had to be fixed by hand on MiConnect and
   Sky; no correction existed for a person with no Canari row
   ([profiles-and-access](../profiles-and-access.md)).
9. **Groups: ALL groups are manageable EXCEPT those granting superuser** (owner's choice over the
   recommended allowlist). The write flow's policy must still refuse any group in a superuser
   ancestry and the console's own group.
10. **Deactivating an account ends the person's Canari sessions in the same request**; the "end
    sessions" action becomes a prerequisite of the entry.
11. **Links and merges: only the existing Alumni mark-and-merge, opened to never-signed-in
    duplicates.** No direct link write and no merge of two arbitrary accounts in 1.10.0.
