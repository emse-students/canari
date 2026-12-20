# The sealed state writer switches on after the floor, in a fixed order

Owner, 2026-12-20, relayed by the lead. Charter principle 1 (your messages are yours) and principle 7
(simplicity), [principes](../../../principes.md). Slice E1b of the
[sealed state](../../protocols/sealed-names-slice-e1-protocol.md) ships its writers OFF; this is how
they are turned on.

**The reason for an order.** A build that does not know `state1:` refuses a seed it cannot place and
fills the waiting list, so no writer may exist before every build that can still connect holds the
readers (E1a, in `1.11.2` and the `1.12.0` stable). The floor is what guarantees it.

**The decided sequence**, each step the lead's, none of them in the pull request that builds the writers:

1. Both stores serve `1.12.0`.
2. `minClientVersion` is raised to `1.12.0` on DEV (`/admin/platform`). Every phone below it shows
   "Mets a jour l'application"; that is why the owner decides it.
3. The switch `SEALED_STATE_WRITER_ENABLED=true` is set on DEV (`infrastructure/docker-compose.dev.yml`)
   and read there: a rename, a role label, a creation, each opened on a second device.
4. `minClientVersion` is raised to `1.12.0` on PRODUCTION, once both stores serve it.
5. The switch is set on PRODUCTION, in the same pull request that moves the public privacy policy (the
   drafted wording is in the [E1b entry](../../backlog.d/p1-sealed-community-state-slice-e1b-the-writers.md)).

Until step 3 nothing writes: the records answer carries `writerEnabled: false` and no client ever
learns that writing is off by being refused.

**Settled with it (reversible, recommended options taken, lead's yes 2026-12-20):**

- **An erased account's record is bounded.** The erasure stamps `sealed_state_records."minterErasedAt"`
  (the id stays, because the sealed header binds it); a daily sweep deletes the row 30 days after the
  stamp unless a present permission holder re-sealed it (a new row has no stamp). Before E3 the
  plaintext keeps serving, so a deleted record loses nothing; E3 and E4 stay blocked on the measured
  proof that every record is current and was opened by a device other than its writer.
- **A write jumps the counter by at most 1000** (`SEALED_STATE_MAX_COUNTER_STEP`): a hostile or buggy
  writer cannot burn the uint32 range; a restored database still accepts any counter above its own.
- **The switch is an environment variable of social-service**, off by default (the shape of
  `VSS_ENABLED`), not a `platform_config` column: no core-service migration for one flag.
