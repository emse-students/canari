## Reading owed - an attachment shared out of Canari and back into Canari (2026-12-03)

target: 1.8.6

Built 2026-12-03 ([sharing](../frontend/sharing.md#a-message-shared-out-and-back-into-canari-2026-12-03), `ShareRules.sharedOutToken`, the share token of `share_staged`). The JVM and cargo suites prove the token binding; the reading is the round trip on a phone.

**What to read**, on the Mi 9T with the pre-release that carries the fix:

1. Long-press a voice note, "Partager", pick a Canari conversation suggestion in the system sheet: the composer of that conversation holds the audio, no red toast, and logcat says `share ... ready: 1 file(s) ... 0 refused`.
2. The same with a picture and a PDF, picking the plain "Canari" target this time (the "Envoyer à..." picker opens first).
3. A share from another app (Files, Photos) still lands as before.
4. After item 1, `run-as fr.emse.canari ls cache/share_out` is empty and `cache/share_out.token` is gone (the round trip consumed both).
5. Cold start BY the share: long-press, "Partager", and while the system sheet is open run `adb shell am kill fr.emse.canari` (the sheet belongs to the system and stays up), then pick a Canari conversation: the process starts again, logcat says `this launch carries a share: the last share out is left to its intake` then `the file Canari shared out is taken back`, and the composer holds the attachment.
6. iPhone: "Partager" on an attachment, then cancel the sheet; the syslog says `shareFile: cancelled, the shared-out copy is deleted`.

**What closes it**: items 1 to 5 pass on the Mi 9T and item 6 on the iPhone 12 (the iOS round trip itself already worked on `1.8.6-alpha.2`, an image and a voice note, 2026-12-03; the share-out path now carries a token directory, so item 1 is worth repeating there too). A failure names the item.
