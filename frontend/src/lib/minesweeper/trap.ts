import type { MinesweeperBoard } from './game';

/**
 * THE TRAP (owner, 2026-12-02: *"si on detecte une triche, on place une bombe sous le dernier clic et on met
 * a jour la board sans que la personne s'en rende compte"*). When a ranked game is judged a cheat
 * (`cheat.ts`), the cell about to be opened gets a mine - taken from a hidden mine no open number touches, so
 * the mines count stays right and no number elsewhere on the screen changes - and the numbers around the two
 * cells are recomputed (those beside the cell itself change as it explodes). The reveal then does what any reveal of a mine does: the game is lost, the way an unlucky
 * player loses, and nothing is submitted.
 *
 * It is a deterrent, not a lock: the client's code is the cheater's to read. The server judges the same
 * evidence on the log it receives (`minesweeper.service.ts`), which is what holds when the client is patched.
 */

/** The eight neighbours of a cell index, in bounds. */
function around(board: MinesweeperBoard, i: number): number[] {
  const x = i % board.width;
  const y = Math.floor(i / board.width);
  const out: number[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      if ((dx || dy) && nx >= 0 && ny >= 0 && nx < board.width && ny < board.height)
        out.push(ny * board.width + nx);
    }
  }
  return out;
}

/**
 * Puts a mine under `index` (a hidden safe cell) by moving one from elsewhere. Returns false, and changes
 * nothing, when there is no hidden mine to take: the board is then left as it is.
 */
export function springTrap(board: MinesweeperBoard, index: number): boolean {
  const cells = board.cells;
  if (cells[index].state !== 'hidden' || cells[index].mine) return false;
  const hiddenMines: number[] = [];
  for (let i = 0; i < cells.length; i++)
    if (i !== index && cells[i].mine && cells[i].state === 'hidden') hiddenMines.push(i);
  // The best donor changes no number the player can read: none of its neighbours is open.
  const unseen = hiddenMines.filter((i) =>
    around(board, i).every((n) => cells[n].state !== 'revealed')
  );
  const donor = unseen.length > 0 ? unseen[unseen.length - 1] : hiddenMines[hiddenMines.length - 1];
  if (donor === undefined) return false;

  cells[donor].mine = false;
  cells[index].mine = true;
  const affected = new Set<number>([
    donor,
    index,
    ...around(board, donor),
    ...around(board, index),
  ]);
  for (const i of affected) {
    cells[i].adjacent = cells[i].mine ? 0 : around(board, i).filter((n) => cells[n].mine).length;
  }
  return true;
}
