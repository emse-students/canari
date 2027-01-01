# Minesweeper

The easter-egg game in Settings: an 18x32 board with 150 mines (~26% density), generated so that
it can be cleared without guessing, with a ranked leaderboard checked by server-side replay.

| Piece | File |
| --- | --- |
| Engine (generation, solver, play, replay) | `frontend/src/lib/minesweeper/game.ts` |
| Server copy of the engine | `apps/social-service/src/minesweeper/engine/game.ts` |
| Screen (a full-screen PAGE at `/games/play`; the file keeps its historical `Modal` name and path, see below) | `frontend/src/lib/components/settings/MinesweeperModal.svelte`, `frontend/src/routes/games/play/+page.svelte` |
| THE leaderboard (ranking, promo, Stats, moderation) | `frontend/src/routes/games/+page.svelte`, `frontend/src/lib/components/games/MinesweeperStats.svelte` |
| View geometry (fit, bounds, zoom, flick) | `frontend/src/lib/minesweeper/view.ts` |
| The zoom and pan itself (pinch, wheel, drag, flick, double-tap), shared by the game and the replay | `frontend/src/lib/minesweeper/viewport.svelte.ts` |
| Vibration patterns | `frontend/src/lib/minesweeper/haptics.ts` |
| Player settings (per device) | `frontend/src/lib/minesweeper/settings.ts` |
| Per-cell diff behind the render | `frontend/src/lib/minesweeper/cellViews.ts`, `MinesweeperCell.svelte` |
| The hint of an unranked game, drawn as a miner's lamp (client only) | `frontend/src/lib/minesweeper/hint.ts`, `frontend/src/lib/components/games/MinerLamp.svelte` |
| The unranked levels (client only) | `frontend/src/lib/minesweeper/levels.ts` |
| The tutorial: the PATH (page, tabs, families, progress) and one lesson (route, screen, mini-grid) | `frontend/src/routes/games/tutorial/+page.svelte`, `frontend/src/routes/games/tutorial/[id]/+page.svelte`, `frontend/src/lib/components/games/TutorialPath.svelte`, `frontend/src/lib/minesweeper/tutorial/path.ts`, `frontend/src/lib/minesweeper/tutorial/progress.ts`, `frontend/src/lib/components/games/MinesweeperLessonRunner.svelte`, `frontend/src/lib/components/games/MinesweeperMiniGrid.svelte` |
| The lessons (the basics) and the pattern catalogue (the Motifs tab) | `frontend/src/lib/minesweeper/tutorial/lessons.ts`, `frontend/src/lib/minesweeper/tutorial/patterns.ts` |
| Le Pic, the tutorial's guide, and the miner's lamp | `frontend/src/lib/components/games/LePic.svelte`, `frontend/src/lib/components/games/MinerLamp.svelte`, the `--color-pic-*` tokens of `app.css` |
| The game mode modal | `frontend/src/lib/components/games/MinesweeperModeModal.svelte` |
| Challenge issue, replay, scores | `apps/social-service/src/minesweeper/minesweeper.service.ts` |

## The screen is the board (2026-10-07)

*"affichage plein ecran, avec juste un bouton classement qui flotte en haut a droite"* and *"amelioration de
la fluidite et de la facilite de controle"* (user). The game has no title bar and no tabs. **It is a page, not a modal
(owner, 2026-11-25: the modal's portal, focus trap and history overlay cost frames a 576-cell board cannot
spare):** `/games/play` is a full-screen place (`isFullScreenPlace` in `lib/navigation/places.ts`, like the
camera), so the shell draws no header or bar and the page pads itself by the safe area. Leaving it is
navigation: the close and the trophy are `<a href="/games" data-back-link>`, so Back returns to the page the
player came from, and the game starts on mount and stops on destroy (it was an effect on an `open` flag).
**The component kept its name and path.** Everything else floats over the board:

| Control | Where | Notes |
| --- | --- | --- |
| Close, mines left, timer, restart | top left | the close is the only way out on iOS, which has no back gesture |
| Leaderboard | top right, trophy icon only | closes the game and goes to the Games page (`/games`), THE one leaderboard since 2026-11-13; the game has no sheet of its own |
| Game mode (ranked, or unranked at a level) | bottom, the pastille after dig / flag; a tap opens [the mode modal](#the-game-mode-modal-owner-2026-11-27) | **ONE choice of four** (owner, 2026-11-26): Classe, or Entrainement (was "Libre") at Debutant / Intermediaire / Expert. **"Entrainement" = no challenge is requested at the first dig**, so nothing is submitted; stored in `canari.minesweeper.unranked` and `canari.minesweeper.level`; **locked once the first cell is dug** (the pastille then only reminds, without its chevron), since a game's ranking is decided when its board is generated |
| Mode (dig / flag) | bottom centre, thumb reach | what a SHORT press does; a long press does the other. Same stored setting as the old "flags first" |
| Hint (the miner's lamp, was a bulb) | bottom, after the pastille; dimmed until the first dig, which gives it a board to read | **unranked games only** ([below](#the-bulb-a-hint-in-an-unranked-game-owner-2026-11-25)) |

**No zoom buttons.** Pinch, wheel (proportional to the delta, so a trackpad pinch is smooth), and a
double-tap. The double-tap zooms in on the tapped point and out to the fit; it only counts when the first
tap DUG - a second tap on a cell the first tap flagged is a real second action (an unflag), never a zoom.

**Controls.** The board is FITTED as large as the padded screen allows (it used to stop at 1x), refits on
rotation or resize until the player has moved it, and can never be dragged or zoomed out of reach
(`clampView`). A drag works with a plain mouse press too, a flick glides and stops against an edge, the
long press is 100 ms since 2026-12-19 (was 350, 450 before) with a progress ring drawn above the finger, and the phone vibrates on a
long press, a win and a loss. Cell handlers are delegated from the grid (one set, not five per cell).

**Fixed on the way:** a pinch left `justPanned` set, so the NEXT tap was swallowed; and the browser's
touch `contextmenu` reset the long-press flag, letting the trailing click run the primary action on the
cell just flagged.

**The long press works with the mouse too (owner, 2026-12-08).** A primary-button press (finger, pen or the
mouse's left button) held on a cell for the long-press delay runs `secondaryAction` once, with the same ring;
the click that ends the hold is swallowed (`consumeFired`), so the primary action does not also run. ONE
implementation, `minesweeper/longPress.ts` (`LongPress`), serves the game and `MinesweeperMiniGrid`. A pan or pinch
cancels a pending hold (the viewport's `onViewGesture`); Alt + left drag, the middle button and the right button
never arm it. A pointer leaving the grid ends the hold too (`LongPress.leave`, bound by both grids): a release outside the window sends no pointerup. EVERY pointerdown first clears the fired flag, so a hold released off the grid (no click follows)
cannot swallow the next click or right-click. The right-click and the touch long press are unchanged; the touch
`contextmenu` guard (`fired || lastPointerType === 'touch'`) still stops a second run. Pinned in
`MinesweeperModal.mouseLongPress.svelte.test.ts` and the mini-grid test. Not verified: how it feels with a real mouse.

Nothing here touches the engine or the move log, so the server replay and the generation fingerprint are
unaffected. **Verified:** the geometry (`view.test.ts`), the chrome and the moderation sheet in jsdom.
**NOT verified: how it feels** - no gate here sees a gesture; owed ONE look on the Mi 9T and the iPhone
(fit, flick, double-tap, the ring, the vibration).

## ONE leaderboard: the Games page (owner, 2026-11-13)

The game used to carry its own "Classement" sheet (ranking, Stats, admin moderation) next to the
Games page's ranking. The sheet is DELETED; `/games` is the only leaderboard and the trophy leads
there. The page has three tabs - overall, per promo, **Stats** - and carries over everything the
sheet had: each ranking row shows the date of the record (`verifiedAt` as `DD/MM/YY` through `shortDate`, the full `exactDate` in the tooltip, so
**no migration**: the date was already on the score row and in the leaderboard payload); the Stats
tab (`MinesweeperStats.svelte`, loaded when opened) shows ranked games played, wins, lost or
abandoned, win rate, rank, best, average and median time, the sparkline of the latest wins and their
dated list, and the "ranked games only" note; a global admin gets the remove-score and ban buttons
per row and the banned list with unban, each behind a confirmation. The settings sheet stays in the
game (it is about input, not ranking). Pinned by `page.svelte.test.ts`, `page.moderation.svelte.test.ts`,
`MinesweeperStats.svelte.test.ts`, `MinesweeperModal.chrome.svelte.test.ts`. The two sections below
describe the stats and paging mechanics, now on the page (page size 25, "Voir plus").

**Why the ranking appeared after seconds, and the fix (2026-12-26).** The leaderboard SQL costs about 2 ms; the delay was
the page: `onMount` awaited the record and the promo list before asking for the overall board, two sequential round trips,
and every visit began on an empty spinner. Now the overall board starts at mount in parallel with those two reads (the
promo tab still waits for the promo list and loads when it lands), and `frontend/src/lib/minesweeper/boardCache.ts` keeps
the first page per scope IN MEMORY (module-level, never localStorage). A revisit draws the kept page in its first render,
then replaces it with the fresh answer; a failed refresh keeps the kept page and says so (`games_load_error`) and logs.
The copy is dropped when this user's own win is submitted (`submitMinesweeperChallenge`) and after an admin moderation
action; an epoch refuses to write back an answer that was in flight at the drop. Pinned by `page.board.svelte.test.ts`.

## Three levels in an unranked game (owner, 2026-11-25)

*"le demineur est vraiment super dur, la barriere a l'entree est terrifiante ... sans remettre en cause le niveau
du classe"* (owner), then *"priorise les difficultes par generation et pas par taille"*. Libre offers three
levels; **ranked is exactly as before** - the board, the generator, the challenge, the replay and the ranking
([decisions](../../decisions/owner-decisions-of-2026-11-25.md)).

**A LEVEL IS A GENERATION, NOT A SIZE.** Every level plays the ranked board (18x32, 150 mines) on generator 2 and
differs only by the reasoning score that generator climbs to (`targetScore`, [the climb](#generator-v2-owner-2026-11-13)).
The player never sees the number.

| Level | Target score | What the board is |
| --- | --- | --- |
| Debutant | 0 | the first layout the solver clears: guess-free, simple deductions (generator 1's scores were median 11) |
| Intermediaire | 30 | some subset and local reasoning on top (the owner called 26 "interesting") |
| Expert | 60 (`V2_TARGET_SCORE`) | the ranked board's target |

**How the target travels.** `MinesweeperBoard.targetScore` (default `V2_TARGET_SCORE`) is read by
`placeMinesV2` in place of the constant; `createBoard(config, seed, generator, targetScore)` sets it. **Ranked
never passes one**, and the server's `verifySolve` builds its board with the default, so a ranked board is the
one the server replays: pinned by "an explicit ranked target and the default are the same board" and by the
untouched fingerprints. The engine and its server copy changed together (the duplicate gate). A casual game
is never submitted, so its target is the client's alone. A higher target costs more climbing on the main
thread (bounded by the existing swap and node budgets; a worker was judged not worth it (0.3 s, roadmap 2026-12-06) and stays
unbuilt: reopen it if a phone reading shows a stall.)

**The levels are three of the four modes of [the mode modal](#the-game-mode-modal-owner-2026-11-27)** (`levels.ts`:
`PLAY_MODES`, `LEVEL_SPECS`). **The grid is the same at every level, so choosing one redraws nothing.** A ranked
start that fails and falls back to a casual game plays Expert's target.

**Stored per device** (`canari.minesweeper.level`, validated on read; a value that is not a level is logged and
ignored). With none stored, a player who already chose ranked or Libre on this device (`canari.minesweeper.unranked`
is set) starts on Expert, the board they knew; a newcomer starts on Debutant. **The default is answered ONCE and
stored** the moment it is resolved: asked again on a later open, it would read the Libre choice the newcomer
has just made and turn their Debutant into Expert (review of #4091; pinned across two modal mounts).

**Losing stays as it is**: no undo after a mine (owner's answer).

**Pinned:** `levels.test.ts` (every level on the ranked size and generator, Expert on the ranked target, targets
rising; three fixed seeds per level, each board naming its own target and guess-free, the mean score rising
from Debutant to Expert; the four modes and their order; a newcomer unranked, a stored choice kept; the level
default and a bad stored value), `game.test.ts` (an explicit ranked target equals the default, cell for cell;
target 0 stops before any swap), `MinesweeperModal.levels.svelte.test.ts` (a newcomer in Libre on Debutant;
a level pick redraws nothing and is stored; the mode locked after the first dig; each level generates with its
own target; a ranked game asks for its challenge as before and generates with the ranked target whatever Libre
last used). **Owed:** the phone
reading, and the first-dig time of Expert on
a phone, unchanged from ranked.

## The mode sheet (owner, 2026-11-26)

> **Superseded 2026-11-27 by [the game mode modal](#the-game-mode-modal-owner-2026-11-27)**: the bottom sheet is deleted, "Libre" is now "Entrainement". The reasoning below (one choice of four, the newcomer plays unranked, locked after the first dig) still holds.

*"change le bouton de mode libre/classe ... propose moi des designs"* - four designs were proposed (a pastille
opening a sheet, a start screen on the grid, a four-segment bar, two stages) and the owner picked **the pastille
that opens a sheet**. The Classe / Libre toggle and the level chip that cycled without showing what it cycled
through were two controls for what is ONE choice, and a newcomer landed on the ranked board, the barrier to entry.

**The pastille** (the bottom bar, after dig / flag) wears the current mode: the trophy and "Classe", or a plant
that grows with the level (Debutant, Intermediaire, Expert) and its name, with a chevron while it can be opened.
**A tap opens the sheet** (`MinesweeperModeSheet.svelte`): a radio group of the four modes, each with a line on
what it is, the current one checked, a way to the tutorial, and Escape, the scrim or "Fermer" to leave. A pick is
stored (`canari.minesweeper.unranked`, and the level when it is a level) and the sheet closes. The names and lines
are `modeLabels.ts`, the list and the stored choices `levels.ts`.

**A newcomer plays Libre on Debutant** (owner, 2026-11-25: *"Libre + Debutant tant qu'aucune victoire"*): with no
stored choice `loadMinesweeperUnranked()` answers unranked, and ranked is one pick away - no hard lock. Nothing is
written until the player picks. **A player who always played ranked without ever touching the old toggle has no
stored choice either, so their first game after this change is Libre; one pick in the sheet brings back Classe
and is kept.**

**Locked after the first dig, as before**: the pastille is disabled once the board exists or while the first dig
waits for its challenge (the mode is being decided), and the sheet cannot be opened then. The bulb sits beside it
from the start in Libre, dimmed until there is a board to read.

**Pinned:** `MinesweeperModeSheet.svelte.test.ts` (the four modes in order, the current one checked, a pick
reaches the caller, the three ways out, the tutorial link), `MinesweeperModal.chrome.svelte.test.ts` (a newcomer in
Libre on Debutant and the mode locked after the first dig, the sheet and a remembered pick, a ranked pick asks for
its challenge), `MinesweeperModal.levels.svelte.test.ts`, `MinesweeperModal.hint.svelte.test.ts` (the pastille is
locked while the challenge is awaited). **Owed:** the phone reading
(reading, items 7 and 13).

## The game mode modal (owner, 2026-11-27)

*Validated on a canvas, 2026-11-27.* **The bottom sheet of [the mode sheet](#the-mode-sheet-owner-2026-11-26) is
DELETED** (`MinesweeperModeSheet.svelte` and its test): one chooser, a CENTERED modal, "Nouvelle partie"
(`MinesweeperModeModal.svelte`). Three kinds, stacked as rows in the order a newcomer climbs them (owner, 2026-12-01:
*"mettre en valeur le module d'apprentissage, et ainsi avoir 3 cases, 3 modes"*) - **"Apprentissage"** (*Le tutoriel,
pas à pas.*), **"Entraînement"** (*Indices permis, rien n'est compté.*) and **"Classé"** (*Chrono et classement. Pas
d'indice.*) - and, under Entraînement only, the three levels; a **"Jouer"** button; the line *"Tu pourras changer
ensuite depuis la pastille en bas."*. **Picking Apprentissage turns "Jouer" into the link to `/games/tutorial`** and
hands no mode to the caller (the tutorial used to be a link under the button; three columns leave under 90 px for
"Entraînement" at 360, hence rows). The ranked grid line under "Classé" (*"18 × 32 · 150 mines · ..."*) is removed
(owner, 2026-12-01: *"il ne sert à rien"*). Escape, the scrim and a cross leave without choosing.

**The three icons are one family in one box** (owner, 2026-12-06, who liked the lamp: *"la lampe qui est super"*):
`MinerCap.svelte` (Apprentissage) and `MinerTrophy.svelte` (Classé) are hand-drawn SVG in `MinerLamp`'s hand (flat
`--color-pic-*` fills, one lit facet, brass details; no icon library), and the three sit in one fixed `size-8` box,
centred, so the titles start at one column.

**"Libre" is renamed "Entraînement" in every user-visible string** (the pastille reads "Entraînement · Débutant", the
stats note says "mode Entraînement"; English: "Training"). The stored keys did not change.

**It opens by itself at EVERY launch of a game** (owner, 2026-11-28: *"quand j'appuie sur Jouer, la modale qui propose classé ou non classé n'apparaît pas ?"*). The first version opened it only at the very first game on a device (no mode stored AND no minesweeper history, `isFirstMinesweeperGame()`), so any player with a level, a setting or a stat on the device pressed "Jouer" and landed on a board whose mode had been chosen for them: the modal was not broken, it was gated off by design, and the design was wrong for the people who press "Jouer". Now `/games/play` mounts `MinesweeperModal` with `askMode` (the route is the launch: the Games page's "Jouer", the tutorial's game link), so the modal is open on arrival, on the STORED mode (a returning player confirms with one tap on "Jouer"), and never while `modeLocked` or `board.minesPlaced`. The component's own default is `askMode = false`, so a mount that is not a launch (every other test, a future embed) does not ask. The three history helpers (`hasStoredMinesweeperMode`, `hasMinesweeperHistory`, `isFirstMinesweeperGame`) are DELETED with the gate they fed. **On the page itself (not the modal), Escape closes the settings panel, then follows the Back link; the page carries a visually hidden `h1` (2026-12-16).** **Dismissing it without a pick (Escape, scrim, cross, Back, "Jouer" on Apprentissage) STORES NOTHING**: the default or the stored mode just plays, and the pastille of the bottom bar opens the same modal again before the first dig (charter, principle 3: it is asked, it never counts or calls anyone back). Focus moves into the dialog on open and back on close (`focusTrap`), and both radiogroups are roving (one tab stop, arrows move and pick). "Jouer" writes exactly what the sheet's pick wrote (`canari.minesweeper.unranked`, and `canari.minesweeper.level` for a level); the draft inside the modal writes nothing until then. Ranked offers no hint, as before (`hintOffered`).

**The Android Back key closes the modal and the game stays** (reading on the Mi 9T, 2026-11-27, reading item 13: Back on the old sheet left `/games/play`). The modal takes a history entry through `historyOverlayStack` exactly as `shared/Modal` does, released when it goes; pinned in `MinesweeperModeModal.svelte.test.ts` and `MinesweeperModal.chrome.svelte.test.ts`.

**Pinned:** `MinesweeperModeModal.svelte.test.ts` (the cards and their lines, the levels under Entraînement only, "Jouer"
commits and nothing before, the ways out, Apprentissage turning "Jouer" into the tutorial link), `MinesweeperModal.chrome.svelte.test.ts` (opens by itself
when launched (`askMode`) whatever the device holds, the pastille reopens it, a dismissal stores nothing, roving arrows and focus, ranked asks for its challenge,
a level pick is stored), `MinesweeperModal.levels.svelte.test.ts`, `routes/games/play/page.svelte.test.ts` (the route asks, a returning player included).

## The tutorial path (owner, 2026-11-27)

*Validated on a canvas (Le Pic's sheet, the path, a lesson, a solved lesson, the mode modal), 2026-11-27.* The
tutorial is no longer a list of lessons with "next": `/games/tutorial` is a PATH, `/games/tutorial/<id>` one lesson.

**The path** (`TutorialPath.svelte`, `tutorial/path.ts`): two tabs, **"Les bases"** (the five lessons of `lessons.ts`)
and **"Motifs"** (the 29 of `patterns.ts`, grouped under their sections: the families). Each is a zigzag of diamond
tiles - **done is green with a check, the current one is yellow with Le Pic standing on it, the rest are white**. A
tile wears the short name of its lesson ("B1", "1-2-1"); one too long for it wears its position and the name beside.
Under the tabs: Le Pic's line, the progress of the family the player is in (a bar and "2 / 8") and a **"Continuer ·
<next>"** button to the first lesson not done; when a tab is complete it offers a game. **THE ORDER IS ADVISED AND
EVERYTHING STAYS OPEN**: every tile is a plain link whatever is done; "current" is only the first not done.
The catalogue's old route `/games/tutorial/patterns` is gone: it is the Motifs tab, and its jump list is the path. **The active tab lives in the URL (`?tab=patterns`, `parseTab`/`tabUrl`)**, and a lesson's "Retour au parcours" and solved-screen links carry the tab of its family (`tutorialPathHref`), so returning from a pattern lands on Motifs.

**The path scrolls ONLY WHEN ITS TARGET IS NOT FULLY VISIBLE** (`tutorial/pathScroll.ts`, 1.8.4-alpha.1). It used to centre the current tile on mount with `scrollIntoView({ block: 'center' })`, which moves ANY page that overflows by a few points: on the iPhone the five-tile basics tab overflowed by about 53 pt (home-indicator inset) and opened offset, its back link under the header, while the Mi 9T fitted. A target already wholly between the scroller's top and the pinned sheet leaves the page at the top the layout gave it. **The current tile's row carries `mt-6`**: Le Pic (64 px) is taller than the 58 px row and reaches into the row above, where the next tile's diamond overhangs (Mi 9T, node 2 over the avatar).

**One lesson** (`MinesweeperLessonRunner.svelte`): Le Pic beside a speech bubble that says the goal, then each step of
the lamp (his mood: thinking at the start, pointing while he explains, glad on the last step, worried after a mine),
the existing playable mini-grid and its marks (unchanged), the legend of the three colours (always shown), and a bottom
bar - **Recommencer, the lamp, Passer** ("Passer" goes to the next lesson without recording). Solving it (the mini-grid
says so once) records it and shows **the solved state** (the title and the count in the BUBBLE, the actions in a bar-high panel: see "The solved state replaces the bubble" below) (owner, 2026-11-29, relayed from a player: the old
full-screen card appeared the instant the answer was found and hid the grid): the grid, its revealed cells and the
last step's marks stay on screen (locked), Le Pic holds the flag, the bubble keeps the last step's text under the summary, and the panel
(`data-testid="tutorial-solved"`) takes the place of the bottom bar: "Motif maîtrisé !" ("Leçon réussie !" for a
basics lesson), the family count ("n / total"), **"Motif suivant · <name>"** and a back arrow (aria-label "Retour au parcours"). **The panel is COMPACT (since 2026-12-01 it holds only the actions)**
(the green call to action beside the back arrow, nothing else; the name, the title and the count moved into the bubble on 2026-12-01 - the older two-row form stacked to about 250 px in a review), and **the success is announced by focus**: the title takes focus (`tabindex="-1"`, `preventScroll`) when the panel appears, and it is the ONLY announcement: while solved the bubble drops its `role="status"` / `aria-live`, which would read the same words twice. No timer: the player leaves
by tapping. The lessons, their proofs and
`lessons.test.ts` are untouched.

**SUPERSEDED by "The solved state replaces the bubble" below (2026-12-01; the panel is no longer 136 px nor sticky over the grid). Measured (2026-11-29, Chrome emulating a phone, the tall `chain` pattern, 5 x 8 cells, solved by clicking, dev server with a stubbed API).** Panel before the fix: 197 px (title wrapped to 90 px, the next button to 70 px at 360 wide). After the compact fix: **136 px at 360 x 640 and 109 px at 390 x 844** (title 21-43 px, call to action 48-57 px). Scrolled to the bottom of the page the last grid row ends **76 px ABOVE the panel's top and the last step's marks 196 px above it, at both sizes** (the legend sits between): the panel never covers the solved grid at rest. Scrolled to the top, a sticky panel necessarily overlays whatever is below it (360 x 640: grid bottom at 930 px, past the 640 px window even without the panel; 390 x 844: 860 px against a panel top of 686 px), so the grid's lower rows are reached by scrolling, like before the solve.

**The solved panel is PINNED** like the bottom bar it replaces (1.8.4-alpha.1; iPhone: "Retour au parcours" sat partly under the tab bar and scrolled with the page): the same `sticky bottom-0` convention below.

**The lesson fits at any text size (2026-12-01, read at `--type-scale` 1.3 on 360 x 640).** Text scales, `rem` does not, so nothing in the chrome may be a fixed width or height around a label. The bottom bar is `min-h-20` and a three-column grid `minmax(min-content, 1fr) auto minmax(min-content, 1fr)`: the outer cells are equal while they fit and never narrower than their longest word ("Recommencer" was cut by a fixed `w-16`), the lamp may sit off-centre at the largest sizes rather than clip. The legend wraps (`flex-wrap`, no `nowrap`, no `overflow-hidden`). The board lives in a SLOT (`tutorial-board-slot`, a `container-type: size` flex child between the counter and the gestures), and `--ms-cell` is computed from the slot's own `cqw` and `cqh`: the old `--ms-chrome: 5rem` guess for the counter and the gestures was outgrown when the gestures wrapped to three lines. The floor of the cell is 1rem (was 1.5rem: the 8-row `chain` hit it and overflowed by 18 px at text 130% on 360 x 640, and still by 2 px at 1.25rem), and the SLOT centres with `items-center-safe justify-center-safe` and scrolls (`overflow-auto`), so if the floor ever binds no row is unreachable (plain centring overflowed upward over the counter). MinesweeperMiniGrid needs a parent of definite height. **Measured** (static build, Chrome emulating a phone, 34 lessons x 360 x 640 and 393 x 852 x text 100 / 115 / 130%, a probe comparing each label's text range with its box and the region's `scrollHeight`): before, "Recommencer" overflowed its cell in all 204 captures (even at 100%) and 8 lessons scrolled inside the board region at 360 x 640 / 130% (up to 13 px); after, 0 clipped labels, 0 page overflow, 0 region overflow beyond 1 px of rounding, the smallest cell 19 px (`chain`, 360 x 640 / 130%).

**The bottom bar stays clear of the tab bar** (iPhone reading, 2026-11-27: the old lesson buttons sat under the floating bar until the page was scrolled; review of #4222, 2026-11-28: the first fix, `fixed` at `--bottom-nav-reserve`, did not pin). **It is `sticky bottom-0`, never `fixed`**: the shell's scroll wrapper `.page-scroll-wrap` carries `will-change: transform`, which makes it the containing block of every `fixed` child, so a fixed bar scrolled away with the page and `md:left-24` counted the rail twice. A sticky `bottom-0` stops at the wrapper's PADDING edge, and the wrapper reserves `--bottom-nav-reserve` exactly where the app has a tab bar (`pageScrollPaddingClass`): the bar rests flush on the tab bar and, with none, on the screen edge, on every platform (the native bar overwrites the reserve). **Measured in the real shell at 390 x 844** (a temporary route inside `routes/+layout`, the tab bar visible, 49 px): the lesson's bar and the path's sheet both end at y = 795, the tab bar's top, at scroll 0 and at the end. The negative margins bring it to the page gutter (`-mx-4 md:-mx-8`) and `-mb-(--page-column-top)` lets it rest on the tab bar at the END of the page too (without it the column's bottom padding stopped it 24 px above); no spacer is needed. **One convention for both** (the bar and the path's sheet): a bottom `reserve` offset on top of the wrapper's padding would count the tab bar twice (`PlanningList` does it that way; it is not the convention here). Pinned in `MinesweeperLessonRunner.svelte.test.ts` and the path's page test as the mechanism (sticky, no fixed, no spacer, no reserve offset).

**Progress is a per-device convenience**, stored like the other minesweeper settings (`tutorial/progress.ts`, key
`canari.minesweeper.tutorial`: the solved ids and whether the lamp was ever used): read synchronously, validated on
read; a value that is not what we wrote is **logged and ignored** (the path starts blank), an id that no longer exists is
dropped with a log. It never reaches the server.

**NO STREAK, NO FLAME, NO MEDALS, NO POINTS** (owner, 2026-11-27: *"pas de flamme, ça rentre en contradiction avec les
principes non ? C'est juste un tutoriel et des niveaux"*). **Charter, principle 3 - your attention is not for sale**
("ni séries à entretenir"): a streak or a medal is a mechanism that calls the player back, which the charter refuses, so
the design's medal tile was dropped and a test holds the page free of them. What remains is a record of what was done.

**Le Pic** (`LePic.svelte`, the owner's name for the guide): a student of the Mines in grand uniform, drawn in SVG - a
black tunic with two gold button rows, a white lapel open on ONE side, an embroidered collar, single-loop cord
epaulettes, a belt with two round gold plates and a chain, a kepi with a light top and NO insignia, a short fringe, thick
glasses and a thin moustache. Props `mood` (neutral, happy, think, worried, surprised), `pose` (rest, point with the arm
raised in one piece, flag holding the red minesweeper flag) and `size`; an `aria-label`. The geometry is the validated
canvas's, copied as it is; its colours are the **fixed `--color-pic-*` tokens** of `app.css` (a drawing keeps its own
palette in both themes, like the call colours), never a hex in a component.

**The miner's lamp** (`MinerLamp.svelte`, owner, 2026-11-27: the hint is a lamp, *"pas une ampoule"*): a safety lamp, a
glass cage between two brass rings, a flame burning while `lit`. It is the tutorial's "Indice" button - a big round
yellow button with its label ("Indice", "Indice suivant", "Masquer l'indice") and one dot per step, **pulsing until it was
used once on this device, and never under `prefers-reduced-motion`** - AND the hint button of the unranked game, which
lost its bulb (owner: *"je veux une app homogène"*; it is lit while a hint is shown). The hint's logic (`hint.ts`) is
untouched.

**Pinned:** `path.test.ts` (the families, all open, "current" is the first not done), `progress.test.ts` (per device,
invalid values logged and ignored, unknown ids dropped, a refusing storage survived), `routes/games/tutorial/page.svelte.test.ts`
(tabs, tiles, done and current from the storage, every tile a link, Continue, no streak or medal),
`MinesweeperLessonRunner.svelte.test.ts` (the bubble and the mood, the lamp and its pulse, a mine, solved once and
recorded, the solved panel with the grid locked, the marks kept and the focus announcement, Passer), `routes/games/tutorial/[id]/page.svelte.test.ts`, `LePic.svelte.test.ts` (poses,
moods, no raw colour, the lamp's flame). **Owed:** the phone reading.

### No edge-swipe Back over the board (user, 2026-12-15)

Swiping in from a screen edge while playing threw the player out of the game. The board is the
page (`/games/play`), so the only mechanism was **Android's system back gesture** (the page saw
`touchstart > touchcancel`); no `swipeBack` action runs there and the iOS WKWebView is built with
`back_forward_navigation_gestures: false`, so iOS never had one. The board viewport carries
`{@attach fromAction(edgeBackOff)}` (`lib/actions/edgeBackOff.ts`), the ONE declarative opt-out any future game or
drawing surface reuses: it excludes BOTH edges over the element through the `canariGestures` bridge
([mobile](../mobile.md#the-right-edge-back-gesture-is-excluded-over-the-message-list-and-only-there-2026-10-14))
and sets `data-swipe-back-off`, which the app's own `swipeBack` actions already honour. No native
change. **Cost:** Android honours 200 dp per edge, so the left edge keeps the middle 200 dp and the
right edge the bottom 200 dp (native's anchors); higher or lower the system swipe still goes Back.
The hardware and 3-button Back are not gestures and still leave the game.
**Owed (Mi 9T, next pre-release):** in a game, swipe in from the left edge at mid-height and from the
right edge near the bottom: no Back; the Back button still leaves; the Games list keeps its Back swipe.

### The solved state replaces the bubble and never the board (2026-12-01)

Read on `1.8.5-alpha.3` ([readings](../../device-verification.md)): the solved panel stacked two rows (title, count, then the call to action: about 110 px at text 130%) in place of the 80 px bar, so the board slot lost 30 px or more at the moment of success and fell to 0-12 px on 7 lessons at `360x640` / 130%. The fix is structural, not a smaller panel. **The bubble is already the lesson's one fixed-height box, so the success takes ITS place** (`solvedSummary` snippet: the lesson's short name, the title "Leçon réussie !" / "Motif maîtrisé !" which takes focus, the "n / total" count, in a `flex items-start` row where the title wraps and the other two never shrink; the last step's text, the "why" of the solve, stays UNDER that row and scrolls inside the bubble, and the bubble is NOT a live region while solved so the focused title is the only announcement). The bar height is one token (`barHeight`, `min-h-20`) shared by the playing bar and the solved panel, pinned by a test; **the panel under the legend keeps only the actions and is exactly as tall as the playing bar (`min-h-20`)**. The board's slot therefore has the same height solved or not, by construction. A short screen (`@media (max-height: 44rem)`) takes `--ms-bubble-h: clamp(5rem, 13dvh, 12rem)` and a `gap-1.5` column gap, written `[@media(max-height:44rem)]:gap-1.5` on the section (a floor of 5 rem, and the text still scrolls inside under its fade): that is what lets the 8-row `chain` board (136 px at its 1 rem floor) fit at `360x640` / 130%, where it was cut by 19 px, so the slot no longer scrolls on any goal. The page never scrolls (unchanged). **The query reads the viewport height, which is not what was captured:** the captures are `360x640` and `393x852` only, so a `360x720` phone at text 130% (720 px is above the 44rem = 704 px line, so it keeps the roomier layout and may still be tight) was NOT captured, and `dvh` follows the browser chrome (the small viewport) where the media query follows the layout viewport; a phone between them is a reading owed.

**Measured** (static build, Chrome emulating a phone, `cap-solved` probe: 34 lessons x `360x640` and `393x852` x text 100 / 115 / 130%, goal and solved states, 408 captures per build; "cut" = the grid's box leaves the slot's): before, solved at `360x640`: 1, 4 and **15** boards cut at 100 / 115 / 130%, the slot down to 106, 28 and **0** px, and the goal of `chain` cut by 19 px at 130%; at `393x852` none cut. After: **0 boards cut in all 12 cells, the solved slot equal to the goal slot** (174 / 142 / 103 px smallest at `360x640`, 288 / 274 / 240 at `393x852`), page overflow 0 everywhere, `chain` at 130% drawn whole (slot 137 px for a 136 px grid, 16 px cells). The only inner scroll left is 2 px on `gt_two_lt` solved at `393x852` (a count badge overhanging the grid, not a cut row, unchanged by the fix). The title-over-counter overlap reported on `chain` was not reproducible by an element-rectangle probe even before the fix; the new layout has no two elements sharing a row but the flex row above. The bubble's goal text scrolls inside itself 13 px more on a short screen (it already did): a reading of the real screens stays owed.

### The tutorial against its mockups (owner review, 2026-11-28)

The owner's five mockups (the path, a lesson with the lamp and its three hints, "Motif maîtrisé", "Nouvelle partie", Le Pic's sheet) were compared with the shipped screens at 390 x 844. **Done:** the path's intro is a plain bubble (Le Pic stands on his tile, he is no longer drawn twice) and the family progress with "Continuer" is the **bottom sheet** of the design (sticky above `--bottom-nav-reserve`, rounded top, a 56 px green call to action in the display face); the lesson's tag takes the design's colour logic (the accent colour while the lamp speaks, muted for the goal; sentence case, the capitals of the mockup are refused by `uppercaseTracking.test.ts`); the solved state first had a full-screen card (large Le Pic, glow, confetti); **it was REMOVED on 2026-11-29** (a player: it hid the grid the instant the answer was found) for the compact panel under the grid described above, with no confetti or glow; "Jouer" of the mode modal is the 56 px display-face button; the Games ranking shows the day and the hour (`shortDateTime`, the locale's clock).

The lesson's mini-grid cells are as big as the mockup's (up to 3.75rem, fitted to the columns of the board, numbers in the display face) instead of 2.5rem.

**Owner's answers on the review (owner, 2026-11-28).** (1) **Green, in the learning path only**: "Continuer" and "Motif suivant" are GREEN as in the mockup, through a `success` variant of `Button` (`bg-green-solid`, white text; `--green-solid` is a new fill token because `green-ok` is a text/edge green at 2.6:1 under white, as `red-solid` is for red) - yellow stays the primary everywhere else, "Jouer" included. (2) **The lesson and solved screens follow the theme**, they are not always dark. (3) **The path follows the mockup completely**: the short "Apprendre" header, the path running UPWARD (first lesson at the bottom, by `flex-col-reverse` on the stack and on each family, so the DOM and the tab order stay first-to-last), the mine-cart and headframe scenery (decorative, `aria-hidden`, the muted text tone), 58 px between tiles, the bottom sheet with a menu button (the catalogue: it opens the "Motifs" tab and scrolls to the top) beside the green "Continuer", and a check on a "Les bases" tab once complete. (4) **The lesson chrome SHIPPED (owner chose the full proposal, 2026-11-28)**: the lesson draws its own header (back arrow, the family label in sentence case, the lesson's OWN title as the `h1` - no hand-typed article - and "n / total" on the right), full-width progress segments under it, the legend of the three colours on ONE row with short labels ("Mine sûre", "Groupe de cases", "Case sûre", Paraglide fr and en), and a full-bleed bottom bar `fixed` above the tab bar at `--bottom-nav-reserve` (the shell's one measure, which already carries the iOS safe-area inset; seen in a browser, NOT yet on a device). **The mines counter is shown ONLY when the lesson gives a total**: the grid renders it when `!lesson.open`, so it is derived from the data with no list of names. Shown on the five basics (reveal, flag, autoflag, chord, counter) and on the patterns `mine_counting` and `combinations`; hidden on the 27 other patterns (every open grid, 1-1 included), where it used to read "?". Pinned in `MinesweeperMiniGrid.svelte.test.ts` (the set of lessons that show it is asserted).

**Still NOT matched, and why.** *Fonts:* the mockups set headings, tiles and buttons in Fredoka and the rest in Nunito; the app already carries exactly those two (`--font-display`, `--font-body`) and its rule is that Fredoka is the title, a name and a call to action (design-reference, Typography), so nothing was added. *Colours:* every mockup colour maps to a token (`accent`, `green-ok`, `green-solid`, `red-err`, `cn-surface`, `cn-bg`, `cn-border`, the `--color-pic-*` drawing palette). *The legend's 3 px outlines, the card's 3 px border:* the scale has 2 and 4 px, no raw px. *Capitals on the lesson tag:* `uppercaseTracking.test.ts` refuses them (audit M3), so it is sentence case. *The 3 D edge of the yellow buttons:* one button, one look.

### The mockups' visual language, applied to the whole game (owner, 2026-11-28)

The owner asked for the whole minesweeper in the language of the mockups ("bien style"): **raised and sunk tiles, thick outlines, panels with a hard bottom edge, the display face for numbers**. It lives in ONE set of tokens in `app.css` (`--ms-hidden`, `--ms-hidden-hi`, `--ms-hidden-edge`, `--ms-open`, `--ms-dash`, `--ms-panel`, `--ms-panel-edge`, `--ms-tile`, `--ms-tile-edge`, `--ms-ring`, `--ms-border-w`), a dark value (the mockup's own navy) and a light one (the same relief on light surfaces), and no component carries a hex. A hidden cell is a raised face with a lit top edge and a shaded bottom edge (a gradient and a `border-bottom`, NOT a box-shadow, so the hint's ring and glow keep working and the board's geometry is untouched), a dug cell is flat and sunk, a cell the picture only suggests is dashed, and the cell a lesson reads wears the `--ms-ring` ring (white in dark, ink in light). It covers the board, the lesson's grid, the bubble, the bar, the path's tiles, banners and sheet, and the mode modal's cards. The success button has its 3-D edge. Thick outlines (3 px) are `--ms-border-w` through `border-(length:--ms-border-w)`.

**THE RESTYLE NEVER GETS IN THE WAY OF PLAY (owner, 2026-11-28).** The play loop (`/games/play`: a dig, a flag, a chord, any board update) takes no transition, no animation and no delay, and the relief is static paint. This keeps and finishes the earlier decision: the animation setting of 2026-11-18 ("The dig no longer fades when animations are off", #3845, below) made the cell's crossfade follow `--ms-anim`, but its NORMAL speed still left the base layer's 180 ms colour fade on every cell; the owner's rule removes it at every speed (`MinesweeperCell`: `button { transition: none }`, pinned by the rule and by the computed duration at "off", "fast" and "normal"). The relief is a gradient and a `border-bottom` INSIDE a `box-border` cell: the cell's box and touch area stay the `--ms-cell` size, unchanged (asserted), there is no hover or pressed state (a state is a repaint, and a hover sticks on a touch screen) and no per-cell filter or blur (no filter at all since 2026-12-16: the hint is a static ring). The tutorial and solved-screen decoration (halo, confetti, the lamp's pulse) stays: it is not in the play loop. **Measured** (Chrome, 576 cells, an rAF probe, the old look re-injected for comparison): at normal speed both looks sit on the two-frame floor of the probe (33 ms median, dig and full repaint), at 4x CPU throttle the noise (10 to 300 ms) exceeds any difference, so no regression is measurable; a phone reading (the Mi 9T, an expert board) stays owed. **Overflow, every level** (360 and 390 wide, at rest and after a dig and a flag; the three levels share ONE 18 x 32 board, only the generation differs): the document is exactly the window wide (`scrollWidth` = `innerWidth`), no element under `overflow` hidden holds wider content and none sits outside the window, cell 18.5 px at 360 and 19 px at 390 (unchanged).

**The lamp's black glass was a Tailwind purge, not a drawing.** The lamp was already the mockup's drawing, point for point; the glass was black because `MinerLamp` built the token name with a template string (`--color-pic-${lit ? 'glass-lit' : 'glass'}`), and Tailwind emits a theme variable only when it finds its name written out in a source file. The variable did not exist, the `fill` fell back to black, and the flame burned on a black pane. Both names are now spelled out in full, and `LePic.svelte.test.ts` reads the source and refuses a name assembled by a template. **The general rule: a `--color-*` theme variable read through `var()` must appear in full somewhere in the source.**

**The path is a picture, not a text list.** The diamonds carry the path and no label stands beside a tile (its accessible name is still its full lesson title; the current one is named by the sheet's "Continuer"). A family is a banner on the path (a pill with the name and nothing else), the progress is written in the bottom sheet only, the scenery (cart, headframe, ore, `PathScenery.svelte`, decoration) is spread one per family, the intro is one short sentence, and every text is one of `text-sm` / `text-lg` display. The page scrolls to the current tile or, when the open tab is complete, to the stack's bottom (its first lesson), again on every tab change after the new stack is drawn, with `behavior` taken from `prefers-reduced-motion`; the catalogue button opens Motifs and does the same. Each decision is logged (`path scroll target`, `path catalogue opened`). The lesson grid's cell size is measured on its own column (`cqw` on a size container), not on `100vw` minus a guessed gutter.

**The production audit of 2026-11-28 (D1-D7), and what fixed each** (D8, the scroll position carried across routes, is a separate item and untouched). Measured in Chrome at 360x740 and 390x844:

- **D1/D2, the legend and the band above the tab bar.** The lesson page is a `PageContainer fill` column and its bottom bar is `sticky bottom-0 mt-auto -mb-(--page-column-top)`: it rests on the padding edge of `.page-scroll-wrap`, flush on the tab bar (bar bottom = tab top, 691/691 and 795/795), whatever the content height, and the legend ends above it.
- **D3, cells under the bar.** A few cells (6 at 360, 3 at 390) start under the 160 px bar at scroll 0; the page scrolls (866 px of content), and nothing is covered at the end of the scroll. The board stays 18x32 at every level: the 2026-11-25 owner decision (#4108, commit 795a147c0).
- **D4, the bubble jump.** The bubble is a one-cell grid holding every text it can show (goal, each hint, lost) as invisible ghosts under the one live `role="status"` text, so its height is that of the longest and the legend never moves when a hint replaces the goal (legend top unchanged, 620 and 600). The 37 px band seen after a lamp press was this height change.
- **D5, the `/games` title.** The header stacks (`flex-col`, row from `sm`), the title is not `truncate`d.
- **D6, the unshaded bands on Android.** The mode modal's scrim and the game-over shade do not reach the safe-area insets, so `screen-shade` draws four bands of the insets' size (`SAFE_*` of `sideSafeArea`) in the same tone.
- **D7, the HUD and the bottom bar moving during play.** The counter and clock have a minimum width (`3ch`, `7ch`), both pills `min-w-32`, and the chevron is always rendered (`invisible` once the mode is locked): the pill is 208 px wide and the bar's three items sit at the same x at the start, after the first dig and past 10 s.
- **Review of #4222 (measured in a REAL 360 px wide frame, Chrome headless, the app's own compiled CSS).** (a) **The mode modal overflowed at 360 x 640**: with the audit's Android insets (top 84, bottom 60: a 496 px stage, 472 for the dialog) it needed 554 px (an inner scroll, the last two lines cut), and even with 36/48 insets (524 available) it needed 554. It was then 443 px at 360 x 640 (training; ranked 429): overlay and dialog `p-3`, `gap-3`, Le Pic 44, "Jouer" `min-h-12` (48 px). Since 2026-12-01 the cards are three `py-2` rows with 26 px icons and the tutorial link under "Jouer" is gone (about +60 / -40 px by estimate, not yet re-measured: the fit is owed to the tutorial captures of 2026-12-01). Pinned by class in `MinesweeperModeModal.svelte.test.ts`. (b) **The legend** reads "Groupe de cases" / "Group of cells" (the outline marks cells, not mines) and still fits ONE row at 360 in both languages (328 px wide, three 16 px lines). (c) **The lesson's bottom bar is content-sized** (`min-h-36`, not `h-40`): 151 px at 360 x 640 (was 160), identical at the goal and at a hint because the lamp column has a fixed width (`w-28`) and a one-line label. (d) **The flag icon needs no change**: the board's cells are scaled as a whole by a transform (a 28 px cell with a 4 px edge leaves 24 px for a 14 px flag at any scale); the tutorial grid's icons are `size-6` in cells of at least 36 px.

Not seen on a real device: the iOS safe areas and the phone's frame rate.

## The tutorial (owner, 2026-11-25)

> **2026-11-27: the page and the reader below were redesigned as [the tutorial path](#the-tutorial-path-owner-2026-11-27)** (tabs, a zigzag of tiles, Le Pic, one screen per lesson). What stays true here: the lessons, their pictures, the proof, the highlights and the mini-grid.

*"une section tutoriel qui explique le fonctionnement du demineur avec des mini-grilles ... les regles, les
mecaniques de base, miner, poser un drapeau, mais aussi une partie plus avancee qui explique le chording, et
les patterns les plus courants (1-2-1, 1-2-2-1 etc.)"* (the patterns became the annex, below), and *"un bouton d'indications ... fais quelque chose de
vraiment explicatif, mais en montrant"* (owner). `/games/tutorial` is an ordinary page (it keeps the shell),
reached from the Games page and from the game's settings sheet.

**It is the real game in small.** A lesson's grid is a PICTURE in text (`tutorial/layout.ts`: `#` hidden mine,
`.` hidden safe, `F` a flag that is a premise, `0`-`8` a revealed number); `boardFromLayout` builds the engine's
own `MinesweeperBoard` with its mines placed, so the mini-grid plays on `revealCell`, `toggleFlag` and the chord
and draws with the game's own `MinesweeperCell` - what the tutorial teaches is what the game does. **A digit that
lies about its neighbours throws**, so a wrong picture cannot reach a player. Each grid shows **the mines counter**
as the game's HUD does (the mines minus the flags), so the lessons can teach it.

| # | Lesson | Teaches | Picture |
| --- | --- | --- | --- |
| 1 | Reveal | open a cell, what a number and a 0 mean (a gesture: the target is outlined in green from the start) | 5x4, hidden |
| 2 | Flag | a 1 with one hidden neighbour; Drapeau mode, right-click; the counter drops by one per flag and is **not** a proof | 3x3 |
| 3 | Automatic flags | a number whose mines left equal its hidden neighbours: **one tap flags them all** (the engine's chord does this before it opens) | 3x3 |
| 4 | Chording | a number with all its flags opens the rest in one tap (the flags are the premise) | 3x3 |
| 5 | The mines counter | a column of three 1s: the middle cell is the mine; **the counter then reads 0, so every other hidden cell is safe, the ones no number touches included** | 4x3 |

**The tutorial teaches the gestures and the rules, and NO pattern** (owner, 2026-11-26: *"les patterns specifiques ne
devraient pas etre enseignes direct, mais plutot rester dans l'onglet patterns"*). The 1-1, 1-2-1, 1-2-2-1 and the
two corners it first carried are the annex's: a lesson there is a reading of the board, and the tutorial's job is to
make a player able to play one. Its header and its closing screen lead to the catalogue.

**THE KEYS (owner, 2026-12-17): `A` digs and `Z` flags the cell UNDER THE MOUSE, in the game and in the tutorial grid**, whatever the short press does ([decision](../../decisions/2026-12-17/minesweeper-keys-dig-and-flag.md); `controls.ts`: `cellKeyAction`, `createPointerTrail`, `cellKeyTarget`).

**The gestures are the game's, and the player chooses them once** (owner, 2026-11-27: *"expliquer les actions au
debut (clic gauche/droit sur pc, et appui court/long sur telephone), ainsi que laisser a l'utilisateur decider la
premiere fois ce qu'il prefere -> synchroniser avec les parametres pour la suite du jeu"*). The mini-grid plays as
the game does: a short press (a left click) digs, or flags when the player chose the flag first; a long press (a
right click) does the other, after the game's own long-press time; a short press on a number chords. Before the
first lesson, while no choice is stored, `MinesweeperControlsChoice` asks: "Creuser d'abord" or "Drapeau d'abord",
each with its two gestures named for the device (finger or mouse, `playedByTouch`). The choice is stored under the
game's own key (`controls.ts`, `canari.minesweeper.flagPrimary`, which the game's mode button also writes), so the
tutorial and the game agree. Under each grid one quiet line says the two gestures, with "Inverser" - the big Miner /
Drapeau buttons it replaces were too prominent.

**The highlights say what they are** (owner, 2026-11-26: *"surligne en rouge pour bombe sure, jaune pour groupe
de bombes (avec un seul rectangle qui englobe plusieurs cases) et vert pour safe"*). A step of the "Indice"
button rings the NUMBER(S) it reads (`highlight: 'read'` on `MinesweeperCell`, a dark ring, so it is never taken
for the yellow) and draws its marks as **one outline per rectangle over the grid, never a ring per cell**
(`MinesweeperMiniGrid.svelte`, placed in cells with `calc` on the shared `--ms-cell`, no measuring):

| Colour | Means | Badge |
| --- | --- | --- |
| red | a mine that is certain | none |
| yellow | a group of cells holding mines | the exact number of mines, when the numbers fix it |
| green | a cell that is certain to be safe | none |

A mark whose cells are not a rectangle (the five cells a corner number sees) is several rectangles with one
colour and ONE badge. A legend of the three colours shows with the hint. The step texts are authored, not
computed: a step explains a pattern, and the order a person reads it in is a teaching choice (the in-game bulb,
`hint.ts`, computes the next certain move on a real board instead).

**Every lesson AND every highlight is PROVED** (`tutorial/lessons.test.ts`), not read. The test enumerates every
arrangement of the hidden cells that the visible numbers allow, **with the mines counter's total**, and requires:
the cells a lesson asks to open are safe in all of them, the cells it asks to flag are mines in all of them, and
nothing the numbers force is left unasked - the goal IS what the picture forces. **A lesson that does not teach
the counter must not need it** (same answer with and without); the counter lesson must (the numbers alone force
strictly less). A red mark is a mine in every arrangement, a green mark is safe in every arrangement, a yellow
mark holds exactly the mines its badge says and is outlined because a lit number touches it, and no mark hides an
open cell. `lessonDone` also refuses a lucky flag beside the right ones: the point is the deduction.

**Pinned:** `layout.test.ts`, `lessons.test.ts`, `MinesweeperMiniGrid.svelte.test.ts` (tap, flag, right-click, a
chord in either mode, the automatic flags, the counter, a mine ends the lesson, solved ONCE, one outline per
rectangle and its colour and badge), `routes/games/tutorial/page.svelte.test.ts` (the lessons chain to a closing
screen that leads to a game, the hint cycle with its legend, restart, Back to `/games`).
**Owed:** the phone reading (reading, items 11 and 12).

## The pattern catalogue, the tutorial's annex (owner, 2026-11-26)

> **2026-11-27: the catalogue is the "Motifs" tab of [the path](#the-tutorial-path-owner-2026-11-27)**; the route `/games/tutorial/patterns` and its jump list are gone. The boards, the proofs and the credit below are unchanged.

*"reprend leurs explications pour tous les patterns dans un tutoriel annexe"* (owner), after asking for an
introduction to REDUCED patterns *"sur les patterns de minesweeper.online"*. the Motifs tab lists
**every named pattern of that reference catalogue**, one playable board each, by family, reached from the
tutorial's header and closing screen. It shares the tutorial's reader (`MinesweeperLessonRunner.svelte`, which
the tutorial page also uses), with a jump list grouped by family.

**The source: the reference's own diagrams** (owner, 2026-11-26: *"tes exemples sont insuffisants, utilise ceux de
minesweeper.online tels quels en reprenant leurs explications, qui sont vraiment precises"*). The catalogue follows
the reference page entry by entry, **in its order and its families**: each board keeps the shape of the reference
diagram - which cells are open, which hidden, the flags, the cells the explanation groups - and each hint follows
its steps ("look at the left 1", "it touches the yellow cells, so they hold one mine", ...), one hint per step.
**The sentences are our own words** (French and English, from the statement of each step): the reference is a
third party's page, and its text is not copied into a public repository. The page is credited on the catalogue's
subtitle and here: <https://minesweeper.online/help/patterns>. The reference colours (yellow, purple, orange...) are
ONE colour here, the group colour; a step that speaks of two groups says where they are.

**What had to change, and is said in `patterns.ts`.** The reference diagrams are CROPS of larger boards, and drawn by
hand: a crop cuts the numbers at its edge (a 3 at the border of the picture sees cells that are not in it), and a
few are not consistent even with their own neighbours (one H3 number cannot be reached by any arrangement). So **an
entry keeps the reference's geometry and closes the crop's edges, and the numbers at a closed edge are recomputed from
the board** - the board the test proves is a real one. Three entries are not the reference's drawing:
the **introduction to reduction** (ours: the reference goes straight to the three reductions), and the **two
corner patterns**, whose boards are SEARCHED (see below: the reference's own pictures cannot hold the numbers of their own explanation). The two last entries are full boards with a mines counter (**mine counting**,
**combinations**), as the reference draws them, and need it: the numbers alone force less.

**A picture holds its pattern and NOTHING ELSE** (owner, 2026-11-27: *"il faut que ces grilles ne soient resolvables
QUE en comprenant le pattern ... N'hesite pas a mettre du brouillard ... ou meme des cases avec des nombres '?'"*).
An audit of the first catalogue found 27 of 29 boards that could be started without the pattern: bystander numbers
that settled cells by themselves, board walls that turned a pattern into a smaller one (a 1-2-1 against an edge
holds a 1-2), goals that were only part of what the picture forced. The layout grammar has two more marks
(`layout.ts`): **fog** (`~` safe, `X` mine) - hidden, drawn dotted, never playable, unknown even where a number
touches it, so a line goes on instead of ending on a wall - and **`?`**, an open cell whose number is hidden (safe,
says nothing). Every number that is not the pattern's is a `?`; a bound the pattern NEEDS (the first 1 of a 1-1
sees two cells) is drawn with `?` cells, never left to the board edge. `lessons.test.ts` holds every picture, the
tutorial's included, to it: **the goal IS everything the numbers force**; **every number shown that touches a hidden
cell is read by a step**; **every number read is needed** (without it, part of the goal is no longer forced - the
counter lessons excepted); in an open picture **no read number is on the border** and **a ring of fog around the
picture changes nothing it forces**; and **a safe cell to open with no mine around it has no fog beside it** (the
engine would flood the fog open). The dependency chain is a searched board (a column of 2s between two hidden
columns, closed by `?`): no two neighbouring numbers conclude anything, the information has to cross the column.
The two last-turn entries are small closed boards whose counter is the pattern. **The pictures are kept to what speaks** (owner, same day): a `?` that touches no hidden cell shows its
number (an empty open cell, mostly), a border line that says nothing is cropped (fog no number touches, open cells
beside no hidden one), and **a cell the player opens in an open picture shows "?"**: its number would count the fog,
which the picture shows nowhere else. Fog that holds a mine (`X`) stays where it keeps an opened safe cell from
being a 0 - the engine would flood the fog open.

**The corner patterns are OPEN and SEARCHED, and a test holds them to it** (owner, 2026-11-26, three times: *"la
presence de bords permet de contourner ce raisonnement"*, then *"le 2-2-2 est encore devinable sans comprendre la
regle"*, then *"un 1-2 au bord impose une bombe"*). A board wall makes the arms trivial (a 2 that sees only two
hidden cells marks both; a 1-2 against an edge places a mine), and neighbouring numbers can settle the ends so that
only the corner is left to guess. The boards are the three numbers of the pattern, with `?` and fog around them - no
number touches a wall - first found by a search over the border mines (`corner.number`, `corner.cell`, `corner.also` the
two ends of the arms), and `lessons.test.ts` requires: **(1) no number of the picture settles its own neighbours**
(a 0, or as many mines as hidden neighbours); **(2) the corner cell AND each end of the arms are forced WITH the
corner number and unknown WITHOUT it**: the corner number alone decides all three, so neither a guess nor another
number can stand in for the reasoning. The window is open (the counter reads "?").
**What each pattern forces in an open corner** (cells: X and Y at the ends of the arms, A B and D E the two pairs
shared with the corner number, C the outermost corner): 1-3-1 forces C a mine and X, Y safe; 2-2-2 forces C safe
and X, Y mines, and both leave one mine in each pair for the other numbers to place. Neither needs the counter.


| Family (the reference's) | Entries |
| --- | --- |
| Basic patterns | B1, B2, 1-1, 1-1+, 1-2, 1-2+, 1-2C, 1-2C+, 1-2-1, 1-2-2-1 |
| Reduction | the introduction (ours), 1-1R, 1-2R, 1-2-1R |
| Holes | H1, H2, H3 |
| Triangles | T1, T2, T3, T4, T5 |
| High complexity patterns | 1-3-1 and 2-2-2 at an open corner, 1>2<1, the T pattern, the dependency chain |
| Last turns | mine counting, combinations |

**Reduction** (the owner's request): a number minus the flags it touches is what is left to find among the
hidden cells WITHOUT a flag, so the classic pattern applies as it is (a 2 beside one flag is a 1, a 4 beside
three is a 1). A hint step can carry `reduced: [{ cell, value }]`, drawn as a `-> n` pill on the number, and
the test holds each label to the board: **the digit minus its flagged neighbours, on a number the step is
reading**. The introduction reduces to the B1 pattern, then the three entries reduce to 1-1, 1-2 and 1-2-1.

**Open grids** (owner, 2026-11-26: *"une continuite avec des cases non importantes, un nombre inconnu de mines
et des pointilles qui continuent la grille"*): a pattern is local, and a small picture carries a mines total that
can decide cells the pattern does not, so a lesson with `open: true` is a WINDOW on a larger board. Its hidden
cells that no revealed number touches are the continuation: drawn dotted and faded (`MinesweeperCell`
`highlight: 'far'`), not playable (a tap on one is ignored, it could be a mine), the counter reads "?", and the
proof leaves the total out. The counter lessons (the counter, combinations) stay closed: the total is their
subject. This replaced a search for boards on which the counter never decides.

**Pinned:** `lessons.test.ts` (the whole catalogue, with the tutorial: goals, highlights, the counter's role,
the reduction labels, the list of reference names, the families kept together), `MinesweeperMiniGrid.svelte.test.ts`
(an open grid, a reduction label), `routes/games/tutorial/page.svelte.test.ts` (the tabs, the tiles). **Owed:** the phone
reading.

## The bulb: a hint in an unranked game (owner, 2026-11-25)

> **2026-11-27: the bulb is now a miner's lamp** ([the path](#the-tutorial-path-owner-2026-11-27)): same button, same logic, a new drawing (`MinerLamp.svelte`, lit while a hint is shown).

*"En mode non classe (libre), j'aimerais bien qu'on puisse avoir un peu de didacticiel pour s'entrainer ...
indiquer une des cases chiffrees qui donne le prochain coup ? Sans donner la reponse, cela oriente le regard."*
(owner). A `Lightbulb` chip beside the mode button; a press lights WHAT JUSTIFIES the next certain move, never
the move, with one line saying what is lit. The next move (or a new board) clears it.

**The owner's four decisions (2026-11-25, [decisions](../../decisions/owner-decisions-of-2026-11-25.md)):**

1. **The numbers that justify the deduction, as few as suffice**: ONE number when it settles its neighbours alone
   (a chord), the TWO of a pair pattern, else the smallest group found. Never the cell to play.
2. **A wrong flag comes first**: a flag on a cell with no mine is ringed in red and said to be misplaced.
3. **When only the total decides**, the mines-left counter in the HUD is ringed.
4. **Unranked only.** A ranked game draws no bulb, and `showHint()` refuses (a `warn`) outside one; nothing
   enters the move log, so nothing the server replays changes. The bulb is offered when the player chose
   "Libre" before the first dig, or when a started game holds no challenge (a ranked start that failed).

**How it finds the hint** (`findHint`, pure, read-only). It reads what the PLAYER sees - revealed numbers,
flags, the mine total - so what it points at is a deduction a player could make. The hidden layout is read for
one question only: is a flag on a mine (decision 2). No visible state can prove that, and once every flag is
known right, every count the numbers still need is exact - a "contradictory visible state" can only come from a
wrong flag, so it is caught there. Then the cheapest explanation, in a fixed order (same state, same hint):

| Tier | Lights | What it is |
| --- | --- | --- |
| wrong flag | that flag (the first in reading order) | decision 2 |
| single | one number | its hidden neighbours are all safe, or all mines |
| pair | two numbers sharing a hidden neighbour | they settle a cell together (1-2, 1-2-1 and their kin; the generator's *subset* tier is a special case) |
| group | the fewest numbers found | one group of linked numbers settles a cell, ignoring the total |
| counter | the HUD's mines left | only the total settles a cell (the generator's *global* tier) |
| none | nothing; "no certain move was found" | logged: a `warn` when the search was complete (a no-guess board never gets there), an `info` when it ran out of budget |

Within a tier, a deduction that OPENS a cell is preferred to one that flags a mine. **The group is minimal, not
minimum**: rings of numbers grow around the settled cell until they settle it (adding a number never unsettles a
cell), then every number the deduction holds without is dropped in reading order. Finding the true minimum means
trying every subset; this gives a set where no number can be removed, cheaply, and every set it keeps is a valid
hint - so a budget spent midway leaves a true hint, only a larger one. Bounded by COUNTED search nodes (200 000
per enumeration, 2 million per hint), never a clock.

**Why it does not call the engine's solver.** `game.ts` is held identical to the server's copy and frozen per
generator; its helpers are private, and its tiers MUTATE the board they solve (they flag and open as they go).
Exporting them would be an edit of a frozen file for no gain. So `hint.ts` re-expresses the same enumeration
over the visible state (a depth-first search that cuts a branch as soon as one number cannot be met, the counts
combined across groups and "the sea" exactly as `globalTier` does) and imports only the board's TYPE. Nothing in
it can change a board, a replay or a fingerprint.

**The render.** A lit cell gets a ring in a token colour (`accent`, `red-err` for a wrong flag), **static: no glow, no animation, no filter** (owner,
2026-12-16: *"juste les cases en surbrillance, ou comme le tuto, pas plus"*; the breathing `filter: drop-shadow` glow
was removed - on Android it read as a big black shadow, a drop-shadow colour that does not resolve falls back to
`currentcolor`, the dark text colour, and an infinite animated filter is the costly path on a WebView). The tutorial's
`read` ring is the same shape (`ring-2 ring-inset`). Each cell reads `highlight` as a primitive, so a hint re-renders the few cells it lights, as `pending`
does, and the 576 views are untouched. One ring per cell: the hint wins over the replay viewer's `marked` ring. For a screen reader a lit cell is labelled ("2, indice", "Drapeau mal place" through Paraglide), the ringed counter carries a hidden "(indice)", and the message line is a `role="status"` region that stays mounted, empty, so its first message is announced. **Fixed on the way:** the Classe / Libre toggle was still live while the first dig waited for its challenge; it is locked then too.

**Charter.** Principle 3 (your attention is not for sale): the bulb is asked for, never offered by a prompt, and
it explains itself in one line. Principle 7 (simple): one control, in the mode nothing ranks.

**Measured** (a throwaway script, 20 generated boards played through by revealing around each lit number, 5 537
hints on a workstation): 0.03 ms on average, 1.6 ms at most; never "none". **Pinned:** `hint.test.ts` (each
tier on a hand-drawn board, safe preferred, the wrong flag first, nothing on a 50/50, determinism, the board
untouched, a real generator-2 board), `MinesweeperModal.hint.svelte.test.ts` (no bulb ranked, the cells and the
counter lit, the highlight cleared by the next move). **Owed:** one reading on a phone.

## Stats, paging, settings and the cell diff (2026-11-04)

*Asked:* a stats tab, relative dates and pages in the ranking, a settings panel, less lag on a big
reveal or rapid taps. The engine (`game.ts` and its server twin) is untouched: open challenges are
replayed on it.

**What the server can know.** A casual game never opens a challenge, so it is never reported. The
server holds the player's CHALLENGES (`minesweeper_challenges`) and every win (`minesweeper_scores`,
all of them - `DISTINCT ON` only happens at leaderboard time). `GET /minesweeper/stats` therefore
reports RANKED games only: `played` = challenges, `won` = scores, `lost` = the difference (lost,
abandoned, rejected, expired), plus best / average / median (`percentile_cont`), the latest 10 wins and
the current rank. No migration. The tab says so in a note. A win with no challenge row cannot happen,
but `played` is floored at `won` so the rate never exceeds 100%.

**Paging.** `GET /minesweeper/leaderboard?limit=&offset=` returns `{entries, total}`; ranks continue
(`offset + i + 1`), the 50-per-page cap stands, a negative or fractional offset is clamped. The sheet
loads 10, "Voir plus" appends the next page from where the loaded ones end, and the button goes when
`entries.length >= total`. Any moderation action reloads page one. The server still builds the whole
`DISTINCT ON` set per request - fine at this population, a cache is the lever if it grows. Each row
shows `verifiedAt` through `formatRelative` (`utils/time.ts`), the exact date in the tooltip.

**Settings** (`settings.ts`, `canari.minesweeper.settings`, per device, validated field by field):

| Setting | Default | Reads |
| --- | --- | --- |
| Double-tap zoom | on | the double-tap branch of `handleGridClick` |
| Long-press delay | 100 ms, 100-600 in steps of 50 (the default was 350 and the floor 200, then 150, until 2026-12-19) | the long-press timer AND the ring's duration |
| Vibrations | on | `buzz()` in front of every `haptic()` call |
| Animation speed | normal; `off` when the system asks for reduced motion and nothing is stored | zoom transition, overlay fade/scale, win glow (CSS `--ms-anim`) |

A setting changes how input is READ and how the screen MOVES, never what a move is.

**The cell look: "flat tonal" (user's pick among four, 2026-11-04).** Flat `rounded-md` tiles, no
border. A hidden cell is `--cn-bg` pulled 14% toward `--text-main` (22% on hover where one exists, 30%
pressed), so one rule follows both themes; a revealed one is `--cn-surface` in light and `--cn-bg` in
dark. Numbers are a deep shade in light and a bright one in dark (the old `-600/-700` ones were nearly
unreadable on black), flags amber / gold, the mine `red-600`. The four candidates, light and dark, were
compared as static mock-ups before the pick; the rejected ones (raised slate, gold-tinted, glow) are not
kept. **The same look runs through the whole section** (user, 2026-11-04): no borders anywhere. A
sheet row, card, the sparkline panel and the "show more" button are `.ms-tile` (the surface pulled 7%
toward `--text-main`), the pills floating over the board are `.ms-chip` (9%, 92% opaque), gold stays
for the primary action and the selected state. **NOT verified in the app:** the mock-up used the real token values, but no screenshot of the
running modal was taken.

**The lag.** `sync()` used to clone all 576 cells after every action, so Svelte re-proxied them and
re-evaluated every button. Now the engine's board is `$state.raw` (it mutates in place, so it cannot be
reactive anyway) and `commit()` replaces the board object for the HUD scalars. What a cell DRAWS lives in
`cellViews`: one immutable view per cell, replaced only when its code (state | mine | adjacent) differs
from the last drawn (`syncCellViews`, a compare of 576 integers and no cloning). The keyed list passes
each view to `MinesweeperCell`, whose props are compared by reference, so a flood re-renders the cells it
opened and none of the others. `moves` is a plain array. **Pinned:** `cellViews.test.ts` (a flag replaces
exactly one view, a second sync is a no-op), `settings.test.ts`, the stats/paging/long-press modal tests.
**Trap met on the way:** `startGame()` runs inside the open `$effect`; reading the raw `board` there made
the effect depend on it, and every later move reset the game - the board is read untracked there.
**NOT measured:** a before/after Performance profile on a phone, and how the gestures and the settings
feel - owed on the Mi 9T and the iPhone (`device-verification.md`).

## The Games page and the per-promo ranking (owner, 2026-11-10)

`/games` (`routes/games/+page.svelte`, a row of the dashboard's Explorer, open to every signed-in
account; the 5 taps on the settings title still open the game) carries **"Jouer"** (a link to `/games/play`), the reader's own record (`GET minesweeper/me`) and the ranking in two tabs: overall
and **per promo**. Moderation of scores is on this page for global admins (see the one-leaderboard section above).

- **Server**: `GET minesweeper/leaderboard?promo=<year>` narrows the board to one entry year, ranks
  counted inside it (`pu.promo = $1` through `users.promo`); a value that is not a year is a 400.
  `GET minesweeper/promos` answers `{ promos: [{ promo, players }], mine }` (newest first, `mine` = the
  caller's promo or `null`). **Only an account with a cursus appears in a promo ranking**: `users.promo`
  IS the cursus' entry year and the one column populated in production (`cursus->0->>'promo'` is NULL),
  so `promo IS NOT NULL` is the rule. **No migration**: both reads are over `minesweeper_scores` joined
  to `users`. Banned players and the other side of the review cohort stay out, as on the overall board.
- **Client**: the promo tab opens on the reader's own promo when it has a ranking, else the newest; a
  fresh load drops the answer of a tab or promo left behind (`generation`). The profile's
  "Demineur #16" badge links here, the time being only its tooltip.
- Proofs: `minesweeper.promo.integration.spec.ts` (REAL PostgreSQL, gated on `SOCIAL_IT_DATABASE_URL`:
  ranks counted inside a promo, a player without a promo absent, `mine`, the promo list with player
  counts, a banned player and a removed score excluded as in the global ranking), `minesweeper.promo.spec.ts`
  (the SQL's shape and parameters), `routes/games/page.svelte.test.ts`, `ProfileMinesweeperBadge.svelte.test.ts`.
- **Owed**: one read of the page on a phone with real scores in two promos.

## Moderation: remove a score, ban a player (2026-10-02)

*"ajoute le fait de pouvoir retirer un score sur demineur, et bannir un utilisateur"* (user). **Global
admins only** - `GlobalAdminGuard` on the server (`X-Global-Admin`, set by nginx from the JWT claim),
and the buttons are drawn for `globalAdminState()` only, the 403 behind them being the real gate.

| Action | Route | Effect |
| --- | --- | --- |
| Remove a score | `DELETE /minesweeper/scores/:scoreId` | deletes THAT row; the player keeps their others, so their next best takes its place |
| Ban a player | `POST /minesweeper/bans` `{userId, reason?}` | out of the RANKED game |
| Lift a ban | `DELETE /minesweeper/bans/:userId` | everything comes back; 404 when there was no ban |
| List the bans | `GET /minesweeper/bans` | newest first, with the name the leaderboard shows |

**A ban is a row, and NOTHING is deleted** (`minesweeper_bans`, migration `070`). Every read asks whether
a ban exists - the leaderboard (`NOT EXISTS`), the rank query (so a banned player's time stops counting
against everyone else's rank), `userStanding` (so a profile badge cannot show a rank they were removed
from) and `me` - so lifting it restores the scores exactly. A ban that destroyed them could not be
undone by a moderator who made a mistake. A banned player **cannot start a challenge or submit one opened
before the ban** (403); the client types that as `MinesweeperBannedError` at the throw and the modal says
*"vous etes banni du classement"* instead of dropping them into an unranked game without a word - they
may still play casually. A moderator cannot ban themselves.

The leaderboard now carries each row's `scoreId`, which is what "remove" names. In the
leaderboard sheet an admin gets a remove and a ban button per row, **each behind a confirmation**
(`showConfirm`), and a "Joueurs bannis" list with an unban button; a failed action is said on the tab.

**Verified:** 14 service specs (a ban refuses the challenge and the submit, deletes nothing, is
reversible, a self-ban is refused, an unban of nobody is a 404), the API client and the modal
(six of seven modal tests fail without the change). **NOT verified: the SQL against a PostgreSQL** -
none was available, so the leaderboard and rank statements are only pinned to name `minesweeper_bans`;
and the migration has not been applied to a real database. **Owed:** one look at the tab as an admin.

## A board is a function of the seed AND the first click

The server issues a seed (`randomBytes(16)`) when the first dig happens; mines are placed only
then, keeping the clicked cell's 3x3 mine-free. So one seed has one board PER FIRST CLICK - 576
candidates, of which a sample seed yielded 407 distinct layouts. A question about "the board of
seed X" needs the first click too, **and the generator**: since 2026-11-13 the same pair makes a
different board under generator 1 and generator 2 ([below](#generator-v2-owner-2026-11-13)).

**Generator 1** follows Simon Tatham's `mines.c`: place mines, run the solver, and while it is stuck
move mines in or out of a frontier set (`tathamPerturb`), restarting from scratch when that
stalls. If every restart fails, `placeMines` accepts a random layout that may need a guess.

**The solver is sound, not complete.** It opens or flags a cell only when every assignment
consistent with the visible numbers agrees, so a board it clears is provably guess-free. It skips
frontier components above 16 cells, so a board it fails on is NOT proven to need a guess.

**It uses the total mine count**, but only when the whole frontier is one component or the
frontier is empty. That is a legitimate deduction and it matters: seed
`8601e326fcef5ef936a1c69d6ab6ac41`, first click (0,31), ends on five cells in the top-right corner
that no number touches, decidable only because all 150 mines are already found. A player whose
flags do not add up to 150 (flags are manual since auto-flagging was disabled) sees a 1-in-5 guess
there. Forbidding count-based deductions during generation would reject such boards - a product
decision, not taken.

## Generation must not change, only get cheaper (per version)

The server replays a ranked game on the board regenerated from `(seed, first click)`, and a
challenge stays open for two hours. Any change to what the generator produces - a solver
deduction, the neighbor ORDER (it fixes constraint order, which feeds the RNG), an extra RNG draw
- rejects every challenge open at deploy time. The two copies are held identical by
`declared-duplicates.test.mjs`; the boards themselves by the fingerprint test in `game.test.ts`,
recorded before the 2026-09-24 speed-up.
**This holds per generator version, and a version is frozen**: generator 1 and generator 2 each have
their own fingerprint test, and a better generator is generator 3, never an edit of either.

## What the first dig costs (2026-09-24)

Measured on 1276 cases (400 random challenge seeds with a random first click, all 576 first clicks
of the seed above, 200 beginner and 100 intermediate boards), Bun on a workstation; a phone is
roughly 3-5x slower:

| | p50 | p90 | p99 | max |
| --- | --- | --- | --- | --- |
| before | 71 ms | 171 ms | 357 ms | 1438 ms |
| after | 12 ms | 33 ms | 59 ms | 125 ms |

Every one of the 1276 boards came out identical, mines and revealed state alike. Two changes did
it. The frontier solver enumerated all 2^n assignments of a component (up to 65536, one array
allocated each, every equation re-checked) - 63% of the time; it is now a depth-first search that
cuts a branch as soon as one equation cannot be met. And the whole-board scans walked neighbors
through a closure per cell; they now read a neighbor table built once per board shape, in the
same order.

The first dig no longer waits for the challenge round-trip: it takes the SPARE challenge fetched in advance (decided by the owner, 2026-11-30, with the claimed time scored: [offline](#a-won-ranked-game-is-never-lost-and-ranked-is-playable-offline-owner-2026-11-30)).

**The opening cannot be shown before generation ends.** Only the clicked 3x3 is known mine-free
in advance; its numbers, and so the flood extent, depend on mines that perturbation keeps moving
until the end. The screen shows the clicked cell pressed instead, painted before the synchronous
generation starts.

## Generator v2 (owner, 2026-11-13)

*"l'algorithme de l'application a tendance a produire des grilles beaucoup plus interessantes en terme de
raisonnement requis pour les finir, j'aimerais me rapprocher de ca"* (owner), *"en gardant les contraintes de
random graine, avec l'aller-retour serveur"*. A board from generator 1 is as easy as its solver lets it be:
perturbation stops at the FIRST layout the solver clears. Measured on 300 boards, the reasoning score below
had a median of 11, a 90th percentile of 18 and a best of 27; the owner judged the two best "just enough".

**How it works** (`placeMinesV2` in `game.ts`). Start from a generator-1 layout the v2 solver clears, then
climb: swap ONE mine with ONE empty cell (never in the clicked 3x3), keep the swap when the board is still
clearable without guessing and its score did not fall, until the score reaches 60 or 300 swaps are spent.
The swaps are drawn from the board's RNG, so `(seed, first click, version)` still gives one board and the
server regenerates it. Two other ways of climbing were measured and dropped: swapping a mine with a nearby
cell gained nothing, and several swaps per evaluation was slower (and at five, reached 60 on 35 of 40 boards).

**The score.** The solver always takes the cheapest tier that makes progress and counts the deductions of
each tier above the chords: *subset* (one number's hidden cells inside another's - the 1-2 and 1-2-1
patterns), *local* (every assignment of one frontier component of up to 16 cells agrees), *global* (the
mines left overall, combined across ALL components and the unconstrained cells). Score = subset + 2 x local +
4 x global. The weights and the 16 are not derived from anything: they are what the scores the owner played
were measured with, so they ARE what "60" means.

**What the owner read** (a phone, 2026-11-13): 26 "interesting"; from 60 up "much more interesting"; 85 "not
too hard either". Hence a target of 60 and no ceiling. The play page, the boards and the ratings were a
throwaway rig outside the repository; nothing in it is needed to read this.

**Order independence, which the old solver lacked.** generator 1's solver uses the mine total only when the
whole frontier is ONE component, so what it clears depends on the order it takes steps in: the same
board was cleared by one order and left stuck by another on 11 boards in 100. The cause was found by
measuring it: not the count rule but the 16-cell enumeration cap - a frontier that grew into one 20-23-cell
component was never enumerated. v2 enumerates up to 40 cells, combines the components' counts with the mines
left (`globalTier`), and counts search nodes (200 000 per component, never a clock, so every machine stops at
the same place and the server reproduces the client). At a cap of 40 both orders cleared 100 boards of 100.
A whole generation has its own node budget (3 million: 72 000 at the median, 697 000 at the 99.9th percentile and
1.79 million at most over 600 boards), because no per-component cap bounds 300 swaps x several components each,
and the server runs this inside a `submit`; spent, enumerations are refused and the climb stops with the best
board it has. The enumerations are cached by the component's own constraints (dropped whole past 1000 entries).

**Measured** (the real generator, 600 boards, varied first clicks): 599 reach the target within the 300-swap
budget, none fall back, the swaps needed are 117 at the median, 178 at the 90th percentile and 231 at the
99th. The one that stops short is still clearable without guessing. First dig, workstation: median 102 ms,
90th percentile 161 ms, 99th 222 ms (generator 1: 14 / 46 / 51 ms). On a phone the climb (the part that
dominates) took a median of 267 ms and a 90th percentile of 390 ms in a back-to-back comparison against
the first implementation, which took 465 and 649; absolute phone numbers move with the device's heat (the same
code read 362-470 ms across runs), so only comparisons inside one run mean anything. Two optimisations, both
proven to leave every deduction unchanged (240 solves compared field by field): the chord tier re-reads only the
numbers next to a changed cell, and a component's enumeration is cached by its own constraints - valid across
swaps because it depends on nothing else. Tier 2 indexed by cell and swapping with nearby cells gained nothing.

**Versioning, and who may be ranked (owner, 2026-11-13: *"le classe devrait etre reserve aux clients avec la
derniere version du generateur"*).** The challenge carries `"generatorVersion"` (migration 170, `DEFAULT 1`, so
every challenge issued before it replays as generator 1). `POST /minesweeper/challenges` takes
`maxGeneratorVersion`, and **ranked is open only to a client that can make the server's latest generator**: a
time is comparable with another only on a board of the same difficulty, and letting an older build into the
same ranking would give it faster times for less reasoning. Any other client - including every build before
this one, which sends nothing - is refused `426` with `code: generator_update_required` and the latest
version, BEFORE its open challenge is expired. The screen reads the typed `MinesweeperUpdateRequiredError`,
says so (`minesweeper_update_required`) and plays an unranked game; it never reads a message. A challenge
already issued with generator 1 is still replayed with generator 1, for its two hours, and a stored version
the server does not know refuses the submit and says so (`unknown_generator`) rather than judging an honest
solve on another board - WITHOUT storing a rejection, so a server rolled back past a generator can retry it once rolled
forward. The engine throws on a version it does not know, and the client refuses one newer than it can make. The
replay hands back `generation`, and the service logs a warning when generator 2 fell back to an unproven layout. A casual (unranked) game uses the latest generator: nothing is submitted, so nothing
needs replaying ([legacy-compatibility](../../legacy-compatibility.md#a-tolerated-degradation-ranked-minesweeper-for-a-build-older-than-generator-2-owner-2026-11-13)).

**The ranking is reset (owner, 2026-11-14)**: the stored times were set on generator-1 boards, so they are dropped when the release carrying generator 2 reaches production - the owner's gesture ([the table](../../backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks)).

**What is open.** Generation is still synchronous on the main thread (the screen paints the pressed cell first);
a worker would keep the interface alive for the ~0.3 s a phone spends, and is not built. The one board in 600 that
stops short is unexplained beyond "the budget ended". The boards were rated on ONE phone, and the first
Challenge-sized game of a player who has only met generator 1 is the real reading
(written as a reading once generator 2 ships in a stable; a worker is not planned, roadmap 2026-12-06).

## One tile, one viewport, and a lesson that leads on (owner, 2026-12-01)

Four changes in the tutorial, game and replay area.

- **A lesson leads to the next one, not to a game.** `continueAfter` (`tutorial/path.ts`) answers where the solved panel goes: the next lesson of the tab, and after the last "basics" lesson the first "patterns" one not done (the first of the catalogue when all are), through the ONE order `tabLessons` already gives. "Jouer une partie" is the primary action only when `continueAfter` is null, after the last pattern. "Skip" keeps the tab's own order (at the end of the basics it leaves for the path).
- **One cell, at every size.** `MinesweeperCell` draws the tutorial's, the game's and the replay's cells. Its corner (0.2), the bottom edge of a hidden tile (0.1), the lit top edge (0.06) and its digit and icon (0.5 by default, `--ms-glyph-ratio` overrides it per grid) are all proportions of `--ms-cell`, which each grid sets; the mini-grid's own font and icon overrides are gone. So a 28 px game cell, a 60 px lesson cell and a zoomed one are the same tile at different scales (the middle ground the owner asked for). The revealed, flag, number-colour and dashed "outside" states are untouched.
- **The replay moves like the game, as a spectator.** The pinch, wheel, drag, flick and double-tap live in ONE class, `MinesweeperViewport` (`viewport.svelte.ts`), over `view.ts`; the game (`MinesweeperModal.svelte`) and the replay both drive it, the game adding its long-press hooks (`onViewGesture`, `onRelease`). The replay draws the game's own grid (28/32 px cells, 1 px gap) in a transformed layer fitted to the stage, then zoomable up to the game's bounds. Nothing on the replay's stage is bound to a cell: no input plays a move. The old `fitCellSize` / `replayGlyphSizes` fitting is deleted. **A fitted 18 x 32 board is small on a phone (cells of about 20 px, digits of about 7 px at the cell's 0.5 ratio), so the replay's layer sets `--ms-glyph-ratio: 0.7`** (the old `replayGlyphSizes` ratio), the SIMPLER of the two options considered (the other opened at a larger scale, centred on the first move): the whole board stays in view and the digits and icons grow by 40 %. **The double-tap mirrors the game**: it zooms on touch only and only when `settings.doubleTapZoom` is on, through the ONE detector `MinesweeperViewport.doubleTap` (`DOUBLE_TAP_MS`, `VIEW_TRANSITION_BASE_MS` and `layerStyle` are exported from the same file, so the two screens share them). The animation speed is read once (`loadMinesweeperSettings`) for both the callback and the layer. A view gesture and a double-tap zoom are logged (`Log.d('games', ...)`). Pinned in `viewport.svelte.test.ts` (the hook order, the swallowed click clearing itself, the pinch bounds, the detector) and `MinesweeperReplay.svelte.test.ts` (the fit, the refit on rotation, the wheel, the drag, no move played). **Owed:** how it feels on the phones, as for the game's own gestures.
- **Stacking in a lesson's marks: cells, then frames, then badges.** The frames layer (`ms-layer-frames`, a group's frame above the mine and safe ones) and the badges layer (`ms-layer-badges`: every count and every reduction pill) are siblings, each its own stacking context, so a group's mine-count badge can no longer hide behind the safe frame of the cell above it. The frames' corner is concentric with the cells (`0.2 * cell + 2px`), and a badge sits where it did before the split (offset by `--ms-border-w`). Pinned in `MinesweeperMiniGrid.svelte.test.ts`; the cell's proportions in `MinesweeperCell.svelte.test.ts`.

## A lesson fits the screen (owner, 2026-12-01)

Measured on dev (1.8.4-alpha.9): the shell scroller overflowed on 203 of 204 goal captures (360x640: median 280 px, 444 px at text 130%, worst `chain` 614-805 px). At 360x640 the `counter` lesson needed 790 px for about 463: the hint row 279 px (Le Pic 96 px left the bubble 215 px, 7 lines, and the ghost texts reserved the tallest step), the board 242 px (no height term in `--ms-cell`), the bar 151 px, the header 62 px, four `gap-4`.

**The lesson is a fixed-height flex column, deterministic CSS only (no timer, no measuring loop).** The route gives it its own column (`h-full`, `pt-2`, not the shared `min-h-full` `PageContainer`, which cannot give a child a definite height); the runner's section is `h-full min-h-0 flex-col gap-2`. `shrink-0`: the one-row header (the title, which WRAPS and is never clipped, at `text-sm` with the family as muted text after it, n / N, a 4 px progress strip: a page never clips its own name, `pageTitleNotClipped.test.ts`), the legend (one nowrap line) and the bottom bar (a fixed `h-20` row: restart, the lamp disc of 56 px with its label and dots BESIDE it, skip). Le Pic is 48 px at the left of a full-width bubble whose height is ONE value, `clamp(5.5rem, 15dvh, 12rem)`: a longer text scrolls INSIDE it (`overscroll-behavior: contain`, a fade at the foot). **The ghost texts of the D4 fix are gone**: one fixed height is the same guarantee (the panel never jumps when a hint replaces the goal) without a hidden copy of the longest text. The board region is `flex-1 min-h-0` and a SIZE container; the mini-grid sizes its cell as `max(1.5rem, min(3.75rem, width share, (100cqh - 5rem chrome - rows) / rows))`, the chrome being the counter and the gestures line. The solved panel is untouched except that it now rests in the column instead of sticking (no `sticky`, no `-mb`): the scroller's own bottom padding still reserves the tab bar.

**Budget at 360x640 (24/24 insets, tab bar 49 px), computed, NOT measured in a browser** (the local dev server would not come up in this session): the column is about 503 px; header 52 (68 when a long title wraps to a second line) + bubble 96 + legend 16 + bar 80 + four gaps 32 = 276, so 227 px for the board region. `counter` (5 rows) needs 5 x 28 + 80 = 220: fits. **`chain` (8 rows, the tallest lesson) cannot: at the 24 px floor it needs 272 px, 45 px more.** The region then scrolls INSIDE itself (`overflow-y-auto`, `justify-center-safe` so the top is never cut) and nothing else moves; a lesson with fewer rows than 8 fits at 360x640. **Owed:** the real measure with `tutorial-captures/capture.mjs` against dev, at 360x640 and 393x852, text 100 % and 130 %; and whether 24 px cells are acceptable for `chain` or the bar / bubble should give it more room.

## Cheat evidence: pace, odds, and a trap (owner, 2026-12-02)

Someone found a one-line way to win a ranked game: a loop from the console opening every safe cell. The board
lives in the browser, so it cannot be hidden from the person playing it (minifying, closures and devtools
detection only slow a reader down). What can be done is to JUDGE a game by what no hand and no reasoning would
produce, and to hold the judgement to a probability. `cheat.ts` does it, **declared identical in the client and the
server** (`declared-duplicates.mjs`; it imports nothing, which is what lets the copies be identical), so both reach
the same verdict from the same moves.

**Pace.** More than 12 moves (digs and flags, chords included) inside one second (`paceFault`): above the clicking
speed of the fastest hands, so an honest game never meets it. The console loop opens everything in a few
milliseconds.

**Whole-game pace** (`gamePaceFault`, owner, 2026-12-10). A win of 100 moves or more played at more than **3.5 moves
a second** over its whole length (moves over the time of the last one) is refused: the fastest of 448 ranked wins of 15
players was 2.74 (99th percentile 2.60). The two windowed rules cannot see a program that stays under both for a whole
game. The client judges it only on the move that WINS (`cheatVerdict(watch, wins)`, the modal dry-runs the reveal on a
copy of the board): a stretch of fast play is no whole game, and one honest game of the 448 ran above 3.5 a second for a
while after its 100th move and ended under it. Checked after the leaps, so a log that is both says `leaps`.

**Double taps and the slope of time on distance** (`gapStatsFault`, owner, 2026-12-11). Two more refusals of a win of
100 moves or more, judged like the whole-game pace on the winning move only (`GapStats`, accumulated one gap at a time
in the watch and read whole on the server):

- **`impossible_double_taps`**: more than **2%** of the gaps are under **50 ms between two DIFFERENT cells**
  (`DOUBLE_TAP_GAP_MS`, `DOUBLE_TAP_LIMIT`; a second tap on the same cell is not counted). Over 448 ranked wins of 15
  players the share was 0.57% at most (95th percentile 0.19%, median 0); the cheated wins that prompted the rule held
  3.1% to 10.7%, pairs 14-50 ms apart, almost all on adjacent cells.
- **`impossible_travel_slope`**: the least-squares slope of the gap (ms) on the Euclidean distance (cells) between
  consecutive moves, over every move, is under **100 ms a cell** (`TRAVEL_SLOPE_FLOOR_MS`; null when every move is as
  far from the last, nothing to read). Humans: 112.4 at the least, 167.5 at the 5th percentile, 316.6 at the median;
  the cheated wins 65 to 111. **THE MARGIN IS THIN** - 112 against 100, on 15 players: a slow, even honest player can
  one day fall under it. The refusal line therefore carries `slope=`, `intercept=`, `moves=` and the double-tap count
  (`double_taps=n/gaps share=`), so a wrong refusal is readable from the log alone. **THE FIT LEAVES OUT PAUSES (2026-12-19):**
  a gap over `SLOPE_GAP_CEILING_MS` (10 s) is the player away, not a hand paying for distance, and a few of minutes outweigh
  hundreds of hand-sized gaps in a least-squares fit. An honest win of 365 moves over 2 h 6 min (pace 0.05, no double tap)
  read slope -8338 and was refused; the pairs over the ceiling no longer enter the sums (`fitted` counts the ones that do).

Both are checked after the rhythm, before the replay. The honest test fixtures (`honestWin`, `readingOrderCheat`, the
modal's ranked win) now pay 200 ms a cell travelled (`HAND_MS_PER_CELL`), as a hand does.

**Leaps** (owner, 2026-12-02: *"flag des sauts tres rapides entre des regions eloignees"*). A hand does not cross the
board in a blink: two moves less than 100 ms apart that land 15 cells or more apart are a leap, and 10 leaps in a
game are no hand (`leapFault` on the log, the same count kept move by move on the client). A bot hopping between
distant regions makes dozens; a person with two thumbs makes a few. **The three constants are a judgement, not a
measurement** - they sit well clear of what two hands do - and the stored replays are what to tune them from.

**Rhythm** (owner, 2026-12-02: *"une mesure de variance entre les coups"*, then *"plutot qu'un ecart-type, facile a
tromper en alternant coup lent et rapide, une analyse de serie temporelle plus poussee"*). A hand is irregular, a
program is not, and the gaps between moves are a time series. Two tests on it, one verdict each:

- **`regular` (narrow):** over any 100 consecutive gaps a spread (standard deviation over the mean) under 0.2 is a
  metronome - a fixed sleep, or that sleep plus a small random jitter. It stays because it is the only cheap answer
  to a NARROW random bot; alternating a slow and a fast gap beats it, which is what the next test is for.
- **`periodic` (the series):** over the last 127 gaps, on a log scale (a pause and a flick weigh by ratio),
  **Fisher's test of a hidden periodicity**: the strongest line of the periodogram against all of them, as the
  probability that white noise would put that much power in one frequency (the first term of Fisher's exact sum, so
  never more accusing than the exact test), read every 16 gaps once the window is full, refused below 1e-9. The
  window is odd so that a period of two (alternating slow and fast) is a frequency the test has. An even window
  silently excluded it: alternating with 20 percent noise then scored 1e-2 instead of 1e-41.

**Measured** (12 human games of the ranking, and synthetic bots on 700 gaps; the numbers are the worst window of a
game): the humans never go under **8e-6** (the least regular, 456 moves) and their serial structure is close to
white noise (lag-1 autocorrelation -0.12 to 0.35, permutation entropy 0.986 to 0.997 of its maximum). Alternating
80/400 ms is 1e-43, with 40 percent noise 1e-28; a cycle of five gaps 1e-14; a slow sinusoid of the pace 1e-49; a
constant gap 0. **What it cannot see, and nothing in the time series can**: a bot whose gaps are independent draws
from a human-looking distribution (log-normal, or a shuffle of real gaps) is white noise like the humans, which is
why the reveals have their own test.

Timing fixtures never tap evenly nor in a sawtooth (`handTime`: a hash of the index): the golden ratio's fractional
part is one frequency, and the test refuses it.

**Odds.** A reveal the numbers could not have told safe is a GUESS, and a guess survives with the probability of
not being a mine; the survivals multiply, and below **one chance in a million** (`HONEST_ODDS_FLOOR`, about 46
guesses at a quarter mine density) the player was not guessing. "Could the numbers have told" is `analyse`: the
reasoning the generator's own solver has and people play with - a number whose mines are all its unknown cells
(or none), one number's cells inside another's (the 1-2 and 1-2-1), every assignment the numbers allow with the
mines counter closing the sum (groups up to 40 cells, a counted node budget, as the engine's global tier), and
the sea deduced all safe or all mines when every reachable total says so. Each deduction is a FACT about the
position, nothing is opened, and facts feed the next one; **flags are a claim, not information**, so they are
unknown cells. A cell told safe has odds 0; one the numbers leave open has the density of the numbers around it,
taken at its lowest, so a deduction `analyse` cannot follow costs the player little and never accuses alone.

**A chord is judged like the digs it makes** (owner, 2026-12-10). A reveal on an open number whose flags make its count
opens its hidden neighbours (`chordEffect`, the game's own `chordCell` rule), and each of them goes through `oddsOf` like
a dig, against the same floor: a chord on flags the numbers never justified is as much a guess as a dig. Before, a
reveal on an open cell was ignored, so a bot could flag mines it read from the board and open everything by chords. With
chords included, the worst of 448 human wins is **1e-2.08**, none under 1e-3. A verdict reached on a chord springs the trap
on the next dig of a hidden cell (`springTrap` needs one); a win made by the chord itself is the server's to refuse.

**Measured** (18 boards: six seeds, three first clicks each, generator 2): the facts-only closure SOLVES every one
(`analyse` at 1-3 ms a position), never tells a mine safe, and an honest game played on it has **zero guesses**.
The reading-order cheat (the console loop, slowed past the pace test) leaves 1.3e-12 of honest odds, the reverse
order 1.5e-9; a careful cheater who always opens the cell farthest from every open one stays at about 1e-6, the
limit of what the test sees (a stronger estimate of the density would catch it; the floor is one constant).

**The trap (client).** A ranked game judged a cheat has a mine put under the cell it is about to open (`trap.ts`):
taken from a hidden mine no open number touches, so the mines count stays right and no number elsewhere moves, the
numbers around the two cells recomputed. The reveal then does what any reveal of a mine does - the game is lost the
way an unlucky game is - and nothing is submitted. Ranked only: an unranked game submits nothing, so a cheat there
changes no ranking, and a player practising with the lamp opens deducible cells legitimately. The one console line
is deliberately plain ("reveal settled"): the console is where a cheater reads. **It is a deterrent, not a lock**:
the client's code is the cheater's to read.

**The server's net.** `submit` refuses a log whose pace, leaps or rhythm are impossible (`impossible_pace`, `impossible_sustained_pace`, `impossible_leaps`, `impossible_game_pace`, `impossible_regular`, `impossible_periodic`, `impossible_double_taps`, `impossible_travel_slope`, before the replay, the cheap tests; the line carries `moves=`, `claimed=`, the whole-game `pace=`, `double_taps=`, `share=`, `slope=` and `intercept=`) and a
won replay whose guesses are past the floor (`verifySolve` takes an `observe` callback, told of each move on the
board as the player saw it, before it is applied; it cannot change the replay). Both store the challenge as
`rejected`, say `implausible` to the client and log the evidence (`reject impossible_pace`, `reject cheat_odds`,
with the number of guesses and the odds). This is what holds when the client is patched. The existing "implausible
pace" WARN (a median gap under 120 ms, a game under half the record) stays a signal for moderators, never a refusal.

**What it does not catch, said plainly:** a cheater who opens only what the numbers tell safe (an automated solver)
plays honestly by this evidence and is the moderator's, watching the replay; one who keeps under 12 moves a second
and opens only cells beside open numbers makes few guesses `analyse` can see. **Test fixtures:** a log that opens
every safe cell in reading order IS the cheat, so specs submit an honest one (`honest-play.it-fixture.ts`).

**Pinned:** `cheat.test.ts` (pace, whole-game pace at its boundary and on the winning move only, chords in the odds, what the numbers tell, the 18-board measurement in miniature, the verdicts),
`trap.test.ts`, `MinesweeperModal.trap.svelte.test.ts` (a burst of safe cells is lost, the same cells 150 ms apart
are not, an unranked game is not watched), `minesweeper.replay.spec.ts` (the refusals and the honest win).

## A game the server saw begin (owner, 2026-12-03)

The behavioural tests above cannot catch a forger who solves the seed offline and writes a log with human-like
gaps: nothing in it is abnormal. What they can be made to cost is TIME. A challenge is issued possibly hours before
it is played (a spare, an offline game), so the time since ISSUE bounds nothing, and a forger could hold ten spares,
fabricate ten logs, and submit each once its claimed length had passed since issue.

- **The anchor is the first-dig report.** The client already reports it (`started`, durable, so it survives offline).
  The server now keeps WHEN it first received it (`minesweeper_challenges."playedAt"`, migration 197, set once and
  never moved by a retry).
- **A win is `witnessed`** when its claimed length fits in the time between that report and the submit, plus 5 s of
  slack (two network latencies; `witnessedStart` in `minesweeper.timings.ts`). A forger who reports the start and
  submits a game of 3 minutes has to wait 3 minutes in between; one who does not report it is marked.
- **A win that is not witnessed is ACCEPTED and marked, never refused** (a win is never lost to a clock, owner,
  2026-11-30, and ranked is playable offline): `minesweeper_scores.witnessed` is false (null for a score that predates
  the column), the `score ok` log line carries `witnessed=`, and the replay a global admin reads says so
  (`replay-unwitnessed`). A member's replay does not carry the field, so an honest offline player is not marked in
  public.
- **Why not a live stream of the moves** (the first idea, every 5 s): it adds an endpoint, traffic and server state
  and bounds nothing the anchor does not, since a forger can pace fabricated beats as easily as he can wait. It is
  worth building only to judge a game WHILE it is played (live cheat verdicts), which nothing asks for.
- **What it does not do:** a bot that really plays the game in real time is witnessed. That is a moderation matter,
  through the replay.

## The review list, repeated refusals and trusted input (owner, 2026-12-03)

The behavioural tests refuse what no hand does; a bot that plays like a hand passes them, so the top of the ranking
is read by a person. Three additions make that read cheap and the lazy script costlier.

- **Repeated refusals.** A forger tuning a script against the thresholds is refused again and again. Every refusal
  now goes through `rejectChallenge`, which counts the account's refused challenges of the last 24 h (by issue time,
  no new column) and logs `repeated rejections user=... refused_last_24h=N` at WARN from the third
  (`REPEATED_REJECTIONS`, `minesweeper.review.ts`).
- **The review list.** A global admin's ranking (`GET /minesweeper/leaderboard`, the `x-global-admin` header) carries
  `review`: the reasons a place of the TOP TEN is worth a read, `unwitnessed` (the server did not see the game begin,
  [above](#a-game-the-server-saw-begin-owner-2026-12-03)), `low_odds` (the honest odds of the game are under 1e-3,
  stored per score in `minesweeper_scores."honestOdds"`, migration 198, where the server used to throw the number
  away), `repeated_rejections` (the account above). The Games page shows them under the name, for an admin only; a
  member's ranking carries nothing. A score that predates a column is never accused by it (null = not measured).
  Honest games measured on 12 replays had a worst odds of 1.8e-2, so the 1e-3 floor reads few of them.
- **Trusted input** (`trust.ts`, client only). A press, click or key makes events the browser marks `isTrusted`; a
  script calling the game from the console, or dispatching events of its own, makes none. A ranked dig with no
  trusted input in the last 1.5 s behind it is counted, and the third in a game is a script's: the trap is sprung as
  for a pace. Three, not one, because the first dig of a game waits for its challenge to come back. Tests say their
  synthetic events are trusted through `isTrustedEvent`, the one seam. It stops the script copied from a chat; a
  cheater who patches the client passes it, which is why the server judges the log (`cheat.ts`) as well.
- **The shape of a trusted mouse press** (`noteShape`, same module, owner, 2026-12-03). Trusted is not human: an
  automation driving the browser makes trusted events. Two tells of it, read on mouse presses only (touch has no
  hover and is never judged): a press more than 4 px from where the pointer last was with no move event between
  (a real mouse arrives through moves), three of them in a game; and eight presses in a row within 1 px of the
  middle of their target (a hand scatters over a 20 px cell), a target over 80 px having no meaningful middle.
  Either makes the game a script's, like the count above. Both are still client-side, so patched away by a cheater
  who edits the client.
- **A board drawn on** (`domAudit.ts`, owner, 2026-12-07). The game draws one button per cell, with only the
  attributes it sets, in one grid: a `MutationObserver` on the layer sees an element or an inline style that is not
  its own, and a pass at every tenth ranked dig and at the win checks the board as it is now (one `data-cell`
  button per cell in order, nothing else in the layer, the top element over a few cell centres is the cell). One
  boolean `domTampered` goes with the win, is kept per score (migration 201, nullable, null = the build did not say)
  and puts `dom_tampered` on the review list. It is evidence, never a refusal or a trap: extensions (translation,
  dark mode, correctors) touch pages too, and the false-positive rate is not measured on real browsers. An overlay
  with `pointer-events: none` added outside the layer, or drawn in another window or on a phone, is out of reach;
  a patched client drops the observer. A solver overlay of deduced-safe cells plays like a good player: only the
  rhythm and the odds say anything about it.
- **Time that follows distance** (`travelRho`, `minesweeper.timings.ts`, owner, 2026-12-08). A hand needs time to
  reach a cell: the rank correlation between the gap before a move and its distance from the previous move, over
  ALL moves (chords included, they are 84% of them), was 0.27 to 0.67 in every one of 448 ranked wins of 15 players
  (median 0.52, none under 0.2; the three most active players make 73% of the sample). The server computes it
  from the log on every win of 100 moves or more (`TRAVEL_MIN_MOVES`), keeps it per score (migration 202,
  nullable) and puts `no_travel_time` on the review list below 0.15. A measurement, never a refusal: a forger who
  models the distance passes it, and the population is narrow (one phone or trackpad profile could differ).
  What the same data says of how a hand plays: the difficulty of a move barely moves its time (rho 0.16, a deep
  deduction takes about 2.2 times the player's usual gap), distance does (a move over 12 cells is about 5 times
  slower than a neighbouring one).

- **A pace held for a minute** (`sustainedPaceFault`, `cheat.ts`, owner, 2026-12-09: a game of 899 moves in 93 s, 9.7 a
  second). More than 150 moves inside 30 s is REFUSED (server `impossible_sustained_pace`, client trap `sustained`): the
  fastest 30 s of 448 ranked wins held 115 moves (3.8 a second) and the fastest whole game 2.6 a second, so 5 a second
  sits well clear. The one-second rule (12 moves) cannot see a program that stays under its limit. The honest fixtures of
  the specs are paced at 400 ms for it.
- **Long pauses** (`gapTail`, `gapTailShare` in `minesweeper.timings.ts`, migration 206, owner, 2026-12-09). A hand
  hesitates: the share of the gaps over 5 times the median was 0.016 to 0.177 in every one of 448 ranked wins (median
  0.077); a program jittering a delay uniformly or gaussianly has none (0 on every simulated one, whatever its mean).
  Kept per score for games of 100 moves or more, `no_long_pauses` on the review list below 0.01. A measurement, never
  a refusal: a forger drawing delays from a human distribution passes it, and the lowest human game (0.016) is one
  player's. Measured and NOT kept: the autocorrelation of the gaps (humans -0.13 to 0.35, bots -0.10 to 0.11: no
  separation), the shortest gap (a program at 70 ms is inside the human range) and the spread of the gaps (p95/p5,
  partial).

**The profile** (`minesweeper.profile.ts`, `MinesweeperProfile.svelte`, `/games/profile/<scoreId>`, owner, 2026-12-09:
"pouvoir voir les distributions d'une partie par rapport a d'autres joueurs"). A global admin opens, from a row of the
Games ranking, the rhythm of one game against the same player's other games and everybody else's: the gaps between its
moves as a histogram on one shared log axis (20 ms to a minute, 48 bins, shares so sets of different sizes overlay), the
Kolmogorov-Smirnov distance to each reference, and a table of features (median and 95th percentile gap, share of long
pauses, share of fast gaps, peak rate over 30 s, `travelRho`, `gapTail`) with the 5th, 50th and 95th percentile of the other
players' games and the RANK of this game among them (an extreme, 2% or less and 98% or more, is marked).
`GET /minesweeper/scores/:id/profile` is global-admin only and unpacks every stored replay, so it is an occasional read, never a
page members load. The distance is read against what hands measured (448 wins, 15 players): 0.32 or less for 95% of the
games against the other players, 0.18 or less against the player's own others; the textbook p-value is NOT used because the
gaps of a game are not independent and each player has a signature (96% of honest games fail it). A lead for review, never a
verdict: a forger who draws delays from a human distribution passes, and a very regular player can stand out. What it does
not show yet: the order in which the cells were chosen (the nearest-first share), which needs the engine's replay.

**The rhythm's distance was a refusal for a day** (`rhythmFarFromEveryoneElse`, owner, 2026-12-09, removed 2026-12-10). The KS
distance of the submitted gaps to the pooled gaps of every other player's stored replays refused a win above 0.5, for a win
under 4 minutes or a top-10 place. **Demoted after an attacker and defender review** (owner, 2026-12-10): a bot drawing its
gaps from real human gaps scores 0.04, far under the line; the margin on a slow honest player was 0.016; and the reference is
the stored games themselves, so a player can poison it with his own wins. What it caught, a narrow noise at a human speed,
the median gap and the shape below catch without any reference. The distance is still computed on the profile page
(`ksDistance`), for a person to read.

**The four marks** (owner, 2026-12-10). An attacker and defender review of the review list, against the 448 ranked wins of 15 players (the definitions are the
defender's, re-measured on this implementation at **0 of 448** for each). Four numbers are computed on every win of 100 moves
or more (`TRAVEL_MIN_MOVES`), kept per score in nullable columns (migration 209, null = not measured, a score that predates
them is never accused) and read by `reviewReasons` for the top ten:

- **`fast_game_pace`**: moves over the time of the last one above **3.0 a second** (`gamePace`, `cheat.ts`; humans at most 2.74).
  Above 3.5 it is a refusal (above).
- **`fast_median_gap`**: the median gap between moves under **160 ms** (`medianGapMs`, `minesweeper.timings.ts`; humans at
  least 179).
- **`narrow_rhythm`**: the 90th percentile of the gaps over their median under **2.2** (`gapShape`; humans at least 2.45). A
  hand is skewed, a few slow reads for many quick clicks; a program drawing its delays from a narrow noise is flat, and the
  ratio is scale-free, so playing slower does not pass it. Null when the median is 0 (the median mark already says it).
- **`no_flags_or_chords`**: explicit flags plus taps that changed nothing, over the moves, under **0.10**
  (`flagTapShare`, `minesweeper.composition.ts`; humans at least 0.118). A tap in vain is a reveal on an open cell whose chord
  neither opens nor flags (a blank, a number not yet satisfied). Counted in the `observe` of the server's own replay
  (`verifySolve`), so each tap is read on the board the player saw; a solver driving the board does neither.

The quantiles are read at the index `floor(p * (n - 1))` of the sorted gaps, the definition the thresholds were measured
with (the profile page's `quantile` reads `floor(p * n)` and can differ by one gap). `no_long_pauses` and `no_travel_time`
are unchanged. The test fixture (`honestWin`) opens only what the numbers tell safe at 400 ms and has `flagTapShare` 0: a
solver, marked, and accepted.

Pinned: `minesweeper.review.spec.ts` (each mark at its boundary, null never accuses, the admin's list),
`minesweeper.timings.spec.ts` (the quantile definition, flat and skewed shapes), `minesweeper.composition.spec.ts` (a chord
that opens or flags is no tap in vain), `minesweeper.replay.spec.ts` (`impossible_game_pace` stored rejected, a far rhythm
accepted, the four numbers kept with the score).

**What a win was played with** (`playContext.ts`, migration 210, owner, 2026-12-10). With a ranked win the client sends
the pointer of the game's TRUSTED presses (`pointerType`: `mouse`, `touch` or `pen` when one kind made at least 90% of
them, `mixed` otherwise, absent when there was no trusted press) and a coarse device class (`deviceClass`: `android-app`,
`ios-app`, `desktop-app` from the native shell's platform, else `web-mobile` or `web-desktop` by the primary pointer,
`isCoarsePointerDevice`). Both are validated enums in the DTO, kept in nullable score columns (null = the build did not
say), carried in the durable pending submit, named on the `score ok` line, and shown to a global admin on the profile
page. **Context that excuses, never evidence that accuses**: nothing refuses or marks a win by them, because both are the
client's word and a patched client says what it likes; what they are for is reading a fast rhythm on a phone played with a
thumb differently from the same rhythm with a mouse. The same page shows the account's **wins over its ranked challenges
started** (`startedChallenges`, the definition `stats` uses: `played`, `submitted`, `rejected`, the legacy `expired`, and an
`open` row issued before `STATS_STARTED_CUTOFF`), computed when read and stored nowhere. A challenge started and never
submitted counts as not won; **a win still waiting on its device to be sent** (offline, `pendingSubmits.ts`) is a `played`
challenge with no score, so it counts as not won until it lands. No mark is made of it. The register (C28) and the privacy
policy say both.

**The log on the wire** (`movePacking.ts`, client and server copies kept byte-identical by
`declared-duplicates.mjs`, 2026-12-09). A ranked submit used to carry the move log as JSON: about 42 bytes a move,
20 KB for a typical game and 40 KB for a long one, and a filter in front of the service answered 403 to those
bodies before the service saw them (it logged nothing). The client now sends `packedMoves`: a type bit and two 6-bit
coordinates in two bytes, then the time since the previous move as a zigzag varint, in base64url (about 5
characters a move, 2.5 KB for the same game). The controller unpacks it into `moves` before the service reads
anything, a text that does not unpack is a 400, and a plain `moves` body (builds before 1.9.3) is still accepted.
A server must be deployed before a client that sends the packed form.

**The stored log** (migration 204, owner, 2026-12-09). A replay is kept packed too: `minesweeper_replays."packedMoves"`.
The migration packs every log already stored IN SQL, with the same encoding, and a gated spec
(`minesweeper.replays-packed.integration.spec.ts`) pins the SQL text to `packMoves` on logs that cover both
move types, the cell bounds, a repeated time, a time that goes back and a long gap (the SQL was also compared to the
codec on 448 real games, identical). The jsonb column `moves` is NOT cleared: it keeps every log written before the
migration so an older image still reads its replays, and the replay read falls back to it, logged, for a row an older
image wrote after the migration. Dropping it (and the fallback) is a later destructive migration, once this one has
served; that is also when the storage is actually reclaimed. A moderator's read unpacks with the same codec; a text
that does not unpack answers 500 and is logged, never an invented log.

**Pinned:** `minesweeper.review.spec.ts` (the rule, and the list for an admin but not a member),
`minesweeper.replay.spec.ts` (the odds kept, the refusal line), `trust.test.ts`, `MinesweeperModal.trap.svelte.test.ts`
(digs with no trusted input are trapped even at a human pace), `page.moderation.svelte.test.ts` (the badge).

## The replay: timed moves, and a moderator who can watch a win (owner, 2026-11-17)

*"register the timings of each action (place flags, mine) during each game, and send them to the server
(they should match the game length), and add a button to replay a game for the moderators, so they can
see if a game is legit"* (owner). The server's replay proved a log CLEARS the board; it said nothing of
HOW - a solver driving the real board, a pace no hand holds - and kept nothing to look at.

**Timestamps.** Every dig and flag the client logs carries `t`, whole milliseconds from the first dig
(`moveTime()` in the modal; the first move is 0, the timer starts right after it, so board generation is
not the player's time). `claimedDurationMs` is now the winning move's `t`, not the last 100 ms tick, and
the win clock shows that same number.

**What the server checks** (`timingsFault`, `minesweeper.timings.ts`, before the replay, a failure is a
400 and the challenge is stored as `rejected`): the first move is at 0, no move precedes the one before
it, and **the last `t` equals `claimedDurationMs`** - the log describes ONE game of the claimed length.
`t` is REQUIRED (no fallback for a client that omits it: ranked is already closed to a build that cannot
make generator 2, and generator 2 had not shipped in a stable, so no ranked client predates timings).
Nothing judges the PACE: whether it is humanly possible is the moderator's call, watching.

**What is kept.** A verified win stores its log in `minesweeper_replays` (migration 175): one row per
score, `moves jsonb` of `{type, x, y, t}`, `ON DELETE CASCADE` from the score - so removing a score, or an
account's erasure (which deletes its scores), removes the replay too (`account-erasure.ts` classifies
the column as holding no account id). Its own table because the leaderboard, the ranks and `me` read the
score on every request and a few hundred moves must not ride along. The BOARD is not stored: it is
regenerated from the challenge's seed, generator and size, as the server's replay does. Storing the log
is best-effort AFTER the score is saved: a failure is logged at `error` (a score with no replay cannot be
checked) and the player's win stands.

**The viewer.** `GET /minesweeper/scores/:scoreId/replay` returns the player's name, the recipe and the
log. **OPEN TO EVERY SIGNED-IN MEMBER** (owner, 2026-11-18: *"laisse tous les joueurs rejouer les scores
des autres"*), on the terms of the ranking it hangs off: a member may watch another player's BEST win (the one score the
ranking shows - an earlier win is not on offer, so a uuid from a stale client opens nothing) and any of their
own; a score the ranking hides - a banned player's, the other side of the review cohort's boundary - answers
404 to a member, as a score that does not exist; and a global admin (`X-Global-Admin`, read inline as every
controller of this service does) sees every score, because judging a cheat means opening a banned player's
game or an earlier win. A member's read is logged at `debug` (routine traffic); **an admin's at `log`**, since
it can reach what the ranking hides and the trace must survive in production. On the Games page every ranking row has a
"Revoir cette partie" button (admins also keep remove and ban); it is a link to `/games/replay/<scoreId>`, a full-screen page like the game (`MinesweeperReplay.svelte`).

> **SUPERSEDED 2026-12-01 for the fitting and the cell size** (`fitCellSize`, `replayGlyphSizes`, `--ms-digit` / `--ms-icon`, the stage padding and `m-auto`): the replay now draws the game's own cells in a zoomable layer, see [one tile, one viewport](#one-tile-one-viewport-and-a-lesson-that-leads-on-owner-2026-12-01). What follows in this paragraph is the history (the 13 px floor lesson included); the full-screen page, the bar and the animation setting still hold.

THE SCREEN IS THE BOARD (owner, 2026-11-18: the first window was too small for the grid on a phone): the
viewer is a full-screen PAGE (`/games/replay/[id]`, since 2026-11-25; it was a modal), with a header
whose arrow is a Back link. The stage
takes every pixel the controls leave and **the whole grid is fitted to it** - `fitCellSize` picks the cell
size from the stage's measured room, re-fitted by a `ResizeObserver` on every resize or rotation, clamped
to 8-44 px - so the grid is on screen whole. THE FLOOR WAS 14 AND CUT THE LAST ROW (iPhone 12, `1.8.3-alpha.1`: the
18 x 32 board needs 13 px cells in a ~476 pt stage, the clamp drew 14 and the bottom row sat under the control
bar); the digit and the icon now scale with the cell (`replayGlyphSizes`, `--ms-digit` / `--ms-icon`), so a
13 px cell stays readable. Its
padding and gap are DRAWN from the numbers the fit uses, and the grid is centred with `m-auto`, so a
stage too small for 8 px cells scrolls to the right and bottom instead of clipping its top and left. The
viewer honours the device's animation setting (`--ms-anim` on its root), as the game does. One bar under it: play / pause (the surface's primary action),
restart, the clock, a full-width scrubber, the move count with the last action (the cell it landed on is
ringed) and 1x / 2x / 4x / 8x. `replay.ts` rebuilds the board after any move: generation runs ONCE, up
front, the board right after the first move is copied, and going backwards restarts from that copy and
replays the few moves between. A 404 - a score removed, hidden from this member, never recorded, or
won before replays were kept - is said as "this game is not available": the client types the answer, not
the reason, and a wrong reason would be worse than none.

**The dig no longer fades when animations are off** (owner, 2026-11-18). `app.css` gives every `button`
a 180 ms colour crossfade in `@layer base`, and a cell is a button, so a dug cell faded from hidden to
revealed whatever the setting said (the setting scaled Tailwind's `--default-transition-duration`, which
that rule does not read). `MinesweeperCell` now takes the DURATION of its button from `--ms-anim`:
`calc(180ms * var(--ms-anim, 1))` - unchanged at normal speed, half at fast, zero at none.

**Charter.** Principle 1 (your messages are yours) is not touched - a game is not a message. The log is
shown to the members who already see the score on the ranking, and to nobody for a score the ranking hides;
the register (C28) names it, and it lives exactly as long as its score.

**Verified:** server specs for the timings (start, order, length), the stored log keeping its
timestamps, a failed store not failing the win, the replay read (and its 404s, and the trace of who
read it); client specs for the board after n moves forwards and backwards without regenerating, the
clock to move count, the viewer's states, the modal stamping a won game (moves from 0, non-decreasing,
claimed = last `t`) and the Games page button. **Read on dev 2026-11-18 (`1.7.0-alpha.12`):** migration 175
applied (the replay row stored with the score), and the first viewer as a real global admin at phone width
([readings](../../device-verification.md)).

**Added 2026-11-18, after that reading (owner's three follow-ups):** specs for the button shown to a non-admin
too, who may read a replay (a member: any visible player's, their own; not a banned player's; an admin: all),
`fitCellSize` (since deleted), and the cell's transition declaration. The full-screen viewer and the fitted grid were read on a
phone (2026-11-22, `1.7.3-alpha.6`); the computed transition is asserted with the component's own CSS injected (below).

**Pinned without a phone (2026-11-22, `1.7.3-alpha.6`).** The dig's crossfade follows the animation setting: the
mounted cell's computed `transition-duration` WAS 0 on "Aucune", 90 ms on "Rapide" and 180 ms normally (SUPERSEDED 2026-11-28: it is 0 at every speed, see the restyle section)
(`MinesweeperCell.svelte.test.ts`; the engine under test resolves the custom property but leaves `calc()`, so the
product is evaluated). A banned winner's game is the whole chain in `minesweeper.replay.spec.ts` (`a banned winner,
from the win to the replay`): a win is submitted, the winner banned through `ban()`, a global admin gets the moves and a
plain member a 404. The scrubber both ways and the refit on a stage change are `MinesweeperReplay.svelte.test.ts`.

## A won ranked game is never lost, and ranked is playable offline (owner, 2026-11-30)

*"tout ce qui peut se faire hors ligne dans Canari doit pouvoir se faire hors ligne ... tout ce qui a besoin d'internet est mis en attente"* (owner). He accepted the weaker anti-cheat knowingly. Charter: principle 2, the essential is never lost.

**The defect.** A player's won expert game never reached the leaderboard: her challenge stayed `open`, with no score and no ban. Every refusal the server can give moves a challenge to `rejected` or `expired`, so an `open` one means NO submit was ever processed - the single `fetch` fired on the winning move was lost (network, backgrounded app, page left). An open challenge cannot tell "quit" from "won but never landed" (over 14 days: 308 submitted, 53 open, 49 of them past expiry).

**1. The win is durable** (`frontend/src/lib/minesweeper/pendingSubmits.ts`). On a win the log `{challengeId, moves, claimedDurationMs}` is written to `localStorage` (per account, `ACCOUNT_KEY.minesweeperPendingSubmits`, swept at sign-out and deletion) BEFORE it is sent, and removed only when the server ANSWERS: a 2xx, or a TERMINAL 4xx (`isTerminalRefusal`: an `ApiRefusalError` from the app, status 4xx, other than 401/408/425/429, which are about the request; a 4xx page of the edge is no answer). By type and status, never by message. A transport failure or a 5xx keeps it. A live submit and a resend of one challenge share one in-flight promise.

**2. It is resent wherever the app is** (`pendingResend.ts`, started from `ChatBackgroundService` once the session is answered): a pass at session start, on `online` and on each foreground (`onAppForegroundChange`), plus one when the game page mounts. Each is a trigger to TRY, never proof of reachability. An accepted or refused resend nobody is watching is a toast; the page shows its own game's inline.

**3. A late win is accepted** (`MinesweeperService.submit`). The server's elapsed time is no evidence of how long a game took (a spare, a win delivered hours later), so the scored time is the CLAIMED one. What still binds: the replay, `timingsFault` (the last move's `t` IS `claimedDurationMs`), a claim of at least `MIN_DURATION_MS` (8 s, now on the claim rather than on the elapsed time), and a claim never longer than the time since issue plus the skew. The expiry refusal is gone, and so is the old network-credit scoring (`resolveScoredDurationMs`): the client's `challengeRoundTripMs` is still accepted from builds up to 1.8.3 and ignored. **The rule is keyed on the log, not on a clock**: A challenge is submittable while `open`, `played` or `expired` (the last only a legacy label of builds before 2026-11-30); `rejected` (a failed verification) and `submitted` are final. **Nothing is ever voided or refused for its age** (a first design voided old unplayed challenges; a spare held on one device was voided by games played on another and its offline win hit a terminal 400, so it was deleted): a later start touches no earlier challenge. **The status and the score are written in ONE transaction**, so a failed score save leaves the challenge submittable for the retry; a `submitted` challenge found with no score (an older build's half-write) is verified like an open one; two devices racing one win meet the unique index on `challengeId`, and the loser is answered the stored score, never a 500. An unknown generator answers a retryable 503 (the client keeps the entry); a 403 (a ban that may be lifted) is no verdict either, so the entry waits, and a resend pass ends when the session stops being the account's.

**4. A re-submit converges.** A second submit of a challenge already `submitted` by its owner answers the stored score in the same shape (`durationMs`, `moveCount` from the row; `personalBestMs`, `rank` as of now; `previousRank` null, `ranksGained` 0), logged WARN, nothing replayed or written. Chosen over a typed "already submitted" code because the client keeps ONE success path. If the score row is gone (an admin removed it) the `400 Challenge is submitted` stays.

**5. Ranked starts offline: one spare challenge** (`spareChallenge.ts`, key `minesweeperSpareChallenge`). The device holds ONE challenge fetched while online: on the game page mounting (ranked mode, none held) and again after each start. The first dig takes it (played once, so one seed is one game); with no spare and no network the start fails and the screen says so (`minesweeper_start_failed`), never a silent casual game (a start whose answer was lost may even have opened a challenge). The minimal server model is NO schema change (`status` is free text): `startedAt` is the ISSUE time, `expiresAt` only dates a late win for the log. A spare of an older generator than this build makes is dropped (ranked is open only to the latest, owner 2026-11-13). The prefetch is not made in unranked mode, so a casual player opens no challenge.

**6. The moderator sees the cost.** With the clock weakened: a late submit (past `expiresAt`, REAL age only - never a label, which every normal game's challenge gets from the next prefetch) is accepted at WARN with its gap, and every score line carries `gap=`; and a verified win whose median gap between moves is under 120 ms or whose time is under half the best on the board logs `implausible pace` at WARN (`implausiblePace`, never a refusal). The replay stays the judge.

**7. `played` means STARTED; shopping is accepted and made visible** (decided 2026-11-30). A spare is issued before it is played, so counting challenges would count unplayed ones. The client reports the first dig of a challenge (`POST /challenges/:id/started`, `MinesweeperService.markStarted`) as a durable owed write in the SAME per-account store as the pending wins (`keepPendingStarted`, `reportStarted`), sent offline-later like them; a submit implies it and replaces it. The in-flight delivery and the clearing are keyed by KIND, so a slow report settling after the win was kept can never clear or join the win. `markStarted` is a conditional `UPDATE ... WHERE status IN ('open','expired')`, so it can never overwrite `submitted` or `rejected`. The status goes `open` -> `played` -> `submitted` (free-text column, no migration).

**Stats history does not move.** `stats` counts `played`, `submitted`, `rejected`, the legacy `expired`, and `open` rows issued BEFORE `STATS_STARTED_CUTOFF` (a fixed date in code, the deploy of the spare): until then a challenge was issued at the first dig, so an old `open` row was a started game. A recent `open` row is a spare and does not count.

**Board shopping is the accepted residue** (owner: a win is never lost, which beats bounding it). With the clock gone an unsubmitted challenge stays submittable for ever, so a shopper can fetch many boards and play the easy ones. The cost is made VISIBLE: `startChallenge` logs a WARN `many unstarted challenges issued` when a user has been issued more than 10 challenges in the last hour that were NEVER STARTED (`open` / `expired`, no score). An honest client starts every challenge it is issued except the one spare it holds, so a lost game (`played`) never counts: only boards fetched and not played, which is what shopping looks like. **The warn judges only a build that reports starts, and says so once per episode (2026-12-02).** Measured on production over 24 h: 1039 challenges from 17 players, 541 of them never started, and 373 warnings from 4 players (one at 239 in an hour, one every 2.8 s at the median). The cause was never shopping and never the lesson, replay or mode-picker screens (only the game page asks for a challenge: `acquireChallenge` on the first ranked dig, `prefetchSpareChallenge` on mount and after a dig, one spare held per account): it was every game played on a build before the first-dig report (#4326, `1.8.4`), which fetches a fresh challenge per game and never marks it `played`. Measured per client address from the edge access log (the table has no device column; one window, aggregates only): the web client in it reports 157 first digs for 158 challenges; the phone clients that report at all (5 of 14) report 37 for 37, so a CURRENT phone build issues exactly one challenge per game and has no over-issue of its own; the other 9 phone clients never report (0 for 88), which is the pre-#4326 build. Nothing on the mobile path re-asks: the only call sites are the game page's mount and first dig, and a held spare short-circuits both, so a resume or a webview reload re-mounting the page fetches nothing while a spare is held. An honest player on such a build is indistinguishable from a shopper by the table alone, so the issue now carries the build (`X-Canari-Client-Version`, sent by `startMinesweeperChallenge` from the build that also reports starts): an absent or older version is not judged at all, and the count is not even read. The line is written only by the issue that CROSSES the limit (the count is exactly 11), read from the table and never from a clock or a memory, so fifty further unstarted boards add nothing and a new episode crosses again; it names `build=` with the PARSED major.minor.patch (never the raw header). The save and the count run in ONE transaction serialised per user (`pg_advisory_xact_lock`), so of two concurrent issues exactly one reads the crossing count. A build of 1.8.4 itself does not name itself (the header comes with 1.8.5), so it is not judged until it updates. Residue: no column says which build issued a row, so the count spans the account's devices and builds: an old build's boards count when a reporting build issues one, which can bring the crossing forward, or - if unjudged issues push the count past 11 before a judged one reads it - MASK it for that episode (the line then waits for the count to fall and cross again). The hour is a window for a signal, not a timer anything depends on.

**Error bound of `STATS_STARTED_CUTOFF`** (kept at 2026-12-01, a fixed date in code): around the deploy, an `open` row issued before it counts as played even if it was an unplayed spare, and one issued after does not even if a pre-change client played it. The skew lies only in the counted PLAYS (`played`, `lost`, `winRate`), never in wins, which are the stored scores. A build before 2026-11-30 never reports a start, so a game of it that is lost is not counted as played once its row is no longer older than the cutoff.

**A failed ranked start is told.** Any failure of the start other than a ban or an update-required sets `minesweeper_start_failed`; it is logged at debug when the transport failed (offline play is expected) and at WARN otherwise.

**Tests.** Client: `pendingSubmits.test.ts`, `spareChallenge.test.ts` (offline start on the spare, one held, older generator dropped), `pendingResend.test.ts` (session, online, foreground), the modal's stats-settings test (a lost answer resent on the next mount, a terminal refusal dropped, the failed start told, a ranked start offline on the spare). Server: `minesweeper.replay.spec.ts` (a late, a superseded and a spare-long-held challenge accepted at the claimed time; an unverifiable one still refused and stored `rejected`; the minimum on the claim; the pace warning; the idempotent answer) and `minesweeper.timings.spec.ts`.

## The medals (owner, 2026-12-19)

The 37 achievements are drawn as MEDALS in the style of the validated sheet of 2026-12-17 ([mock-up decisions](../../decisions/2026-12-17/minesweeper-medals-mockup.md), the owner's go on the sheet 2026-12-19). A medal is a RING (bronze, silver, gold for the four tiered ones; navy with a yellow line for a single level; violet and dotted for a secret; a dashed placeholder for a secret nobody earned), then the ART, which already holds its family disc: `ACHIEVEMENT_ART` (28, client) and `SECRET_ART` (9, server, sent once earned). Every colour is a `--color-ach-*` token (`fam-<family>-a/-b`, `ring-<kind>-0/1/2`, hex-named for the drawings); `medalsCatalogue.test.ts` pins the 37 drawings, their tokens and the rings. `You'll be back` is King George III, an original caricature (id `youllbeback`, unchanged).

**The profile strip of five.** The player chooses up to five medals; with no choice it is the five RAREST they hold (`resolveStrip`, ties broken by catalogue order). Any medal can be HIDDEN from the other members: it is absent from their view of the earned list and of the strip. The choice is stored on the server (`minesweeper_medal_prefs`, migration 236: `strip` NULL = default, `masked`; erased with the account) so that another member's read answers from it. `PUT minesweeper/achievements/choice { strip, masked }` accepts only medals the caller HOLDS (a refusal tells nothing about the others) and answers with the refreshed own view. Both reads (`GET minesweeper/achievements`, `GET minesweeper/users/:id/achievements`) now carry `strip`, `rarity` and, on one's own view only, `masked` and `chosen` (`MinesweeperMedalsService.decorate`).

**Rarity** is the share of players holding a medal (percent, one decimal), shown on the medal's sheet and never on the shelf tile, never as a rank. It is computed OFF the request path: one aggregate over `minesweeper_achievements` (banned players left out; players = those with a ranked score or an achievement), run by `MinesweeperRarityScheduler` (the ONLY caller of the aggregate) once at boot and every ten minutes, held in memory per replica. **Cold start:** a read never computes the figures, so before the first success it answers `rarity` with no figure (the default strip then falls back to the catalogue order) and logs nothing; a failed tick keeps the previous figures and logs ONE error, so a database that is down is never hammered by readers. Another member's `lockedSecrets` is counted from what THEY are shown, so a hidden secret cannot be inferred from it. A medal named twice in a saved choice is refused with a 400, and the answer of the save is in the caller's language like the read.

**The shelf** (`ProfileMinesweeperAchievements`) is a grid of tiles by family. On one's own view the strip sits on top (with a reset to the five rarest once chosen) and the medals still to earn are greyed; another member sees earned medals only, no figure and no "not yet". A medal's sheet (`MinesweeperMedalSheet`) shows the name, the condition, the tiers, the date, the rarity, and on one's own earned medals the two controls (on the strip, hide from the others). No italic reference line (owner, 2026-12-18). Medals are never revoked by this feature: it reads what the judge awarded.

## Achievements (owner, 2026-12-15)

**Read on the Mi 9T, 2026-12-16 (`1.11.1-alpha.1`, dev): PASS.** One ranked win named its six achievements on the end
screen and nowhere else; the stats strip, the Minesweeper profile, the locked secrets, the main profile's badge and
a second account's view match the design, in light and dark; removing the score removed the cards it had earned. Not read: a
ban, the banner in dark.

Decisions: [public and earned only](../../decisions/2026-12-15/minesweeper-achievements-are-public-and-earned-only.md), [verified by the server](../../decisions/2026-12-15/minesweeper-achievements-are-verified-by-the-server.md), [announced on the end screen only](../../decisions/2026-12-15/minesweeper-achievements-are-announced-on-the-end-screen-only.md), [moderation](../../decisions/2026-12-15/minesweeper-achievements-moderation.md), [secret text on the server](../../decisions/2026-12-15/minesweeper-achievements-secret-text-lives-on-the-server.md); of 2026-12-17: [the thresholds tuned, "Super 8", Top Gun caught up](../../decisions/2026-12-17/minesweeper-achievements-tuned.md); of 2026-12-16: [the catalogue of 35](../../decisions/2026-12-16/minesweeper-achievements-catalogue-of-35.md), [who judges what](../../decisions/2026-12-16/minesweeper-achievements-who-judges-what.md), [where the list lives](../../decisions/2026-12-16/minesweeper-achievements-where-the-list-lives.md), [what a loss counts as play time](../../decisions/2026-12-16/minesweeper-achievements-loss-play-time.md), [long wins](../../decisions/2026-12-16/minesweeper-long-wins-are-accepted.md). Charter principle 3: nothing here brings a player back.

**Where the judging lives.** `apps/social-service/src/minesweeper/minesweeper.achievements.ts` (pure: the `CATALOGUE` of 37, the thresholds,
the per-move tally and `derivedAchievements`) and `minesweeper.achievements.service.ts` (storage, `reconcile`, `awardEvents`, `declare`, the read).
The replay of a ranked win already runs `verifySolve` with an `observe` hook on the board BEFORE each move; the achievement
tally rides on it and the score row keeps six nullable facts (migrations 217 and 221): `guessCount`, `flagActions`, `wastedMoves`,
`wrongFlags`, `allMinesFlagged` (read on the board BEFORE the last move: the engine flags the rest at the win) and `hasEight`
(a safe cell with eight mine neighbours was on the replayed board, for "Super 8"). NULL (a score written before) never earns
the achievement that reads it. Thresholds: "Gamble !" 1 / 5 / 15 guesses, "Enjoy ton ban" strictly under 120 s (the
anti-cheat's 3.5 moves a second makes 90 s unreachable: [decision](../../decisions/2026-12-17/minesweeper-achievements-tuned.md)).

**Five kinds.** `win` (credited to the win that justifies it, re-credited when that score is removed), `history` (a function of
every ranked game, wins AND losses: play time, streaks, same-day counts), `event` (rank and record at the moment of a win,
kept by the foreign key to its score), `declared` (by the phone, never revoked) and `meta` (Mine d'or, Any%: a function of the
others). `derivedAchievements(wins, losses, now, held)` derives the first, second and fifth; `reconcile` inserts what is missing
(`ON CONFLICT DO NOTHING`, the row count says what is NEW) and deletes what nothing justifies any more.

**Losses are read, not stored.** A loss is a `minesweeper_challenges` row with a first dig (`playedAt`), no score and a status that
is neither `submitted` nor `rejected`; it is FINAL once another game began after it or `ACCEPTED_WIN_MS` (six hours, the longest accepted win) passed since its first dig. Games are
ordered by their first dig. Play time: a win counts its duration, a loss the span to the next game, at most two hours
([decision](../../decisions/2026-12-16/minesweeper-achievements-loss-play-time.md)). The day is the Paris day.

**Events** (`back`, `topgun`, `highlander`, `king`) are awarded in `judgeNewWin`, before the reconcile (so the meta ones see them), by
SQL tagged `/* ach:back */`, `/* ach:overall */`, `/* ach:promo */`. They stay events on purpose (accepted: a later unban of a rival, or a
faster rival score removed or restored, neither grants nor revokes them) and are credited to the player's best score of that moment; `topgun` and `highlander` are granted only on a win that IS that best. Migration 221 gave `topgun` ONCE, silently, to the top ten at the time of the update (credited to each player's best score, banned players left out).

**Declarations.** `POST minesweeper/achievements/declare { event, challengeId? }` (`DECLARE_EVENTS` maps the event to the id; the trap's
event is the neutral `loss_note`, [decision](../../decisions/2026-12-16/minesweeper-achievements-trap-event.md)): the event must be declarable, the
challenge exist, be the caller's (404 otherwise) and have been started, and for a loss cause (`tchao`, `lounes`, `trap`) not be submitted, rejected or
won; the tutorial (`pic_sings`) and `og` need none. An id already held answers `[]` before any lock; the route is throttled per user. The answer
carries an earned secret one with its `label` and `art` (`describeUnlocked`, as a submit). A banned player cannot declare.

**Serialisation.** Every writer of a player's achievements - the award after a win (ONE transaction), a declaration and a
moderator's removal of a score - takes `pg_advisory_xact_lock(hashtext('minesweeper-ach:' || userId))` first (`lockPlayer`). The removal
runs the reconcile in a savepoint: a failure there is logged at error and never undoes the removal.

**The name and the art of a secret one are on the server only**: `minesweeper.achievements.texts.ts` and `.art.ts`, sent as `label`
and `art` once earned, in the language of `Accept-Language`; the client carries no secret id, name or art (a test fails otherwise).

**API.** `GET minesweeper/achievements` (own) and `GET minesweeper/users/:userId/achievements` (public) return
`{ earned: [{ id, tier, earnedAt, secret, label?, art? }], lockedSecrets, total }`: earned only; for the secret ones not yet earned only
their COUNT. A banned player, or one across the review cohort's boundary, returns nothing earned (rows kept). The submit answer
carries `achievements: [{ id, tier, label?, art? }]`, what THIS win unlocked, for the end-of-game banner.

**Long wins.** The submit DTO and both `movePacking.ts` accept a move time up to six hours (they stopped at two: a "Director's cut"
was refused).

**Moderation and erasure.** A removed score revokes in its transaction; a ban hides; an account's erasure deletes the rows
(`minesweeper_achievements.userId` in `account-erasure.ts`). Register of processing: C28.

**Tests.** `minesweeper.achievements.spec.ts` (every kind, the thresholds' edges, Paris hours and days, losses and streaks, the loss
span, idempotence, revocation, declarations, events, the secrets' count, ban, the lock), `movePacking.spec.ts`. The SQL needs a real
PostgreSQL and is not covered by the suite.

**The screens.** `achievements.ts` is the 28 PUBLIC achievements' catalogue (name, condition, tier chips; Paraglide) and the
list builder: every public one is drawn, earned in colour and the others greyed with their condition, by family in the owner's
order (Debut, Chrono, Doigte, Podium, Endurance, Defaite, Ultime), then a "Secret" section holding the earned secret ones and a
generic placeholder per locked one (the server sends a COUNT). The 9 secret ones (id, name, art) live on the server only:
they arrive as `label` and `art` once earned, and `achievementsSecretText.test.ts` fails if an id, a name or a picture
reaches the messages, the catalogue or `achievementArt.ts`, or if a colour token of the server art is missing from `app.css`.
`MinesweeperAchievementBadge` is the ONE medal component (see [The medals](#the-medals-owner-2026-12-19)). `MinesweeperMedalTile` and `MinesweeperMedalSheet` replace the old card: a tile on the shelf, a sheet on a tap; an earned secret one shows image and name only. The full list lives on the MINESWEEPER profile,
`/games/player/[id]` (`ProfileMinesweeperAchievements`, own route for one's own id, the public one otherwise); the main
profile shows the small "N succes" counter (`ProfileMinesweeperAchievementCount`) and the strip of five (`ProfileMinesweeperMedalStrip`), both linking to it. `MinesweeperAchievementBanner`
is the ONLY announcement: the end-of-game banner, fed by the submit's `achievements` and by what the phone declared.

**The Stats tab** (`MinesweeperStats`) loads the player's own profile and draws it with the ONE figures component, then the strip of earned achievements ("7 sur 37"): see [the player profile](#the-player-profile-owner-2026-12-17). `GET minesweeper/stats` (the old read of this tab) was removed with the `1.12.0` floor, 2026-12-21 ([legacy](../../legacy-compatibility.md)); the profile's `firstMs` and `bestRank` come from `rankedRecord` (SQL `/* stats:first */`, `/* stats:bestrank */`, `/* stats:promorank */`) that the unit suite's fake does not run; `minesweeper.achievements.integration.spec.ts` (REAL PostgreSQL, gated on `SOCIAL_IT_DATABASE_URL`, run by CI) runs them, with migration 217 and the three `/* ach:* */` rank queries, `declare` and the revocation on a removed score.

**Declaration ordering and ownership.** A declaration that reaches the server before the first-dig ping set `playedAt` is answered with a typed 409 (`code: challenge_not_started`), which the client keeps owed (`declareSettled` in `api.ts`, by the code, never the message); every other 4xx is a verdict. The owed list is stored per account (`owedDeclaresKey`), so one account's debt is never sent as another's after a re-login. With no signed-in account there is no bucket: `oweDeclare` logs a warning and drops the declaration (an `.anonymous` bucket was never resent, so it would be owed for ever). **A game that never starts settles by its own date:** the owed entry carries `until` (the challenge's `expiresAt`, a fact the phone holds), and the expected `challenge_not_started` refusal is logged at debug, never warned; once `until` has passed the game can no longer start and the debt is settled. No counter: the date is the proof of termination. The settings page posts `legacy_entry` only when the account does not already hold `og`.

**Known and accepted** (reviewed 2026-12-16): one started challenge can declare several loss causes, each earning its badge (badge-only, no ranking effect); `reconcileIn` can flip a loss to a win when challenges overlap in time (a streak of losses judged from overlapping games may change at a later reconcile; accepted); the stats' `promoRankOf` now runs inside the `Promise.all` with the other reads and reads the player's own best in SQL.

**Every tap counts for `cell_clicks_100`, the one that starts the game included**: the count is made before the challenge exists and the declaration waits for the tap that reaches it. A secret unlocked by the resend at open (the owed declarations) is announced by one info toast (`minesweeper_ach_toast_one/many`), as the end screen's banner does after a submit.

**What only the phone sees is declared as an EVENT, never as an achievement id.** `declareMinesweeperAchievement(event, challengeId?)`
posts `tutorial_done` (the whole training solved), `legacy_entry` (five taps on the Settings header), and, in a ranked game,
`cell_clicks_100`, `mine_on_second_move`, `one_safe_cell_loss`, `loss_note` (decided by `achievementEvents.ts`). The server maps
event to achievement (`DECLARE_EVENTS`), so the client bundle names no secret id. It is best effort: it never throws, and
logs a refusal. A declaration is DURABLE: written to `canari.minesweeper.owed-declares` (`owedDeclares.ts`, validated on read, at most 8, the oldest dropped and logged) BEFORE it is sent, cleared only when the server answers (a 2xx, or a 4xx verdict other than 401, 408 and 429), and sent again at the next natural moment - the minesweeper opens, or a ranked result is delivered - with no timer. The server short-circuits an id already held, so a re-send costs one read. Loss causes keep their challenge id in the same entry.

## Wins that predate the achievements, credited silently (1.11.1)

The judge only ran at a game event, so an old win was credited at the player's NEXT game, and its banner then named the older credits too. Now `settle` runs a catch-up (insert-only `reconcileIn` under the per-player lock) on the owner's own read (`ownAchievements`), and `judgeNewWin` / `declare` run the same catch-up BEFORE the award, with the facts of the new game left out, so the end-of-game banner names only what that game earned. Chosen over a data migration: the judge (Paris days, speed tiers, meta achievements, rank standing) exists only in TypeScript, and a SQL copy would drift. It is idempotent (primary key), costs three reads under a lock, and `earnedAt` of a caught-up credit is the time of the read. Other players' views do not write, so they show it once the owner has opened the game or profile.

Two details of the catch-up. **The judged game stays in the facts as a boundary** (`excluded` on `WinFacts` / `LossFacts`): it ends a run of losses and caps the span of the loss before it, but credits and counts nothing, so the catch-up never over-credits what the full reconcile of the same transaction would revoke. **A credit that comes from a score is dated by that score's `verifiedAt`**, not by the day of the read (history and meta ones have no score and read the day they are credited). **Event achievements (ranks, records) cannot be credited to past wins**: they are the standing of a moment, written when that win was judged, and a standing cannot be rebuilt for a past date, so only the derived ones are caught up.

## The player profile (owner, 2026-12-17)

`/games/player/[id]` (the route, the face and name through `Avatar` / `UserName`, the ranking badge, a link to the Canari profile) and the Stats tab draw
the SAME figures: `MinesweeperPlayerFigures.svelte` (warm medal hero with the record and its gain, rank tiles, totals tiles, the last 20 wins as bars with the record in
gold, the ranked-only note). The page adds the achievements by family (`ProfileMinesweeperAchievements`: the player's own list keeps greyed and locked cards, another
member's shows earned ones only). A name in the ranking opens the page (the name area of the row is the link; the replay and moderator buttons are siblings; an absent account is plain
text). Decision, the definition of every figure and what others see: [decision](../../decisions/2026-12-17/minesweeper-player-profile.md).

**Server.** `GET minesweeper/users/:userId/profile` (`MinesweeperPlayerService.profile`, pure shaping in `minesweeper.player.ts`): `{ visible: false }` for a banned player, across the
review cohort, or with no win; otherwise `rankedRecord` (the part of `stats` made of wins: best, ranks, first win, 20 latest wins) plus `totals`. `played`, `lost`, `winRate` exist
in the JSON only for the player (`shapeProfile`). Totals are ONE aggregate (`/* player:totals */`) over the wins joined to their challenges; the replay-derived ones count only the rows
whose `flagsPlaced` (migration 231) is set and the answer says how many (`countedWins` of `wins`). `replayFacts` replays a win with the same observers as the submit; `MinesweeperPlayerService.drainBatch`, run by `MinesweeperFactsScheduler` (a tick every 20 s, five replays, ONE global advisory lock, a terminal `factsUnreadable` mark; no request starts it), fills the
older rows. A replay costs about 380 ms, hence stored rather than computed at read time.

**Tests.** `minesweeper.player.spec.ts` (the facts of a known replay, the shape for self and others), `minesweeper.player.integration.spec.ts` (REAL PostgreSQL: migration 231 twice,
the totals and their coverage, the drain tick, the global lock, the terminal mark, an old row without facts, no loss NUMBER for another member, ban and unban, no win, a removed score, an unreadable replay),
`minesweeper.achievements.spec.ts` (another member sees the achievements of defeats; "any%" judged against its award date and still revoked; `flagsPlaced`); client `MinesweeperPlayerFigures.svelte.test.ts`, `MinesweeperStats.svelte.test.ts`,
`routes/games/player/[id]/page.svelte.test.ts`, `routes/games/page.svelte.test.ts` (the row link).

## Double flag guard (2026-12-19)

`doubleFlag.ts`: `flag()` in the modal ignores a second flag toggle of the same cell within 150 ms (a double click would put the flag on and straight off). The ignored toggle is never pushed to the move list.

## Chord on press (2026-12-19)

`chordOnPress.ts`: a press on a revealed number runs the chord (`dig` -> `chordCell`, the flag chord and the open chord alike) from `pointerdown`, and the click that ends the press is swallowed through `longPress.fired`. Only while the view is at its fit scale: zoomed in, a finger on a number may start a pan, so the chord waits for the release. Side effect: the double-tap zoom no longer works on a revealed number at fit scale (hidden cells still zoom).

## A white screen keeps the game (2026-12-25)

Owner, Android 1.12.3: the board went white mid-game and a good score was lost. The log showed a LIVE JS thread (lifecycle, MLS hand-off, checkpoint all logged) and six silent minutes, so the page stopped PAINTING, or the board left the screen; no error, no long task. The cause is NOT proven from code (suspects: the board layer is `will-change: transform` and scaled up to 3x, one big compositor layer an Android WebView can drop). Two seams were added so the next occurrence names itself, and the score no longer depends on the page surviving.

- **`inProgress.ts`**: after every move the board (one character per cell), the timed moves, the challenge and the first dig's wall time are written per account (`ACCOUNT_KEY.minesweeperInProgress`, cleared at sign-out). The game page reads it at mount and resumes in place of asking the mode (toast `minesweeper_resumed`); the clock is a WALL clock, so a resume can never shorten a ranked time. Dropped (and logged) when the record is corrupt, a ranked challenge has expired, or an unranked game is over a day old. Cleared when the game ends or "new game" is pressed.
- **`paintWatch.ts`**: every 2 s one `requestAnimationFrame` is asked; a frame not run in 4 s on a visible page logs `no animation frame while visible` at `error` (once per stall, then `frames resumed`), and a board fault (grid detached, layer at size 0, view not a number, wrong cell count) logs once per distinct fault. Silent while sound. `visibilitychange` is logged at debug with the move count.
- **`routes/games/play/+page.svelte`** wraps the board in a `svelte:boundary` that logs at `error` and shows a reload (`minesweeper_crashed`), which resumes the saved game.

Tests: `inProgress.test.ts`, `paintWatch.test.ts`, `routes/games/play/page.resume.svelte.test.ts`, `page.boundary.svelte.test.ts`.

## How the pointer moved (2026-12-27)

After sylvestre.dev/blog/human-mouse-movement. `pointerSignals.ts` (client) measures TRUSTED MOUSE events only (a finger has no hover, a pen is rare) into a summary of bounded integers: presses, hold time (and presses released in under 5 ms), presses reporting a pressure of exactly 0.5, the share of fractional coordinates (only on a 1:1 page, -1 otherwise), positions merged per `pointermove` (`getCoalescedEvents`), the mouse and event rates, and, for each move of 80 px or more between two presses, its straightness, where its speed peaked and the peak over the mean. It rides with a ranked win (`SubmitContext.pointerSignals`, kept in the pending entry like the play context). The server (`apps/social-service/src/minesweeper/pointer-signals.ts`) names the tells: `instant_press`, `no_pressure`, `one_sample_per_event`, `locked_rates`, `whole_screen_fractions`, `ruler_paths`, `flat_speed`, each only past a minimum of presses, moves or segments.

**OBSERVE-ONLY.** The tells are logged (`minesweeper pointer tells ...`, a warning from three) and counted in the `score ok` line (`pointer_tells=`); nothing is stored, refused or marked, like the play context. The thresholds come from the article (2,350 real movements: straightness 0.93, speed peak at 28 percent of the move, peak over mean 4.2), not from our players, and an honest game was refused once by a rule calibrated too tightly (`impossible_travel_slope`, 2026-12-19). To let a tell refuse: count it over the real wins first (`pointer_tells=` in the logs), then promote it through `cheat.ts` with a test naming the population. Not done, from the article: the iframe teleport (no iframe here), `screenX/screenY` consistency (a fixed CDP bug), the click offset from the centre (already `trust.ts`, `CENTRED_LIMIT`).

**THE TRAP (client only).** Three contradictions no mouse produces spring the trap (`trap.ts`) like a pace does, through `incoherentPointer` in `guardRankedReveal`: `pressure` (90 percent of 8 or more presses report something else than 0.5), `instant_hold` (90 percent of 8 or more presses released in under 5 ms) and `fractions` (90 percent of 50 or more positions fractional, on a page that never left a 1:1 scale). A touch or pen game is never read. A patched client passes; the server only logs.

**Checked in a real browser (2026-12-27, Chromium 153 driven by Playwright, `getCoalescedEvents` needs a secure context such as localhost).** True as the article says: a driven mouse sends ONE position per `pointermove` (a hand sends several per frame), whole-pixel targets arrive fractional (13.08, 15.22), a click holds for 0.1 to 3 ms, lands on the exact centre of its target, a script's `element.click()` is untrusted at (0, 0), and the `screenY` bug in an iframe is fixed (637 for a click 40 px into the frame). NOT true any more: the pressure of a driven press is 0.5 (Playwright 1.53 and later), so `pressure` only catches older drivers and Puppeteer. A real hand cannot be checked from a headless browser: its side of every number is the article's, until the `pointer_tells=` logs say what our players do.

