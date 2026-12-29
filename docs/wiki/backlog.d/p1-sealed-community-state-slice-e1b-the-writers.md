## P1 - sealed community state, slice E1b: the writers, behind the floor carrying E1a

target: 1.12.5

_2026-12-25: retargeted from `1.12.3` (shipped 2026-12-25): the one production reading is still owed._

_Built (writers, 2026-12-20, `SEALED_STATE_WRITER_ENABLED`) and activated in the owner's order ([decision](../decisions/2026-12-20/the-sealed-state-writer-switches-on-after-the-floor-1-12-0.md)): the floor `1.12.0` on both estates, the switch `true` on dev (READ PASS on `1.12.1-alpha.5`, [reading](../protocols/sealed-names-slice-e1-writers.md#read-on-dev-2026-12-21-1121-alpha5-the-writers-pass)) and the literal `true` in `docker-compose.prod.yml` with the privacy policy and the register, deployed by the `1.12.1` stable (2026-12-21)._

**What remains is ONE reading on production (the lead's):** a rename, a role label and a creation on a test community, server rows read-only. The entry is deleted when it passes. (Measured 2026-12-23: `sealed_state_records` is still empty in production, which the [mirrored heal](sealed-community-state-server-and-held-migration-1-10-5.md) addresses.)

The write path of the sealed community state ([the design](../protocols/sealed-names-slice-e1-design.md), [as built](../protocols/sealed-names-slice-e1-writers.md#e1b-as-built-2026-12-20)): `PUT` pending, distribute, `POST confirm`, a durable intent journal resumed at boot, the writers (a salon rename, a salon creation, a role label, a community creation, each `origin: authored`), the revision columns, the counter bound, and the bound on an erased minter's records (30 days).

What is still owed:

- **The slug of a community is never edited after creation today** (`updateWorkspaceColumns` writes only the image and the history rule), so `plain_rev_state` has no bump site; the day a community rename exists it must bump it and write a record.
- **A write from a follower tab** is handed to the leader tab over the delegation records (built 2026-12-29, [writers](../protocols/sealed-names-slice-e1-writers.md)); a refusal (no leader serving, no Web Locks, the tab closed first) still ends with no record on a scope that had none, which the [mirrored heal](../protocols/sealed-names-mirrored-heal.md) covers; **but a refused rename over a scope that ALREADY holds a record leaves the old record, and the heal skips held scopes: that case stays open** (the plaintext is newer, so the old-client divergence below applies).
- **An old client's rename over an authored record**: a mirrored record never replaces an authored one by REFUSAL (it would bring the OLD name back at E3); the old client's plaintext write bumps the kind's revision, the record's `based_on_plain_rev` falls behind, and the plaintext stays the readers' authority while it is newer. How the divergence is settled (the mirrored heal, labelled `mirrored`, sequential, from the leader tab only) is its own step between [E2](p1-sealed-community-state-e2-the-readers-move-to-the-device.md) and E3, and E4 stays blocked on a measured proof that each record is current and was opened by a device other than its writer.

Principle 1 of [Nos principes](../../principes.md) is why it stays P1.
