import { describe, expect, it } from 'vitest';
import { revealCell } from './game';
import { boardFromLayout } from './tutorial/layout';
import { springTrap } from './trap';

/** A layout from a mask: `o` is an open cell whose number is computed, the rest as in `boardFromLayout`. */
function layoutOf(mask: string[]): string[] {
  const at = (x: number, y: number) => mask[y]?.[x] === '#';
  return mask.map((row, y) =>
    [...row]
      .map((ch, x) => {
        if (ch !== 'o') return ch;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && at(x + dx, y + dy)) n++;
        return String(n);
      })
      .join('')
  );
}

describe('the trap', () => {
  it('puts a mine under the cell and takes one that no open number touches', () => {
    // Open numbers on the left, a mine among them, and another mine far from every number.
    const board = boardFromLayout(layoutOf(['ooo..', 'oo#..', 'ooo..', '.....', '....#']));
    const minesBefore = board.cells.filter((c) => c.mine).length;
    const numbers = board.cells.map((c) => (c.state === 'revealed' ? c.adjacent : null));

    expect(springTrap(board, 4)).toBe(true); // (4,0): no open number around

    expect(board.cells.filter((c) => c.mine)).toHaveLength(minesBefore);
    expect(board.cells[4].mine).toBe(true);
    expect(board.cells[4 * 5 + 4].mine).toBe(false); // the donor
    // No number the player could read moved.
    board.cells.forEach((c, i) => {
      if (numbers[i] !== null) expect(c.adjacent).toBe(numbers[i]);
    });
  });

  it('keeps every number right for the mines the board now holds', () => {
    const board = boardFromLayout(layoutOf(['oooo.', 'oooo.', 'ooo.#', 'ooo#.', '.....']));
    springTrap(board, 4 * 5 + 1);
    board.cells.forEach((cell, i) => {
      if (cell.mine) return;
      const x = i % 5;
      const y = Math.floor(i / 5);
      let mines = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if ((dx || dy) && nx >= 0 && ny >= 0 && nx < 5 && ny < 5 && board.cells[ny * 5 + nx].mine)
            mines++;
        }
      expect(cell.adjacent).toBe(mines);
    });
  });

  it('turns the next reveal into a lost game, like any mine', () => {
    const board = boardFromLayout(layoutOf(['ooo..', 'oo#..', 'ooo..', '.....', '....#']));
    springTrap(board, 3 * 5 + 3);
    revealCell(board, 3, 3);
    expect(board.status).toBe('lost');
  });

  it('changes nothing when the cell is open, is a mine, or no hidden mine is left to take', () => {
    const board = boardFromLayout(layoutOf(['ooo..', 'oo#..', 'ooo..']));
    expect(springTrap(board, 0)).toBe(false); // open
    expect(springTrap(board, 1 * 5 + 2)).toBe(false); // a mine
    const none = boardFromLayout(['000', '.00']);
    expect(springTrap(none, 3)).toBe(false);
  });
});
