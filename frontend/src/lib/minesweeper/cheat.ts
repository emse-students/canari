/**
 * THE EVIDENCE OF A CHEAT, client and server (owner, 2026-12-02: someone opened every safe cell of a ranked
 * game from the console in one loop). The board lives in the browser, so it cannot be hidden from the person
 * playing it; what can be done is to JUDGE the game by what no hand and no reasoning would produce, and to
 * hold the judgement to a probability instead of a hunch. Two tests, one verdict each:
 *
 * - **PACE**: more than {@link PACE_LIMIT_MOVES} moves in less than a second. Above the clicking speed
 *   of the fastest hands, so an honest game never meets it.
 * - **WHOLE-GAME PACE**: more than {@link GAME_PACE_LIMIT} moves a second over a game of
 *   {@link GAME_PACE_MIN_MOVES} moves or more.
 * - **DOUBLE TAPS** and **TRAVEL SLOPE**: two different cells under {@link DOUBLE_TAP_GAP_MS} ms apart too often, or
 *   a time that pays less than {@link TRAVEL_SLOPE_FLOOR_MS} ms a cell of distance.
 * - **LEAPS**: a hand does not cross the board in a blink. Moves less than {@link LEAP_GAP_MS} apart that land
 *   {@link LEAP_CELLS} cells or more apart are leaps, and {@link LEAP_LIMIT} of them in one game are no hand
 *   (owner, 2026-12-02). A bot hopping between distant regions makes them by the dozen; a person with two
 *   thumbs makes a few. The three constants are a judgement, not a measurement: they sit well clear of what a
 *   pair of hands does, and the stored replays are what to tune them from.
 * - **RHYTHM** (owner, 2026-12-02: *"une mesure de variance entre les coups"*, then *"plutot qu'un ecart-type, facile
 *   a tromper en alternant coup lent et rapide, une analyse de serie temporelle plus poussee"*): a hand is
 *   irregular, a program is not, and the gaps between moves are a time series. Two tests on it. NARROW: over
 *   any {@link REGULAR_WINDOW} consecutive gaps a spread (standard deviation over the mean) under
 *   {@link REGULAR_CV_FLOOR} is a metronome, sleeping a fixed time or that time plus a small jitter; it is the
 *   only cheap answer to a narrow random bot, and alternating slow and fast beats it. PERIODIC: over the last
 *   {@link PERIODIC_WINDOW} gaps (log scale, so a pause and a flick weigh by ratio), Fisher's test of a hidden
 *   periodicity - the strongest line of the periodogram against all of them - gives the probability that white
 *   noise would put so much power in one frequency. Alternating slow and fast, a cycle of five, a slow breathing
 *   of the pace are all one frequency, however noisy, and sit at 1e-14 and below; the 12 human games measured
 *   never go under 8e-6. It cannot see a bot whose gaps are independent draws from a human-looking
 *   distribution: nothing in the time series separates that from a person, which is why the reveals have
 *   their own test. The constants are a judgement tuned on those replays.
 * - **ODDS**: a reveal the numbers could not have told safe is a GUESS, and a guess survives with the
 *   probability of not being a mine. Surviving many in a row has a probability, and below
 *   {@link HONEST_ODDS_FLOOR} the player was not guessing. The cells a chord opens are judged like digs.
 *
 * "Could the numbers have told" is asked of the position as the player saw it, with the reasoning the
 * generator's own solver has and people play with (`analyse`): a number whose mines are all its cells, one
 * number inside another, every assignment a small group of numbers allows - each deduction a fact that feeds the
 * next, nothing opened. What it cannot tell has an average-case mine probability, taken at its LOWEST over
 * the numbers around it, so a deduction it cannot follow costs the player little and never accuses alone.
 *
 * THIS FILE IS DECLARED IDENTICAL IN THE CLIENT AND THE SERVER (`declared-duplicates.mjs`) and imports
 * nothing: the client reaches the verdict it sends the server to confirm. Docs:
 * docs/wiki/frontend/modules/minesweeper.md, "Cheat evidence".
 */

/** A game with more than this many moves inside {@link PACE_WINDOW_MS} was not played by a hand. */
export const PACE_LIMIT_MOVES = 12;
const PACE_WINDOW_MS = 1000;

/**
 * SUSTAINED PACE (owner, 2026-12-09: a 93 s game of 899 moves, 9.7 a second held for a minute and a half). More
 * than {@link SUSTAINED_LIMIT_MOVES} moves inside {@link SUSTAINED_WINDOW_MS} is no hand: the fastest 30 s of
 * 448 ranked wins held 115 moves (3.8 a second) and the fastest whole game 2.6 a second, so 5 a second sits
 * well clear of them. The one-second rule above cannot see a program that stays just under its limit.
 */
export const SUSTAINED_LIMIT_MOVES = 150;
const SUSTAINED_WINDOW_MS = 30_000;

/**
 * WHOLE-GAME PACE (owner, 2026-12-10, after an attacker and defender review): a win of
 * {@link GAME_PACE_MIN_MOVES} moves or more played at more than {@link GAME_PACE_LIMIT} moves a second over its
 * whole length is no hand. Over 448 ranked wins of 15 players the whole-game pace was 2.74 a second at most (99th
 * percentile 2.60). The two windowed rules above cannot see a program that stays under both for a whole game.
 */
export const GAME_PACE_LIMIT = 3.5;
/** A game shorter than this many moves is not judged on its whole-game pace: too few moves to mean anything. */
export const GAME_PACE_MIN_MOVES = 100;

/**
 * DOUBLE TAPS (owner, 2026-12-11): two moves on DIFFERENT cells less than {@link DOUBLE_TAP_GAP_MS} apart are one
 * gesture no hand repeats often. Over a win of {@link GAME_PACE_MIN_MOVES} moves or more, more than
 * {@link DOUBLE_TAP_LIMIT} of the gaps being such pairs is refused: 448 ranked wins of 15 players held 0.6% at most
 * (95th percentile 0.2%, median 0), the cheated wins that prompted it 3.1% to 10.7% (pairs 14-50 ms apart, almost all
 * on adjacent cells).
 */
const DOUBLE_TAP_GAP_MS = 50;
export const DOUBLE_TAP_LIMIT = 0.02;

/**
 * TIME THAT FOLLOWS DISTANCE, as a slope (owner, 2026-12-11): the least-squares slope of the gap before a move (ms)
 * on its Euclidean distance from the previous move (cells), over every move of a win of {@link GAME_PACE_MIN_MOVES}
 * moves or more. Under {@link TRAVEL_SLOPE_FLOOR_MS} ms a cell it is refused: a hand pays for the distance it
 * travels. 448 ranked wins of 15 players were at 112 at the least (5th percentile 168, median 318), the cheated wins
 * 65 to 111. THE MARGIN IS THIN (112 against 100, on 15 players): the refusal line carries the slope, the intercept
 * and the move count so a wrong refusal can be read.
 */
export const TRAVEL_SLOPE_FLOOR_MS = 100;

/**
 * A gap longer than this is a pause (a coffee, a call), left out of the slope: one of minutes outweighs hundreds of
 * hand-sized gaps in a least-squares fit and says nothing of the distance. A win that is idle for hours (365 moves
 * over 2 h 6 min, slope -8338) was refused on it, 2026-12-19. A cheat gains nothing: the fast gaps it must hide are the
 * ones still read.
 */
export const SLOPE_GAP_CEILING_MS = 10_000;

/**
 * The read gaps a slope needs. A game made mostly of pauses leaves a handful of points, whose line can fall anywhere
 * (an honest player refused on noise); half the minimum game is a line, and a cheat that pauses to stay under it pays
 * 10 s for each of more than half its moves.
 */
export const SLOPE_MIN_FITTED = GAME_PACE_MIN_MOVES / 2;

/** Two moves closer in time than this are one gesture's reach; farther in space than {@link LEAP_CELLS}, a leap. */
const LEAP_GAP_MS = 100;
const LEAP_CELLS = 15;
/** This many leaps in a game are no hand. */
export const LEAP_LIMIT = 10;

/** Over this many consecutive gaps between moves... */
export const REGULAR_WINDOW = 100;
/** ...a spread (standard deviation over the mean) under this is a metronome, not a hand. */
const REGULAR_CV_FLOOR = 0.2;
/** Fisher's periodicity test reads this many consecutive gaps (odd, so a period of two is a frequency of the test)... */
const PERIODIC_WINDOW = 127;
/** ...every this many gaps once the window is full... */
const PERIODIC_STRIDE = 16;
/** ...and a probability under this that white noise made the strongest line is a program's rhythm. */
const PERIODIC_P_FLOOR = 1e-9;

/** The probability below which a run of unexplained survivals is no longer luck: one chance in a million. */
export const HONEST_ODDS_FLOOR = 1e-6;
const LOG_ODDS_FLOOR = Math.log(HONEST_ODDS_FLOOR);

/** Search nodes one group may cost before it is given up on: COUNTED, never timed, so both ends agree. */
const NODE_BUDGET = 200_000;

/** The part of a board the evidence reads; a `MinesweeperBoard` is one. */
export interface WatchedBoard {
  width: number;
  height: number;
  mineCount: number;
  /** False until the first reveal places the mines: there is nothing to judge before it. */
  minesPlaced?: boolean;
  /** How many cells are open; the analysis is kept while it does not change. */
  revealedCount?: number;
  cells: ReadonlyArray<{ state: 'hidden' | 'revealed' | 'flagged'; adjacent: number }>;
}

/** Whether the moves, in order, ever put {@link PACE_LIMIT_MOVES} + 1 inside less than a second. */
export function paceFault(times: readonly number[]): boolean {
  for (let i = 0; i + PACE_LIMIT_MOVES < times.length; i++) {
    if (times[i + PACE_LIMIT_MOVES] - times[i] < PACE_WINDOW_MS) return true;
  }
  return false;
}

/** Whether the moves, in order, ever put {@link SUSTAINED_LIMIT_MOVES} + 1 inside {@link SUSTAINED_WINDOW_MS}. */
export function sustainedPaceFault(times: readonly number[]): boolean {
  for (let i = 0; i + SUSTAINED_LIMIT_MOVES < times.length; i++) {
    if (times[i + SUSTAINED_LIMIT_MOVES] - times[i] < SUSTAINED_WINDOW_MS) return true;
  }
  return false;
}

/** Moves a second of `count` moves whose last is at `lastT` ms; null under {@link GAME_PACE_MIN_MOVES} moves or at 0 ms. */
function paceOf(count: number, lastT: number): number | null {
  if (count < GAME_PACE_MIN_MOVES || lastT <= 0) return null;
  return count / (lastT / 1000);
}

/**
 * Moves a second over a whole game: the number of moves over the time of the last one (the first is at 0). Null
 * under {@link GAME_PACE_MIN_MOVES} moves, or when the last move is still at 0.
 */
export function gamePace(times: readonly number[]): number | null {
  return paceOf(times.length, times[times.length - 1] ?? 0);
}

/** Whether the moves, in order, make a game played faster than {@link GAME_PACE_LIMIT} moves a second over its length. */
export function gamePaceFault(times: readonly number[]): boolean {
  const pace = gamePace(times);
  return pace !== null && pace > GAME_PACE_LIMIT;
}

/** The pairs of moves the double-tap and slope rules read, accumulated one gap at a time (client and server alike). */
export interface GapStats {
  /** Gaps seen, and those under {@link DOUBLE_TAP_GAP_MS} between two different cells. */
  gaps: number;
  doubleTaps: number;
  /** Gaps under {@link SLOPE_GAP_CEILING_MS}, the only ones the slope reads, and the sums over them: distance `d` (cells), gap `g` (ms). */
  fitted: number;
  sd: number;
  sg: number;
  sdd: number;
  sdg: number;
}

/** No gap seen yet. */
function createGapStats(): GapStats {
  return { gaps: 0, doubleTaps: 0, fitted: 0, sd: 0, sg: 0, sdd: 0, sdg: 0 };
}

/** Adds the gap between two consecutive moves. */
function pushPair(stats: GapStats, last: PlacedMove, next: PlacedMove): void {
  const g = next.t - last.t;
  const d = Math.hypot(next.x - last.x, next.y - last.y);
  stats.gaps++;
  if (g < DOUBLE_TAP_GAP_MS && d > 0) stats.doubleTaps++;
  // A pause is the player away, not a hand paying for distance: it would drag the whole line (an idle 2 h win read -8338).
  if (g > SLOPE_GAP_CEILING_MS) return;
  stats.fitted++;
  stats.sd += d;
  stats.sg += g;
  stats.sdd += d * d;
  stats.sdg += d * g;
}

/** The stats of a whole log. */
export function gapStatsOf(moves: readonly PlacedMove[]): GapStats {
  const stats = createGapStats();
  for (let i = 1; i < moves.length; i++) pushPair(stats, moves[i - 1], moves[i]);
  return stats;
}

/** The share of the gaps that are double taps; null under {@link GAME_PACE_MIN_MOVES} moves. */
export function doubleTapShare(stats: GapStats): number | null {
  if (stats.gaps + 1 < GAME_PACE_MIN_MOVES) return null;
  return stats.doubleTaps / stats.gaps;
}

/**
 * The least-squares line of the gap (ms) on the distance (cells): slope and intercept. Null under
 * {@link GAME_PACE_MIN_MOVES} moves, or when every move is at the same distance from the last (no slope to read).
 */
export function travelSlope(stats: GapStats): { slope: number; intercept: number } | null {
  const n = stats.fitted;
  if (stats.gaps + 1 < GAME_PACE_MIN_MOVES || n < SLOPE_MIN_FITTED) return null;
  const varD = stats.sdd - (stats.sd * stats.sd) / n;
  if (varD <= 1e-9) return null;
  const slope = (stats.sdg - (stats.sd * stats.sg) / n) / varD;
  return { slope, intercept: (stats.sg - slope * stats.sd) / n };
}

/** Whether a game's double taps or its slope are no hand's, and which. */
export function gapStatsFault(stats: GapStats): 'double_taps' | 'travel_slope' | null {
  const share = doubleTapShare(stats);
  if (share !== null && share > DOUBLE_TAP_LIMIT) return 'double_taps';
  const line = travelSlope(stats);
  if (line !== null && line.slope < TRAVEL_SLOPE_FLOOR_MS) return 'travel_slope';
  return null;
}

/** A move as the log has it: where, and when (ms from the first dig). */
export interface PlacedMove {
  x: number;
  y: number;
  t: number;
}

/** Whether `next` follows `last` too fast for a hand to have crossed the distance between them. */
function isLeap(last: PlacedMove, next: PlacedMove): boolean {
  return (
    next.t - last.t < LEAP_GAP_MS &&
    Math.max(Math.abs(next.x - last.x), Math.abs(next.y - last.y)) >= LEAP_CELLS
  );
}

/** Whether the moves, in order, hop between distant regions faster than a hand can, {@link LEAP_LIMIT} times. */
export function leapFault(moves: readonly PlacedMove[]): boolean {
  let leaps = 0;
  for (let i = 1; i < moves.length; i++)
    if (isLeap(moves[i - 1], moves[i]) && ++leaps >= LEAP_LIMIT) return true;
  return false;
}

/**
 * Fisher's test of a hidden periodicity in `x`: the probability that white noise would put as large a share of
 * the power in its strongest frequency as `x` does, from the periodogram (an upper bound, the first term of
 * Fisher's exact sum, so it never accuses more than the exact test would). A series with no variance has no
 * noise at all: 0.
 */
function periodicityP(x: readonly number[]): number {
  const n = x.length;
  const lines = Math.floor((n - 1) / 2);
  const mean = x.reduce((a, b) => a + b, 0) / n;
  let total = 0;
  let strongest = 0;
  for (let k = 1; k <= lines; k++) {
    let re = 0;
    let im = 0;
    for (let t = 0; t < n; t++) {
      const angle = (2 * Math.PI * k * t) / n;
      re += (x[t] - mean) * Math.cos(angle);
      im -= (x[t] - mean) * Math.sin(angle);
    }
    const power = re * re + im * im;
    total += power;
    strongest = Math.max(strongest, power);
  }
  if (total <= 1e-9) return 0;
  return Math.min(1, lines * Math.pow(1 - strongest / total, lines - 1));
}

/** The last {@link PERIODIC_WINDOW} gaps between moves, and how many were ever pushed. */
interface GapSeries {
  gaps: number[];
  count: number;
}

function createGapSeries(): GapSeries {
  return { gaps: [], count: 0 };
}

/** What the rhythm of the gaps shows, if anything. */
type Rhythm = 'regular' | 'periodic';

/** Adds a gap and reads the rhythm: both tests of {@link Rhythm}, the periodic one every {@link PERIODIC_STRIDE} gaps. */
function pushGap(series: GapSeries, gap: number): Rhythm | null {
  series.gaps.push(gap);
  series.count++;
  if (series.gaps.length > PERIODIC_WINDOW) series.gaps.shift();
  if (series.gaps.length >= REGULAR_WINDOW) {
    const last = series.gaps.slice(-REGULAR_WINDOW);
    const mean = last.reduce((a, b) => a + b, 0) / REGULAR_WINDOW;
    const variance = last.reduce((a, b) => a + (b - mean) ** 2, 0) / REGULAR_WINDOW;
    if (mean > 0 && Math.sqrt(variance) / mean < REGULAR_CV_FLOOR) return 'regular';
  }
  if (
    series.gaps.length === PERIODIC_WINDOW &&
    (series.count - PERIODIC_WINDOW) % PERIODIC_STRIDE === 0 &&
    periodicityP(series.gaps.map((g) => Math.log(1 + Math.max(0, g)))) < PERIODIC_P_FLOOR
  )
    return 'periodic';
  return null;
}

/** Whether the rhythm of the log's gaps is a program's, and which test says so. */
export function rhythmFault(moves: readonly { t: number }[]): Rhythm | null {
  const series = createGapSeries();
  for (let i = 1; i < moves.length; i++) {
    const rhythm = pushGap(series, moves[i].t - moves[i - 1].t);
    if (rhythm) return rhythm;
  }
  return null;
}

/** The eight neighbours of a cell, in bounds. */
function around(board: WatchedBoard, i: number): number[] {
  const { width, height } = board;
  const x = i % width;
  const y = Math.floor(i / width);
  const out: number[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      if ((dx || dy) && nx >= 0 && ny >= 0 && nx < width && ny < height) out.push(ny * width + nx);
    }
  }
  return out;
}

/**
 * What a reveal on an OPEN cell does, as the game's chord does it (`chordCell`): on a number whose flags make its
 * count, it OPENS its hidden neighbours (`opens`, never empty); on a number whose hidden neighbours are exactly
 * the mines it still lacks, it FLAGS them (`placed` of them); anything else (a blank, a number that is neither) does nothing. A
 * reveal on a cell that is not open is no chord: null.
 */
export function chordEffect(
  board: WatchedBoard,
  index: number
):
  | { kind: 'opens'; opens: number[] }
  | { kind: 'flags'; placed: number }
  | { kind: 'none' }
  | null {
  const cell = board.cells[index];
  if (cell?.state !== 'revealed') return null;
  if (cell.adjacent === 0) return { kind: 'none' };
  const near = around(board, index);
  const flagged = near.filter((n) => board.cells[n].state === 'flagged').length;
  const hidden = near.filter((n) => board.cells[n].state === 'hidden');
  const lacking = cell.adjacent - flagged;
  if (lacking > 0 && lacking === hidden.length) return { kind: 'flags', placed: hidden.length };
  if (lacking === 0 && hidden.length > 0) return { kind: 'opens', opens: hidden };
  return { kind: 'none' };
}

/** One equation read off an open number: `count` of the still-unknown `vars` are mines. */
interface Equation {
  vars: number[];
  count: number;
}

/** What the numbers of a board tell, and what they leave open. */
export interface Analysis {
  /**
   * The mine probability of a hidden cell, at its lowest the numbers allow: 0 when the numbers tell it safe or
   * leave no mine certain beyond it, an average-case estimate otherwise, null when the position cannot be judged.
   */
  oddsOf(index: number): number | null;
  /** Whether the numbers, with the mines counter, tell this cell safe: a fact, not an estimate. */
  toldSafe(index: number): boolean;
}

/** An analysis that knows nothing: no cell is judged. */
const UNKNOWN: Analysis = { oddsOf: () => null, toldSafe: () => false };

/** A component larger than this is relaxed (it may hold any mines), as the generator's solver does. */
const ENUM_CAP = 40;

/** What every assignment of one component allows, per mine count. */
interface Group {
  vars: number[];
  achievable: boolean[];
  mineAt: boolean[][];
  safeAt: boolean[][];
}

/** A group nothing is known about: any count, any cell either way. Always sound. */
function relaxedGroup(vars: number[]): Group {
  const n = vars.length;
  const all = () => Array.from({ length: n + 1 }, () => Array<boolean>(n).fill(true));
  return { vars, achievable: Array<boolean>(n + 1).fill(true), mineAt: all(), safeAt: all() };
}

/** Depth-first enumeration of every assignment of `vars` the equations allow; relaxed past the node budget. */
function enumerateGroup(vars: number[], equations: readonly Equation[]): Group {
  const n = vars.length;
  const slot = new Map(vars.map((v, k) => [v, k]));
  const state = equations.map((e) => ({ count: e.count, placed: 0, open: e.vars.length }));
  const of: number[][] = vars.map(() => []);
  equations.forEach((e, ei) => e.vars.forEach((v) => of[slot.get(v)!].push(ei)));
  const achievable = Array<boolean>(n + 1).fill(false);
  const mineAt = Array.from({ length: n + 1 }, () => Array<boolean>(n).fill(false));
  const safeAt = Array.from({ length: n + 1 }, () => Array<boolean>(n).fill(false));
  const assignment = Array<boolean>(n).fill(false);
  let nodes = 0;
  let exhausted = false;
  const search = (k: number, mines: number): void => {
    if (exhausted) return;
    if (++nodes > NODE_BUDGET) {
      exhausted = true;
      return;
    }
    if (k === n) {
      achievable[mines] = true;
      for (let j = 0; j < n; j++) (assignment[j] ? mineAt : safeAt)[mines][j] = true;
      return;
    }
    for (const mine of [false, true]) {
      let feasible = true;
      for (const ei of of[k]) {
        const eq = state[ei];
        eq.open--;
        if (mine) eq.placed++;
        if (eq.placed > eq.count || eq.placed + eq.open < eq.count) feasible = false;
      }
      if (feasible) {
        assignment[k] = mine;
        search(k + 1, mine ? mines + 1 : mines);
      }
      for (const ei of of[k]) {
        const eq = state[ei];
        eq.open++;
        if (mine) eq.placed--;
      }
    }
  };
  search(0, 0);
  return exhausted ? relaxedGroup(vars) : { vars, achievable, mineAt, safeAt };
}

/** The sums of mine counts reachable by `reach` plus one more group's `achievable`, capped at `cap`. */
function addGroup(
  reach: readonly boolean[],
  achievable: readonly boolean[],
  cap: number
): boolean[] {
  const out = Array<boolean>(cap + 1).fill(false);
  for (let have = 0; have <= cap; have++) {
    if (!reach[have]) continue;
    for (let c = 0; c < achievable.length && have + c <= cap; c++)
      if (achievable[c]) out[have + c] = true;
  }
  return out;
}

/**
 * The cells the numbers AND the mines counter force, as the generator's "global" reasoning does: every
 * group's possible mine counts are combined with the unconstrained cells' (the sea), a total no combination
 * reaches is impossible, and what only an impossible total allowed is forced. Null when the position
 * contradicts itself.
 */
function forcedByCount(
  equations: readonly Equation[],
  sea: readonly number[],
  remaining: number
): { safe: number[]; mine: number[] } | null {
  const seaSize = sea.length;
  const parent = new Map<number, number>();
  const find = (v: number): number => {
    let r = v;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(v, r);
    return r;
  };
  for (const e of equations) for (const v of e.vars) if (!parent.has(v)) parent.set(v, v);
  for (const e of equations) for (const v of e.vars) parent.set(find(v), find(e.vars[0]));
  const members = new Map<number, number[]>();
  for (const v of [...parent.keys()].sort((a, b) => a - b)) {
    const r = find(v);
    members.set(r, [...(members.get(r) ?? []), v]);
  }
  const owned = new Map<number, Equation[]>();
  for (const e of equations) owned.set(find(e.vars[0]), [...(owned.get(find(e.vars[0])) ?? []), e]);
  const groups = [...members].map(([root, vars]) =>
    vars.length <= ENUM_CAP ? enumerateGroup(vars, owned.get(root) ?? []) : relaxedGroup(vars)
  );

  const start = Array.from({ length: remaining + 1 }, (_, i) => i === 0);
  const before: boolean[][] = [start];
  for (const g of groups) before.push(addGroup(before[before.length - 1], g.achievable, remaining));
  const after: boolean[][] = Array.from({ length: groups.length + 1 }, () => start);
  for (let i = groups.length - 1; i >= 0; i--)
    after[i] = addGroup(after[i + 1], groups[i].achievable, remaining);
  const totals = before[groups.length];
  const seaFits = (total: number) => remaining - total >= 0 && remaining - total <= seaSize;
  if (!totals.some((reachable, total) => reachable && seaFits(total))) return null;

  const safe: number[] = [];
  const mine: number[] = [];
  // The sea holds whatever the groups leave: none of it is a mine when every reachable total leaves it none,
  // all of it when every reachable total leaves it full.
  let seaCanMine = false;
  let seaCanSafe = false;
  totals.forEach((reachable, total) => {
    if (!reachable || !seaFits(total)) return;
    if (remaining - total >= 1) seaCanMine = true;
    if (remaining - total <= seaSize - 1) seaCanSafe = true;
  });
  if (seaSize > 0 && seaCanMine && !seaCanSafe) mine.push(...sea);
  else if (seaSize > 0 && seaCanSafe && !seaCanMine) safe.push(...sea);
  groups.forEach((g, i) => {
    // What the OTHER groups can add up to; a count of this one is possible when some such total, with the
    // count, leaves the sea a number of mines it can hold.
    const rest = convolveBool(before[i], after[i + 1], remaining);
    const feasible = g.achievable.map((achievable, c) => {
      if (!achievable) return false;
      for (let t = Math.max(0, remaining - seaSize - c); t <= remaining - c; t++)
        if (rest[t]) return true;
      return false;
    });
    g.vars.forEach((cell, k) => {
      let canMine = false;
      let canSafe = false;
      feasible.forEach((ok, c) => {
        if (!ok) return;
        canMine ||= g.mineAt[c][k];
        canSafe ||= g.safeAt[c][k];
      });
      if (canMine && !canSafe) mine.push(cell);
      else if (canSafe && !canMine) safe.push(cell);
    });
  });
  return { safe, mine };
}

/** The sums reachable by one array plus another, capped. */
function convolveBool(a: readonly boolean[], b: readonly boolean[], cap: number): boolean[] {
  const out = Array<boolean>(cap + 1).fill(false);
  for (let i = 0; i < a.length && i <= cap; i++) {
    if (!a[i]) continue;
    for (let j = 0; j < b.length && i + j <= cap; j++) if (b[j]) out[i + j] = true;
  }
  return out;
}

/**
 * What a person could work out from the numbers on the screen, the way the generator's solver does and the
 * way people play: a number whose mines are all its unknown cells (or none of them), one number's cells
 * inside another's (the 1-2 and 1-2-1), and every assignment the numbers allow, closed by the mines counter. Each deduction
 * is a FACT about the position - nothing is opened, so no new number is read - and facts feed the next
 * deduction. The cells no number touches share what the mines counter leaves. A cell told safe has odds 0;
 * one the numbers leave open has the density of the numbers around it, which on average is its true one.
 * Flags are a claim, not information: they are unknown cells here.
 */
export function analyse(board: WatchedBoard): Analysis {
  const { cells } = board;
  const originals: Equation[] = [];
  for (let i = 0; i < cells.length; i++) {
    if (cells[i].state !== 'revealed' || cells[i].adjacent === 0) continue;
    const vars = around(board, i).filter((n) => cells[n].state !== 'revealed');
    if (vars.length > 0) originals.push({ vars, count: cells[i].adjacent });
  }
  const safe = new Set<number>();
  const mine = new Set<number>();
  /** The equations restated over the cells still unknown, or null when the position contradicts itself. */
  const restate = (): Equation[] | null => {
    const out: Equation[] = [];
    for (const e of originals) {
      const vars = e.vars.filter((v) => !safe.has(v) && !mine.has(v));
      const count = e.count - e.vars.filter((v) => mine.has(v)).length;
      if (count < 0 || count > vars.length) return null;
      if (vars.length > 0) out.push({ vars, count });
    }
    return out;
  };

  let equations = restate();
  for (let guard = 0; equations && guard < cells.length * 2; guard++) {
    const before = safe.size + mine.size;
    for (const e of equations) {
      if (e.count === 0) e.vars.forEach((v) => safe.add(v));
      else if (e.count === e.vars.length) e.vars.forEach((v) => mine.add(v));
    }
    if (safe.size + mine.size === before) {
      const byCell = new Map<number, number[]>();
      equations.forEach((e, ei) =>
        e.vars.forEach((v) => byCell.set(v, [...(byCell.get(v) ?? []), ei]))
      );
      for (const small of equations) {
        for (const ei of byCell.get(small.vars[0]) ?? []) {
          const big = equations[ei];
          if (big.vars.length <= small.vars.length) continue;
          if (!small.vars.every((v) => big.vars.includes(v))) continue;
          const rest = big.vars.filter((v) => !small.vars.includes(v));
          const diff = big.count - small.count;
          if (diff === 0) rest.forEach((v) => safe.add(v));
          else if (diff === rest.length) rest.forEach((v) => mine.add(v));
        }
      }
    }
    if (safe.size + mine.size === before) {
      // Every assignment the numbers allow, with the mines counter closing the sum.
      const touched = new Set(equations.flatMap((e) => e.vars));
      const sea = cells.flatMap((c, i) =>
        c.state !== 'revealed' && !safe.has(i) && !mine.has(i) && !touched.has(i) ? [i] : []
      );
      const forced = forcedByCount(equations, sea, board.mineCount - mine.size);
      if (!forced) return UNKNOWN;
      forced.safe.forEach((v) => safe.add(v));
      forced.mine.forEach((v) => mine.add(v));
    }
    if (safe.size + mine.size === before) break;
    equations = restate();
  }
  equations = restate();
  if (!equations) return UNKNOWN;

  const unknownCells = cells.reduce(
    (n, c, i) => n + (c.state !== 'revealed' && !safe.has(i) && !mine.has(i) ? 1 : 0),
    0
  );
  const leftMines = board.mineCount - mine.size;
  if (leftMines < 0) return UNKNOWN;
  // The mines counter at its simplest: none left, or as many as there are unknown cells.
  const allSafe = leftMines === 0;
  const touched = new Set<number>();
  const density = new Map<number, number>();
  for (const e of equations) {
    for (const v of e.vars) {
      touched.add(v);
      const here = e.count / e.vars.length;
      density.set(v, Math.min(density.get(v) ?? 1, here));
    }
  }
  const sea = unknownCells - touched.size;
  // The cells no number touches share what the numbers cannot hold: at least `left - touched` of them are mines.
  const seaDensity = sea > 0 ? Math.max(0, leftMines - touched.size) / sea : 0;

  return {
    toldSafe: (index) =>
      cells[index].state !== 'revealed' && !mine.has(index) && (safe.has(index) || allSafe),
    oddsOf(index) {
      if (cells[index].state === 'revealed') return null;
      if (mine.has(index)) return 1;
      if (safe.has(index) || allSafe) return 0;
      return density.get(index) ?? seaDensity;
    },
  };
}

/** What one game has shown so far. */
export interface CheatWatch {
  /** The timestamps of the last {@link PACE_LIMIT_MOVES} + 1 moves. */
  recent: number[];
  paceBreach: boolean;
  /** The timestamps of the last {@link SUSTAINED_LIMIT_MOVES} + 1 moves, and whether they fit inside the window. */
  recentLong: number[];
  sustainedBreach: boolean;
  /** The last move seen, how many moves were seen (for the whole-game pace), and how many leaps (`isLeap`) so far. */
  last: PlacedMove | null;
  moveCount: number;
  /** The double taps and the slope of time on distance (`GapStats`), judged on the winning move. */
  pairs: GapStats;
  leaps: number;
  /** The gaps between moves, and the first rhythm of a program they showed. */
  gapSeries: GapSeries;
  rhythm: Rhythm | null;
  /** Natural log of the probability that an honest player survived every guess seen: 0 is no doubt. */
  logOdds: number;
  guesses: number;
  /** The analysis of the position the last reveal was made in, kept while no cell opens. */
  seen: { opened: number; analysis: Analysis } | null;
}

export function createCheatWatch(): CheatWatch {
  return {
    recent: [],
    paceBreach: false,
    recentLong: [],
    sustainedBreach: false,
    last: null,
    moveCount: 0,
    pairs: createGapStats(),
    leaps: 0,
    gapSeries: createGapSeries(),
    rhythm: null,
    logOdds: 0,
    guesses: 0,
    seen: null,
  };
}

/** Records a move (a dig or a flag) on cell (`x`, `y`) made `t` ms after the first dig. */
export function watchMove(watch: CheatWatch, t: number, x: number, y: number): void {
  const move = { x, y, t };
  if (watch.last && isLeap(watch.last, move)) watch.leaps++;
  if (watch.last) watch.rhythm ??= pushGap(watch.gapSeries, t - watch.last.t);
  if (watch.last) pushPair(watch.pairs, watch.last, move);
  watch.last = move;
  watch.moveCount++;
  watch.recent.push(t);
  if (watch.recent.length > PACE_LIMIT_MOVES + 1) watch.recent.shift();
  if (
    watch.recent.length === PACE_LIMIT_MOVES + 1 &&
    watch.recent[PACE_LIMIT_MOVES] - watch.recent[0] < PACE_WINDOW_MS
  ) {
    watch.paceBreach = true;
  }
  watch.recentLong.push(t);
  if (watch.recentLong.length > SUSTAINED_LIMIT_MOVES + 1) watch.recentLong.shift();
  if (
    watch.recentLong.length === SUSTAINED_LIMIT_MOVES + 1 &&
    watch.recentLong[SUSTAINED_LIMIT_MOVES] - watch.recentLong[0] < SUSTAINED_WINDOW_MS
  ) {
    watch.sustainedBreach = true;
  }
}

/**
 * Looks at a reveal BEFORE it is applied to `board`. A hidden cell the numbers could not tell safe is a
 * guess; its survival (one minus its mine probability) joins the odds. A reveal on an open number whose flags
 * make its count is a CHORD, and every hidden cell it opens is judged the same way (owner, 2026-12-10: a chord
 * opening cells the numbers could not tell safe is as much a guess as a dig). A cell told safe, or one the
 * analysis could not judge, adds nothing.
 */
export function watchReveal(watch: CheatWatch, board: WatchedBoard, index: number): void {
  if (board.minesPlaced === false) return;
  const state = board.cells[index]?.state;
  let opened: number[];
  if (state === 'hidden') opened = [index];
  else {
    const chord = chordEffect(board, index);
    if (chord?.kind !== 'opens') return;
    opened = chord.opens;
  }
  const open = board.revealedCount ?? board.cells.filter((c) => c.state === 'revealed').length;
  if (open === 0) return;
  if (watch.seen?.opened !== open) watch.seen = { opened: open, analysis: analyse(board) };
  for (const cell of opened) {
    const odds = watch.seen.analysis.oddsOf(cell);
    if (odds === null || odds <= 0) continue;
    watch.guesses++;
    watch.logOdds += Math.log(Math.max(0.001, 1 - odds));
  }
}

/**
 * Why the game is judged a cheat, or null when it is not. The whole-game pace, the double taps and the slope of time
 * on distance are judged only on the move that
 * `wins` the game: a pace held for a while is not a whole game's (measured: one honest game of the 448 ran above
 * {@link GAME_PACE_LIMIT} for a stretch after its 100th move, and ended under it).
 */
export function cheatVerdict(
  watch: CheatWatch,
  wins = false
):
  | 'pace'
  | 'sustained'
  | 'leaps'
  | 'game_pace'
  | 'double_taps'
  | 'travel_slope'
  | 'regular'
  | 'periodic'
  | 'odds'
  | null {
  if (watch.paceBreach) return 'pace';
  if (watch.sustainedBreach) return 'sustained';
  if (watch.leaps >= LEAP_LIMIT) return 'leaps';
  const pace = paceOf(watch.moveCount, watch.last?.t ?? 0);
  if (wins && pace !== null && pace > GAME_PACE_LIMIT) return 'game_pace';
  if (watch.rhythm) return watch.rhythm;
  const pairs = wins ? gapStatsFault(watch.pairs) : null;
  if (pairs) return pairs;
  return watch.logOdds < LOG_ODDS_FLOOR ? 'odds' : null;
}
