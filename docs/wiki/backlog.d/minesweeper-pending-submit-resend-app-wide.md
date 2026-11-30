## P3 - A won ranked Minesweeper game still owed to the server is resent app-wide, not only from the game page

target: 1.8.5

The durable submit ([minesweeper](../frontend/modules/minesweeper.md#a-won-ranked-game-is-durable-until-the-server-answers-2026-11-30)) is resent when the game page mounts, on `online` and on the app's foreground while that page is mounted. A player who wins, loses the answer and never reopens the game inside the 2 h window still loses the win. Wire the same `flushPendingSubmits` pass into the session's start (as the forms' device copies are) so it runs wherever the app is; the expiry window itself stays as it is.
