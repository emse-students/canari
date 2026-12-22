## P1 - Sealed community state: E3 and E4, the server stops and the held migration

target: 1.12.3

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P1 - sealed community state, slice E3: the server stops accepting and serving the plaintext


_2026-12-14: split per step from [slice E1](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01) (owner, E3 follows E2 behind a floor)._

The server refuses the plaintext community and channel names and slug and stops serving them, behind the version floor that carries E2 (the [floor rule](../protocols/sealed-names.md) as for slice C). Needs E2 shipped one stable earlier.

### P1 - sealed community state, slice E4: the held migration nulling the names and the slug, and the slug's index


_2026-12-14: split per step from [slice E1](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01) (owner, E4 follows E3)._

The held migration nulls `channel_workspaces.name`, `channel_workspaces.slug` and `channels.name` and drops the slug's unique index, with a before and after count, one stable after E3 (a rollback target must serve no plaintext). Held (`-- canari:hold-for-owner`): its approval line is merged by the owner or by the lead under the 2026-11-03 delegation, and the counts are read on dev first, then on production by a read-only measure (as slice D's was).
