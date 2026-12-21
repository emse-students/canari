# The Minesweeper player profile: one figures screen, totals over ranked wins, defeats for the player alone (owner request 2026-12-17)

Asked by the owner (2026-12-17): a real player profile, "comme vu dans l'artefact", with totals such as mines found and
flags set; the stats grid must REPLACE the other player figures; a click on a player in any ranking opens it. The visual
reference is the owner's artifact "Succes du demineur, proposition 2", section "L'ecran des stats, revu".

**Charter.** Principle 3 (your attention is not for sale: a profile that shows what was achieved gives no reason to come back
out of fear of losing something) and principle 5 (community: a shared ranking you can open), principle 7 (simplicity: ONE
figures component, one server read) - [principes](../../../principes.md).

## 1. One screen, two doors

`MinesweeperPlayerFigures.svelte` is the ONLY drawing of a player's figures: the Stats tab of the Games page (own profile) and
`/games/player/[id]` (anyone's) mount it. The old block of `MinesweeperStats` (tiles, record box, list of wins) is gone. The hero is
the artifact's warm medal card (record, the green "-X since your first win" pill), then the tiles, the totals, the bars of the
last 20 wins with the record in gold, and the achievements (the strip on the tab, the full list by family on the page). The page
adds the face, the name, the ranking badge and a link on to the Canari profile, through `Avatar`, `UserName`, `profileHref`.

The one-line "record · rank" under "Minesweeper" on the Games page is not a block of figures but the subtitle of the "Jouer"
card; it stays.

## 2. The figures, defined (all over RANKED WINS)

The server never receives the moves of a lost game, so every total is over the wins and the screen says so.

| Figure | Definition | Source |
| --- | --- | --- |
| Mines trouvees | mines on the boards of the won games (a win leaves every mine located) | `minesweeper_challenges.mineCount`, summed over wins |
| Cases degagees | safe cells opened: width x height - mines, per win | same join |
| Temps de jeu | the claimed duration of the WON games added up | `minesweeper_scores.durationMs` |
| Drapeaux poses | flags PUT on the board: a flag set on a hidden cell, plus the mines a chord flagged; a flag lifted is not subtracted, so set, lift, set is 2 | `flagsPlaced` (new, migration 231) |
| Paris reussis | guesses survived: openings the numbers could not tell safe | `guessCount` |
| Victoires sans drapeau | wins with no flag set or lifted and no chord that flagged (the "pacifiste" rule) | `flagActions = 0` |
| Rythme le plus rapide | the best moves a second over one win, one decimal | `moveCount * 1000 / durationMs` |

`flagActions` (set AND lifted AND chord-flagged mines) could not be called "flags set" honestly, hence the new `flagsPlaced`.
**Time played for others is the time of WINS only**: the achievements' play time counts lost games too (the span to the next
first dig), and showing it would let a reader subtract the wins and read the defeats off it. The player sees the same figure, not
a second one; their losses are the "lost" tile.

## 3. Stored, not computed at read time

The three replay-derived figures (flags, guesses, wins without a flag) need the replay. Measured on the CI fixture: **one replay
costs about 380 ms** (the board is regenerated from its seed, the solver included). A player with a thousand wins would make
every profile read, by anyone, cost six minutes of CPU. So the fact is STORED: migration **231** adds the nullable
`minesweeper_scores."flagsPlaced"` (additive, not held), the submit writes it with the other facts, and an older row is filled
ONCE from its stored replay by ONE GLOBAL QUEUE of concurrency one (`MinesweeperFactsScheduler`, a tick every 20 s, five replays
a tick, newest first, across all players, the event loop released between two replays). **No request starts or enqueues anything**:
a profile read only reads. Two replicas never replay the same rows: a tick takes `pg_try_advisory_xact_lock` (one global key)
and does nothing without it. It ends because every tick fills a row or marks it. **A win with no stored replay is not
countable** (it is out of `wins` of the coverage, and never selected), and **a win that no longer replays gets a durable terminal
mark** (`factsUnreadable`, migration 231), written in the transaction of its ONE error line, so it is tried and reported once. A
partial index (`idx_minesweeper_scores_facts_pending`) holds only the rows still waiting, so an empty tick is one cheap read.
The drain fills `flagsPlaced` and, with `COALESCE`, the facts of migrations 217 / 221 an older row lacks; it never overwrites one.

**The totals say what they cover.** The three replay-derived tiles count only the rows where `flagsPlaced` is set; the answer
carries `countedWins` next to `wins` (the COUNTABLE wins), and while they differ the screen says "read over N of M wins so far". Mines, cells, time and
pace need no replay and cover every win.

**Side effect, reversible.** Facts filled for an older win are the ones its submit would have written, so the next ordinary
reconcile may credit an achievement that fact justifies (Gamble tiers, pacifist, Super 8, "no useless move"): silently, never
announced, as the existing catch-up does. Before, a NULL fact never earned it.

## 4. What others see

`GET minesweeper/users/:userId/profile` answers `{ visible: false }` and nothing else for a banned player, a player across the
review cohort's boundary, and a player with no win: one shape for the three, so nothing tells them apart. A removed score is gone
from every figure at once (they are read from the rows); an erased account has no rows. The audience is the ranking's.

For another member the answer has NO `played`, `lost` or `winRate` key (absent, not null: `shapeProfile`, tested on the JSON text),
and the totals are over wins. The player's own answer adds those three. The screen draws only what it is given.

**The achievements of defeats ARE shown to other players** (owner, 2026-12-17 evening: they are funny and earned; the first draft hid
them, this is reversed): "Tu peux le faire", "Je crois en toi", "Mine de rien", "On n'est pas bien la ?", "Meme ma grand-mere", and
the loss causes. The NUMBERS (games lost, games played, win rate) stay the player's own. To another member the list shows earned
cards only: no greyed condition, no placeholder for a locked secret (never a "not yet"). The player's own list keeps everything. The
organisation of the achievements (strip, shelf, medals) is [decided separately](minesweeper-medals-mockup.md).

## 5. Reach

The name area of a ranking row (rank, name, date) is one link to the profile; the replay and the moderator's buttons stay beside
it, never inside. A deleted account (`isAbsentUser`) is plain text. The moderator's page `/games/profile/[id]` (the rhythm of ONE
game, behind the bar-chart button) is another thing and is untouched. The "Demineur #n" badge of the Canari profile still opens the
ranking; the "N succes" counter still opens the player page.

`GET minesweeper/stats` stayed on the server for installed builds that called it, and went with the `1.12.0` floor on
2026-12-21 ([legacy](../../legacy-compatibility.md)); this build never called it.

## "You'll be back" (owner, 2026-12-17)

A new EVENT, not secret: a win that is the player's new best AND passes, in the general ranking, a rival who had passed them
before. Fr "Repasser devant quelqu'un qui t'avait dépassé.", en "Pass someone who had passed you." (charter principle 3: it
rewards a moment, it brings nobody back).

- **"Had passed" is read from the stored scores and their `verifiedAt`, never from a rank log.** For a rival R and the win W of
  player P: P's best was strictly ahead of R's best at some instant (an instant of either player's scores, both having a best), then
  a later score of R beat P's best, and W now beats R's best. Strict everywhere: an equal time passes nobody; behind from the start
  counts for nothing; a banned rival (or one across the review cohort) is no rival; a removed score is simply not a row.
- **Judged in `awardEvents`** (`/* ach:youllbeback */`), one bounded query over the players who scored before the win; credited to
  the win's score, gone only with it (like `back` and `topgun`).
- **Caught up once, silently, in migration 231** (the only number granted): to each player's EARLIEST qualifying win, credited to
  that score and dated by its `verifiedAt`; `ON CONFLICT DO NOTHING`, so a replay adds nothing. The review cohort is not known to SQL
  there (it holds no real player). The local replay list marks 231 `skip` (not schema-only), like 221.
- **The meta "any%" is judged against the catalogue of its award date.** It is "every other achievement held", so adding one
  would take it from every holder who lacks the newcomer. Each catalogue entry may carry a `since` instant (`youllbeback`:
  2026-12-19), and a held `anypct` row is judged against the entries older than ITS `earnedAt`: a holder is not asked for the
  newcomer, a player who earns it from now on is, and **a removed score still revokes it** as before (tested: held before, short of
  one older achievement, revoked).
- The art is a simple powdered white wig (a placeholder; the medal comes from the later design work). Tests: PostgreSQL
  `minesweeper.youllbeback.integration.spec.ts` (passed then repassed, behind from the start, banned rival, removed score, two
  rivals, equal time, the catch-up and its replay).

## Measured on a dev-sized dataset (2026-12-18)

PostgreSQL 16, synthetic scores (1000 players, 20 scores each): the catch-up INSERT of migration 231 takes about 5 s once (3000
scores: 1.5 s; 60000: about 25 s, it grows with scores x rivals); the live `/* ach:youllbeback */` query of one win takes 0.4 ms and
about 4 ms end to end, on the existing `idx_minesweeper_scores_user` (an index on `(userId, verifiedAt) INCLUDE (durationMs)` was
tried and changed nothing, so none is added). The drain's replays are the only CPU, and they are the scheduler's.

## Achievements take the CURRENT state, and are retroactive (owner, 2026-12-17 evening)

*"Achievements must take the current state and update themselves."* Measured read-only on production that evening: 703 scores,
679 with unknown facts (`hasEight`, `guessCount`, `allMinesFlagged` NULL) and ALL 679 with a replay; nobody held "Super 8"; the events
"I'll be back", "Il ne peut en rester qu'un" and "Je suis le roi du monde" were held by 3, 0 and 1 players although many more
qualified, because they were judged only on wins after the 1.11.1 deploy (migration 221 had caught up Top Gun alone). So:

1. **The facts are filled by ONE global background queue, oldest first** (section 3: `MinesweeperFactsScheduler`, advisory lock, a
   terminal mark for a replay that fails, one log line per batch with the `pending` count and a "catch-up complete" line at the end).
   When the last pending win of a player is read, **that player is brought to the current state** (`achievements.refresh`: their rank
   events of the standing now, then a full reconcile). New scores keep computing their facts at submit.
2. **Reconcile is the current state.** Every `win`, `history` and `meta` achievement is recomputed from all stored facts (the design
   already: a fact filled by the drain is read by the next reconcile, "Super 8" included).
3. **Rank events are also judged against the standing NOW** (`awardCurrentEventsIn`, on the player's own read and on `refresh`): in
   the top 10, first of their promo among at least 2, first overall among at least 2, and "I'll be back" from their history (a win
   strictly faster than every one before it). Each is credited to the score that holds it up and inserted silently. **An event is
   never revoked because somebody else passed the player later** (a badge is not taken for another person's act; the rule of
   events since 2026-12-15, kept), and is revoked only with its own credited score.
4. **Migration 231 also catches the three events up from HISTORY** (Top Gun was 221's), by the live rules and at the earliest
   qualifying moment of each player: strict comparisons, banned players left out, the cohort not known to SQL (as 221), `ON CONFLICT
   DO NOTHING`, idempotent. "First of a promo that had ONE player, then two": not awarded at the solo win, awarded at the first later
   win that is a best (tested). An event later lost, someone faster afterwards, stays, as live.
5. **The training medal ("Le Pic qui Chante") is declared by the phone**, only on the solve that completes the training, so whoever
   finished it before the medal existed never declared it. On opening the games page, when the local training progress says it is
   complete and the own achievements do not hold it, `tutorial_done` is declared once through the owed-declaration path (idempotent
   on the server). A held medal costs the one read.

Measured on a PostgreSQL 16 with a production-sized fake set (679 old wins on the real 18 x 32 board, every fact NULL, a real
replay each): see the figure at the end of this page.

**Measured (2026-12-18, PostgreSQL 16 in a container, this workstation):** 679 old wins, each with a real replay of the 18 x 32
board and every fact NULL: the whole catch-up took **257 s (about 4 min 17 s) in 68 ticks of 10 replays**, so about 378 ms of CPU a
replay, the slowest tick 10.6 s (ten replays plus the refresh of the players it completed), the event loop released between two
replays. At one tick every 10 s the real run is about 11 minutes of wall clock, once, then an empty tick costs one read of the
partial index. The migration-231 SQL catch-up of the events took 0.5 s on 700 scores (about 3 s on 20000, 25 s for the `king`
statement alone at 20000: it grows with scores squared, and production holds about 700).

## Delta of review (2026-12-18)

- **The catch-up is SILENT, for every kind** (owner, 2026-12-18: no notification, no toast): the background drain, the refreshes,
  the standing-now events and migration 231 credit win, history, meta and rank events as plain rows. `refresh` and `settle` return
  nothing (silent by type, tested), the drain ignores what a reconcile unlocked, and the only announcements left are a game's own
  award (`judgeNewWin`) and a declaration's answer to the end screen. The training medal declared on opening the games page is not
  shown either.
- **"any%" is judged against the catalogue of its award date read from durable state**, not from a date in code: migration 231
  stamps `minesweeper_catalogue_epochs` (`youllbeback`, `now()`), and a holder is not asked for an entry stamped after their own
  `earnedAt`. A deploy on any day strips nobody; the next entry's migration adds its own row.
- **A failing store is isolated to its row** (a savepoint per row): the row is marked `factsUnreadable` with ONE error line and the
  rest of the batch goes on, so a persistent database error cannot become a ten-second error loop. A win that cannot be read
  yields the scheduler's tick between two replays like any other.
- **The "N of M" caption counts READABLE wins** (those with a replay, or already read): the three replay-derived tiles say "read
  over N of your M readable wins"; mines, cells and play time need no replay and cover every win.
