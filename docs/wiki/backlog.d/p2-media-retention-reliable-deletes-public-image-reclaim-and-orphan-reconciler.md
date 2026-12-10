## P2 - Media retention: reliable deletes, public-image reclaim, orphan reconciler

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

In flight (pull request 4658), ships in `1.10.0` with every deletion switch off by default; a switch is flipped only after a pass on dev ([decisions](../decisions/owner-decisions-of-2026-12-09.md), item 9). The dev pass is its reading entry, `reading-owed-media-reclaim-dev-run-then-flip-the-switches`, added by that pull request. Deleted when the switches are flipped.
