/**
 * THE SUMMARY OF A LOST OR LEFT RANKED GAME (owner, 2026-12-26; docs/wiki/frontend/modules/minesweeper-stats.md).
 *
 * The server judges a won game from its replay, but of a lost one it only knows that it began. So that the stats screen
 * can count every ranked game, the phone sends a SMALL summary at a loss or an abandon: a duration and three counts,
 * never the moves. Pure, so each figure is tested without a board on screen. The share of the board cleared is worked
 * out by the server from `cellsOpened`, never sent.
 */
import type { MinesweeperBoard } from './game';

/** The event name an owed summary carries in the durable list (`owedDeclares.ts`), next to the declared events. */
export const LOSS_SUMMARY_EVENT = 'loss_summary';

/** What the phone reports of a lost or left ranked game. */
export interface LossSummary {
  /** The game's length in whole milliseconds. */
  durationMs: number;
  /** Safe cells opened. */
  cellsOpened: number;
  /** Mines the player flagged right. */
  minesFound: number;
  /** Flags the player put on the board (lifts are not subtracted). */
  flagsPlaced: number;
}

/**
 * Reads the summary off a board at the end of a game. `flagsPut` is the running count of flags put (a flag set on a
 * hidden cell, and the mines a chord flagged), kept by the game page because the board only holds the flags that stand.
 */
export function lossSummaryOf(
  board: Pick<MinesweeperBoard, 'cells'>,
  flagsPut: number,
  durationMs: number
): LossSummary {
  let cellsOpened = 0;
  let minesFound = 0;
  for (const cell of board.cells) {
    if (cell.mine && cell.state === 'flagged') minesFound++;
    else if (!cell.mine && cell.state === 'revealed') cellsOpened++;
  }
  return {
    durationMs: Math.max(0, Math.round(durationMs)),
    cellsOpened,
    minesFound,
    // A flag lifted after being put still counts in `flagsPut`; the standing ones are a floor for a resumed game.
    flagsPlaced: Math.max(flagsPut, board.cells.filter((c) => c.state === 'flagged').length),
  };
}

/** True when a flag move put a flag on a hidden cell, or a chord flagged more: how the running count grows. */
export function flagsPutBy(flagCountBefore: number, flagCountAfter: number): number {
  return Math.max(0, flagCountAfter - flagCountBefore);
}
