## P3 - A removed device replays the commits it missed and is answered 403, read as a replay error (CC-2, 1.4.1 dev campaign, 2026-10-25)

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.9.2`, shipped)._

_2026-12-09: retargeted from `1.9.2` (shipped 2026-12-09)._

The throw is now typed: `fetchCommitsSince` raises `NotAGroupMemberError` on a 403 (`mlsDeliveryApi.ts`). Owed: carry it to the `epoch-gap` arm of `setupMessageHandler.ts`, which still logs `[GAP] replay error ...` and keeps the gap clock running toward rung 2; hand it to `retireIfEvicted` instead, gated on the server's own eviction evidence (not the status alone; `ExclusionsRefusedError` records that trap). Not built.
