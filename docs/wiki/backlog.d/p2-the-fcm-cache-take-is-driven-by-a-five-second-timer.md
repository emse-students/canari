## Reading owed - the FCM cache take runs on the native signal, the five-second timer is gone

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: Mi 9T + two dev test accounts (one sender)
reading-procedure: (1) App on screen at the PIN gate, answer a message from the shade; PASS = logcat "writeFcmCache: ok" then "the live page was told", and after unlocking the reply is in the conversation. (2) Leave during a cold-start sync, the second account sends, return mid catch-up; PASS = "[FCM_CACHE] the return to the front - refused during a catch-up, owed to its end" then "a catch-up ended with a take owed - taking the cache" and the message is in the conversation. FAIL on any 5 s periodic take line.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

**Built (1.9.0):** the 5 s `setInterval` in `ChatBackgroundService.svelte` that ran `take_fcm_cache`
while the app was on screen is deleted. The native writers tell the live page once an entry is on
disk - Android `appendFcmCacheEntry` through `MainActivity.tellPage("canari:fcm-cache")`, iOS
`CanariAppendFcmCacheEntry` through `CanariTellPage` - and the page takes the cache on that event
(`utils/chat/fcmCacheSignal.ts`), on every return to the front and at login; any take a catch-up
drain refuses (the signal's or the return's) is owed to the drain's end, and one off screen is left
to the return
([mobile](../frontend/mobile.md#the-on-screen-take-of-the-push-cache-is-signalled-never-polled-190)).
The keystore half shipped in 1.8.4-alpha.8 (read, PASS, 2026-11-30 night,
[sitting](../device-verification.md#the-readings-of-2026-11-30-night-184-alpha8-build-100800408-the-mail-connection-after-the-background-the-process-exit-line-the-suspension-the-killed-app-push-log-the-keystore-rate-the-iphone-keyboard)).
CI's `Compile Android app` proves the Kotlin compiles, nothing about it running.

**2026-12-06, `1.9.0-alpha.4` (Mi 9T, [sitting](../device-verification.md#the-readings-of-2026-12-06-190-alpha4-100900004-the-fcm-cache-signal-the-cold-start-announce-the-tab-bar-migration-199-the-floor)): the producible half PASSES.** No timer-driven take line in the on-screen window (08:18-08:20), and an off-screen write told the live page and was taken at the return (`Injection done: 1/1`, acknowledged, inside the resume). With the socket up, an on-screen write cannot be produced; the page half of that path is `fcmCacheSignal.test.ts`.

**What is left, on the Mi 9T:**

1. **The signal reaches the page at the PIN gate.** With the app on screen at the PIN gate (locked page,
   push context loaded), answer a test-account message from the shade so the reply goes out natively:
   logcat shows `writeFcmCache: ok` then `writeFcmCache: the live page was told`, and after unlocking
   the reply is in the conversation without leaving the app. If the PIN gate holds the reply on the page
   route instead (`handReplyToPage`), use a push whose decrypt straddles the return: bring the app to
   the front within the second the banner appears, and look for `the live page was told` followed by the
   page's `[FCM_CACHE] the native side wrote an entry - taking the cache`.
2. **A return during a drain.** Leave during a cold start's sync, have the second account send,
   return while that catch-up still runs: `[FCM_CACHE] the return to the front - refused during a
   catch-up, owed to its end`, then `a catch-up ended with a take owed - taking the cache`, and the
   message is in the conversation.

FAIL on any 5 s periodic take line, or an entry `writeFcmCache: ok` wrote that is not in the
conversation after the return.
