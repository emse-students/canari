## Reading owed - the Rust half of a push in a killed Android app logs

target: 1.8.4

Built and unit-tested on the host (the logger's routing), never run on a device: the Android-only wiring (`JNI_OnLoad`, the split plugin in `setup`) compiles on CI only ([mobile](../frontend/mobile.md#the-rust-half-of-a-push-in-a-killed-android-app-logs-184)).

1. **A normal start still starts, on the Mi 9T.** Install, open the app, sign in: **passes when** the app starts as before, `adb logcat` shows `[Path] app_data_dir = ...` and `[LOG] the plugin's sink took over from logcat` (the line this reading keys on), and a line is written ONCE (not twice) in logcat.
2. **The killed-app push.** `adb shell am force-stop fr.emse.canari`, send a message from another account on dev, `adb logcat | grep PushBG` (in logcat only: the exported in-app log never carries a killed-app Rust line): **passes when** the `[PushBG]` lines of the Rust half are present (they were absent from every such reading before). Repeat with a re-admission Welcome and read the `[BG_JOIN]` line.
