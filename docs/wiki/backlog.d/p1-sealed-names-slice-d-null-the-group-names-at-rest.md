## P1 - sealed names, slice D: null the group names at rest (held migration 064)

target: 1.10.1

Split out of [the parent entry](p1-encrypt-the-names-of-groups-communities-and-salons.md) on
2026-12-07, so that the parent can close with `1.9.0`. **The migration is BUILT** (PR #4560, draft,
file `apps/chat-delivery-service/src/migrations/064_null_the_group_names_at_rest.sql`, mechanism in
[sealed-names](../protocols/sealed-names.md#slice-d---built-2026-12-07-the-held-migration-that-nulls-the-names-at-rest)).

**Why it shipped ONE STABLE AFTER slice C (condition now met).** A release before slice C serves the
stored name as is, and the `1.8.6`/`1.8.7` clients label a Welcome `gData?.name ?? senderNorm`, so a
NULL served by that code would overwrite a dated name with a sender's id. Production has run `1.10.0`
since 2026-12-10 and `v1.9.2` onwards already serve `''` through `servedConversationName`: the deploy
window and the rollback target are both safe. Renumbered 064 (main took 063).

**What it costs, by design.** The server cannot prove each group has a sealed name (it lives in MLS
frames): a group named only before `1.8.6` whose devices all lost `group_names.json` loses its last
copy, recoverable only from the pre-migration dump. Principle 1 over principle 2. The harness lookups
by group name return null for old groups afterwards.

**Order:** merge #4560, the approval line (after an adversarial review), the pre-release that runs it
on dev with its backup, read there, then the `1.10.1` stable.

**The gate that would lift this by machine, not yet built:** a release-preflight check that refuses a
held migration nulling `dm_groups.name` when the tree of the production-released tag does not contain
`servedConversationName` (`apps/chat-delivery-service/src/utils/sealed-group-name.ts`). Until it
exists the order above is the control.

**Owed:** the order above; the `[064]` counts read on dev; the key-shaped and `A & B` counts read on
production before the `1.10.1` stable.
