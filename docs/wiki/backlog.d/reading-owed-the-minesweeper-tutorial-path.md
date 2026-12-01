## Reading owed - the Minesweeper tutorial path, Le Pic, the miner's lamp and the mode modal read well on a phone (2026-11-27)

target: 1.8.5

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

**Built and tested in happy-dom, never seen on a device** ([the path](../frontend/modules/minesweeper.md#the-tutorial-path-owner-2026-11-27), [the modal](../frontend/modules/minesweeper.md#the-game-mode-modal-owner-2026-11-27)). The owner validated the design on a canvas on 2026-11-27 and ruled out any streak, flame, medal or points (charter, principle 3). It replaces items 11 to 14 of [the earlier reading](reading-owed-the-minesweeper-hint.md) that concern the tutorial's list of lessons, the pattern catalogue's route and the bottom sheet; the others (levels, ranked, pages) stay with it.

**What to read, on the Mi 9T and the iPhone 12** (a build carrying this change):

1. **The path**: `/games/tutorial` shows two tabs ("Les bases", "Motifs") with their counts; the zigzag of diamond tiles fits a 360 px width without clipping or horizontal scroll, on both themes; Le Pic stands on the yellow tile and does not cover the tile or its name; a long catalogue (29 tiles) scrolls smoothly.
2. **Everything is open**: a tile far ahead of the current one opens its lesson; nothing is greyed out or locked.
3. **Le Pic reads**: the drawing is crisp at 56, 96 and 160 px, the kepi has no insignia, the lapel is open on one side only, and the moods (thinking, pointing, glad, worried) and the flag pose are told apart at the lesson's size.
4. **A lesson**: the bubble beside Le Pic holds the goal and each lamp step without overflowing on the longest pattern text; the mini-grid, its marks and the three-colour legend fit above the bottom bar on a 5x4 and on the tallest catalogue board; Recommencer, the lamp and Passer are comfortable thumb targets.
5. **The lamp**: the "Indice" button pulses until first used and then stops; with the system's reduced-motion setting it never pulses; its flame and glow read as lit while a hint is shown; the unranked game's hint button wears the same lamp, legible at its small size.
6. **Solved**: solving a lesson shows Le Pic with the flag, the family progress, "Motif suivant" and "Retour au parcours"; the done tile is green with a check on returning to the path; the progress survives closing the app.
7. **The mode modal**: on arrival at the game it opens by itself, centered, with its two cards and the levels under Entraînement; "Jouer" starts the game in that mode; pressing "Jouer" on the Games page opens it every time (2026-11-28), on the stored mode, and the bottom pastille opens it again; it clears the notch and the home bar and closes on the scrim, the cross and the Android Back gesture without leaving the game; "Libre" appears nowhere.

**What closes it**: items 1, 2, 4 (the bottom bar clears the tab bar and the home bar, never under it), 5, 6 and 7 pass on both phones, and item 3 on at least one. A failure names the item.

**2026-11-28, `1.8.3-alpha.3`, Mi 9T, light:** item 1 (the path fits the width, no horizontal scroll) and the layout half of item 4 (a 5x4 grid whole above the bar, the bar clear of the tab bar, the bubble not overflowing) PASS; the lamp is drawn. Owed: items 2, 3, 5 (pulse, reduced motion, the unranked lamp), 6, 7, the dark theme, and the iPhone 12 for items 2, 3, 5 to 7 and the dark theme (its items 1 and 4 PASS in light, `1.8.3-alpha.3`, build `100800303`).

**2026-11-30, `1.8.4-alpha.4`, Mi 9T and iPhone 12, light** ([readings](../device-verification.md#the-readings-of-2026-11-30-184-alpha4-build-100800404-minesweeper-the-mail-sign-in-miconnect)): items 1, 2, 4, 6 and 7 PASS on the Mi 9T (the solved grid is kept, #4276; the done tile and the progress survive a force-stop), items 2, 4 (one scroll on the longest 3x3 lesson), 6 and 7 PASS on the iPhone 12, and the lamp reads lit on both, the unranked game's included. Owed: item 5's pulse and its reduced-motion case, item 3's 56 and 160 px sizes, the dark theme, the modal from the Games page's "Jouer" on the stored mode. The path does not draw "Motif suivant" / "Retour au parcours" in the basics family (it offers "Jouer une partie" / "Lecon suivante"): the entry's item 6 wording describes the patterns family.


**2026-11-30, `1.8.4-alpha.6` (Mi 9T, DARK theme, first read of that theme here):** the Games page and the "Apprendre" path read well on the dark theme: two tabs with counts ("Les bases - 2 / 5", "Motifs - 0 / 29"), the zigzag fits the width with no horizontal scroll, done nodes green with a check, the current node yellow, locked nodes grey, Le Pic beside the current node, the lesson bar and the green "Continuer" button above the tab bar. A lesson itself, the solved screen, the lamp and the mode modal were not re-read in this sitting.

**2026-12-01, `1.8.5-alpha.2` (Mi 9T, iPhone 12, web):** the mode modal (item 7) PASS again with its three rows, "Apprentissage" then "Jouer" opening the tutorial on both phones; a lesson (item 4) fits whole above the bars with no page scroll on both phones, and on the web on 0 of 1134 captures (it was 1134 of 1134); the solved panel's primary button leads to the next lesson, the first pattern after the basics. Owed: the lamp's pulse and reduced-motion case, item 3's sizes, the dark theme on a phone, and the clipped labels at text 130% on 360 px ([entry](p3-minesweeper-lesson-bar-labels-clip-at-text-130-on-360-px.md); [readings](../device-verification.md#the-readings-of-2026-12-01-185-alpha2-build-100800502-the-minesweeper-lesson-that-fits-the-mode-picker-the-replay-viewer-the-report-notice-the-member-editor)).
