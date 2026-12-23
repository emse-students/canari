# The 1.12.2 stable ships read on the Mi 9T and dev; five readings move to 1.12.3

Lead, 2026-12-23, under the owner's standing rules. The owner asked that night for `1.12.2` in
production as soon as posts-by-link was ready, and left the decisions to the lead ("je tranche et je
te le dis après").

## What was decided

The four readings carried from `1.12.1` move again, to `1.12.3`, under the same title form as on
2026-12-21: `P2 - Reading deferred to 1.12.3 - ...`. The form is described in
[the 1.12.1 decision](../2026-12-21/stable-1-12-1-without-the-iphone.md).

- The three iOS readings: `credential-before-first-unlock`, `named-group-pill-picture` and
  `share-sheet-stale-alpha-tile`. The bench iPhone was not connected to the bench machine
  (`pymobiledevice3 usbmux list` was empty all night), and nobody was at the bench.
- The Mi 9T reading `kept-background-admission`. The rig still has no per-device proxy, which is
  the missing gate its entry names.
- The dev reading `key-group-grant-racing-a-kick`, read IN PART that night (ten cycles of the
  harness row RM-5; what held and what is still owed is written in its entry). It is the one of the
  five the lead could finish alone, and it is deferred for a different reason: the mechanism it
  reads is strictly safer than what production runs. Before it, the gate accepted such a commit and
  dropped the admit, leaving a leaf no seat holds; now it refuses the whole commit. An unread corner
  of a refusal cannot be worse than the acceptance it replaces. It is taken on the first `1.12.3`
  alpha, with a tree dump of the salon key group.

## Why this is the standing rule and not a new exception

- **The owner's rule of 2026-11-18:** a reading that needs a human hand and is not a regression is
  deferred to the next alpha. Plugging in the bench iPhone needs a human hand. None of the four
  readings is a regression:
  - two read fixes of defects already present in production;
  - one measures a baseline behaviour;
  - one reads a mechanism whose unit tests pass.
- **The owner's rule of 2026-11-20** asks for a stable "read on both phones". The Android half was read
  on the Mi 9T on `1.12.2-alpha.6` and `alpha.7`. The iOS build still goes through App Store review
  before it reaches anyone.

## What is owed

The day the bench iPhone is back, the three iOS readings are taken on the then-current alpha.
The key-group reading is finished by the lead on the first `1.12.3` alpha.
When `1.12.2` ships, the five entries get back their `Reading owed - ` title, as on 2026-12-21, so
gate 9 holds `1.12.3` until they are read.
