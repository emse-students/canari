## P3 - the first lesson's "Comment preferes-tu jouer ?" card takes the board's room on a short desktop window (read 2026-12-02)

target: 1.10.0

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Found reading the tutorial at a 130 % browser zoom (`1.8.5-alpha.5`, [sitting](../device-verification.md#the-web-and-dev-readings-of-2026-12-02-185-alpha5-migrations-192-and-193-the-dashboard-dot-the-mail-relay-tag-the-minesweeper-lesson-at-a-130-percent-zoom)).
Until a player has chosen their two gestures, `MinesweeperControlsChoice` stands above the first lesson
and the lesson's board region (the only part that gives way) is what is left: at a CSS viewport of
`985x640` it is **75 px** for every one of the 34 lessons, so the grid sits at its 16 px cell floor and is
**cut by its slot on 48 of 136** captures (the 5 to 8 row boards; 104 captures end below the slot);
at `985x704` the region is 130 px and 4 of 136 captures are cut (8 end below the slot), cells 16 to 34 px. With the choice already made
(the same lessons on a profile that had chosen) nothing is cut: region 307 px at `985x640` and 362 px
at `985x704`, smallest cell 34 px (`chain`, 8 rows) and 41 px, the page and the shell never overflow.

It heals itself at the first tap on a card (the card leaves and the board takes its room), so it is a
first-sight defect of a short window only, not a blocked path. A way out is to let the card scroll with
the page for a height under `44rem` (or to put it under the board) rather than squeeze the board below
its readable size; the test that would lift it is a lesson capture on a profile with no stored choice at
`985x640`, 130 % zoom, with `chain` (the tallest) whole in its slot.
