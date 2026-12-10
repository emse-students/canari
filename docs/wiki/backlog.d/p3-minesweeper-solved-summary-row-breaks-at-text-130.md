## P3 - Reading owed - the solved Minesweeper summary row at text 130 % on a phone

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

The row broke on the Mi 9T at `font_scale 1.3` (the lesson-name pill took the row, the title was clipped,
the count overprinted it; read on `1.8.5-alpha.5`, [readings](../device-verification.md#the-phone-readings-of-2026-12-02-morning-185-alpha5-video-metadata-the-admin-dot-the-solved-minesweeper-summary-the-iphone-push)).
**#4384 fixed it** (the pill truncates, the title keeps a `min-w-40` floor, the row wraps) and the
structure is pinned by `MinesweeperLessonRunner.svelte.test.ts`; a happy-dom test cannot assert the layout.

**The reading that deletes this entry**: on the first alpha carrying #4384, at text 130 % and 100 %, on
the Mi 9T and a 360 px emulation, a solved basics lesson and a solved pattern lesson show the pill,
title and count with no overlap and no clipped word. The iPhone needs the system Text Size set in Settings.
