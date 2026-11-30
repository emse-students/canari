### Fixed - a won ranked Minesweeper game is never lost, and a ranked game starts offline

The win is stored on the device before it is sent and resent app-wide until the server answers; the server now verifies a late win by replay and timings and scores the claimed time (no expiry refusal), a re-submit gets the stored score back, and the device holds one spare challenge so a ranked game starts with no network. A failed ranked start is told ([minesweeper](docs/wiki/frontend/modules/minesweeper.md#a-won-ranked-game-is-never-lost-and-ranked-is-playable-offline-owner-2026-11-30)).
