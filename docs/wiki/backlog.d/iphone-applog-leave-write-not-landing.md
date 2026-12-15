## P2 - iPhone in-app log: the leave-screen write does not land while backgrounded

target: 1.11.1

**Defect, measured 2026-12-15 on the bench iPhone 12 (`1.10.3-alpha.7`, build 101000307)** by pulling the log over house_arrest (`tools/ios-device/applog.mjs`, [mobile](../frontend/mobile.md#the-in-app-log)). The reading of the `holdWhileLeaving('applog')` background task FAILED:

- After use (tab taps logging `[API]` lines), home pressed at T: the on-disk log ends 40-60 s BEFORE T and stays there at +3 s, +16 s, +36 s and +70 s while the app is backgrounded.
- The missing lines, the leave-screen `[LIFECYCLE]` and `[APPLOG]` ones stamped at T included, reach disk only at the NEXT launch.
- After an idle boot (no taps) the home line was on disk at +3 s: the loss follows pending lines, not the screen edge.

**Finding.** The ring is IndexedDB, written by WKWebView's WebContent process, which iOS suspends independently of the app process's background task: the hold keeps the native process alive, not the process that holds the transaction. The write freezes mid-flight and completes on resume; a jetsam while suspended loses it (the 12-minute loss seen earlier).

**Fix, built** ([mobile](../frontend/mobile.md#the-in-app-log)): the page hands its pending lines to the native process SYNCHRONOUSLY at the leave (`applog_spill_append`, `commands/applog_spill.rs`), which appends them to a plain file the OS lets finish; the next boot folds the file into the ring, deduplicated by session and sequence number. `applog.mjs` reads the file too. Closed by the phone reading in [reading-owed-iphone-applog-native-handoff](reading-owed-iphone-applog-native-handoff.md); delete this entry when that reading passes.
