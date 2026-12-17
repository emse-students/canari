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
ONCE from its stored replay by a bounded drain (`MinesweeperPlayerService.drain`): 20 rows a query, one row at a time, the event
loop released between two replays, one drain per player at a time, started by the PLAYER'S OWN read of their profile (as the
achievements' catch-up, others' reads never write), never by a timer. It ends because every pass either fills a row or adds it
to a skipped set; a win with no stored replay is not selectable, a win that no longer replays is logged at error and left alone.
The drain fills `flagsPlaced` and, with `COALESCE`, the facts of migrations 217 / 221 an older row lacks; it never overwrites one.

**The totals say what they cover.** The three replay-derived tiles count only the rows where `flagsPlaced` is set; the answer
carries `countedWins` next to `wins`, and while they differ the screen says "read over N of M wins so far". Mines, cells, time and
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

**Achievements that tell of defeats are the player's own** (decided here, reversible): "Tu peux le faire", "Je crois en toi",
"Mine de rien", "On n'est pas bien la ?", "Meme ma grand-mere", and the loss causes "Tchao Pantin", "A la memoire de Lounes",
"Bah alors ?" (`LOSS_ACHIEVEMENT_IDS`) are left out of ANOTHER member's list and count. They name a streak or a count of losses;
the decision of 2026-12-15 ("earned only, nothing about losses") already forbade the fact, this closes the one place it leaked.
To another member the list also shows earned cards only: no greyed condition, no placeholder for a locked secret (never a
"not yet"). The player's own list keeps everything.

## 5. Reach

The name area of a ranking row (rank, name, date) is one link to the profile; the replay and the moderator's buttons stay beside
it, never inside. A deleted account (`isAbsentUser`) is plain text. The moderator's page `/games/profile/[id]` (the rhythm of ONE
game, behind the bar-chart button) is another thing and is untouched. The "Demineur #n" badge of the Canari profile still opens the
ranking; the "N succes" counter still opens the player page.

`GET minesweeper/stats` stays on the server for installed builds that call it ([legacy](../../legacy-compatibility.md)); this
build does not.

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
- **The meta "any%" is now sticky.** It is "every other achievement held", so adding one would have taken it from every holder who
  lacks the newcomer. A held `anypct` row now stays held (the meta of someone who earned it is not revoked by a later addition).
  The cost: a removed score no longer revokes it. Accepted, it is a milestone and nobody loses what they had.
- The art is a simple powdered white wig (a placeholder; the medal comes from the later design work). Tests: PostgreSQL
  `minesweeper.youllbeback.integration.spec.ts` (passed then repassed, behind from the start, banned rival, removed score, two
  rivals, equal time, the catch-up and its replay).
