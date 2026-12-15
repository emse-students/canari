/**
 * MINESWEEPER ACHIEVEMENTS, THE JUDGE (owner, 2026-12-15, charter principle 3: your attention is not for sale).
 *
 * Pure: no Nest, no SQL. Three jobs, each reading what the SERVER saw and nothing the client said:
 *  1. {@link observeAchievementMove} tallies a game's move log while `verifySolve` replays it (the board as the
 *     player saw it, before each move), giving the {@link WinFacts} stored on the score row;
 *  2. {@link derivedAchievements} folds the facts of a player's SURVIVING ranked wins into the set of
 *     achievements they hold. It is a function of durable rows only, so the award is idempotent and a removed
 *     score revokes exactly what only it justified (`MinesweeperAchievementsService.reconcile`);
 *  3. the catalogue of ids and thresholds, one place, tunable.
 *
 * Only the ranked game reaches the server today (an unranked game submits nothing), so the achievements here are the
 * ones a verified win can prove. The rest is `backlog.d/minesweeper-achievements-unranked-path.md`.
 * docs/wiki/frontend/modules/minesweeper.md, "Achievements".
 */
import { chordEffect } from './cheat';
import type { MinesweeperBoard, MinesweeperMove } from './engine/game';

/** The stable ids of the achievements. A client names them through Paraglide; a renamed label never moves an id. */
const ACHIEVEMENT_IDS = [
  'gamble',
  'speed',
  'shadow',
  'pacifist',
  'centurion',
  'flawless',
  'insomniac',
  'promo_first',
] as const;
export type AchievementId = (typeof ACHIEVEMENT_IDS)[number];

/**
 * The SECRET achievements (owner, 2026-12-15, as on Steam): until earned, a client learns only HOW MANY are still
 * locked, never a name or a criterion. `kamikaze` and `one_cell_left` are reserved ids: they need the log of a LOST
 * game, which the server never receives yet (`backlog.d/minesweeper-achievements-unranked-path.md`), but they
 * count as locked secrets now so the profile does not change shape when they ship.
 */
export const SECRET_ACHIEVEMENT_IDS: readonly string[] = [
  'kamikaze',
  'one_cell_left',
  'shadow',
  'insomniac',
];

/** Whether `id` is secret until earned. */
export function isSecretAchievement(id: string): boolean {
  return SECRET_ACHIEVEMENT_IDS.includes(id);
}

/** One earned achievement: the id and its tier (0 for an achievement with no tiers). */
export interface AchievementKey {
  id: AchievementId;
  tier: number;
}

/**
 * "Gamble !": moves that opened a cell the numbers could not tell safe (`cheat.ts`'s `analyse`: a guess), counted
 * ACROSS games. Tier 1, 2, 3 at these totals. A judgement, tunable: the ranked board is generated to be cleared
 * without guessing, so an honest win holds few.
 */
export const GAMBLE_TIERS: readonly number[] = [1, 10, 50];

/**
 * Time tiers of one ranked win, in ms, "under" (strict): bronze, silver, gold. NO DATA ACCESS when they were chosen
 * (no database from the sitting), so they come from the floor the anti-cheat sets: a whole game above 3.5 moves a
 * second is refused and the fastest of 448 ranked wins ran at 2.74, a clear of the 18 x 32 board needs a few hundred
 * moves, so about 90 s is the quickest a hand can be and 10 minutes is an unhurried game. TUNABLE, and re-read with
 * the stored scores once a month of them exists. Raising a threshold grants more at the next reconcile; LOWERING one
 * (a stricter bar) revokes, at the next reconcile, what the surviving wins no longer justify under the new bar: the
 * rows are a function of the thresholds in force, so change them with that in mind.
 */
export const SPEED_TIERS_MS: readonly number[] = [600_000, 300_000, 180_000];
/** "Plus vite que l'ombre": under this, an absurd record (a hand's floor, see {@link SPEED_TIERS_MS}). */
export const SHADOW_UNDER_MS = 90_000;
/** "Centurion": this many ranked wins. */
export const CENTURION_WINS = 100;
/** "Insomniaque": a win submitted, on the server clock at the time of the submit, from this hour (inclusive) to that one (exclusive), Paris. */
export const INSOMNIAC_FROM_HOUR = 3;
export const INSOMNIAC_UNTIL_HOUR = 5;
/** The zone the hour of "Insomniaque" is read in. */
export const INSOMNIAC_ZONE = 'Europe/Paris';
/** "Premier de la promo" needs at least this many ranked players in the promo: first of one is no place. */
export const PROMO_FIRST_MIN_PLAYERS = 2;

/** What the server saw of one verified ranked win; the columns of `minesweeper_scores` the judge reads. */
export interface WinFacts {
  scoreId: string;
  durationMs: number;
  verifiedAt: Date;
  /** Whether the server saw the game begin; "Insomniaque" is judged only then, at the time of the submit (`verifiedAt`). */
  witnessed: boolean | null;
  /** Guesses survived (`CheatWatch.guesses`); null for a score written before the columns. */
  guessCount: number | null;
  /** Flags set or lifted, and mines a chord flagged; null for a score written before the columns. */
  flagActions: number | null;
  /** Moves that changed nothing useful ({@link observeAchievementMove}); null for a score written before. */
  wastedMoves: number | null;
}

/** What one replay counts, move by move. */
export interface AchievementTally {
  /** Flags set or lifted by a flag move, plus the mines a chord on a satisfiable number flagged. */
  flagActions: number;
  /**
   * "SANS FAUTE" IS "NO USELESS CLICK": a move that is useless is a tap on an open cell that opens and flags
   * nothing (a blank, a number not yet satisfied), a dig on a flagged cell, a flag on an open cell, a flag LIFTED, and
   * a flag set on a cell that is not a mine. Every other move (a dig on a hidden cell, a chord that opens or flags,
   * a flag on a mine) changed what the player knows or the board, so it is useful whether or not the numbers had
   * already told it.
   */
  wastedMoves: number;
}

/** An empty tally, for one replay. */
export function createAchievementTally(): AchievementTally {
  return { flagActions: 0, wastedMoves: 0 };
}

/**
 * Counts one move, on `board` as it was BEFORE the move (the `observe` of `verifySolve`). Logs nothing: it runs a
 * few hundred times a game; the verdict is logged once, where the facts are stored.
 */
export function observeAchievementMove(
  tally: AchievementTally,
  board: MinesweeperBoard,
  move: MinesweeperMove
): void {
  const index = move.y * board.width + move.x;
  const cell = board.cells[index];
  if (!cell) return;
  if (move.type === 'flag') {
    tally.flagActions++;
    if (cell.state === 'revealed') tally.wastedMoves++;
    else if (cell.state === 'flagged') tally.wastedMoves++;
    else if (board.minesPlaced && !cell.mine) tally.wastedMoves++;
    return;
  }
  if (cell.state === 'flagged') {
    tally.wastedMoves++;
    return;
  }
  if (cell.state === 'hidden') return;
  const chord = chordEffect(board, index);
  if (chord?.kind === 'flags') tally.flagActions++;
  else if (chord?.kind !== 'opens') tally.wastedMoves++;
}

/** The hour (0-23) of `at` in {@link INSOMNIAC_ZONE}. */
export function parisHour(at: Date): number {
  const hour = new Intl.DateTimeFormat('en-GB', {
    timeZone: INSOMNIAC_ZONE,
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(at);
  return Number.parseInt(hour, 10);
}

/** An earned achievement and the score whose win earned it (the one that crossed its threshold). */
export interface Derived extends AchievementKey {
  scoreId: string;
}

/**
 * The achievements a player's SURVIVING ranked wins justify, each with the score that earned it. A function of the
 * rows alone: call it again after a score is removed and it answers what the rest still holds. `promo_first` is an
 * EVENT (the standing of a moment) and cannot be derived: it is awarded where the rank is known, and kept only by
 * its score's foreign key.
 *
 * `wins` in any order; the earliest win to justify an achievement is its source, so a removal moves the credit to
 * the next one that justifies it rather than revoking it.
 */
export function derivedAchievements(wins: readonly WinFacts[]): Derived[] {
  const ordered = [...wins].sort((a, b) => a.verifiedAt.getTime() - b.verifiedAt.getTime());
  const out = new Map<string, Derived>();
  const grant = (id: AchievementId, tier: number, scoreId: string): void => {
    const key = `${id}:${tier}`;
    if (!out.has(key)) out.set(key, { id, tier, scoreId });
  };

  let guesses = 0;
  ordered.forEach((win, n) => {
    // Time: each tier is its own row, so a gold win also holds the bronze and the silver it beat.
    SPEED_TIERS_MS.forEach((limit, i) => {
      if (win.durationMs < limit) grant('speed', i + 1, win.scoreId);
    });
    if (win.durationMs < SHADOW_UNDER_MS) grant('shadow', 0, win.scoreId);
    // Win without a flag: known only when the facts were recorded (null is unknown, never "none").
    if (win.flagActions === 0) grant('pacifist', 0, win.scoreId);
    if (win.wastedMoves === 0) grant('flawless', 0, win.scoreId);
    if (win.witnessed === true) {
      const hour = parisHour(win.verifiedAt);
      if (hour >= INSOMNIAC_FROM_HOUR && hour < INSOMNIAC_UNTIL_HOUR)
        grant('insomniac', 0, win.scoreId);
    }
    guesses += win.guessCount ?? 0;
    GAMBLE_TIERS.forEach((need, i) => {
      if (guesses >= need) grant('gamble', i + 1, win.scoreId);
    });
    if (n + 1 >= CENTURION_WINS) grant('centurion', 0, win.scoreId);
  });
  return [...out.values()];
}

/** `id:tier`, the identity of an achievement of one player (the table's primary key without the player). */
export function achievementKey(a: AchievementKey): string {
  return `${a.id}:${a.tier}`;
}
