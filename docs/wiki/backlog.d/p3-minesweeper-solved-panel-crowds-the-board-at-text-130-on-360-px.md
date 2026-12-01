## P3 - a solved Minesweeper lesson's panel crowds the board out at text 130% on a 360 px screen

target: 1.8.6

Read on `1.8.5-alpha.3` ([readings](../device-verification.md#the-readings-of-2026-12-01-185-alpha3-build-100800503-the-minesweeper-lessons-bar-legend-and-board-at-large-text)): at `360x640` with `--type-scale` 1.3, the "Lecon reussie" / "Motif maitrise" panel takes the height the board needs. The board slot shrinks to 0-12 px on 7 of the 34 lessons (`reveal`, `flag`, `autoflag`, `chord`, `counter`, `chain`, `mine_counting`) and the board is cut on 15; on `chain` the panel's title is drawn over its own "5 / 5" counter. At text 100 % only `chain` is cut when solved (slot 125 px for 135), at 115 % four lessons; at `393x852` none. The page itself does not scroll at any size. Likewise at that size `chain`'s non-solved steps scroll 19 px inside their slot (1 rem floor), with no note saying so.

**What closes it**: the same capture (34 lessons, `360x640` and `393x852`, text 100, 115, 130 %, solved state included) shows the board's slot at least one row high and no title drawn over the counter in the solved panel; a happy-dom test cannot assert it (no layout), the capture is the gate. A design choice is open: a compact solved panel (one line, the primary button) when the screen is short, or keeping the board visible above it.
