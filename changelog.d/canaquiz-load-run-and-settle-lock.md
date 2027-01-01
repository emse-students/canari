### Fixed - a CanaQuiz room's simultaneous answers no longer queue behind a row lock

The first dev load run (50 to 250 players) found answers handled one by one, 17 s at p95 for 100 players, because every answer took the game row's write lock just to check a timer. `settle` now locks only when the question is over; the load tool also counts a dropped request instead of dying ([measurements](docs/wiki/frontend/modules/canaquiz-load-run.md)).
