# The first batch of Minesweeper achievements, and its thresholds (owner, 2026-12-15)

> Superseded on 2026-12-16 by [the catalogue of 35](../2026-12-16/minesweeper-achievements-catalogue-of-35.md); kept for its history.

Four families. The French names are user-visible strings (Paraglide, fr and en). Judged by the server today are the
ones a verified ranked win proves; the others wait for [the unranked path](../2026-12-16/minesweeper-achievements-who-judges-what.md).

| Family | Achievement | Rule | Judged |
| --- | --- | --- | --- |
| Pour rire | Gamble ! | guesses survived (an opening the numbers could not tell safe), counted across ranked wins: tiers at 1 / 10 / 50 | yes |
| Pour rire | Démineur pacifiste | a win with no flag set or lifted and no chord that flagged | yes |
| Pour rire | Kamikaze, À un doigt | lose on the very first possible move; lose with one safe cell left | no (a loss never reaches the server) |
| Paliers de temps | bronze / argent / or | a ranked win strictly under 10 min / 5 min / 3 min | yes |
| Paliers de temps | Plus vite que l'ombre (secret) | a ranked win strictly under 90 s | yes |
| Constance et curiosité | Centurion | 100 surviving ranked wins | yes |
| Constance et curiosité | Toutes les tailles, Élève modèle, Lampe éteinte | win every level, finish the tutorial, win without the hint lamp | no (client-only facts, unranked games) |
| Exploits rares | Sans faute | a win with no useless move (defined below) | yes |
| Exploits rares | Premier de la promo | at the moment of a win, strictly the best time of the player's promo, with at least one other ranked player | yes |
| Exploits rares | Insomniaque (secret) | a witnessed win ended between 03:00 and 05:00 Europe/Paris on the SERVER clock | yes |

**The thresholds are judgement values**, chosen with no access to the stored distribution: the anti-cheat refuses a
pace over 3.5 moves a second and the fastest of 448 ranked wins ran at 2.74, so about 90 s is the floor of a hand,
and 10 minutes is an unhurried game. They are constants in `minesweeper.achievements.ts`, to be re-read against the
stored scores once a month of them exists. "Gamble" counts what the anti-cheat already measures (`CheatWatch.guesses`).

**"Sans faute"**: a move is useless when it is a tap on an open cell that opens and flags nothing, a dig on a
flagged cell, a flag on an open cell, a flag LIFTED, or a flag on a cell that is not a mine.

**Charter.** Principle 3 and "every ranking explainable in one sentence": each rule above is one sentence.
