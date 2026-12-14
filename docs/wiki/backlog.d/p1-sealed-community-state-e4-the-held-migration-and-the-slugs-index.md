## P1 - sealed community state, slice E4: the held migration nulling the names and the slug, and the slug's index

target: 1.10.5

_2026-12-14: split per step from [slice E1](p1-sealed-community-state-slice-e.md) (owner, E4 follows E3)._

The held migration nulls `channel_workspaces.name`, `channel_workspaces.slug` and `channels.name` and drops the slug's unique index, with a before and after count, one stable after E3 (a rollback target must serve no plaintext). Held (`-- canari:hold-for-owner`): its approval line is merged by the owner or by the lead under the 2026-11-03 delegation, and the counts are read on dev first, then on production by a read-only measure (as slice D's was).
