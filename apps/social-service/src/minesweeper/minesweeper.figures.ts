/**
 * THE PURE ARITHMETIC OF THE MINESWEEPER STATS SCREEN (owner, 2026-12-26; docs/wiki/frontend/modules/minesweeper-stats.md).
 *
 * Every figure here is a RECORD or a BEST, never a running mean: the owner's rule is that no headline figure may be one
 * that a further game can visibly worsen ("je ne veux pas faire baisser ma moyenne"). The median of the best ten is
 * allowed because a game that is not among the ten best cannot move it down.
 *
 * Kept free of the database and of the engine's module so each rule is tested on plain numbers.
 */
import type { PlayerTotals } from './minesweeper.player';

/** The least number of games the "median of the best ten" needs: with fewer it would only repeat the record. */
export const MIN_MEDIAN_GAMES = 3;

/** How many of the best games the median is read over. */
export const MEDIAN_OF_BEST = 10;

/** A game cannot last longer than a day: the bound of a stored duration (also the DTO's and the table's). */
export const MAX_LOSS_DURATION_MS = 86_400_000;

/** The board a summary is checked against: only its size and mines matter. */
export interface BoardShape {
  width: number;
  height: number;
  mineCount: number;
}

/** The cells of a placed board, as far as the difficulty of a board is concerned. */
export interface ThreeBvBoard {
  width: number;
  height: number;
  cells: ReadonlyArray<{ mine: boolean; adjacent: number }>;
}

/**
 * The 3BV of a board: the fewest clicks that clear it, counted as the number of openings (a connected zone of cells
 * showing 0) plus the safe numbered cells that touch no opening. The standard measure of how hard a board is, so a
 * player's 3BV per second compares games on boards of different luck.
 */
export function threeBv(board: ThreeBvBoard): number {
  const { width, height, cells } = board;
  const total = width * height;
  const inZone = new Uint8Array(total);
  let bv = 0;
  const neighbours = (i: number, visit: (n: number) => void) => {
    const x = i % width;
    const y = (i - x) / width;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        visit(ny * width + nx);
      }
    }
  };
  // Openings: flood each unvisited zero, marking the zero cells and the numbers around them as reached.
  for (let i = 0; i < total; i++) {
    if (cells[i].mine || cells[i].adjacent !== 0 || inZone[i]) continue;
    bv++;
    const stack = [i];
    inZone[i] = 1;
    while (stack.length > 0) {
      const at = stack.pop() as number;
      neighbours(at, (n) => {
        if (cells[n].mine || inZone[n]) return;
        inZone[n] = 1;
        if (cells[n].adjacent === 0) stack.push(n);
      });
    }
  }
  // Numbers no opening reaches each cost one click of their own.
  for (let i = 0; i < total; i++) if (!cells[i].mine && !inZone[i]) bv++;
  return bv;
}

/** The best run of wins and the run in progress, over the outcomes of the started ranked games, oldest first. */
export function streaksOf(outcomes: ReadonlyArray<boolean>): { best: number; current: number } {
  let best = 0;
  let current = 0;
  for (const won of outcomes) {
    current = won ? current + 1 : 0;
    if (current > best) best = current;
  }
  return { best, current };
}

/**
 * The median of the `MEDIAN_OF_BEST` best values, given them best first; null with fewer than `MIN_MEDIAN_GAMES`.
 * The caller sorts (the database does, with a LIMIT), so a long history is never loaded to compute it.
 */
export function medianOfBest(bestFirst: ReadonlyArray<number>): number | null {
  const kept = bestFirst.slice(0, MEDIAN_OF_BEST);
  if (kept.length < MIN_MEDIAN_GAMES) return null;
  const mid = Math.floor(kept.length / 2);
  return kept.length % 2 === 1 ? kept[mid] : (kept[mid - 1] + kept[mid]) / 2;
}

/** The share of the safe cells a lost game opened, as a whole percent below 100 (a game that opened them all is a win). */
export function clearedPercent(cellsOpened: number, board: BoardShape): number {
  const safe = board.width * board.height - board.mineCount;
  if (safe <= 0) return 0;
  return Math.min(99, Math.floor((100 * cellsOpened) / safe));
}

/** What the phone reports of a lost or abandoned game: the facts, never the moves. */
export interface LossFacts {
  durationMs: number;
  cellsOpened: number;
  minesFound: number;
  flagsPlaced: number;
}

/**
 * Why a summary cannot be true of this board, or null when it can. A game that opened every safe cell is a win (the
 * submit's business), more mines found than the board holds is impossible, and a duration past a day is a clock fault.
 */
export function lossFactsFault(facts: LossFacts, board: BoardShape): string | null {
  const safe = board.width * board.height - board.mineCount;
  if (facts.durationMs > MAX_LOSS_DURATION_MS) return 'duration past a day';
  if (facts.cellsOpened >= safe) return 'cells opened reach the whole safe area';
  if (facts.minesFound > board.mineCount) return 'more mines found than the board holds';
  return null;
}

/** The sums over the player's lost-game summaries: what the totals of the player's own screen add to their wins. */
export interface LossAggregate {
  games: number;
  mines: number;
  cells: number;
  flags: number;
  playMs: number;
  /** The best share of a board cleared in a loss, null without one: a record, the one loss figure shown as a best. */
  bestClearedPercent: number | null;
}

/** No lost-game summary yet. */
export const NO_LOSSES: LossAggregate = {
  games: 0,
  mines: 0,
  cells: 0,
  flags: 0,
  playMs: 0,
  bestClearedPercent: null,
};

/**
 * The player's OWN totals: the wins' totals plus the summaries of the ranked games they lost or left. Another member's
 * totals never go through this function: theirs stay the totals of the wins.
 */
export function withLosses(totals: PlayerTotals, losses: LossAggregate): PlayerTotals {
  return {
    ...totals,
    minesFound: totals.minesFound + losses.mines,
    cellsCleared: totals.cellsCleared + losses.cells,
    flagsPlaced: totals.flagsPlaced + losses.flags,
    playTimeMs: totals.playTimeMs + losses.playMs,
  };
}
