## Reading owed - the FCM cache take runs on the native signal, the five-second timer is gone

target: 1.9.0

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

**The reading that closes it, on the Mi 9T (the `1.9.0` alpha that carries it, `adb install -r`):**

1. **No clock.** App on screen, idle 3 minutes, `adb logcat` plus the page log: no
   `take_fcm_cache` / `[FCM_CACHE]` line at all while nothing is written (before: a take every 5 s).
2. **The signal reaches the page and the take follows.** With the app on screen at the PIN gate
   (locked page, push context loaded), answer a test-account message from the shade so the reply
   goes out natively: logcat shows `writeFcmCache: ✓` then `writeFcmCache: the live page was told`,
   and after unlocking the reply is in the conversation without leaving the app. If the PIN gate
   holds the reply on the page route instead (`handReplyToPage`), use a push whose decrypt
   straddles the return: send from the second account, bring the app to the front within the
   second the banner appears, and look for `the live page was told` followed by the page's
   `[FCM_CACHE] the native side wrote an entry - taking the cache`.
3. **Off screen is the return's.** With the app in the background, a push writes the entry
   (`no live page` or `the live page was told` then `[FCM_CACHE] ... off screen - the return takes it`),
   and the message is in the conversation at the return, before the socket's catch-up.

4. **A return during a drain.** Leave during a cold start's sync, have the second account send,
   return while that catch-up still runs: `[FCM_CACHE] the return to the front - refused during a
   catch-up, owed to its end`, then `a catch-up ended with a take owed - taking the cache`, and the
   message is in the conversation.

FAIL on any 5 s periodic take line, or an entry `writeFcmCache: ✓` wrote that is not in the
conversation after the return.
