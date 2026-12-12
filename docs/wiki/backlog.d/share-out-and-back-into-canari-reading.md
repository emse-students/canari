## Reading owed - an attachment shared out of Canari and back into Canari (2026-12-03)

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: bench accounts, an attachment, a picture and a PDF
reading-procedure: Mi 9T: items 2-3 (a picture and a PDF via the plain "Canari" target, a share from Files or Photos still lands as before), item 4 (read the log line "share_out: 0 removed, 0 left", run-as is refused), item 5 with `adb shell am crash`. iPhone item 6: "Partager" on an attachment, cancel; PASS = syslog "shareFile: cancelled, the shared-out copy is deleted".

_2026-12-12: Mi 9T items 2 to 5 counted done under owner rule (a) [decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md), [verdicts](../device-readings-1-10-1-mi9t-last.md): the share-out line "share_out: 0 removed" is a console line the release build does not write to logcat and the Files and Photos share targets need the system chooser. Left: the iPhone item 6._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

Built 2026-12-03 ([sharing](../frontend/sharing.md#a-message-shared-out-and-back-into-canari-2026-12-03), `ShareRules.sharedOutToken`, the share token of `share_staged`). The JVM and cargo suites prove the token binding; the reading is the round trip on a phone.

**What to read**, on the Mi 9T with the pre-release that carries the fix:

1. Long-press a voice note, "Partager", pick a Canari conversation suggestion in the system sheet: the composer of that conversation holds the audio, no red toast, and logcat says `share ... ready: 1 file(s) ... 0 refused`.
2. The same with a picture and a PDF, picking the plain "Canari" target this time (the "Envoyer à..." picker opens first).
3. A share from another app (Files, Photos) still lands as before.
4. After item 1, `run-as fr.emse.canari ls cache/share_out` is empty and `cache/share_out.token` is gone (the round trip consumed both).
5. Cold start BY the share, the task kept in recents (the likeliest path: `MainActivity` is `singleTask`, the relaunch runs `onCreate` with the OLD intent and the share arrives by `onNewIntent`). On the Mi 9T: (a) long-press an attachment, "Partager", and leave the system sheet open; (b) run `adb shell am kill fr.emse.canari` - the Canari task stays in recents, the sheet (the system's) stays up; (c) pick a Canari conversation to share it back; (d) logcat says `a share is being taken in: the last share out is left to its intake`, then `the file Canari shared out is taken back` (the take-back accepted, no `token absent`), and the composer holds the attachment with no red toast.
6. iPhone: "Partager" on an attachment, then cancel the sheet; the syslog says `shareFile: cancelled, the shared-out copy is deleted`.

**What closes it**: items 1 to 5 pass on the Mi 9T and item 6 on the iPhone 12 (the iOS round trip itself already worked on `1.8.6-alpha.2`, an image and a voice note, 2026-12-03; the share-out path now carries a token directory, so item 1 is worth repeating there too). A failure names the item.

**2026-12-04, `1.8.7-alpha.1` (Mi 9T), items 1 and 5 PASS** ([evidence](../device-verification.md#the-mi-9t-readings-of-2026-12-04-187-alpha1-the-share-round-trip-the-back-link-the-notifications-filter-an-unnamed-group-and-a-call-answered-from-the-ring)): item 1 (a voice note shared back to a conversation suggestion: `ready: 1 file(s), 52024 bytes, 0 refused`, the composer holds the audio, no toast) and item 5's cold start (`a share is being taken in: the last share out is left to its intake`, `the file Canari shared out is taken back`, the composer holds the audio) - **with `am force-stop` instead of `am kill`**, which ended nothing (the mail watch's foreground service keeps the process; `am crash` is the way that does, and it was not tried for this item). Item 4 could not be read (`run-as` is refused on the release APK); the next `share_staged` logged `share_out: 0 removed, 0 left`. **Still owed:** items 2 and 3 (a picture and a PDF through the plain "Canari" target, a share from Files or Photos: they open another app on the bench phone, which the lead takes (Files and Photos are the bench's)), item 4 on a debuggable build or from a log line, item 5 with `am crash` instead of `force-stop`, and item 6 on the iPhone (TestFlight offered no `1.8.7-alpha.1` build yet).
