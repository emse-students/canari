## P3 - The dev and test MiConnect stacks run the in-app-browser gate

target: 1.10.3

The in-app-browser gate (owner decision of 2026-11-25, [decisions](../decisions/owner-decisions-of-2026-11-25.md),
mechanism: [leaving-in-app-browsers](../frontend/leaving-in-app-browsers.md)) is built, shipped in all
six sites and live in production. The production gate's log route was recopied and reloaded on
2026-12-13 (10:57Z, no outage), and the log line now reads `[leave-iab] interstitial served
site=miconnect app=instagram route=/application`.

**What is left:** the dev and test stacks' `gate absent` rows of
`infrastructure/deploy/image-drift-known.txt` (until 2026-12-31) leave when those stacks run the gate;
the date moves only with a reason written here. Delete this entry when the rows are gone.
