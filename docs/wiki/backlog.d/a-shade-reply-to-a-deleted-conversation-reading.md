## Reading owed - The Mi 9T reading of a shade reply to a deleted conversation is owed

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: Mi 9T on a test account, 1 peer web seat
reading-procedure: Force-stop the app, peer sends, banner shows; airplane mode via adb, type the inline reply; delete the conversation from another seat; restore network; PASS = conversation back as "Deleted conversation" with the reply as a failed bubble, Delete works, logcat names the adoption; a conversation deleted before the build leaves no mark.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

Built 2026-11-26: a conversation the member deleted is recorded (`deleted_conversations`), and a reply
typed in the notification shade for it is adopted as a failed bubble with Delete in a recreated
`removed` conversation ([mobile](../frontend/mobile.md)), where it used to
stay native for good. Owner decision of 2026-11-22 ([decisions](../decisions/owner-decisions-of-2026-11-22.md), item 7).

**Closing reading.** On the Mi 9T: kill the app, receive a message, type a reply in the shade WITHOUT
sending it from the background (airplane mode), delete the conversation in the app before the page adopts
the line, then return: the conversation is back as "Deleted conversation" with the reply failed and
Delete working. A conversation deleted before this build leaves no mark and its line still waits.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T): NOT taken.** It needs the app killed and airplane mode, which this lane may not do.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev, with the Mi 9T signed in on a test account and a conversation with a second test account, force-stop the app (`adb shell am force-stop fr.emse.canari`), send a message from the peer and wait for the shade banner.
2. Switch on airplane mode over adb, type a reply in the banner's inline reply and send it (it stays unsent natively), then delete the conversation from the app before the page adopts the line (reopen the app, delete, or delete from another seat).
3. Restore the network and return to the app. PASS: the conversation is back as "Deleted conversation" with the reply as a failed bubble and Delete working; the logcat names the adoption.
4. Also confirm the negative: a conversation deleted before the build leaves no mark and its line still waits (record as such, not a failure).
