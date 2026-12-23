## P2 - Visual diff: the first picture after the PIN unlock still never answers on a phone launch

target: 1.12.3

Cause NOT proven; read [the evidence](../frontend/demo-mode.md#the-stall-survived-the-quiet-flags-and-the-chrome-tail-named-nothing-2026-12-23). The quiet flags of #5216 did not remove the stall (#5229's run, three launches), and the Chrome tail was only D-Bus noise, no dead process. `--run-all-compositor-stages-before-draw` is dropped since #5235 (merged 2026-12-23 16:08 UTC).

**Count (2026-12-23, 22:00 UTC, `gh run view <id> --json jobs`):** 8 `Visual diff - shoot` jobs ended `success` on runs carrying the fix, none stalled or failed (runs 51372257721, 51379349647, 51385679614, 51391186567, 51398472139, 51400284436, 51401309624, 51443870987); the others were `skipped` (path filter) or `cancelled` by a newer push. Two more passes close it.

Owed: delete this entry once about ten consecutive `Visual diff - shoot` runs pass; if one stalls again with neither flag nor ML services in play, the cause is the software capture itself (try a non-headless-shell Chrome or `--use-angle=swiftshader`), never a longer timeout or a blind retry.
