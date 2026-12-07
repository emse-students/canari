## P1 - sealed names, slice D: null the group names at rest (held migration 063)

target: 1.9.1

Split out of [the parent entry](p1-encrypt-the-names-of-groups-communities-and-salons.md) on
2026-12-07, so that the parent can close with `1.9.0`. **The migration is BUILT** (PR #4560, draft,
file `apps/chat-delivery-service/src/migrations/063_null_the_group_names_at_rest.sql`, mechanism in
[sealed-names](../protocols/sealed-names.md#slice-d---built-2026-12-07-the-held-migration-that-nulls-the-names-at-rest)).

**Why it ships ONE STABLE AFTER slice C, never with it (review of #4560).** Production runs `1.8.7`,
which has no slice C: its server serves the stored name as is, and the `1.8.6` and `1.8.7` clients
label a Welcome `gData?.name ?? senderNorm`. A NULL served by that code makes a device overwrite a
dated name with the sender's id (the 2026-09-08 defect). Two paths serve it: the deploy window
(migrations run while the old chat-delivery container still serves) and a rollback of `1.9.0` to
`1.8.7`. If 063 rode the `1.9.0` stable together with slice C, both would be open. After the `1.9.0`
stable, the rollback target already serves `''` for a group and the window is closed.

**THIS PULL REQUEST IS MERGED ONLY AFTER THE `1.9.0` STABLE IS OUT** (gate 6 refuses every release
while a held migration on `main` lacks its approval line, and a merge before that stable would carry
063 into it). Order: the `1.9.0` stable, then merge #4560, then the approval line (after an
adversarial review), then the pre-release that runs it on dev with its backup, read there, then the
`1.9.1` stable.

**The gate that would lift this by machine, not yet built:** a release-preflight check that refuses a
held migration nulling `dm_groups.name` when the tree of the production-released tag does not contain
`servedConversationName` (`apps/chat-delivery-service/src/utils/sealed-group-name.ts`). Until it
exists the order above is the control.

**Owed:** the order above; the `[063]` counts read on dev; the key-shaped and `A & B` counts read on
production before the `1.9.1` stable.
