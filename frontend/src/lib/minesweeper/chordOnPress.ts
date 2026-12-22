import type { MinesweeperBoard } from './game';

/**
 * Whether a press on cell `i` chords at once (owner, 2026-12-19): a revealed number of a game in play, with the view
 * showing the whole board. Zoomed in, a finger on a number may be the start of a pan, so the chord waits for the
 * release as before.
 */
export function chordsOnPress(
  board: MinesweeperBoard,
  i: number,
  scale: number,
  fitScale: number
): boolean {
  const cell = board.cells[i];
  return (
    board.status === 'playing' &&
    board.minesPlaced &&
    !!cell &&
    cell.state === 'revealed' &&
    cell.adjacent > 0 &&
    scale <= fitScale * 1.05
  );
}
