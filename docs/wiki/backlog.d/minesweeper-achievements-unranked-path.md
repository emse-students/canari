## Minesweeper achievements that need a game the server never sees: a minimal server-judged path

target: 1.11.1

Owner, 2026-12-15 ([first batch](../decisions/2026-12-15/minesweeper-achievements-first-batch.md)). The first pull request judges what a verified RANKED WIN proves. Not built, because today a lost or unranked game sends nothing to the server and the client must never self-award:

- **Kamikaze** (secret, lose on the very first possible move) and **À un doigt** (secret, lose with exactly one safe cell left): need the move log of a LOST ranked game.
- **Toutes les tailles** (win every level), **Gamble !** across unranked games and the "for fun" ones in every game: need the log of an unranked ("Entraînement") game.
- **Élève modèle** (finish the tutorial) and **Lampe éteinte** (win without lighting the hint lamp): client-only facts (`canari.minesweeper.tutorial`, the lamp), so the client would have to REPORT them and the server judge the log, the lamp use being a move-log fact to add.

Design to settle: upload the log of a finished game (won, lost or unranked) to a separate endpoint that REPLAYS it on the server against the seed the client names for an unranked game (a ranked loss has its challenge), judges only the "for fun" achievements from it, stores nothing but the achievement, and never feeds the ranking or weakens the ranked anti-cheat. Privacy: the log is not kept (the register entry C28 says so), unlike a ranked win's replay. The ids `kamikaze`, `one_cell_left`, `all_sizes`, `model_student` and `lamp_off` are reserved in `minesweeper.achievements.ts`; the two secret ones are already counted in `lockedSecrets`.
