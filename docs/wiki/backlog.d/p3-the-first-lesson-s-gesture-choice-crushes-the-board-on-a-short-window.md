## P3 - Reading owed - the first lesson's gesture-choice card on a short desktop window

target: 1.9.0

At a `985x640` CSS viewport the "Comment preferes-tu jouer ?" card left the board 75 px (48 of 136 lesson
captures cut; found at 130 % zoom on `1.8.5-alpha.5`, [sitting](../device-verification.md#the-web-and-dev-readings-of-2026-12-02-185-alpha5-migrations-192-and-193-the-dashboard-dot-the-mail-relay-tag-the-minesweeper-lesson-at-a-130-percent-zoom)).
**#4384 fixed it**: while the card is up on a `short` window the lesson takes its natural height, the board
region keeps `short:min-h-80`, and the page scrolls; pinned by `MinesweeperLessonRunner.svelte.test.ts`.

**The reading that deletes this entry**: a lesson capture on a profile with no stored choice at `985x640`,
130 % zoom, with `chain` (the tallest) whole in its slot.
