## Reading owed - the Rust half of a push in a killed Android app logs

target: 1.8.5

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built and unit-tested on the host (the logger's routing), never run on a device: the Android-only wiring (`JNI_OnLoad`, the split plugin in `setup`) compiles on CI only ([mobile](../frontend/mobile.md#the-rust-half-of-a-push-in-a-killed-android-app-logs-184)).

1. **A normal start still starts, on the Mi 9T.** Install, open the app, sign in: **passes when** the app starts as before, `adb logcat` shows `[Path] app_data_dir = ...` and `[LOG] the plugin's sink took over from logcat` (the line this reading keys on), and a line is written ONCE (not twice) in logcat.
2. **The killed-app push.** `adb shell am force-stop fr.emse.canari`, send a message from another account on dev, `adb logcat | grep PushBG` (in logcat only: the exported in-app log never carries a killed-app Rust line): **passes when** the `[PushBG]` lines of the Rust half are present (they were absent from every such reading before). Repeat with a re-admission Welcome and read the `[BG_JOIN]` line.


**2026-11-30 night, `1.8.4-alpha.8` ([sitting](../device-verification.md#the-readings-of-2026-11-30-night-184-alpha8-build-100800408-the-mail-connection-after-the-background-the-process-exit-line-the-suspension-the-killed-app-push-log-the-keystore-rate-the-iphone-keyboard)).** Item 1: PASS (`[LOG] the plugin's sink took over from logcat`, `[Path] app_data_dir`, no line written twice). Item 2, with `am kill` instead of `am force-stop` (Android delivers no FCM to a stopped app, and the mail watch's foreground service keeps the process alive, so the watch had to be switched off to kill it): the push started the process and logcat carries its Rust lines (`[PushText] locale tag`, `[mls_core::state] load_or_create`), none of which any killed-app push logged before. **Not read:** the literal `[PushBG]` string (a plain text push reaches no `[PushBG]` branch; those are debug sites on the key-based and control paths) and the re-admission Welcome with its `[BG_JOIN]` line. Reword item 2 to name `[PushText]` / `[mls_core::state]` and `am kill`, and keep the Welcome case owed.
