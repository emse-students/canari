### Fixed - a won ranked Minesweeper game lost to a dropped submit is kept and sent again

The win is stored on the device before it is sent and cleared only when the server answers (a re-submit of an already scored challenge now gets the stored score back), and a ranked start that fails is told instead of silently playing unranked ([minesweeper](docs/wiki/frontend/modules/minesweeper.md#a-won-ranked-game-is-durable-until-the-server-answers-2026-11-30)).
