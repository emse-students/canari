## Reading owed - a text and an image sent on the iPhone after a night in the background (2026-11-30)

target: 1.10.1
reading-bucket: E
reading-when: now
reading-fixtures: iPhone 12 account, a peer web seat
reading-procedure: Background the iPhone tonight (Home; do not launch or terminate; `ios.mjs state` reads 2); in the morning send a text and an image in a DM and export the app log; PASS = both delivered without error. Items 2-3 already passed twice; item 4 (an [idbConnection.closedBySystem] or [.reopen] line) gave no signal on two nights: if night 3 gives none, record "no signal" and close on items 2-3 (lead's decision).

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

**Built and tested, never run on a device** ([offline-and-weak-network](../frontend/offline-and-weak-network.md#1310-a-connection-the-system-closed-is-reopened-2026-11-30)). A 1.8.3 iPhone log showed iOS closing the WebView's IndexedDB connections after about 8 h in the background; every text then stayed "En attente" (the send ratchet's count could not commit) and every image was handed back to the composer, until a cold start. Every IndexedDB store now opens through `IdbConnection`, which drops a closed connection and reopens it once; vitest proves it on `fake-indexeddb`, which is not WebKit.

**What to read, on the iPhone 12** (a build carrying the fix, the app signed in on a test account):

1. Leave the app in the BACKGROUND overnight (not terminated: swiped away is a cold start and proves nothing).
2. In the morning, bring it to the front and send a text in a DM: it leaves at once, the bubble passes "En attente" to sent, the peer receives it.
3. Send an image in the same conversation: it is queued and delivered, never handed back to the composer with "Echec de l'envoi du media".
4. Export the app log: a `[idbConnection.closedBySystem]` or `[idbConnection.reopen]` line names the database reopened; no `InvalidStateError` line follows it.

**What closes it**: items 2 and 3 pass. Item 4 says which of the two signals the system gave; neither appearing means the night did not close the connection, and the reading is taken again.

**2026-12-01, phones lane: NOT PRODUCIBLE tonight, the clock is started.** The iPhone 12 (`1.8.5-alpha.3`, build `100800503`, signed in on a bench account) was put in the BACKGROUND (Home, WDA state 2 = suspended) at 23:28 local, 2026-12-01, and left as is. Item 1 needs about 8 h of it; the morning lane reads items 2 to 4 from there (check first with `bun tools/ios-device/ios.mjs state`: 2 means it was never terminated).

**2026-12-02 morning, iPhone 12 (`1.8.5-alpha.3`): items 2 and 3 NOT TAKEN, item 4 reads "neither signal"** ([readings](../device-verification.md#the-phone-readings-of-2026-12-02-morning-185-alpha5-video-metadata-the-admin-dot-the-solved-minesweeper-summary-the-iphone-push)). The app had spent the night suspended (ring gap 23:28 to 08:16, 8 h 48 min); one bring-to-front logged no `idbConnection` line and no error in the next two minutes, but the lane terminated the app before sending the text and the image. The reading is taken again: the app is in the background since about 08:23 on 2026-12-02 and must not be launched or terminated before the send.


**2026-12-03, iPhone 12 on `1.8.5-alpha.3`, 15 h 39 min suspended, same process: items 2 and 3 PASS, item 4 neither signal** ([sitting](../device-verification.md#the-iphone-readings-of-2026-12-03-185-alpha3-after-a-night-then-testflight-185-alpha6-the-overnight-send-the-video-metadata-the-admin-dot-a-push)). The text left in 0.5 s and the image in 1.6 s, both delivered to the peer, with no error line; the ring holds no `idbConnection` line and no `InvalidState`, so for the second night running iOS did not close the connection and the fix was not exercised. Closes only when a night yields one of the two signals.
