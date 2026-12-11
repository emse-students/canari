## P2 - Reading owed - iPhone message banners as communication notifications: one iPhone reading owed, the sign-out row (2026-11-21)

target: 1.10.1
reading-bucket: E
reading-when: now
reading-fixtures: iPhone 12, 2 test accounts, pymobiledevice3 syslog
reading-procedure: Sign out the test account, send a DM and a group message from a second account so a push is still delivered; PASS = plain banner and syslog reason=no-account-context, no WARN on every push. Lock after a restart before first unlock and send once; PASS = skipped once with the same reason, not a WARN.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built (owner, 2026-11-21): the notification extension donates an incoming `INSendMessageIntent` and redraws each DM and group banner from it ([mobile](../frontend/mobile.md#communication-notifications-owner-2026-11-21)). Read on the iPhone 12 (alpha.4, alpha.6): rows 1-5 PASS, row 7 closed. Left: row 6, after a sign-out a push still delivered draws the PLAIN banner (`reason=no-account-context`); its second half failed on alpha.6 (the share sheet kept offering the previous account's sender, tracked in [its own entry](p2-the-share-sheet-still-offers-the-previous-account-s-sender-after-a-sign-out.md)), and its first half is only reachable through row 7's offline gesture. Noise to rule out: on a phone restarted and not yet unlocked a push must skip with `reason=no-account-context`; a `WARN` on every push is a defect to fix before the stable.

**Built 2026-12-11 (reading owed: restart-before-first-unlock and the sign-out row show NO ERROR).** The iPhone reading of alpha.3 found the extension logging `ERROR a message notification with no push context names no recipient` on every signed-out push. Cause: `NotificationService.swift` stamped the quick-reply category on every DM and group banner, then accused the missing `recipientId` even when `loadPushContext` had answered nil, the expected signed-out state. Now a nil context stamps no category (a plain banner, no reply button, nothing refused later) and the ERROR is kept only for a context that exists but names no user. `iosCommunicationNotifications.test.ts` pins both branches.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On the iPhone 12 (TestFlight alpha), with `pymobiledevice3` syslog live, sign out of the test account in the app.
2. From a second test account send a DM and a group message so a push is still delivered to the signed-out device.
3. PASS: the banner is the PLAIN one and the syslog says `reason=no-account-context`; no `WARN` and no `ERROR` on any push, and no reply button on the banner. Then lock the phone after a restart before first unlock and send once more: the push skips with the same reason, once, no ERROR or WARN.
4. Record the result; the share-sheet half stays with its own entry.
