## P2 - Reading owed - iPhone keyboard inset: three readings still owed on the bench iPhone 12 (2026-11-24)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

The defect is fixed and read PASS (#4058, #4325): the shell is the one authority over the keyboard's room ([mobile](../frontend/mobile.md#the-window-layout-the-keyboard-and-the-orientation-lock), [sitting](../device-verification.md#the-readings-of-2026-11-30-night-184-alpha8-build-100800408-the-mail-connection-after-the-background-the-process-exit-line-the-suspension-the-killed-app-push-log-the-keystore-rate-the-iphone-keyboard): 16 rises clean, items 1-3 PASS). Three readings stay, on the bench iPhone 12, none of them a regression:

1. **Rotation with the keyboard up** (portrait to landscape and back, in a DM): no `a second keyboard inset`, `the layout viewport left the shell's frame` or `outlived its frame` line, the composer on the keyboard in both orientations. The driver cannot rotate (WDA answers `Unable To Rotate Device`), so this needs a finger at the bench.
2. **A fast focus then blur**: tap the composer and, before the keyboard has finished rising, tap the thread - five times. The page ends full height each time, no blank band, the same lines absent. The driver's touch sequences raised no keyboard event, so the hand-off was not exercised: a real finger.
3. **A field focused in an `.app-layout` sheet still sliding in** (Messages > New discussion): the main page behind does not shift and no `the main page shifted` WARN is logged. A driver tap costs about 780 ms and the sheet has settled by then.

Then this entry is deleted.
