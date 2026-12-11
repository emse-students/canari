## P2 - iPhone: every message push after a sign-out logs an ERROR line in the notification extension (2026-12-11)

target: 1.10.1

Read on the iPhone 12 (TestFlight 1.10.1-alpha.3, the newest TestFlight offered; row in [the iPhone readings of 2026-12-11](../device-readings-1-10-1-iphone-b2.md)). After a sign-out, a DM and a group message still delivered by push draw the PLAIN banner and the extension logs the reason once per push (`push_context invalid: baseUrl missing` then `communication style skipped reason=no-account-context`, both NOTICE): that half PASSES. What fails is the noise criterion ("no WARN on every push"): on EVERY such push the extension also logs at ERROR `[CanariNSE] ERROR a message notification with no push context names no recipient - a quick reply on it is refused, visibly` (`NotificationService.swift`, the `else` of `if let recipient = ctx?.userId`). A signed-out phone receiving a push is an expected state, and a line its reader learns to skip hides the next defect (CLAUDE.md, noise rule).

**Fix.** The state is already named by the `no-account-context` line: log the missing recipient once with that reason (and keep the refusal of a quick reply on a banner with no `recipientId`, [mobile](../frontend/mobile.md)), or drop the ERROR line when `ctx` is nil for a known sign-out. Do not demote a real failure: the ERROR stays for a context that EXISTS but names no user. Cover the branch in the extension tests that exist for the context shapes, and prove it with a mutation.

**Left after the fix (one gesture, owed to the verification of this entry):** lock the phone after a restart before first unlock and send once; PASS = skipped once with `reason=no-account-context`, no ERROR or WARN. It was NOT taken on 2026-12-11 (it needs a temporary device passcode and a restart).

Built (owner, 2026-11-21): the notification extension donates an incoming `INSendMessageIntent` and redraws each DM and group banner from it ([mobile](../frontend/mobile.md#communication-notifications-owner-2026-11-21)). The share-sheet half of the sign-out row stays with [its own entry](p2-the-share-sheet-still-offers-the-previous-account-s-sender-after-a-sign-out.md).
