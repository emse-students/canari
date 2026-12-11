## P3 - Reading owed - the solved Minesweeper summary row at text 130 % on a phone

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: Mi 9T account with a solved basics and a solved pattern lesson, Chrome devtools 360 px
reading-procedure: `adb shell settings put system font_scale 1.3`, open both solved lessons; PASS = pill, title and count show with no overlap and no clipped word. Repeat at 1.0 and in a 360 px web emulation, then restore font_scale 1.0. iPhone text size is not drivable (WKWebView ignores it for ordinary CSS): record it.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

The row broke on the Mi 9T at `font_scale 1.3` (the lesson-name pill took the row, the title was clipped,
the count overprinted it; read on `1.8.5-alpha.5`, [readings](../device-verification.md#the-phone-readings-of-2026-12-02-morning-185-alpha5-video-metadata-the-admin-dot-the-solved-minesweeper-summary-the-iphone-push)).
**#4384 fixed it** (the pill truncates, the title keeps a `min-w-40` floor, the row wraps) and the
structure is pinned by `MinesweeperLessonRunner.svelte.test.ts`; a happy-dom test cannot assert the layout.

**The reading that deletes this entry**: on the first alpha carrying #4384, at text 130 % and 100 %, on
the Mi 9T and a 360 px emulation, a solved basics lesson and a solved pattern lesson show the pill,
title and count with no overlap and no clipped word. The iPhone needs the system Text Size set in Settings.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On the Mi 9T, install the latest alpha carrying #4384 (`adb install -r`, data kept) and set `adb shell settings put system font_scale 1.3`.
2. Open a solved basics Minesweeper lesson and a solved pattern lesson (a solved summary row). PASS: the lesson-name pill, the title and the count show with no overlap and no clipped word.
3. Repeat at `font_scale 1.0` and in a 360 px web emulation of dev (Chrome devtools). PASS: the same criterion.
4. Restore `font_scale` to 1.0 afterwards. The iPhone half needs the system Text Size set in Settings and is read the same way.
