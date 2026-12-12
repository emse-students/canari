## Reading owed - the Minesweeper tutorial path, Le Pic, the miner's lamp and the mode modal read well on a phone (2026-11-27)

target: 1.10.1
reading-bucket: I
reading-when: now
reading-fixtures: bench account
reading-procedure: Second emulator pass 2026-12-12 ([page](../device-readings-1-10-1-emulator-b2.md)) passed the lamp pulse until first use, the path page and lesson 1, the dark theme and the mode modal closing. Still owed: the Pic drawing at 56/160 px, the mode modal from Games "Jouer" (partly seen), a 640-720 px height at text 130 % (adb `wm size` + font scale on the Mi 9T). PASS per each item of the entry.

_2026-12-12: owner rule (a) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the reduced-motion case is dropped (the emulator animation scales do not reach `prefers-reduced-motion` and the bench has no phone with the system setting); rule (b): the solved-lesson read on the iPhone is dropped._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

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

**2026-12-01, `1.8.5-alpha.2` (Mi 9T, iPhone 12, web):** the mode modal (item 7) PASS again with its three rows, "Apprentissage" then "Jouer" opening the tutorial on both phones; a lesson (item 4) fits whole above the bars with no page scroll on both phones, and on the web on 0 of 1134 captures (it was 1134 of 1134); the solved panel's primary button leads to the next lesson, the first pattern after the basics. Owed: the lamp's pulse and reduced-motion case, item 3's sizes, the dark theme on a phone, and the clipped labels at text 130% on 360 px (fixed after this reading, to be read again on the next alpha; [readings](../device-verification.md#the-readings-of-2026-12-01-185-alpha2-build-100800502-the-minesweeper-lesson-that-fits-the-mode-picker-the-replay-viewer-the-report-notice-the-member-editor)).

**2026-12-01, `1.8.5-alpha.3` (Mi 9T, iPhone 12, web):** item 4 PASS for the bar, the legend and the board on both phones (`chain`, the tallest, 8 rows: all rows, the legend on one line and the three bar labels whole, no page scroll, at the default text), and on the web the page overflows on 0 of 1134 captures, no "Recommencer", "Indice" or "Passer" is clipped and no legend item is cut at 100, 115 and 130 % on `360x640` and `393x852`. Open: at `360x640` text 130 % the board of `chain` scrolls 19 px inside its slot and a SOLVED lesson's panel crowds the board out ([fixed since](../frontend/modules/minesweeper.md#the-solved-state-replaces-the-bubble-and-never-the-board-2026-12-01)); the largest system text was not read on a phone (no in-app text setting). Still owed: the lamp's pulse and reduced-motion case, item 3's sizes, the dark theme on a phone ([readings](../device-verification.md#the-readings-of-2026-12-01-185-alpha3-build-100800503-the-minesweeper-lessons-bar-legend-and-board-at-large-text)).

**Owed since the solved-state fix (#4358, 2026-12-01):** read a SOLVED lesson on both phones and a text size at or above 130 % (`chain`, `reveal`, a pattern): the summary (name, title, n / total) and the last step's text sit in the bubble, the board keeps the height it had while playing, the next-lesson button rests on the tab bar, and a screen reader announces the success once (focus on the title, no second live read). Also a phone between 640 and 720 px of height at text 130 % (the `max-height: 44rem` tier, [measured only at 640 and 852](../frontend/modules/minesweeper.md#the-solved-state-replaces-the-bubble-and-never-the-board-2026-12-01)).

**2026-12-02, `1.8.5-alpha.5` on dev, web at a 130 % browser zoom (CSS viewports `985x640`, `985x704`, `985x720`, `1477x704`; [sitting](../device-verification.md#the-web-and-dev-readings-of-2026-12-02-185-alpha5-migrations-192-and-193-the-dashboard-dot-the-mail-relay-tag-the-minesweeper-lesson-at-a-130-percent-zoom)): the lesson fits, with one first-sight defect.** On a profile whose gesture choice is made, 34 lessons x goal and each hint: the page and the shell scroller overflow on 0 captures, the bottom bar stays inside the viewport, "Recommencer", the lamp's label and "Passer" are never clipped, the legend never clips, the board is never cut (smallest cell 34 px on `chain` at height 640, 41 px at 704), and a SOLVED lesson (`reveal`, real click) keeps the grid's height and fits its panel and "Lecon suivante" button at the four sizes. The bubble's text scrolls inside its box on 31 of 34 goals at height 640 (by design, with its fade). On a profile that has NOT chosen its gestures, the first lesson's chooser card crushes the board: [filed](../device-verification.md#the-web-readings-of-2026-12-07-190-alpha7-the-chain-lesson-under-the-gesture-chooser-tab-4-on-one-account). The phone between 640 and 720 px at text 130 % (#4358's tier) remains a phone reading.

**2026-12-02, `1.8.5-alpha.5` (Mi 9T, text 130 %):** the solved state of a basics lesson keeps the board whole, the legend and the actions-only panel, with the last hint under the summary, **but the summary row in the bubble breaks (the name pill crowds the title, the count overlaps it): new P3 the solved summary row (fixed and read passing on the Mi 9T 2026-12-11, [readings](../device-readings-1-10-1-mi9t.md))** ([readings](../device-verification.md#the-phone-readings-of-2026-12-02-morning-185-alpha5-video-metadata-the-admin-dot-the-solved-minesweeper-summary-the-iphone-push)). The iPhone half of the solved reading is owed: its TestFlight build is alpha.3.
