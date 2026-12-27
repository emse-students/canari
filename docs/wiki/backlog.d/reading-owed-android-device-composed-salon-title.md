## P2 - Reading owed - the salon push named from the sealed copy on the phone (Android, and iOS since PR 4)

target: 1.12.5

_2026-12-27: moved to `1.12.5` by the lead: the reading needs `PUSH_DEVICE_COMPOSED_TITLES=1` in the dev host's env file, which the deploy account owns and the lead's account cannot write; the switch stays off on production meanwhile. Not a regression._

deferred: 2026-12-27 access-missing: PUSH_DEVICE_COMPOSED_TITLES=1 must be set in the dev host env file, which the lead's account cannot write.
reading-bucket: E
reading-when: next-alpha
reading-procedure: On the Mi 9T (build carrying slice E2c PR 3), against dev with `PUSH_DEVICE_COMPOSED_TITLES=1` set for the test and the app signed in with a community and a salon opened once (so the sealed copy exists): a salon push from another account shows a banner naming the community and the salon, though the payload carried neither. Then remove the copy (sign out and in without opening the salon, or delete `channel_names.json` from the app data on a debug build) and send another: the banner reads the generic unnamed-salon word, never a wrong name, and logcat shows one `[CHANNEL_NAMES] ... no name is held` WARN. PASS on both deletes this entry; unset the switch afterwards.

Slice E2c PR 3 ([page](../protocols/sealed-names-slice-e2-cd.md#e2c-pr-3-of-4---the-android-reader-built-2026-12-24)): the Kotlin reader was verified by compiling the Rust side and by source guards only. It gates the lead's flip of `PUSH_DEVICE_COMPOSED_TITLES`.

**The iPhone half (E2c PR 4, deferred: the bench iPhone is unavailable)** ([page](../protocols/sealed-names-slice-e2-cd.md#e2c-pr-4-of-4---the-ios-reader-built-2026-12-26)): on the bench iPhone with the same switch and procedure, the banner (notification extension, app closed) and then the app-alive path (app in the foreground) name the community and the salon, then with `channel_names.json` removed from the App Group read the unnamed-salon word with one `[CHANNEL_NAMES] ... no name is held` notice in the device log (`python -m pymobiledevice3 syslog live`). PASS on both deletes this half; the entry is deleted when both halves pass.
