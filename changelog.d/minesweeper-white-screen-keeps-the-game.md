### Fixed - a white minesweeper screen no longer loses the game, and names itself in the log

The game in progress is kept on the device after every move and resumed when the page reopens; a watch logs a screen that stops repainting or a board that left the page, and a render error shows a reload ([minesweeper](docs/wiki/frontend/modules/minesweeper.md#a-white-screen-keeps-the-game-2026-12-25)).
