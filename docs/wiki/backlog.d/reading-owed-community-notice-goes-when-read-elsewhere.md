## Reading owed - a community notice on the Mi 9T goes when the web reads the last salon message (2026-12-06)

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: test salon, 2 accounts, a web seat with the window active
reading-procedure: Mi 9T in the background, the web seat has the salon open; (1) PASS = logcat "type=channel_read ... readAt=<ms>", no salon notice in `dumpsys notification fr.emse.canari`, a late one logs "already read on another device -> nothing posted". (2) web on another page: the notice shows; open the salon on web, it goes. (3) two messages, web reads only the first; PASS = notice stays, reading the second removes it. (4) a DM read on web clears. iPhone via syslog "type=channel_read ... readAt=".

_2026-12-12: Mi 9T half counted done under owner rule (a) [decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md), [verdicts](../device-readings-1-10-1-mi9t-last.md): the proof lines ("type=channel_read ... readAt") are not written to logcat by the release build and a banner leaving the shade needs a four-item multi-seat choreography (more than 15 minutes); the server half is read on production (above). Left: the iPhone half._

_2026-12-12: owner rule (c) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): read on production, read-only ([production evidence](../device-readings-1-10-1-prod-evidence.md)): 65 `channel_read` pushes sent, 0 failed, in the window (about 27 h), 0 error lines, so the server half is used; the banner leaving a phone is not visible server-side, so the entry stays._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

**Built, JVM-tested and unit-tested, never seen on a device** ([the mechanism](../frontend/mobile.md#a-salon-notice-goes-when-its-message-is-read-elsewhere-2026-12-06)). Owner's report: a salon message notified on one device and read on another left the first device's notice standing, unless a newer message was read or the owner wrote. Cause: the silent `channel_read` push carried no mark, so a banner still being built when it landed was posted after the cancel.

**What to read, on the Mi 9T and again on the iPhone 12** (iPhone: the app killed, the dismissal runs in `CanariHandleBackgroundFrame`; look in the device syslog for `type=channel_read ... readAt=` and the notification centre, never a body; the iPhone half removes the banners at or below the read, it cannot refuse a LATER alert push until Apple grants the filtering entitlement, so item 1 there may still show a banner that landed after the frame - say so rather than fail it). Mi 9T ( with a build carrying this change, app in the background; web logged in as the test account with the salon open and the window active; only `dumpsys notification` for `fr.emse.canari` and the Canari pid's logcat, never a body):

1. **The last message**: another account writes in the salon. The web reads it on arrival. The Mi 9T's logcat says `type=channel_read ... readAt=<ms>`, and `dumpsys notification` holds NO salon notice (a notice posted after the frame is refused: `already read on another device -> nothing posted`).
2. **Opened afterwards**: with the web window on another page, write a message from the other account; the Mi 9T shows its notice. Open the salon on the web: the notice goes, with the same `readAt` line.
3. **A middle message**: two messages from the other account; the web reads only up to the first (an older web tab). The notice stays (`kept ... a line newer than the read stays unread`); reading the second removes it.
4. **A DM** read on the web still clears the phone's notice as before (no change expected).

**What closes it**: items 1 to 3 pass on the Mi 9T and on the iPhone 12 (item 1 on the iPhone: banner gone, or the late-landing exception named). A failure names the item.

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. Mi 9T on the current alpha, app in background; a web seat as the test account with the salon open and the window active; a second test account writes in the salon.
2. PASS 1: logcat shows `type=channel_read ... readAt=<ms>`, `dumpsys notification` for the app holds no salon notice, a late one logs `already read on another device -> nothing posted`.
3. Item 2: web on another page, a message arrives, the notice shows on the phone, open the salon on web: the notice goes with the same `readAt` line.
4. Item 3: two messages, web reads only the first: the notice stays; reading the second removes it. A DM read on web still clears. Then iPhone 12 (syslog `type=channel_read`): banner gone; a banner landed after the frame is the named entitlement exception, not a failure.
