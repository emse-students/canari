### Fixed - the Rust half of a push handled by a killed Android app logged nowhere

The `[PushBG]` lines of a push in a dead app went to a no-op logger because Tauri had not started. One process logger is now installed at `JNI_OnLoad` (logcat until the log plugin's sink is attached, then that sink alone), so a normal start is unaffected ([mobile](docs/wiki/frontend/mobile.md#the-rust-half-of-a-push-in-a-killed-android-app-logs-184)).
