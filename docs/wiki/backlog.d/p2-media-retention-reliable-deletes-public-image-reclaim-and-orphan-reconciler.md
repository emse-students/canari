## P2 - Media retention: reliable deletes, public-image reclaim, orphan reconciler

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

The code shipped in `1.10.0` (pull request 4658) with every deletion switch off by default; what is owed is the flip, and the [pre-flip checklist](p2-media-delete-pre-flip-checklist-before-any-media-switch-is-flipped.md) lands first; a switch is flipped only after a pass on dev ([decisions](../decisions/owner-decisions-of-2026-12-09.md), item 9). The dev pass is its reading entry, `reading-owed-media-reclaim-dev-run-then-flip-the-switches`, added by that pull request. Deleted when the switches are flipped.
