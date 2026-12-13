## P3 - Reading owed - A download on Android lands in Downloads with no save dialog

target: 1.10.2
reading-bucket: D
reading-when: next-alpha
reading-fixtures: the Mi 9T signed in on dev, a post of four or more pictures, the microphone granted "only this time" in a fresh run
reading-procedure: Mi 9T: in a fresh run grant the microphone "only this time", open a post with 4+ pictures, open the grid viewer and tap Download; PASS = the file is in Downloads under its own name, the confirmation names it, no save dialog opened, there is no `am_kill ... one-time permission revoked` in logcat, and a second Download after a swipe to another picture saves THAT media (a second file, its own name). FAIL = the dialog opens, the app dies, or the same file is saved twice. An Android 9 phone keeps the dialog (no `MediaStore.Downloads` below API 29).

Built (2026-12-13, owner's option 2): on Android, `writeThroughSaveDialog` writes into the shared Downloads collection through `MediaStore.Downloads` (the `save_staged_download` gallery command), with no picker and no permission, so a one-time microphone or camera grant is never revoked by the app leaving the foreground. Name, type and collision handling, and the Android 9 caveat: [mobile](../frontend/mobile.md#a-one-time-microphone-or-camera-grant-ends-the-process-at-the-save-dialog-2026-12-13). Pinned by `fileDownload.test.ts` (routing) and `DownloadFileTest` (name and type). Origin: the Mi 9T reading of 2026-11-30 ([sitting](../device-verification.md#the-mi-9t-readings-of-2026-11-30-afternoon-184-alpha6-build-100800406-photos-replies-jumps-links-the-sync-notice)). Delete this entry once the reading passes.
