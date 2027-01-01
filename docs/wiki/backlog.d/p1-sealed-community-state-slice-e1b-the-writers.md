## P1 - sealed community state, slice E1b: the writers, behind the floor carrying E1a

target: 1.12.6

_2026-12-25: retargeted from `1.12.3`; 2026-12-31: from `1.12.5` (shipped, the community rename and the mirrored heal are in it): the one production reading is still owed._

_Built (writers, 2026-12-20, `SEALED_STATE_WRITER_ENABLED`) and activated in the owner's order ([decision](../decisions/2026-12-20/the-sealed-state-writer-switches-on-after-the-floor-1-12-0.md)): the floor `1.12.0` on both estates, the switch `true` on dev (READ PASS on `1.12.1-alpha.5`, [reading](../protocols/sealed-names-slice-e1-writers.md#read-on-dev-2026-12-21-1121-alpha5-the-writers-pass)) and the literal `true` in `docker-compose.prod.yml` with the privacy policy and the register, deployed by the `1.12.1` stable (2026-12-21)._

**What remains is ONE reading on production (the lead's):** a salon rename, a COMMUNITY rename (new, 2026-12-30), a role label and a creation on a test community, server rows read-only; and on dev, a heal re-sealing a record left behind by a plaintext-only rename (`UPDATE` of the plaintext revision by hand on a dev community, then an administrator lists it). The entry is deleted when it passes. (Measured 2026-12-23: `sealed_state_records` is still empty in production, which the [mirrored heal](sealed-community-state-server-and-held-migration-1-10-5.md) addresses.)

The write path of the sealed community state ([the design](../protocols/sealed-names-slice-e1-design.md), [as built](../protocols/sealed-names-slice-e1-writers.md#e1b-as-built-2026-12-20)): `PUT` pending, distribute, `POST confirm`, a durable intent journal resumed at boot, the writers (a salon rename, a salon creation, a role label, a community creation, each `origin: authored`), the revision columns, the counter bound, and the bound on an erased minter's records (30 days).

Built 2026-12-30 (owner decisions, [heal page](../protocols/sealed-names-mirrored-heal.md)): the community rename for administrators (`PATCH workspaces/:id/name`, the bump of `plain_rev_state` and the authored record in the same gesture, [writers](../protocols/sealed-names-slice-e1-writers.md)), and the mirrored heal re-sealing a record BEHIND the plaintext (the old-client divergence, and a refused follower-tab rename over a held record). Nothing code is left here; the reading above is.

Principle 1 of [Nos principes](../../principes.md) is why it stays P1.
