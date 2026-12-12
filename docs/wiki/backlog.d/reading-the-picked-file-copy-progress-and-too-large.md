## Reading owed - the picked file's copy shows its progress, and a pick over the ceiling is said as too large (2026-11-26)

target: 1.10.1
reading-bucket: I
reading-when: now
reading-fixtures: large PDF, a non-video archive over 200 MB and a video over 200 MB pushed with adb
reading-procedure: Mi 9T alpha.6 PASSED the video over 200 MB (picked, "Préparation de la vidéo", sent as 22 Mo). Left: the rising percent of a tens-of-MB PDF on the phone (the copy ends within a second), a Google Photos cloud item, and a log saved to Downloads giving ONE [download] line.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

Built and unit-tested; the native half compiles and is read on the Mi 9T ([chat](../frontend/modules/chat.md#what-the-picked-files-copy-tells-the-page-2026-11-26)).

1. A large PDF (tens of MB) picked in the composer: a "Lecture du fichier..." line with a rising percent shows until it is staged.
2. A non-video over 200 MB (a large PDF or archive): the banner says it is too large with the 200 Mo limit, not "could not be read"; the in-app log carries the `PickedFiles` line `refused: ... over 200 MB` once.
3. A video over 200 MB (a long camera clip): it is copied (progress shown), prepared by the encoder and sent. A failing disk would be refused, said.
4. A Google Photos cloud item: no `PickedFiles` WARN line (a provider stating no size is a debug line).
5. A log save to Downloads: ONE `[download]` line for the provider's recorded size (debug when it matches), none from Kotlin or Rust above debug.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Mi 9T: stage a PDF of tens of MB through the composer's file picker. PASS: a "Lecture du fichier..." line with a rising percent shows until it is staged.
2. Stage a non-video file over 200 MB (a large archive pushed with `adb push` to Downloads). PASS: the banner says it is too large with the 200 Mo limit, and the in-app log carries one `PickedFiles` line `refused: ... over 200 MB`.
3. Stage a video over 200 MB. PASS: progress shows, the encoder prepares it and it sends. A Google Photos cloud item (if the bench has one) logs no `PickedFiles` WARN.
4. Save a log to Downloads. PASS: one `[download]` line for the recorded size, none from Kotlin or Rust above debug.

_2026-12-12: alpha.5, item 2 PASSED on the Mi 9T ([page](../device-readings-1-10-1-mi9t-alpha5.md)); owed: items 1, 3, 4, 5._

_2026-12-12: alpha.6 on the Mi 9T, item 3 PASSED (285 MB video picked from Downloads, copied, "Préparation de la vidéo" shown, sent as a 22 MB video, then deleted; [page](../device-readings-1-10-1-mi9t-alpha6-b2.md)); the 42 MB PDF staged without error but its progress line was not caught in six samples; owed: items 1 (phone), 4, 5._
