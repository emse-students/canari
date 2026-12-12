## Reading owed - media load priority: scroll back through a conversation with several videos on a phone

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: bench account, peer web seat, clips (one over 6 MB)
reading-procedure: Send 3-4 clips from a web seat, force-stop and relaunch the Mi 9T, follow logcat for [request-gate], scroll up; PASS = photos on screen draw before any clip, never more than one clip body downloading, a clip over 6 MB shows size and a play button and loads only on tap, a cached clip loads by itself, a far scroll logs "abandoned by its last holder".

_2026-12-12: owner rule (b) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the iPhone half is dropped (the request gate is web logic, read on the Mi 9T)._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built 2026-12-06 ([media-service](../services/media-service.md#loading-order-what-the-gate-decides-when-a-conversation-scrolls-2026-12-06)): the media gate orders by visibility, distance, class and size, holds a slot to the end of the body, and a video over 6 MB waits for a tap. The numbers in the pull request come from a synthetic link; what is owed is the real one.

The reading that closes it: on the Mi 9T, over the dev conversation with several videos and photos, scroll up from the bottom. Photos on screen appear before any clip; at most one clip downloads at a time (log: `[request-gate]`); a clip over 6 MB shows its size and a play button, and a tap loads it; a clip already seen (cached) loads by itself; scrolling far past a row whose clip is still on its way logs `abandoned by its last holder`. Also read the tap button's look on the web and on the iPhone.

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. Mi 9T: `adb install -r` the current dev alpha (data kept), sign in on a bench account and open a dev conversation holding several videos and photos (send 3-4 clips from a web seat, at least one over 6 MB, if none exists).
2. Force-stop and relaunch, open the conversation, follow the app log or `adb logcat` for `[request-gate]`, scroll up from the bottom.
3. PASS: photos on screen draw before any clip; never more than one clip body downloading at once; a clip over 6 MB shows its size and a play button and loads only on tap; an already-cached clip loads by itself; scrolling far past a row whose clip is mid-download logs `abandoned by its last holder`.
4. Glance at the tap button on the web and the iPhone for look only.
