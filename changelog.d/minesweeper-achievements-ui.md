### Added - Minesweeper achievements: the full list, the profile counter and the new Stats screen (target 1.11.1)

The Minesweeper profile (`/games/player/<id>`) lists all the achievements, earned in colour and the others greyed with their condition; the main profile only shows a small "N succes" counter. The Stats tab now leads with your record and what it gained since your first ranked win, shows your best rank ever, and drops the average and the median ([minesweeper](docs/wiki/frontend/modules/minesweeper.md#achievements-owner-2026-12-15)).

A fact the phone declares while offline (training done, old way in, a loss cause) is kept and sent again at the next open or ranked result, never lost ([minesweeper](docs/wiki/frontend/modules/minesweeper.md#achievements-owner-2026-12-15)).

The Stats tab also shows your rank inside your promo, the hundredth tap on one cell counts from the very first tap, and a secret unlocked by a declaration sent again at open is announced by a toast.

A declaration that overtakes the game-start ping is kept owed (typed 409), the owed list is per account, and the old way in is not declared twice.

A game that never starts no longer leaves a declaration owed for ever (settled by the challenge's own date, no repeating warning), and nothing is kept owed without a signed-in account.
