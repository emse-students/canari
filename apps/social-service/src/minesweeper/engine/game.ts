/** KEEP IN SYNC with frontend/src/lib/minesweeper/game.ts (ranked anti-cheat replay). */
/**
 * No-guess Minesweeper: mine layouts are accepted only when a logical solver
 * (basic chords + frontier CSP / "tank" enumeration) can clear the board from
 * the first click without guessing.
 *
 * Generation follows Simon Tatham's approach from SGT Puzzles `mines.c`
 * (MIT): place mines, solve with local deductions, and when stuck call
 * `mineperturb`-style set fill/empty swaps until the grid is uniquely
 * soluble or a fresh layout is tried. See:
 * https://www.chiark.greenend.org.uk/~sgtatham/puzzles/
 *
 * During play, flags are placed only when the player clicks a revealed number
 * whose remaining mine count equals its hidden neighbors; opening chords stay
 * manual on a second click when flags already match.
 */

export type CellState = 'hidden' | 'revealed' | 'flagged';

export interface Cell {
  mine: boolean;
  adjacent: number;
  state: CellState;
}

export type GameStatus = 'playing' | 'won' | 'lost';

/** Player action recorded for ranked replay / anti-cheat verification. */
export type MinesweeperMove =
  | { type: 'reveal'; x: number; y: number }
  | { type: 'flag'; x: number; y: number };

/** Deterministic [0, 1) generator used for seeded ranked boards. */
export type Rng = () => number;

export interface MinesweeperBoard {
  width: number;
  height: number;
  mineCount: number;
  cells: Cell[];
  status: GameStatus;
  /** True after the first reveal places mines (safe first click). */
  minesPlaced: boolean;
  revealedCount: number;
  flagCount: number;
  /**
   * Ranked seed from the server. When set, mine placement is deterministic
   * for `(seed, firstClickIndex)` so the server can replay the solve.
   */
  seed: string | null;
  /** Lazily created from `seed`; advances during generation only. */
  rng: Rng | null;
  /**
   * Which generator places the mines. A ranked challenge carries its version because the
   * server replays on whatever ITS generator produces: both ends must name the same one.
   */
  generator: GeneratorVersion;
  /** What generation did (v2 only), for the caller to log; null until the first reveal. */
  generationReport: GenerationReport | null;
  /**
   * The reasoning score a v2 generation climbs to. Ranked is ALWAYS {@link V2_TARGET_SCORE}: the server
   * replays a challenge with the default, so a ranked board never names another. An unranked game may
   * name a lower one - that is how its difficulty is chosen (owner, 2026-11-25) - because it is never
   * submitted. Ignored by generator 1.
   */
  targetScore: number;
}

/**
 * The mine-placement algorithm. **A published version is FROZEN**: every constant and every
 * deduction it uses decides a ranked board, so changing one silently rejects the challenges
 * open at deploy time. A better generator is a NEW version, never an edit.
 *
 * - 1: Simon Tatham's perturbation, accepted by the capped frontier solver (the original).
 * - 2: v1's board, then raised to a target reasoning score by solvable mine swaps.
 */
export type GeneratorVersion = 1 | 2;

/** The generator new games use; older versions stay replayable for challenges already issued. */
export const LATEST_GENERATOR_VERSION: GeneratorVersion = 2;

/** What a v2 generation did, so a caller can log it without the engine owning a logger. */
export interface GenerationReport {
  /** Reasoning score reached (see {@link V2_SCORE_WEIGHTS}). */
  score: number;
  targetScore: number;
  /** Solvable mine swaps tried. */
  evals: number;
  /** Search nodes the enumerations spent, against the generation's budget (for logging and tuning). */
  searchNodes: number;
  reachedTarget: boolean;
  /**
   * True when no layout the v2 solver can clear was found, so the board is v1's and may need a
   * guess. The one outcome that should never happen: callers log it as a warning.
   */
  fellBack: boolean;
}

export interface MinesweeperConfig {
  width: number;
  height: number;
  mineCount: number;
}

/** Challenge board: 18×32 with 150 mines (~26% density, no-guess). */
export const CHALLENGE: MinesweeperConfig = { width: 18, height: 32, mineCount: 150 };

/** Default easter-egg difficulty. */
export const DEFAULT_CONFIG: MinesweeperConfig = CHALLENGE;

/** @deprecated Prefer DEFAULT_CONFIG / CHALLENGE. */
export const INTERMEDIATE: MinesweeperConfig = CHALLENGE;

/** @deprecated Prefer DEFAULT_CONFIG / CHALLENGE. */
export const BEGINNER: MinesweeperConfig = { width: 9, height: 9, mineCount: 10 };

/** Full board restarts when perturbation loops stall. */
const MAX_GENERATION_RESTARTS = 80;
/** Set fill/empty perturbations per restart while the solver is stuck. */
const MAX_PERTURBATIONS = 200;
/** After this many local set perturbs fail, allow whole-unknown reshuffles. */
const BIG_PERTURB_AFTER = 40;
/** Cheaper CSP during generation (full MAX_CSP_VARS used for final verify). */
const GENERATION_CSP_VARS = 12;

/** Frontier CSP enumeration limit; larger components are split or skipped. */
const MAX_CSP_VARS = 16;

const NEIGHBOR_DELTAS: ReadonlyArray<readonly [number, number]> = [
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
];

function idx(board: Pick<MinesweeperBoard, 'width'>, x: number, y: number): number {
  return y * board.width + x;
}

function inBounds(
  board: Pick<MinesweeperBoard, 'width' | 'height'>,
  x: number,
  y: number
): boolean {
  return x >= 0 && y >= 0 && x < board.width && y < board.height;
}

/**
 * FNV-1a style hash so a server hex seed maps to a stable mulberry32 state.
 * @param seed - Opaque ranked seed string from the server.
 */
export function hashSeedToU32(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Mulberry32 PRNG - small, fast, good enough for board generation. */
export function mulberry32(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rngOf(board: MinesweeperBoard): Rng {
  if (!board.seed) return Math.random;
  if (!board.rng) board.rng = mulberry32(hashSeedToU32(board.seed));
  return board.rng;
}

/**
 * Creates an empty board; mines are placed on the first reveal.
 * @param seed - When set, enables deterministic ranked generation for anti-cheat replay.
 * @param generator - Mine-placement version; defaults to 1 so nothing changes unless a caller opts in.
 * @param targetScore - The v2 reasoning score to climb to; defaults to the ranked one, and only an
 *   unranked board (never replayed by the server) passes another.
 */
export function createBoard(
  config: MinesweeperConfig = DEFAULT_CONFIG,
  seed: string | null = null,
  generator: GeneratorVersion = 1,
  targetScore: number = V2_TARGET_SCORE
): MinesweeperBoard {
  const { width, height, mineCount } = config;
  const total = width * height;
  const cappedMines = Math.max(1, Math.min(mineCount, total - 1));
  return {
    width,
    height,
    mineCount: cappedMines,
    cells: Array.from({ length: total }, () => ({
      mine: false,
      adjacent: 0,
      state: 'hidden' as const,
    })),
    status: 'playing',
    minesPlaced: false,
    revealedCount: 0,
    flagCount: 0,
    seed,
    rng: null,
    generator,
    generationReport: null,
    targetScore,
  };
}

/** Neighbor index lists per board shape, built once: the solver reads them millions of times. */
const neighborTables = new Map<string, ReadonlyArray<readonly number[]>>();

/**
 * Indices of every in-bounds neighbor of each cell, in {@link NEIGHBOR_DELTAS} order.
 * The order is load-bearing: it fixes the order of solver constraints, which seeded
 * generation feeds to the RNG, so changing it changes every ranked board.
 */
function neighborTable(
  board: Pick<MinesweeperBoard, 'width' | 'height'>
): ReadonlyArray<readonly number[]> {
  const key = `${board.width}x${board.height}`;
  const cached = neighborTables.get(key);
  if (cached) return cached;
  const table: number[][] = [];
  for (let y = 0; y < board.height; y++) {
    for (let x = 0; x < board.width; x++) {
      const list: number[] = [];
      for (const [dy, dx] of NEIGHBOR_DELTAS) {
        const nx = x + dx;
        const ny = y + dy;
        if (inBounds(board, nx, ny)) list.push(idx(board, nx, ny));
      }
      table.push(list);
    }
  }
  neighborTables.set(key, table);
  return table;
}

function forEachNeighbor(
  board: Pick<MinesweeperBoard, 'width' | 'height' | 'cells'>,
  x: number,
  y: number,
  fn: (nx: number, ny: number, cell: Cell, i: number) => void
): void {
  for (const i of neighborTable(board)[idx(board, x, y)]) {
    fn(i % board.width, Math.floor(i / board.width), board.cells[i], i);
  }
}

function clearMineLayout(board: MinesweeperBoard): void {
  for (const cell of board.cells) {
    cell.mine = false;
    cell.adjacent = 0;
  }
}

function computeAdjacents(board: MinesweeperBoard): void {
  const table = neighborTable(board);
  const cells = board.cells;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i].mine) {
      cells[i].adjacent = 0;
      continue;
    }
    let count = 0;
    for (const n of table[i]) if (cells[n].mine) count++;
    cells[i].adjacent = count;
  }
}

/** Places mines randomly, keeping `safeIndex` and its neighborhood mine-free. */
function placeMinesRandom(board: MinesweeperBoard, safeIndex: number): void {
  clearMineLayout(board);

  const forbidden = new Set<number>([safeIndex]);
  const sx = safeIndex % board.width;
  const sy = Math.floor(safeIndex / board.width);
  forEachNeighbor(board, sx, sy, (_nx, _ny, _c, i) => {
    forbidden.add(i);
  });

  const candidates: number[] = [];
  for (let i = 0; i < board.cells.length; i++) {
    if (!forbidden.has(i)) candidates.push(i);
  }

  const rng = rngOf(board);
  for (let m = 0; m < board.mineCount && candidates.length > 0; m++) {
    const pick = Math.floor(rng() * candidates.length);
    const mineIdx = candidates.splice(pick, 1)[0];
    board.cells[mineIdx].mine = true;
  }

  computeAdjacents(board);
}

interface SolveState {
  width: number;
  height: number;
  mineCount: number;
  cells: Cell[];
  revealedCount: number;
  flagCount: number;
  status: GameStatus;
}

function cloneSolveState(board: MinesweeperBoard): SolveState {
  return {
    width: board.width,
    height: board.height,
    mineCount: board.mineCount,
    cells: board.cells.map((c) => ({ ...c, state: 'hidden' as const })),
    revealedCount: 0,
    flagCount: 0,
    status: 'playing',
  };
}

function revealFlood(board: SolveState | MinesweeperBoard, startX: number, startY: number): void {
  const stack: Array<[number, number]> = [[startX, startY]];
  while (stack.length > 0) {
    const [x, y] = stack.pop()!;
    const i = idx(board, x, y);
    const cell = board.cells[i];
    if (cell.state !== 'hidden') continue;
    cell.state = 'revealed';
    board.revealedCount++;
    if (cell.adjacent === 0 && !cell.mine) {
      forEachNeighbor(board, x, y, (nx, ny, n) => {
        if (n.state === 'hidden') stack.push([nx, ny]);
      });
    }
  }
}

function safeCellsTotal(board: Pick<MinesweeperBoard, 'cells' | 'mineCount'>): number {
  return board.cells.length - board.mineCount;
}

function isWon(board: Pick<MinesweeperBoard, 'revealedCount' | 'cells' | 'mineCount'>): boolean {
  return board.revealedCount >= safeCellsTotal(board);
}

function checkWin(board: MinesweeperBoard): void {
  if (!isWon(board)) return;
  board.status = 'won';
  for (const cell of board.cells) {
    if (cell.mine && cell.state === 'hidden') {
      cell.state = 'flagged';
      board.flagCount++;
    }
  }
}

/**
 * Flag chord: when a revealed number N has exactly N remaining hidden neighbors
 * (flags already placed counted), flag all of them. Loops until stable.
 * Used during play and inside the generation solver.
 */
function applyAutoFlags(board: SolveState | MinesweeperBoard): boolean {
  const table = neighborTable(board);
  const cells = board.cells;
  let any = false;
  let changed = true;
  let guard = 0;
  while (changed && guard < 200) {
    guard++;
    changed = false;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      if (cell.state !== 'revealed' || cell.adjacent === 0) continue;

      let flagged = 0;
      let hidden = 0;
      for (const n of table[i]) {
        const state = cells[n].state;
        if (state === 'flagged') flagged++;
        else if (state === 'hidden') hidden++;
      }

      const remaining = cell.adjacent - flagged;
      if (remaining <= 0 || remaining !== hidden) continue;

      for (const n of table[i]) {
        if (cells[n].state !== 'hidden') continue;
        cells[n].state = 'flagged';
        board.flagCount++;
        changed = true;
        any = true;
      }
    }
  }
  return any;
}

/** Basic single-cell deductions (auto-flag + auto-open chords). Returns whether anything changed. */
function applyBasicAssists(board: SolveState | MinesweeperBoard): boolean {
  let changed = applyAutoFlags(board);
  const table = neighborTable(board);
  const cells = board.cells;

  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    if (cell.state !== 'revealed' || cell.adjacent === 0) continue;

    let flagged = 0;
    let hidden = 0;
    for (const n of table[i]) {
      const state = cells[n].state;
      if (state === 'flagged') flagged++;
      else if (state === 'hidden') hidden++;
    }

    if (flagged !== cell.adjacent || hidden === 0) continue;

    for (const n of table[i]) {
      const neighbor = cells[n];
      if (neighbor.state !== 'hidden') continue;
      if (neighbor.mine) {
        // Should never happen on a consistent no-guess board during solve verification.
        neighbor.state = 'revealed';
        board.revealedCount++;
        board.status = 'lost';
        return true;
      }
      revealFlood(board, n % board.width, Math.floor(n / board.width));
      changed = true;
    }
  }

  return changed;
}

interface Constraint {
  /** Indices of still-hidden cells this number constrains. */
  vars: number[];
  /** Mines still required among those vars. */
  count: number;
}

function collectConstraints(board: SolveState | MinesweeperBoard): {
  constraints: Constraint[];
  frontier: number[];
  sea: number[];
} {
  const frontierSet = new Set<number>();
  const constraints: Constraint[] = [];

  const table = neighborTable(board);
  const cells = board.cells;

  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    if (cell.state !== 'revealed' || cell.adjacent === 0) continue;

    let flagged = 0;
    const vars: number[] = [];
    for (const n of table[i]) {
      const state = cells[n].state;
      if (state === 'flagged') flagged++;
      else if (state === 'hidden') {
        vars.push(n);
        frontierSet.add(n);
      }
    }

    const count = cell.adjacent - flagged;
    if (vars.length === 0) continue;
    if (count < 0 || count > vars.length) continue;
    constraints.push({ vars, count });
  }

  const sea: number[] = [];
  for (let i = 0; i < board.cells.length; i++) {
    if (board.cells[i].state !== 'hidden') continue;
    if (!frontierSet.has(i)) sea.push(i);
  }

  return { constraints, frontier: [...frontierSet], sea };
}

/**
 * Splits frontier indices into connected components linked by shared constraints.
 */
function frontierComponents(constraints: Constraint[], frontier: number[]): number[][] {
  if (frontier.length === 0) return [];

  const parent = new Map<number, number>();
  for (const v of frontier) parent.set(v, v);

  function find(a: number): number {
    let p = parent.get(a)!;
    while (p !== parent.get(p)) p = parent.get(p)!;
    parent.set(a, p);
    return p;
  }

  function union(a: number, b: number): void {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }

  for (const c of constraints) {
    for (let i = 1; i < c.vars.length; i++) union(c.vars[0], c.vars[i]);
  }

  const groups = new Map<number, number[]>();
  for (const v of frontier) {
    const root = find(v);
    const list = groups.get(root) ?? [];
    list.push(v);
    groups.set(root, list);
  }
  return [...groups.values()];
}

/**
 * Enumerates valid mine assignments on `vars`.
 * When `useGlobalMineBounds` is true, solutions must leave a feasible mine count for `seaSize`.
 */
function deduceForced(
  vars: number[],
  constraints: Constraint[],
  remainingMinesAfterFlags: number,
  seaSize: number,
  useGlobalMineBounds: boolean
): { forcedMines: number[]; forcedSafe: number[] } {
  const n = vars.length;
  if (n === 0 || n > MAX_CSP_VARS) return { forcedMines: [], forcedSafe: [] };
  const inComponent = new Set(vars);
  const exact = constraints.filter((c) => c.vars.every((v) => inComponent.has(v)));
  // Local component solve needs at least one fully-contained equation.
  if (!useGlobalMineBounds && exact.length === 0) {
    return { forcedMines: [], forcedSafe: [] };
  }

  const indexOf = new Map(vars.map((v, i) => [v, i]));
  const maxMines = useGlobalMineBounds ? Math.min(n, remainingMinesAfterFlags) : n;
  const minMines = useGlobalMineBounds ? Math.max(0, remainingMinesAfterFlags - seaSize) : 0;

  // Depth-first over `vars` in order. Each equation tracks the mines placed and the cells
  // still open, so a branch dies the moment one equation can no longer be met - instead of
  // building all 2^n assignments and checking every equation against each of them.
  const equations = exact.map((c) => ({ count: c.count, placed: 0, open: c.vars.length }));
  const equationsOf: number[][] = vars.map(() => []);
  exact.forEach((c, ci) => {
    for (const v of c.vars) equationsOf[indexOf.get(v)!].push(ci);
  });
  const assignment: boolean[] = Array.from({ length: n }, () => false);
  const seenMine: boolean[] = Array.from({ length: n }, () => false);
  const seenSafe: boolean[] = Array.from({ length: n }, () => false);
  let anySolution = false;

  function search(i: number, mines: number): void {
    if (mines > maxMines || mines + (n - i) < minMines) return;
    if (i === n) {
      anySolution = true;
      for (let k = 0; k < n; k++) {
        if (assignment[k]) seenMine[k] = true;
        else seenSafe[k] = true;
      }
      return;
    }
    for (const mine of [false, true]) {
      let feasible = true;
      for (const ci of equationsOf[i]) {
        const eq = equations[ci];
        eq.open--;
        if (mine) eq.placed++;
        if (eq.placed > eq.count || eq.placed + eq.open < eq.count) feasible = false;
      }
      if (feasible) {
        assignment[i] = mine;
        search(i + 1, mine ? mines + 1 : mines);
      }
      for (const ci of equationsOf[i]) {
        const eq = equations[ci];
        eq.open++;
        if (mine) eq.placed--;
      }
    }
  }
  search(0, 0);

  if (!anySolution) return { forcedMines: [], forcedSafe: [] };

  const forcedMines: number[] = [];
  const forcedSafe: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!seenSafe[i]) forcedMines.push(vars[i]);
    else if (!seenMine[i]) forcedSafe.push(vars[i]);
  }
  return { forcedMines, forcedSafe };
}

/** Frontier CSP + sea mine-count deductions. Returns whether anything changed. */
function applyCspAssists(
  board: SolveState | MinesweeperBoard,
  maxVars: number = MAX_CSP_VARS
): boolean {
  const { constraints, frontier, sea } = collectConstraints(board);
  if (frontier.length === 0 && sea.length === 0) return false;

  const remaining = board.mineCount - board.flagCount;
  let changed = false;

  const applyForced = (forcedMines: number[], forcedSafe: number[]): boolean => {
    let local = false;
    for (const i of forcedMines) {
      if (board.cells[i].state !== 'hidden') continue;
      board.cells[i].state = 'flagged';
      board.flagCount++;
      local = true;
    }
    for (const i of forcedSafe) {
      if (board.cells[i].state !== 'hidden') continue;
      if (board.cells[i].mine) {
        board.status = 'lost';
        return true;
      }
      revealFlood(board, i % board.width, Math.floor(i / board.width));
      local = true;
    }
    return local;
  };

  // Sea-only certainty when nothing remains on the numbered frontier.
  if (frontier.length === 0) {
    if (remaining === 0) {
      for (const i of sea) {
        const cell = board.cells[i];
        if (cell.state !== 'hidden') continue;
        if (cell.mine) {
          board.status = 'lost';
          return true;
        }
        revealFlood(board, i % board.width, Math.floor(i / board.width));
        changed = true;
      }
    } else if (remaining === sea.length && sea.length > 0) {
      for (const i of sea) {
        if (board.cells[i].state !== 'hidden') continue;
        board.cells[i].state = 'flagged';
        board.flagCount++;
        changed = true;
      }
    }
    return changed;
  }

  // Always split into components - joint 2^n on a wide frontier is too costly at high density.
  for (const component of frontierComponents(constraints, frontier)) {
    if (component.length > maxVars) continue;
    const { forcedMines, forcedSafe } = deduceForced(
      component,
      constraints,
      remaining,
      sea.length,
      component.length === frontier.length
    );
    if (applyForced(forcedMines, forcedSafe)) changed = true;
    if (board.status === 'lost') return true;
  }

  return changed;
}

/**
 * Runs logical assists until the board stabilizes (basic chords + CSP).
 * Used for no-guess generation / solvability checks only - not during play.
 * During play, flag-then-open chords are manual via {@link chordCell}.
 */
export function runAutoAssists(
  board: MinesweeperBoard | SolveState,
  maxCspVars: number = MAX_CSP_VARS
): void {
  if (board.status !== 'playing') return;
  if ('minesPlaced' in board && !board.minesPlaced) return;

  let changed = true;
  let guard = 0;
  while (changed && board.status === 'playing' && guard < 400) {
    guard++;
    changed = applyBasicAssists(board);
    if (board.status !== 'playing') return;
    if (applyCspAssists(board, maxCspVars)) changed = true;
  }

  if ('minesPlaced' in board && board.status === 'playing') {
    checkWin(board as MinesweeperBoard);
  }
}

/**
 * Click on a revealed number:
 * 1. If remaining mines == hidden neighbors, flag them all.
 * 2. Else if flags already == the number, open every remaining hidden neighbor.
 */
export function chordCell(board: MinesweeperBoard, x: number, y: number): MinesweeperBoard {
  if (board.status !== 'playing' || !inBounds(board, x, y)) return board;

  const cell = board.cells[idx(board, x, y)];
  if (cell.state !== 'revealed' || cell.adjacent === 0) return board;

  let flagged = 0;
  const hiddenCoords: Array<[number, number]> = [];
  forEachNeighbor(board, x, y, (nx, ny, n) => {
    if (n.state === 'flagged') flagged++;
    else if (n.state === 'hidden') hiddenCoords.push([nx, ny]);
  });

  const remaining = cell.adjacent - flagged;

  // Step 1: place flags when exactly `remaining` hidden neighbors are left.
  if (remaining > 0 && remaining === hiddenCoords.length) {
    for (const [nx, ny] of hiddenCoords) {
      const n = board.cells[idx(board, nx, ny)];
      if (n.state !== 'hidden') continue;
      n.state = 'flagged';
      board.flagCount++;
    }
    return board;
  }

  // Step 2: open chord when flags already match the number.
  if (flagged !== cell.adjacent || hiddenCoords.length === 0) return board;

  for (const [nx, ny] of hiddenCoords) {
    const n = board.cells[idx(board, nx, ny)];
    if (n.state !== 'hidden') continue;
    if (n.mine) {
      n.state = 'revealed';
      board.revealedCount++;
      board.status = 'lost';
      revealAllMines(board);
      return board;
    }
    revealFlood(board, nx, ny);
  }

  if (board.status === 'playing') checkWin(board);
  return board;
}

/**
 * Returns true when a logical player can clear the board from `startIndex`
 * without guessing (first click + deductions only).
 */
export function isSolvableWithoutGuessing(board: MinesweeperBoard, startIndex: number): boolean {
  const progress = solveUntilStuck(board, startIndex);
  return progress.won;
}

interface SolveProgress {
  won: boolean;
  lost: boolean;
  revealedCount: number;
  /** Cell indices the solver proved empty (revealed). */
  knownEmpty: number[];
  /** Cell indices the solver proved are mines (flagged). */
  knownMines: number[];
  /**
   * Remaining frontier constraint sets when stuck (unknown neighbors of a
   * numbered cell). Used as Tatham `mineperturb` targets.
   */
  stuckSets: number[][];
}

/**
 * Runs the logical solver from `startIndex` until it wins, loses, or stalls.
 * Used by no-guess generation to decide where mines may still be reshuffled.
 */
function solveUntilStuck(
  board: MinesweeperBoard,
  startIndex: number,
  maxCspVars: number = MAX_CSP_VARS
): SolveProgress {
  const sim = cloneSolveState(board);
  const sx = startIndex % board.width;
  const sy = Math.floor(startIndex / board.width);

  if (sim.cells[startIndex].mine) {
    return {
      won: false,
      lost: true,
      revealedCount: 0,
      knownEmpty: [],
      knownMines: [],
      stuckSets: [],
    };
  }

  revealFlood(sim, sx, sy);
  runAutoAssists(sim, maxCspVars);

  const knownEmpty: number[] = [];
  const knownMines: number[] = [];
  for (let i = 0; i < sim.cells.length; i++) {
    if (sim.cells[i].state === 'revealed') knownEmpty.push(i);
    else if (sim.cells[i].state === 'flagged') knownMines.push(i);
  }

  const won = sim.status !== 'lost' && isWon(sim);
  const lost = sim.status === 'lost';
  let stuckSets: number[][] = [];
  if (!won && !lost) {
    const { constraints } = collectConstraints(sim);
    // Prefer mixed sets (both mines and clears) - uniform sets yield empty perturbs.
    stuckSets = constraints
      .map((c) => c.vars)
      .filter((vars) => {
        let mines = 0;
        for (const i of vars) if (board.cells[i].mine) mines++;
        return mines > 0 && mines < vars.length;
      });
    if (stuckSets.length === 0) {
      stuckSets = constraints.map((c) => c.vars).filter((v) => v.length > 0);
    }
  }

  return {
    won,
    lost,
    revealedCount: sim.revealedCount,
    knownEmpty,
    knownMines,
    stuckSets,
  };
}

/** First-click cell and its neighborhood must never contain mines. */
function safeZone(board: MinesweeperBoard, safeIndex: number): Set<number> {
  const forbidden = new Set<number>([safeIndex]);
  const sx = safeIndex % board.width;
  const sy = Math.floor(safeIndex / board.width);
  forEachNeighbor(board, sx, sy, (_nx, _ny, _c, i) => {
    forbidden.add(i);
  });
  return forbidden;
}

function shuffleInPlace<T>(arr: T[], rng: Rng = Math.random): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
}

/**
 * Simon Tatham `mineperturb` (MIT, SGT Puzzles mines.c): make `targetSet`
 * entirely mines or entirely clear by swapping with outside squares.
 *
 * Outside candidates are preference-ordered: unknown frontier, then deep sea,
 * then already-known cells (last resort). The first-click 3×3 is never touched.
 * Returns false when no effective swap is possible.
 *
 * @param targetSet - Frontier constraint vars to fill/empty, or `null` for a
 *   big perturb over every cell the solver still treats as unknown.
 */
function tathamPerturb(
  board: MinesweeperBoard,
  safeIndex: number,
  knownEmpty: number[],
  knownMines: number[],
  targetSet: number[] | null
): boolean {
  const forbidden = safeZone(board, safeIndex);
  const revealed = new Set(knownEmpty);
  const knownMineSet = new Set(knownMines);
  const knownAny = new Set<number>([...knownEmpty, ...knownMines]);

  let setCells: number[];
  if (targetSet && targetSet.length > 0) {
    setCells = targetSet.filter((i) => !forbidden.has(i));
  } else {
    setCells = [];
    for (let i = 0; i < board.cells.length; i++) {
      if (forbidden.has(i) || knownAny.has(i)) continue;
      setCells.push(i);
    }
  }

  if (setCells.length === 0) return false;

  const inSet = new Set(setCells);
  let nfull = 0;
  let nempty = 0;
  for (const i of setCells) {
    if (board.cells[i].mine) nfull++;
    else nempty++;
  }
  if (nfull === 0 && nempty === 0) return false;

  type Cand = { index: number; type: number; rand: number };
  const candidates: Cand[] = [];
  for (let i = 0; i < board.cells.length; i++) {
    if (forbidden.has(i) || inSet.has(i)) continue;

    let type: number;
    if (knownAny.has(i)) {
      type = 3; // already deduced - last resort swap partner
    } else {
      const x = i % board.width;
      const y = Math.floor(i / board.width);
      let touches = false;
      forEachNeighbor(board, x, y, (_nx, _ny, _n, ni) => {
        if (revealed.has(ni) || knownMineSet.has(ni)) touches = true;
      });
      type = touches ? 1 : 2;
    }
    candidates.push({ index: i, type, rand: rngOf(board)() });
  }

  candidates.sort((a, b) => a.type - b.type || a.rand - b.rand);

  const tofill: number[] = [];
  const toempty: number[] = [];
  for (const c of candidates) {
    if (board.cells[c.index].mine) toempty.push(c.index);
    else tofill.push(c.index);
    if (tofill.length === nfull || toempty.length === nempty) break;
  }

  /** Deltas applied to the mine bitmap: +1 add mine, -1 remove mine. */
  const changes: Array<{ index: number; delta: number }> = [];

  if (tofill.length === nfull && nfull > 0) {
    // Empty the set: move its mines onto `tofill` empties outside.
    for (const i of tofill) changes.push({ index: i, delta: +1 });
    for (const i of setCells) {
      if (board.cells[i].mine) changes.push({ index: i, delta: -1 });
    }
  } else if (toempty.length === nempty && nempty > 0) {
    // Fill the set: pull mines from `toempty` outside into empty set cells.
    for (const i of toempty) changes.push({ index: i, delta: -1 });
    for (const i of setCells) {
      if (!board.cells[i].mine) changes.push({ index: i, delta: +1 });
    }
  } else if (toempty.length > 0 && nempty > toempty.length) {
    // Partial fill (dense boards): fill a random subset of empty set cells.
    const emptiesInSet = setCells.filter((i) => !board.cells[i].mine);
    shuffleInPlace(emptiesInSet, rngOf(board));
    const n = toempty.length;
    for (let k = 0; k < n; k++) {
      changes.push({ index: toempty[k], delta: -1 });
      changes.push({ index: emptiesInSet[k], delta: +1 });
    }
  } else {
    return false;
  }

  if (changes.length === 0) return false;

  // Validate the whole plan before mutating (avoid partial applies).
  for (const { index, delta } of changes) {
    const wantMine = delta > 0;
    if (board.cells[index].mine === wantMine) return false;
  }

  for (const { index, delta } of changes) {
    board.cells[index].mine = delta > 0;
  }

  computeAdjacents(board);
  return true;
}

/**
 * Reshuffles mines among cells the solver has not yet proven, keeping known
 * empties empty and known mines fixed. Used as Tatham "big perturb" fallback.
 */
function perturbUnknownMines(
  board: MinesweeperBoard,
  safeIndex: number,
  knownEmpty: number[],
  knownMines: number[]
): boolean {
  const lockedEmpty = safeZone(board, safeIndex);
  for (const i of knownEmpty) lockedEmpty.add(i);

  const lockedMine = new Set<number>(knownMines);

  const flexible: number[] = [];
  for (let i = 0; i < board.cells.length; i++) {
    if (lockedEmpty.has(i) || lockedMine.has(i)) continue;
    flexible.push(i);
  }

  const minesNeeded = board.mineCount - lockedMine.size;
  if (minesNeeded < 0 || minesNeeded > flexible.length) return false;

  for (const i of flexible) board.cells[i].mine = false;
  for (const i of lockedMine) board.cells[i].mine = true;
  for (const i of lockedEmpty) board.cells[i].mine = false;

  shuffleInPlace(flexible, rngOf(board));
  for (let m = 0; m < minesNeeded; m++) {
    board.cells[flexible[m]].mine = true;
  }

  computeAdjacents(board);
  return true;
}

/** Random layout with a cleared first-click 3×3 (always a zero opening). */
function placeMinesWithZeroOpening(board: MinesweeperBoard, safeIndex: number): void {
  placeMinesRandom(board, safeIndex);
}

/**
 * No-guess generation (Simon Tatham / SGT Puzzles mines.c, MIT):
 * 1. Place mines with a cleared first-click neighbourhood (zero opening).
 * 2. Solve with local deductions (+ capped CSP).
 * 3. When stuck, fill or empty a random frontier set via `tathamPerturb`.
 * 4. After many local failures, allow a whole-unknown reshuffle; else restart.
 */
function placeMines(board: MinesweeperBoard, safeIndex: number): void {
  for (let restart = 0; restart < MAX_GENERATION_RESTARTS; restart++) {
    placeMinesWithZeroOpening(board, safeIndex);

    let localFails = 0;
    let bestRevealed = 0;
    let stagnant = 0;

    for (let step = 0; step < MAX_PERTURBATIONS; step++) {
      const progress = solveUntilStuck(board, safeIndex, GENERATION_CSP_VARS);
      if (progress.won) {
        if (solveUntilStuck(board, safeIndex, MAX_CSP_VARS).won) {
          board.minesPlaced = true;
          return;
        }
      }
      if (progress.lost) break;

      if (progress.revealedCount > bestRevealed) {
        bestRevealed = progress.revealedCount;
        stagnant = 0;
      } else {
        stagnant++;
      }
      if (stagnant >= 24) break;

      const allowBig = restart >= 2 || localFails >= BIG_PERTURB_AFTER || step >= BIG_PERTURB_AFTER;

      let didPerturb = false;
      if (progress.stuckSets.length > 0) {
        const set = progress.stuckSets[Math.floor(rngOf(board)() * progress.stuckSets.length)];
        didPerturb = tathamPerturb(board, safeIndex, progress.knownEmpty, progress.knownMines, set);
      }

      if (!didPerturb && allowBig) {
        didPerturb = tathamPerturb(
          board,
          safeIndex,
          progress.knownEmpty,
          progress.knownMines,
          null
        );
        if (!didPerturb) {
          didPerturb = perturbUnknownMines(
            board,
            safeIndex,
            progress.knownEmpty,
            progress.knownMines
          );
        }
      }

      if (!didPerturb) {
        localFails++;
        if (localFails > 8) break;
        continue;
      }

      localFails = 0;
    }
  }

  // Last resort: accept a zero-opening random layout (may require a guess).
  placeMinesWithZeroOpening(board, safeIndex);
  board.minesPlaced = true;
}

// ---------------------------------------------------------------------------
// GENERATOR V2 (2026-11-13): boards that ask for reasoning.
//
// A v1 board is as easy as its solver lets it be: perturbation stops at the first layout the
// solver clears, and typically that layout needs little beyond chords. v2 keeps v1's layout as a
// starting point and then climbs: swap one mine with one empty cell, keep the swap when the board
// is STILL clearable without guessing and its reasoning score did not fall. Measured on 300 boards
// the old generator's best score was 27 and its median 11; the climb reaches 60 in about 120
// swaps, and 60-85 is where players found the boards worth playing (owner, 2026-11-13).
//
// EVERYTHING BELOW IS PART OF THE v2 BOARD: the constants, the order the tiers are tried in, the
// number of random draws. Change one and every v2 challenge open at deploy time is rejected.
// ---------------------------------------------------------------------------

/** v2: a frontier component above this many cells is not enumerated (a sound relaxation: it just deduces less). */
const V2_ENUM_CAP = 40;
/**
 * v2: the largest component tier 3 reasons about alone ("a small group of numbers"); bigger ones are
 * left to tier 4. This is what the scores players judged were measured with, so it is part of what
 * "60" means.
 */
const V2_LOCAL_CAP = 16;
/**
 * v2: search nodes one component enumeration may spend. COUNTED, never timed, so every machine
 * gives up at the same place and the server regenerates exactly what the client did.
 */
const V2_ENUM_NODE_BUDGET = 200_000;
/**
 * v2: search nodes a whole generation may spend, over every enumeration it asks for. COUNTED like the
 * one above, and for the same reason; it bounds the worst case, which no per-component cap does (300
 * swaps x several components each). When it is spent, enumerations are refused and the climb stops
 * with the best board it has. Measured on 600 boards: 72 000 at the median, 697 000 at the 99.9th
 * percentile, 1.79 million at most, so this spares every ordinary board.
 */
const V2_GENERATION_NODE_BUDGET = 3_000_000;
/** v2: cached enumerations kept at once; the cache is dropped whole past it (it only ever saves work). */
const V2_CACHE_ENTRIES = 1000;
/** v2: the reasoning score the climb aims for. */
export const V2_TARGET_SCORE = 60;
/** v2: swaps tried before the climb settles for the best board it has. */
const V2_MAX_EVALS = 300;
/** v2: starting layouts tried before giving up on finding one the v2 solver clears. */
const V2_START_ATTEMPTS = 3;
/** v2: how much one deduction of each tier adds to the score (basic chords are free). */
const V2_SCORE_WEIGHTS = { subset: 1, local: 2, global: 4 } as const;

/** A solve with tiers: how many deductions each tier above the chords had to make. */
export interface TieredSolve {
  won: boolean;
  subset: number;
  local: number;
  global: number;
  score: number;
}

/** Every way one frontier component can hold mines, summarised per mine count. */
interface ComponentInfo {
  /** The component's cells, in the order the flag arrays below are indexed by. */
  vars: number[];
  /** `achievable[c]`: some assignment holds exactly `c` mines. */
  achievable: boolean[];
  /** `mineAt[c][k]` / `safeAt[c][k]`: cell `k` is a mine / safe in some assignment holding `c` mines. */
  mineAt: boolean[][];
  safeAt: boolean[][];
  /** Cells that are a mine / safe in EVERY assignment, whatever the count. */
  forcedMines: number[];
  forcedSafe: number[];
}

/**
 * What one generation shares between its solves: the enumerations already done, keyed by the
 * component's own constraints (so they are valid across the swaps and the boards), and the search
 * nodes it may still spend. Never reused across generations: the budget is per generation.
 */
export interface SolverContext {
  components: Map<string, ComponentInfo>;
  nodesLeft: number;
}

/** A fresh context for one generation (or one standalone solve). */
export function createSolverContext(): SolverContext {
  return { components: new Map(), nodesLeft: V2_GENERATION_NODE_BUDGET };
}

/** The solver's changed cells are recorded so the chord tier only re-reads numbers they touch. */
interface TrackedSolveState extends SolveState {
  changed: number[];
}

/** A component the enumeration declined: any count, nothing known about its cells. Always sound. */
function relaxedComponent(vars: number[]): ComponentInfo {
  const n = vars.length;
  const all = (): boolean[][] => Array.from({ length: n + 1 }, () => Array<boolean>(n).fill(true));
  return {
    vars,
    achievable: Array<boolean>(n + 1).fill(true),
    mineAt: all(),
    safeAt: all(),
    forcedMines: [],
    forcedSafe: [],
  };
}

/**
 * Depth-first enumeration of every assignment of `vars` consistent with its constraints, recording
 * per mine count which cells can be mines and which can be safe. A branch dies as soon as one
 * equation cannot be met. Past the node budget the component is returned relaxed.
 */
function enumerateComponent(
  vars: number[],
  constraints: readonly Constraint[],
  ctx: SolverContext
): ComponentInfo {
  const allowance = Math.min(V2_ENUM_NODE_BUDGET, ctx.nodesLeft);
  if (allowance <= 0) return relaxedComponent(vars);
  const n = vars.length;
  const indexOf = new Map(vars.map((v, i) => [v, i]));
  const equations = constraints.map((c) => ({ count: c.count, placed: 0, open: c.vars.length }));
  const equationsOf: number[][] = vars.map(() => []);
  constraints.forEach((c, ci) => {
    for (const v of c.vars) equationsOf[indexOf.get(v)!].push(ci);
  });

  const achievable = Array<boolean>(n + 1).fill(false);
  const mineAt = Array.from({ length: n + 1 }, () => Array<boolean>(n).fill(false));
  const safeAt = Array.from({ length: n + 1 }, () => Array<boolean>(n).fill(false));
  const assignment = Array<boolean>(n).fill(false);
  let nodes = 0;
  let exhausted = false;

  const search = (i: number, mines: number): void => {
    if (exhausted) return;
    if (++nodes > allowance) {
      exhausted = true;
      return;
    }
    if (i === n) {
      achievable[mines] = true;
      for (let k = 0; k < n; k++) (assignment[k] ? mineAt : safeAt)[mines][k] = true;
      return;
    }
    for (const mine of [false, true]) {
      let feasible = true;
      for (const ci of equationsOf[i]) {
        const eq = equations[ci];
        eq.open--;
        if (mine) eq.placed++;
        if (eq.placed > eq.count || eq.placed + eq.open < eq.count) feasible = false;
      }
      if (feasible) {
        assignment[i] = mine;
        search(i + 1, mine ? mines + 1 : mines);
      }
      for (const ci of equationsOf[i]) {
        const eq = equations[ci];
        eq.open++;
        if (mine) eq.placed--;
      }
    }
  };
  search(0, 0);
  ctx.nodesLeft -= Math.min(nodes, allowance);
  if (exhausted) return relaxedComponent(vars);

  const forcedMines: number[] = [];
  const forcedSafe: number[] = [];
  for (let k = 0; k < n; k++) {
    let canMine = false;
    let canSafe = false;
    for (let c = 0; c <= n; c++) {
      canMine ||= mineAt[c][k];
      canSafe ||= safeAt[c][k];
    }
    if (canMine && !canSafe) forcedMines.push(vars[k]);
    else if (canSafe && !canMine) forcedSafe.push(vars[k]);
  }
  return { vars, achievable, mineAt, safeAt, forcedMines, forcedSafe };
}

/** Groups constraints by the frontier component their cells belong to (a constraint never spans two). */
function constraintsByComponent(
  components: readonly number[][],
  constraints: readonly Constraint[]
): Constraint[][] {
  const componentOf = new Map<number, number>();
  components.forEach((comp, ci) => {
    for (const v of comp) componentOf.set(v, ci);
  });
  const buckets: Constraint[][] = components.map(() => []);
  for (const c of constraints) buckets[componentOf.get(c.vars[0])!].push(c);
  return buckets;
}

/** The enumeration of one component, from the cache when its cells and constraints were seen before. */
function enumerateCached(
  comp: number[],
  bucket: readonly Constraint[],
  ctx: SolverContext
): ComponentInfo {
  const key = `${comp.join(',')}#${bucket.map((c) => `${c.vars.join(',')}:${c.count}`).join('|')}`;
  let info = ctx.components.get(key);
  if (!info) {
    info = enumerateComponent(comp, bucket, ctx);
    if (ctx.components.size >= V2_CACHE_ENTRIES) ctx.components.clear();
    ctx.components.set(key, info);
  }
  return info;
}

/** Flags `mines` and opens `safes` (flood included), recording each changed cell. False when nothing changed. */
function applyDeductions(sim: TrackedSolveState, mines: number[], safes: number[]): boolean {
  const table = neighborTable(sim);
  const cells = sim.cells;
  let changed = false;
  for (const i of mines) {
    if (cells[i].state !== 'hidden') continue;
    cells[i].state = 'flagged';
    sim.flagCount++;
    sim.changed.push(i);
    changed = true;
  }
  for (const start of safes) {
    if (cells[start].state !== 'hidden') continue;
    if (cells[start].mine) {
      sim.status = 'lost';
      return true;
    }
    const stack = [start];
    while (stack.length > 0) {
      const i = stack.pop()!;
      const cell = cells[i];
      if (cell.state !== 'hidden') continue;
      cell.state = 'revealed';
      sim.revealedCount++;
      sim.changed.push(i);
      if (cell.adjacent === 0 && !cell.mine) {
        for (const n of table[i]) if (cells[n].state === 'hidden') stack.push(n);
      }
    }
    changed = true;
  }
  return changed;
}

/**
 * Tier 1, to its fixed point: flag every hidden neighbour of a number whose remaining mines equal its
 * hidden neighbours, open the hidden neighbours of a number its flags already satisfy. Only numbers
 * next to a cell that changed are looked at again.
 */
function chordTier(sim: TrackedSolveState): boolean {
  const table = neighborTable(sim);
  const cells = sim.cells;
  const queue: number[] = [];
  const queued = new Uint8Array(cells.length);
  const enqueue = (i: number) => {
    if (!queued[i]) {
      queued[i] = 1;
      queue.push(i);
    }
  };
  const touch = (c: number) => {
    if (cells[c].state === 'revealed' && cells[c].adjacent > 0) enqueue(c);
    for (const n of table[c])
      if (cells[n].state === 'revealed' && cells[n].adjacent > 0) enqueue(n);
  };
  for (const c of sim.changed) touch(c);
  sim.changed.length = 0;

  let any = false;
  const open = (start: number) => {
    const stack = [start];
    while (stack.length > 0) {
      const i = stack.pop()!;
      const cell = cells[i];
      if (cell.state !== 'hidden') continue;
      cell.state = 'revealed';
      sim.revealedCount++;
      touch(i);
      if (cell.adjacent === 0 && !cell.mine) {
        for (const n of table[i]) if (cells[n].state === 'hidden') stack.push(n);
      }
    }
  };

  while (queue.length > 0) {
    const i = queue.pop()!;
    queued[i] = 0;
    const cell = cells[i];
    if (cell.state !== 'revealed' || cell.adjacent === 0) continue;
    let flagged = 0;
    let hidden = 0;
    for (const n of table[i]) {
      if (cells[n].state === 'flagged') flagged++;
      else if (cells[n].state === 'hidden') hidden++;
    }
    const remaining = cell.adjacent - flagged;
    if (remaining > 0 && remaining === hidden) {
      for (const n of table[i]) {
        if (cells[n].state !== 'hidden') continue;
        cells[n].state = 'flagged';
        sim.flagCount++;
        touch(n);
        any = true;
      }
    } else if (flagged === cell.adjacent && hidden > 0) {
      for (const n of table[i]) {
        if (cells[n].state !== 'hidden') continue;
        if (cells[n].mine) {
          // A consistent solve never gets here; it means a deduction was wrong.
          cells[n].state = 'revealed';
          sim.revealedCount++;
          sim.status = 'lost';
          return true;
        }
        open(n);
        any = true;
      }
    }
  }
  return any;
}

/**
 * Tier 2: when one number's hidden cells are a strict subset of another's, the difference holds
 * exactly the difference of their counts - all mines, or all safe. (The classic 1-2 and 1-2-1 patterns.)
 */
function subsetTier(sim: TrackedSolveState): boolean {
  const { constraints } = collectConstraints(sim);
  const byCell = new Map<number, number[]>();
  constraints.forEach((c, ci) => {
    for (const v of c.vars) {
      const list = byCell.get(v);
      if (list) list.push(ci);
      else byCell.set(v, [ci]);
    }
  });
  for (let a = 0; a < constraints.length; a++) {
    const small = constraints[a];
    // A superset contains the subset's first cell, so only those need looking at.
    for (const b of byCell.get(small.vars[0]) ?? []) {
      const big = constraints[b];
      if (b === a || small.vars.length >= big.vars.length) continue;
      if (!small.vars.every((v) => big.vars.includes(v))) continue;
      const rest = big.vars.filter((v) => !small.vars.includes(v));
      const mines = big.count - small.count;
      if (mines === 0 && applyDeductions(sim, [], rest)) return true;
      if (mines === rest.length && applyDeductions(sim, rest, [])) return true;
    }
  }
  return false;
}

/** Tier 3: whatever every assignment of ONE frontier component agrees on, ignoring the mine total. */
function localTier(sim: TrackedSolveState, ctx: SolverContext): boolean {
  const { constraints, frontier } = collectConstraints(sim);
  if (frontier.length === 0) return false;
  const components = frontierComponents(constraints, frontier);
  const buckets = constraintsByComponent(components, constraints);
  for (let ci = 0; ci < components.length; ci++) {
    if (components[ci].length > V2_LOCAL_CAP) continue;
    const info = enumerateCached(components[ci], buckets[ci], ctx);
    if (applyDeductions(sim, info.forcedMines, info.forcedSafe)) return true;
  }
  return false;
}

/**
 * Tier 4: the mines left overall. Every component's possible counts are combined with the unconstrained
 * cells' ("the sea"); a count no combination can reach is impossible, and what only it allowed is forced.
 * Order independent: it looks at all components at once, unlike counting only a single-component frontier.
 */
function globalTier(sim: TrackedSolveState, ctx: SolverContext): boolean {
  const { constraints, frontier, sea } = collectConstraints(sim);
  const remaining = sim.mineCount - sim.flagCount;
  if (remaining < 0) return false;
  const components = frontierComponents(constraints, frontier);
  const buckets = constraintsByComponent(components, constraints);
  const infos = components.map((comp, ci) =>
    comp.length <= V2_ENUM_CAP ? enumerateCached(comp, buckets[ci], ctx) : relaxedComponent(comp)
  );

  /** Sums of mine counts reachable by `reach` plus one more component's `achievable`, capped at `remaining`. */
  const addComponent = (reach: boolean[], achievable: boolean[]): boolean[] => {
    const out = Array<boolean>(remaining + 1).fill(false);
    for (let have = 0; have <= remaining; have++) {
      if (!reach[have]) continue;
      for (let c = 0; c < achievable.length && have + c <= remaining; c++) {
        if (achievable[c]) out[have + c] = true;
      }
    }
    return out;
  };
  const start = Array.from({ length: remaining + 1 }, (_, i) => i === 0);
  const before: boolean[][] = [start];
  for (const info of infos) before.push(addComponent(before[before.length - 1], info.achievable));
  const after: boolean[][] = Array.from({ length: infos.length + 1 }, () => start);
  for (let i = infos.length - 1; i >= 0; i--)
    after[i] = addComponent(after[i + 1], infos[i].achievable);

  // The sea holds whatever the components leave: `remaining - total` mines, anywhere from 0 to its size.
  const seaFits = (total: number) => remaining - total >= 0 && remaining - total <= sea.length;
  const totals = before[infos.length];
  if (!totals.some((reachable, total) => reachable && seaFits(total))) return false;

  const mines: number[] = [];
  const safes: number[] = [];
  infos.forEach((info, i) => {
    // What the OTHER components can add up to; a count of this one is possible when some such total,
    // with the count, leaves the sea a number of mines it can hold.
    const others = addComponent(before[i], after[i + 1]);
    const feasible = info.achievable.map((achievable, c) => {
      if (!achievable) return false;
      for (let t = Math.max(0, remaining - sea.length - c); t <= remaining - c; t++) {
        if (others[t]) return true;
      }
      return false;
    });
    info.vars.forEach((cell, k) => {
      let canMine = false;
      let canSafe = false;
      feasible.forEach((ok, c) => {
        if (!ok) return;
        canMine ||= info.mineAt[c][k];
        canSafe ||= info.safeAt[c][k];
      });
      if (canMine && !canSafe) mines.push(cell);
      else if (canSafe && !canMine) safes.push(cell);
    });
  });
  if (sea.length > 0) {
    let canMine = false;
    let canSafe = false;
    totals.forEach((reachable, total) => {
      if (!reachable) return;
      const inSea = remaining - total;
      if (inSea >= 1 && inSea <= sea.length) canMine = true;
      if (inSea >= 0 && inSea <= sea.length - 1) canSafe = true;
    });
    if (canMine && !canSafe) mines.push(...sea);
    else if (canSafe && !canMine) safes.push(...sea);
  }
  return applyDeductions(sim, mines, safes);
}

/**
 * Solves `board` from `startIndex` the way a careful player would, always taking the cheapest tier
 * that makes progress, and counts the deductions each tier above the chords had to make. Every sound
 * deduction is eventually taken, so what it clears does not depend on the order it looked in.
 */
export function solveTiered(
  board: MinesweeperBoard,
  startIndex: number,
  ctx: SolverContext
): TieredSolve {
  const sim = { ...cloneSolveState(board), changed: [] as number[] };
  revealFlood(sim, startIndex % board.width, Math.floor(startIndex / board.width));
  for (let i = 0; i < sim.cells.length; i++)
    if (sim.cells[i].state === 'revealed') sim.changed.push(i);

  const counts = { subset: 0, local: 0, global: 0 };
  for (let guard = 0; guard < sim.cells.length * 4; guard++) {
    if (sim.status !== 'playing' || isWon(sim)) break;
    if (chordTier(sim)) continue;
    if (subsetTier(sim)) counts.subset++;
    else if (localTier(sim, ctx)) counts.local++;
    else if (globalTier(sim, ctx)) counts.global++;
    else break;
  }
  return {
    won: sim.status !== 'lost' && isWon(sim),
    ...counts,
    score:
      counts.subset * V2_SCORE_WEIGHTS.subset +
      counts.local * V2_SCORE_WEIGHTS.local +
      counts.global * V2_SCORE_WEIGHTS.global,
  };
}

/** Recomputes the adjacent-mine counts a mine swap can change: the swapped cells and their neighbours. */
function recomputeAdjacentsAround(board: MinesweeperBoard, swapped: readonly number[]): void {
  const table = neighborTable(board);
  const cells = board.cells;
  const affected = new Set<number>();
  for (const c of swapped) {
    affected.add(c);
    for (const n of table[c]) affected.add(n);
  }
  for (const i of affected) {
    if (cells[i].mine) {
      cells[i].adjacent = 0;
      continue;
    }
    let count = 0;
    for (const n of table[i]) if (cells[n].mine) count++;
    cells[i].adjacent = count;
  }
}

/**
 * v2 generation: start from a v1 layout the v2 solver clears, then swap one mine with one empty cell at
 * a time, keeping a swap only when the board stays clearable without guessing and its score does not
 * fall, until the target score or the swap budget. Deterministic: the swaps are drawn from the board's
 * RNG, the budget is a count, and the solver's cache never changes an answer, only its cost.
 */
function placeMinesV2(board: MinesweeperBoard, safeIndex: number): void {
  const ctx = createSolverContext();
  let solve: TieredSolve | null = null;
  for (let attempt = 0; attempt < V2_START_ATTEMPTS; attempt++) {
    placeMines(board, safeIndex);
    solve = solveTiered(board, safeIndex, ctx);
    if (solve.won) break;
  }
  board.minesPlaced = true;

  if (!solve || !solve.won) {
    board.generationReport = {
      score: solve?.score ?? 0,
      targetScore: board.targetScore,
      evals: 0,
      searchNodes: V2_GENERATION_NODE_BUDGET - ctx.nodesLeft,
      reachedTarget: false,
      fellBack: true,
    };
    return;
  }

  const forbidden = safeZone(board, safeIndex);
  const rng = rngOf(board);
  const mines: number[] = [];
  for (let i = 0; i < board.cells.length; i++) if (board.cells[i].mine) mines.push(i);

  let score = solve.score;
  let evals = 0;
  while (evals < V2_MAX_EVALS && score < board.targetScore && ctx.nodesLeft > 0) {
    evals++;
    const mineSlot = Math.floor(rng() * mines.length);
    const from = mines[mineSlot];
    let to = -1;
    for (let tries = 0; tries < 40; tries++) {
      const candidate = Math.floor(rng() * board.cells.length);
      if (!board.cells[candidate].mine && !forbidden.has(candidate)) {
        to = candidate;
        break;
      }
    }
    if (to < 0) continue;

    board.cells[from].mine = false;
    board.cells[to].mine = true;
    recomputeAdjacentsAround(board, [from, to]);
    const tried = solveTiered(board, safeIndex, ctx);
    if (tried.won && tried.score >= score) {
      score = tried.score;
      mines[mineSlot] = to;
    } else {
      board.cells[to].mine = false;
      board.cells[from].mine = true;
      recomputeAdjacentsAround(board, [from, to]);
    }
  }

  board.generationReport = {
    score,
    targetScore: board.targetScore,
    evals,
    searchNodes: V2_GENERATION_NODE_BUDGET - ctx.nodesLeft,
    reachedTarget: score >= board.targetScore,
    fellBack: false,
  };
}

/** Places the mines with the generator the board was created for. */
function placeMinesFor(board: MinesweeperBoard, safeIndex: number): void {
  // An unknown version is an error, never "the nearest one": the server would replay another board.
  if (board.generator === 1) placeMines(board, safeIndex);
  else if (board.generator === 2) placeMinesV2(board, safeIndex);
  else throw new Error(`unknown minesweeper generator version ${String(board.generator)}`);
}

function revealAllMines(board: MinesweeperBoard): void {
  for (const cell of board.cells) {
    if (cell.mine && cell.state !== 'flagged') {
      if (cell.state === 'hidden') board.revealedCount++;
      cell.state = 'revealed';
    }
  }
}

/** Left-click / short press: dig a hidden cell, or flag-then-open chord on a number. */
export function revealCell(board: MinesweeperBoard, x: number, y: number): MinesweeperBoard {
  if (board.status !== 'playing' || !inBounds(board, x, y)) return board;

  const i = idx(board, x, y);
  const cell = board.cells[i];

  if (cell.state === 'flagged') return board;

  if (cell.state === 'revealed') {
    return chordCell(board, x, y);
  }

  if (!board.minesPlaced) placeMinesFor(board, i);

  if (cell.mine) {
    cell.state = 'revealed';
    board.revealedCount++;
    board.status = 'lost';
    revealAllMines(board);
    return board;
  }

  revealFlood(board, x, y);
  checkWin(board);
  return board;
}

/**
 * Right-click / long press: toggle flag on a hidden cell.
 * Does not auto-open neighbors or cascade flags.
 */
export function toggleFlag(board: MinesweeperBoard, x: number, y: number): MinesweeperBoard {
  if (board.status !== 'playing' || !inBounds(board, x, y)) return board;

  const cell = board.cells[idx(board, x, y)];
  if (cell.state === 'revealed') return board;

  if (cell.state === 'flagged') {
    cell.state = 'hidden';
    board.flagCount--;
  } else {
    cell.state = 'flagged';
    board.flagCount++;
  }

  return board;
}

export function remainingMines(board: MinesweeperBoard): number {
  return Math.max(0, board.mineCount - board.flagCount);
}

/** The verdict of a replay, with what generation did so the server can log a fall-back it would otherwise swallow. */
export interface VerifyResult {
  ok: boolean;
  status: GameStatus;
  reason?: string;
  /** Null when no board was generated (the move list was refused before its first reveal). */
  generation?: GenerationReport | null;
}

/**
 * Replays `moves` on a fresh board generated from `seed` by the named `generator` (the one the
 * challenge was issued with; 1 for a challenge that predates versions).
 * Server anti-cheat uses this: a score is accepted only when replay ends in `won`. `observe` is told of each
 * move before it is applied, to judge the game by what the board showed then; it cannot change the replay.
 */
export function verifySolve(
  seed: string,
  moves: ReadonlyArray<MinesweeperMove>,
  config: MinesweeperConfig = CHALLENGE,
  generator: GeneratorVersion = 1,
  observe?: (board: MinesweeperBoard, move: MinesweeperMove, index: number) => void
): VerifyResult {
  if (moves.length === 0) {
    return { ok: false, status: 'playing', reason: 'no_moves' };
  }
  if (moves[0].type !== 'reveal') {
    return { ok: false, status: 'playing', reason: 'first_must_reveal' };
  }

  const board = createBoard(config, seed, generator);
  for (const [index, move] of moves.entries()) {
    if (board.status !== 'playing') break;
    if (!Number.isInteger(move.x) || !Number.isInteger(move.y)) {
      return {
        ok: false,
        status: board.status,
        reason: 'invalid_coord',
        generation: board.generationReport,
      };
    }
    // The evidence of a cheat reads the board as the player saw it, BEFORE the move (`cheat.ts`); it changes nothing.
    observe?.(board, move, index);
    if (move.type === 'reveal') revealCell(board, move.x, move.y);
    else if (move.type === 'flag') toggleFlag(board, move.x, move.y);
    else
      return {
        ok: false,
        status: board.status,
        reason: 'invalid_move',
        generation: board.generationReport,
      };
  }

  const generation = board.generationReport;
  if (board.status === 'won') return { ok: true, status: 'won', generation };
  if (board.status === 'lost') return { ok: false, status: 'lost', reason: 'hit_mine', generation };
  return { ok: false, status: board.status, reason: 'not_cleared', generation };
}
