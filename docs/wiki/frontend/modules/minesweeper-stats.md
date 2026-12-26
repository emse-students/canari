# Minesweeper stats screen (owner, 2026-12-26)

The Stats tab of the Games page and the player page draw ONE component, `MinesweeperPlayerFigures.svelte`
([the profile](minesweeper.md#the-player-profile-owner-2026-12-17), [its decision](../../decisions/2026-12-17/minesweeper-player-profile.md)).
This page is what the 2026-12-26 pass changed: lost games reach the server as a summary, the totals count every ranked game,
and new figures (streaks, 3BV, medians of the best) appear under ONE rule.

## THE RULE: nothing a further game can visibly worsen

Owner, verbatim: *"Pas les stats décourageant de jouer : je ne veux pas faire baisser ma moyenne"*. So the screen holds:

- **records and bests**: best time, best 3BV a second, best streak, the cleanest win, the furthest a lost game got;
- **the median of the ten best** (`medianOfBest`), never a running mean: a game outside the ten best cannot move it, and a
  better game can only lower the time or raise the rate;
- **counts that only grow** (wins, games, totals);
- **never** a win rate (the tile and its "x % de victoires" line were removed), never a mean, never a message such as "your
  streak ended" or "you got worse", and a loss is never drawn as something broken. The current streak shows only while it is 2
  or more and simply disappears otherwise, with no word. A defeat appears once, in the player's own block of lost games, as the
  best share of a board it cleared.

A figure that breaks this rule is refused in review, whatever its usefulness (principle 6, kindness,
[charter](../../../principes.md)). `MinesweeperPlayerFigures.svelte.test.ts` pins the absence of the rate, of "moyenne" and of any
broken-streak wording.

## Lost games: a summary, never the game

The server knew only that a lost ranked game had started. At a loss or an abandon (a new game asked while a ranked one runs) the
phone sends `{ challengeId, durationMs, cellsOpened, minesFound, flagsPlaced }` to `POST minesweeper/losses`
(`lossSummary.ts`, `reportMinesweeperLoss`). No move leaves the phone. A game the anti-cheat trap lost sends nothing, like it earns
no loss medal.

- **Owed, like a win**: written to the durable list (`owedDeclares.ts`, event `loss_summary`, with its figures) BEFORE it is
  sent, cleared on the server's verdict, sent again when the minesweeper opens or after a ranked win. A 409
  `challenge_not_started` (the first-dig ping is late) keeps it owed until the challenge's own expiry.
- **Server** (`MinesweeperPlayerService.recordLoss`, DTO `RecordMinesweeperLossDto`, all fields bounded integers, 30 a minute per
  user): the challenge must be the caller's (404 otherwise), started, and neither won nor rejected; the figures are checked
  against ITS board (`lossFactsFault`: cells opened below the safe area, mines found within the mine count, at most a day). One
  row per challenge in `minesweeper_loss_summaries` (migration 254, a normal, not held, one: new table plus one nullable column),
  `ON CONFLICT DO NOTHING`, so a retry or a second device is idempotent. The share of the board cleared is computed by the
  server (`clearedPercent`) from `cellsOpened`; the phone does not send it, so the two can never disagree.
- **Only the player sees anything of it.** The totals of the player's own profile are the wins' totals plus the summaries
  (`withLosses`: mines found, cells cleared, flags placed, play time); another member's totals stay the wins' totals and the
  summaries table is not even read for them (`minesweeper.losses.spec.ts` asserts it on the SQL log and on the JSON text).
  Erased with the account (`account-erasure.ts`).
- **Never counted twice**: the insert is conditional on the challenge holding no score, and a win's submit deletes any summary of its challenge in the same transaction (a device that left the game while another won it). The win rate is gone from the wire too (`stats()` and the profile no longer carry it).
- **Ranked only**: training never opens a challenge, so it is never counted.

## New figures

| Figure | Who sees it | Source |
| --- | --- | --- |
| Best streak (wins in a row over the started ranked games) | everyone | `startedOutcomes` + `streaksOf` |
| Best 3BV a second | everyone | `minesweeper_scores.bbbv` / duration |
| Current streak (from 2) | the player | same outcomes |
| Median of the 10 best times, and of the 10 best 3BV/s (from 3 games) | the player | `medianOfBest` |
| Cleanest win (best share of useful clicks, `(moves - wastedMoves) / moves`) | the player | the win's own tally |
| Lost games, and the furthest one got | the player | summaries |

Another member's profile is what it was plus the two achievements of the first rows (`records`); never losses, never a rate.

## 3BV

`threeBv` (`minesweeper.figures.ts`) counts the openings (zones of zeros) plus the numbered cells no opening touches. Mines move with
the first click, so it is measured on the board the REPLAY builds (`replayFacts`, the observer before the second move), at the submit for
a new win and by the facts drain for the older ones (`bbbv` NULL is "not read yet", 0 is "read, unmeasurable" so the drain never loops on
it). It is its own module because the engine files are declared duplicates and frozen per generator.

## Left out

Abandons detected only at the next new game: a ranked game left by closing the page is resumed from the device (the game in
progress is kept), so it is not an abandon until the player starts another. The flags put by a game resumed after a restart are floored at
the flags standing then.
