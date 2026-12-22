# The 1.12.1 stable ships read on the Mi 9T and dev only; the three iOS readings move to 1.12.2

Owner, 2026-12-21 evening. He asked for the `1.12.1` stable that evening. The bench iPhone could not be
read: its WebDriverAgent runner stopped answering its handshake, and a remote restart, meant to clear it,
left the phone powered off. Nobody was at the bench to press its button.

The lead put the choice to him: ship that evening with the iOS readings moved to `1.12.2`, or wait for
the phone. He chose to ship. This is an exception to the stable rule of 2026-11-20 ("read on both
phones"), taken once by the owner. It is not a new rule.

Why the exception holds:

- None of the three iOS readings is a regression.
- `credential-before-first-unlock` and `named-group-pill-picture` read FIXES of defects already present
  in `1.12.0`. If unread, they are at worst still broken, as they already are in production.
- `share-sheet-stale-alpha-tile` measures a behaviour already in the baseline.
- The App Store still reviews the build before it reaches anyone.

The three entries move to `1.12.2` and are read the day the bench iPhone is back on.

The kept-admission reading on the Mi 9T also moves to `1.12.2`, for a different reason: the rig has no
per-device proxy to withhold the API from one phone (its entry names that missing gate).

A remote `pymobiledevice3 diagnostics restart` of the bench iPhone is never a way to clear a stuck WDA.
The phone may not come back by itself. Restart the daemon, or ask the person at the bench.

How the four entries are carried:

- `plan.mjs` keeps every `Reading owed - ` entry on the earliest version, so a reading cannot simply be
  re-targeted.
- The four entries are therefore titled `P2 - Reading deferred to 1.12.2 ...` and target `1.12.2`, so
  gate 9 passes for `1.12.1`.
- **The day `1.12.1` ships, they get back their `Reading owed - ` title.** `1.12.2` is then the earliest
  version, and gate 9 holds `1.12.2` until they are read.
