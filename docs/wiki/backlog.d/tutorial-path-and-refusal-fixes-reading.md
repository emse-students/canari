## P3 - Reading owed - Read the 1.8.4-alpha.1 UI fixes on the iPhone 12 and the Mi 9T

target: 1.10.1
reading-bucket: I
reading-when: now
reading-fixtures: Mi 9T account, a HEIC and a GIF pushed to the phone
reading-procedure: Mi 9T: pick a HEIC in a surface that refuses it ("image_not_cleanable"), then a valid GIF; PASS = the notice disappears (if the picker is not drivable, record it). The iPhone half passed 2026-12-11.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-11, iPhone 12 `1.10.1-alpha.3` on dev ([verdicts](../device-readings-1-10-1-iphone.md)): both iPhone bullets PASS (Games > Learn opens at its top with the "Games" back link visible and again after leaving and re-entering; a solved lesson shows "Back to the path" pinned above the tab bar). Left: the Mi 9T HEIC then GIF bullet only._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Fixes of the 1.8.4-alpha.1 readings ([minesweeper](../frontend/modules/minesweeper.md#the-tutorial-path-owner-2026-11-27)), none of which could be confirmed off a device. The readings that close this entry, on the first alpha carrying them:

- iPhone 12: Games > Learn opens AT ITS TOP (the "Games" back link visible under the header, the title at its normal place), and stays so.
- iPhone 12: the solved screen's "Retour au parcours" is pinned and clears the tab bar, at scroll 0 and at the end.
- Mi 9T: on the basics tab node 2 no longer overlaps Le Pic.
- Mi 9T: the HEIC refusal notice (`image_not_cleanable`) disappears when a valid GIF is picked next.

PASS when all four hold. Delete this file on PASS.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T, dark theme, [sitting](../device-verification.md#the-mi-9t-readings-of-2026-11-30-afternoon-184-alpha6-build-100800406-photos-replies-jumps-links-the-sync-notice)): the Mi 9T's first bullet PASSES, the HEIC bullet is not read.** On the basics tab (2 of 5 done) the current node 2 sits clear of Le Pic, who stands beside it on the path with a gap and no overlap; the two done nodes are green checks, the locked ones grey, the lesson bar and the "Continuer" button are above the tab bar. The HEIC refusal notice cleared by a valid GIF needs a picked file (off limits for this lane). Left: the iPhone's two bullets and the HEIC/GIF bullet.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. iPhone 12: Games > Learn. PASS: it opens at its top (the "Games" back link visible under the header) and stays so after a scroll and back.
2. iPhone 12: solve a lesson. PASS: "Retour au parcours" is pinned and clears the tab bar at scroll 0 and at the end.
3. Mi 9T: pick a HEIC in a surface that refuses it (the `image_not_cleanable` notice shows), then pick a valid GIF. PASS: the notice disappears.
4. Delete the entry only when all four bullets pass; the Mi 9T node-2 bullet already passed (2026-11-30).
