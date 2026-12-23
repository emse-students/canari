## P2 - Visual diff: the first picture after the PIN unlock still never answers on a phone launch

target: 1.12.3

Cause NOT proven; read [the evidence](../frontend/demo-mode.md#what-the-first-failure-with-the-evidence-showed-2026-12-23) first. The 2026-12-23 change quiets Chrome's background ML services (the only work seen at the stall) and filters the page's console out of the Chrome log tail. Owed: delete this entry once about ten consecutive `Visual diff - shoot` runs pass; if one stalls again, its Chrome tail now names the dead process and the next fix is the table's first row (drop `--run-all-compositor-stages-before-draw`). Never a longer timeout or a blind retry.
