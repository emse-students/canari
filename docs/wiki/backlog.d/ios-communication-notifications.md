## P2 - Reading owed - iPhone message banners as communication notifications: one iPhone reading owed, the sign-out row (2026-11-21)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built (owner, 2026-11-21): the notification extension donates an incoming `INSendMessageIntent` and redraws each DM and group banner from it ([mobile](../frontend/mobile.md#communication-notifications-owner-2026-11-21)). Read on the iPhone 12 (alpha.4, alpha.6): rows 1-5 PASS, row 7 closed. Left: row 6, after a sign-out a push still delivered draws the PLAIN banner (`reason=no-account-context`); its second half failed on alpha.6 (the share sheet kept offering the previous account's sender, tracked in [its own entry](p2-the-share-sheet-still-offers-the-previous-account-s-sender-after-a-sign-out.md)), and its first half is only reachable through row 7's offline gesture. Noise to rule out: on a phone restarted and not yet unlocked a push must skip with `reason=no-account-context`; a `WARN` on every push is a defect to fix before the stable.
