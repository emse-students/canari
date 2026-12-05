## P2 - The FCM cache take is driven by a five-second timer

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

`ChatBackgroundService.svelte` polls `take_fcm_cache` every `FCM_POLL_INTERVAL = 5_000` ms on the phones; each take reads the install's cache key (`native_cache.rs` `app_cache_key`), and `keystore_bridge.rs` logs `[KEYSTORE] retrieve_device_key: unattended read (no biometric sheet)` at debug on EVERY read - one line every five seconds, all day (Mi 9T logcat, 2026-11-30). `app_cache_key` already reports only transitions (`KeyPresence`); the bridge line does not. Two defects: a clock decides when a push's cache is injected (CLAUDE.md: never from a clock), and a line repeated every five seconds is noise. **The fix:** the FCM service signals the page when it WRITES the cache (an event through the existing native-to-page bridge), and the take runs on that event and on resume; meanwhile the per-read keystore line goes (transitions only, like `KeyPresence`). Not fixed with the mail cold-start fix (1.8.4-alpha.7) to keep that pull request to its defect.

**The keystore half is done (1.8.4-alpha.8):** `take_fcm_cache` reads the key only when `fcm_cache_waiting` finds an entry or an unacknowledged take (or the once-per-process legacy pass is owed), so an empty take - nearly every one - reads nothing and logs nothing ([mobile](../frontend/mobile.md)). What remains is the timer: the take still runs every 5 s on screen, now a directory check, and the event above still owes its place.


**2026-11-30 night, `1.8.4-alpha.8`: the keystore half READ, PASS ([sitting](../device-verification.md#the-readings-of-2026-11-30-night-184-alpha8-build-100800408-the-mail-connection-after-the-background-the-process-exit-line-the-suspension-the-killed-app-push-log-the-keystore-rate-the-iphone-keyboard)).** `alpha.7` logged `[KEYSTORE] retrieve_device_key: unattended read` every 5 s (46 lines in 3 min 45 s); `alpha.8`, after the 5 reads of the start (inside 1.5 s), logged none over a 3 min 14 s on-screen window and nothing in the next 20 minutes but the two reads of a mail-watch start. What remains of this entry is the timer.
