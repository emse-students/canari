## P2 - Reading owed - iPhone: every message push after a sign-out logs an ERROR line in the notification extension (2026-12-11)

target: 1.10.1
reading-bucket: E
reading-when: now
reading-fixtures: iPhone 12, 2 test accounts, pymobiledevice3 syslog
reading-procedure: Sign out the test account, send a DM and a group message from a second account so a push is still delivered; PASS = plain banner with no reply button and syslog reason=no-account-context, no WARN and no ERROR on any push. Lock after a restart before first unlock and send once; PASS = skipped once with the same reason, no ERROR or WARN.

Read on the iPhone 12 (TestFlight 1.10.1-alpha.3, the newest TestFlight offered; row in [the iPhone readings of 2026-12-11](../device-readings-1-10-1-iphone-b2.md)). After a sign-out, a DM and a group message still delivered by push draw the PLAIN banner and the extension logs the reason once per push (`push_context invalid: baseUrl missing` then `communication style skipped reason=no-account-context`, both NOTICE): that half PASSES. What fails is the noise criterion ("no WARN on every push"): on EVERY such push the extension also logs at ERROR `[CanariNSE] ERROR a message notification with no push context names no recipient - a quick reply on it is refused, visibly` (`NotificationService.swift`, the `else` of `if let recipient = ctx?.userId`). A signed-out phone receiving a push is an expected state, and a line its reader learns to skip hides the next defect (CLAUDE.md, noise rule).

**Fix.** The state is already named by the `no-account-context` line: log the missing recipient once with that reason (and keep the refusal of a quick reply on a banner with no `recipientId`, [mobile](../frontend/mobile.md)), or drop the ERROR line when `ctx` is nil for a known sign-out. Do not demote a real failure: the ERROR stays for a context that EXISTS but names no user. Cover the branch in the extension tests that exist for the context shapes, and prove it with a mutation.

**Left after the fix (one gesture, owed to the verification of this entry):** lock the phone after a restart before first unlock and send once; PASS = skipped once with `reason=no-account-context`, no ERROR or WARN. It was NOT taken on 2026-12-11 (it needs a temporary device passcode and a restart).

**Built 2026-12-11 (reading owed: restart-before-first-unlock and the sign-out row show NO ERROR).** The iPhone reading of alpha.3 found the extension logging `ERROR a message notification with no push context names no recipient` on every signed-out push. Cause: `NotificationService.swift` stamped the quick-reply category on every DM and group banner, then accused the missing `recipientId` even when `loadPushContext` had answered nil, the expected signed-out state. Now a nil context stamps no category (a plain banner, no reply button, nothing refused later) and the ERROR is kept only for a context that exists but names no user. `iosCommunicationNotifications.test.ts` pins both branches.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On the iPhone 12 (TestFlight alpha), with `pymobiledevice3` syslog live, sign out of the test account in the app.
2. From a second test account send a DM and a group message so a push is still delivered to the signed-out device.
3. PASS: the banner is the PLAIN one and the syslog says `reason=no-account-context`; no `WARN` and no `ERROR` on any push, and no reply button on the banner. Then lock the phone after a restart before first unlock and send once more: the push skips with the same reason, once, no ERROR or WARN.
4. Record the result; the share-sheet half stays with its own entry.

Background (owner, 2026-11-21): the notification extension donates an incoming `INSendMessageIntent` and redraws each DM and group banner from it ([mobile](../frontend/mobile.md#communication-notifications-owner-2026-11-21)). The share-sheet half of the sign-out row stays with its own entry (entry deleted 2026-12-12).

_2026-12-12, [iPhone final sitting](../device-readings-1-10-1-iphone-final.md): NOT taken. The bench iPhone was signed in as the account the other bench seats share, so this row needs the sign-out and a fresh PIN sign-in cycle; it stays owed on the iPhone and is the one iOS-native reading of this sitting left open._
