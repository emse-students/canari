## P2 - Reading owed - the Android salon push named from the sealed copy on the phone

target: 1.12.4

reading-bucket: E
reading-when: next-alpha
reading-procedure: On the Mi 9T (build carrying slice E2c PR 3), against dev with `PUSH_DEVICE_COMPOSED_TITLES=1` set for the test and the app signed in with a community and a salon opened once (so the sealed copy exists): a salon push from another account shows a banner naming the community and the salon, though the payload carried neither. Then remove the copy (sign out and in without opening the salon, or delete `channel_names.json` from the app data on a debug build) and send another: the banner reads the generic unnamed-salon word, never a wrong name, and logcat shows one `[CHANNEL_NAMES] ... no name is held` WARN. PASS on both deletes this entry; unset the switch afterwards.

Slice E2c PR 3 ([page](../protocols/sealed-names-slice-e2-cd.md#e2c-pr-3-of-4---the-android-reader-built-2026-12-24)): the Kotlin reader was verified by compiling the Rust side and by source guards only. It gates the lead's flip of `PUSH_DEVICE_COMPOSED_TITLES`.
