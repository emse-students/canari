/**
 * THE GAME IN PROGRESS, KEPT ON THE DEVICE (owner, Android 1.12.3, 2026-12-25: the board went white mid-game and a
 * good score was lost). The board, the timed moves and the challenge are written after every move, per account, and
 * read back when the game page opens: a white screen, a crash, or the system ending the process in the background
 * costs the player a reload, not the game.
 *
 * The board is stored as it is (one character per cell), never regenerated: an unranked board is not seeded, and
 * a regeneration costs a frame budget the page cannot spare. The clock is a WALL clock: the game's length counts the
 * time the page was away, so a restore can never shorten a ranked time. A ranked game whose challenge has run out
 * is dropped (the server would refuse its submit); an unranked one is dropped after a day.
 */
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { createBoard, type CellState, type GeneratorVersion, type MinesweeperBoard } from './game';
import type { TimedMove } from './replay';

/** An unranked game nobody came back to in this long is not worth a resume. */
export const IN_PROGRESS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** What is written: enough to rebuild the board, the move log and the clock. */
export interface InProgressGame {
  v: 1;
  width: number;
  height: number;
  mineCount: number;
  seed: string | null;
  generator: GeneratorVersion;
  targetScore: number;
  /** One character per cell: see {@link encodeCells}. */
  cells: string;
  moves: TimedMove[];
  challengeId: string | null;
  /** Epoch ms the held challenge expires at, null when unknown or casual. */
  challengeUntil: number | null;
  rankedMode: boolean;
  /** Epoch ms of the first dig: the clock is `Date.now() - startedAtMs`. */
  startedAtMs: number;
  /** Epoch ms of the write. */
  savedAtMs: number;
}

const STATES: CellState[] = ['hidden', 'revealed', 'flagged'];
const CODE_BASE = 48;

/** One printable character per cell: state * 18 + mine * 9 + adjacent (0..53). */
export function encodeCells(cells: MinesweeperBoard['cells']): string {
  let out = '';
  for (const c of cells) {
    out += String.fromCharCode(
      CODE_BASE + STATES.indexOf(c.state) * 18 + (c.mine ? 9 : 0) + c.adjacent
    );
  }
  return out;
}

/** The cells of {@link encodeCells}, or null when a character is outside the alphabet. */
export function decodeCells(text: string): MinesweeperBoard['cells'] | null {
  const cells: MinesweeperBoard['cells'] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i) - CODE_BASE;
    if (!(code >= 0 && code < 54)) return null;
    const adjacent = code % 9;
    const mine = Math.floor(code / 9) % 2 === 1;
    cells.push({ mine, adjacent, state: STATES[Math.floor(code / 18)] });
  }
  return cells;
}

/** The record of a board that is being played; `startedAtMs` is the wall time of the first dig. */
export function snapshotGame(
  board: MinesweeperBoard,
  meta: {
    moves: TimedMove[];
    challengeId: string | null;
    challengeUntil: number | null;
    rankedMode: boolean;
    startedAtMs: number;
    nowMs: number;
  }
): InProgressGame {
  return {
    v: 1,
    width: board.width,
    height: board.height,
    mineCount: board.mineCount,
    seed: board.seed,
    generator: board.generator,
    targetScore: board.targetScore,
    cells: encodeCells(board.cells),
    moves: meta.moves,
    challengeId: meta.challengeId,
    challengeUntil: meta.challengeUntil,
    rankedMode: meta.rankedMode,
    startedAtMs: meta.startedAtMs,
    savedAtMs: meta.nowMs,
  };
}

function isMove(v: unknown): v is TimedMove {
  if (!v || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  return (
    (m.type === 'reveal' || m.type === 'flag') &&
    Number.isInteger(m.x) &&
    Number.isInteger(m.y) &&
    typeof m.t === 'number'
  );
}

/** Whether a parsed value has the shape of a record this module wrote. */
function isGame(v: unknown): v is InProgressGame {
  if (!v || typeof v !== 'object') return false;
  const g = v as Record<string, unknown>;
  return (
    g.v === 1 &&
    Number.isInteger(g.width) &&
    Number.isInteger(g.height) &&
    Number.isInteger(g.mineCount) &&
    (g.seed === null || typeof g.seed === 'string') &&
    (g.generator === 1 || g.generator === 2) &&
    typeof g.targetScore === 'number' &&
    typeof g.cells === 'string' &&
    Array.isArray(g.moves) &&
    g.moves.length > 0 &&
    g.moves.every(isMove) &&
    (g.challengeId === null || typeof g.challengeId === 'string') &&
    (g.challengeUntil === null || typeof g.challengeUntil === 'number') &&
    typeof g.rankedMode === 'boolean' &&
    typeof g.startedAtMs === 'number' &&
    typeof g.savedAtMs === 'number'
  );
}

/**
 * The live board of a record, or null when it does not describe a board that could have been played (a size that
 * does not match its cells, a mine count that differs from the config): a record we cannot trust is never resumed.
 */
export function restoreBoard(game: InProgressGame): MinesweeperBoard | null {
  const total = game.width * game.height;
  if (game.width < 1 || game.height < 1 || game.cells.length !== total) {
    console.error('[minesweeper] saved game has a wrong size, dropped', {
      width: game.width,
      height: game.height,
      cells: game.cells.length,
    });
    return null;
  }
  const cells = decodeCells(game.cells);
  if (!cells) {
    console.error('[minesweeper] saved game has an unreadable cell, dropped');
    return null;
  }
  const board = createBoard(
    { width: game.width, height: game.height, mineCount: game.mineCount },
    game.seed,
    game.generator,
    game.targetScore
  );
  if (cells.filter((c) => c.mine).length !== board.mineCount) {
    console.error('[minesweeper] saved game has the wrong number of mines, dropped');
    return null;
  }
  board.cells = cells;
  board.minesPlaced = true;
  board.status = 'playing';
  board.revealedCount = cells.filter((c) => c.state === 'revealed').length;
  board.flagCount = cells.filter((c) => c.state === 'flagged').length;
  return board;
}

/** Writes the record; a failure is logged, the game goes on from memory. */
export function saveInProgress(userId: string, game: InProgressGame): void {
  try {
    localStorage.setItem(ACCOUNT_KEY.minesweeperInProgress(userId), JSON.stringify(game));
  } catch (e) {
    console.error(`[minesweeper] game in progress not stored, a crash would lose it: ${String(e)}`);
  }
}

/** Forgets the record: the game ended, or a new one began. */
export function clearInProgress(userId: string): void {
  try {
    const key = ACCOUNT_KEY.minesweeperInProgress(userId);
    if (localStorage.getItem(key) !== null) {
      console.debug('[minesweeper] game in progress cleared');
      localStorage.removeItem(key);
    }
  } catch (e) {
    console.error(`[minesweeper] game in progress not cleared: ${String(e)}`);
  }
}

/**
 * The record to resume, or null when there is none, it is corrupt, or it is too old (dropped, and said). A ranked
 * game is kept until its challenge expires; any other until {@link IN_PROGRESS_MAX_AGE_MS} after the last write.
 */
export function loadInProgress(userId: string, nowMs: number): InProgressGame | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(ACCOUNT_KEY.minesweeperInProgress(userId));
  } catch (e) {
    console.error(`[minesweeper] game in progress unreadable: ${String(e)}`);
    return null;
  }
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    console.error(`[minesweeper] game in progress corrupt, dropped: ${String(e)}`);
    clearInProgress(userId);
    return null;
  }
  if (!isGame(parsed)) {
    console.error('[minesweeper] game in progress has an unknown shape, dropped');
    clearInProgress(userId);
    return null;
  }
  const expired =
    parsed.rankedMode && parsed.challengeUntil !== null
      ? nowMs > parsed.challengeUntil
      : nowMs - parsed.savedAtMs > IN_PROGRESS_MAX_AGE_MS;
  if (expired) {
    console.debug('[minesweeper] game in progress expired, dropped', {
      ranked: parsed.rankedMode,
    });
    clearInProgress(userId);
    return null;
  }
  return parsed;
}
