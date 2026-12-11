## Reading owed - a page opened by a link starts at its top, and a comment notification centres its comment

target: 1.10.1
reading-bucket: E
reading-when: now
reading-fixtures: iPhone 12 account, a post with a comment from a second account
reading-procedure: Set the post comment sort to Oldest on a post whose comment sits in the MIDDLE, send the comment push, tap it; PASS = the post opens at its top and THAT comment is centred, not first. Then 10+ horizontal main-tab swipes; PASS = each tab opens at offset 0. (The Mi 9T half passed 11-30.)

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built in #4225. Passed on the Mi 9T (`1.8.4-alpha.6`, 2026-11-30): a comment push opens the post at its top with THAT comment centred in the sheet; five swipes between the main tabs each opened at offset 0.

**Still owed, on the iPhone 12 (LEAD):** (1) the comment-notification tap with the comment in the MIDDLE of the sheet's order (the "Oldest" sort), so "centred" is separable from "sorted first"; (2) a few horizontal swipes between the main tabs, the full run rather than one sample.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. iPhone 12 on the current alpha, dev account: set a post's comment sort to "Oldest" with the commented post having a comment in the MIDDLE of the order; tap the comment notification. PASS: the post opens at its top and THAT comment is centred in the sheet (not first).
2. Do five swipes between the main tabs. PASS: each opens at offset 0.
3. Repeat the full run of horizontal swipes (at least ten across tabs). PASS: never a tab opened scrolled.
