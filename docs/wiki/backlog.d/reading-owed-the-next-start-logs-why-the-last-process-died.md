## Reading owed - the next start logs why the last process died

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built and JVM-tested for the line itself, never run on a device ([mobile](../frontend/mobile.md#how-the-last-process-ended-is-written-at-the-next-start)).

**On the Mi 9T (Android 11+):** (1) with the app on screen, `adb shell am force-stop fr.emse.canari` (or swipe it away from Recents), reopen it, export the in-app log: **passes when** one `[NATIVE_PUSH] ... [PROCESS_EXIT] the previous process ended at ...: reason=user-stopped` (or `user-requested`) line is present, at `I`, and a second cold start without a new death adds none. (2) `adb shell am kill fr.emse.canari` while it is in the background, reopen: `reason=other`/`signaled` at importance `cached`, at `I`, never `W`. (3) Read the line again after the next on-screen death the owner reports: it names the cause the `[APPLOG] ... ended while on screen` line could not.


**2026-11-30 night, `1.8.4-alpha.8` ([sitting](../device-verification.md#the-readings-of-2026-11-30-night-184-alpha8-build-100800408-the-mail-connection-after-the-background-the-process-exit-line-the-suspension-the-killed-app-push-log-the-keystore-rate-the-iphone-keyboard)).** Items 1 and 2: PASS. `am force-stop` and reopen: one `[PROCESS_EXIT] ... reason=user-requested importance=foreground-service` at `I`, in logcat and then in the in-app log; the next cold start (after an `am kill`) added exactly one line for its own death (`reason=user-requested importance=cached`, `I`) and repeated none. **The text above is wrong on the names:** on this phone (Android 16) both `am force-stop` and `am kill` read `user-requested` (`user-stopped` is `am stop-user`), and `am kill` never read `other` or `signaled`. **Still owed:** item 3, the line after a real on-screen death the owner reports.
