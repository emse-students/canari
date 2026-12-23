## P2 - Visual diff: the first picture after the PIN unlock still never answers on a phone launch

target: 1.12.3

Cause NOT proven; read [the evidence](../frontend/demo-mode.md#the-stall-survived-the-quiet-flags-and-the-chrome-tail-named-nothing-2026-12-23). The quiet flags of #5216 did not remove the stall (#5229's run, three launches), and the Chrome tail was only D-Bus noise, no dead process. `--run-all-compositor-stages-before-draw` is now dropped (the table's first row). Owed: delete this entry once about ten consecutive `Visual diff - shoot` runs pass; if one stalls again with neither flag nor ML services in play, the cause is the software capture itself (try a non-headless-shell Chrome or `--use-angle=swiftshader`), never a longer timeout or a blind retry.
