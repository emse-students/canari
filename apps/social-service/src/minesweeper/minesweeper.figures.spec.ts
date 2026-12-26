/**
 * THE ARITHMETIC OF THE STATS SCREEN (`minesweeper.figures.ts`, owner 2026-12-26), on plain numbers and on a real
 * seeded board: the 3BV, the streaks, the median of the best ten, and the checks a loss summary must pass.
 */
import { CHALLENGE, createBoard, revealCell } from './engine/game';
import {
  MIN_MEDIAN_GAMES,
  NO_LOSSES,
  clearedPercent,
  lossFactsFault,
  medianOfBest,
  streaksOf,
  threeBv,
  withLosses,
} from './minesweeper.figures';
import { totalsOf } from './minesweeper.player';

const grid = (rows: string[]) => {
  // '*' a mine, digits the adjacent count of a safe cell.
  const height = rows.length;
  const width = rows[0].length;
  const cells = rows
    .join('')
    .split('')
    .map((ch) => ({
      mine: ch === '*',
      adjacent: ch === '*' ? 0 : Number(ch),
    }));
  return { width, height, cells };
};

describe('threeBv', () => {
  it('counts one click per opening and one per numbered cell no opening reaches', () => {
    // One mine in the corner: every zero and the three numbers around the mine are ONE opening.
    expect(threeBv(grid(['0000', '0000', '0011', '001*']))).toBe(1);
    // One opening (its zeros and the numbers touching them) plus two "2" no zero touches: 3BV is 1 + 2.
    expect(threeBv(grid(['001*2', '001*2']))).toBe(3);
  });

  it('is the number of safe cells on a board with no opening at all (every cell is its own click)', () => {
    const board = grid(['1*', '11']);
    expect(threeBv(board)).toBe(3);
  });

  it('measures a real seeded board: between one click and the number of safe cells', () => {
    const board = createBoard(CHALLENGE, '8601e326fcef5ef936a1c69d6ab6ac41', 2);
    revealCell(board, 9, 16);
    const bv = threeBv(board);
    expect(bv).toBeGreaterThan(20);
    expect(bv).toBeLessThan(CHALLENGE.width * CHALLENGE.height - CHALLENGE.mineCount);
  });
});

describe('streaksOf', () => {
  it('reads the best run and the run in progress; a loss ends the current one without touching the best', () => {
    expect(streaksOf([true, true, true, false, true, true])).toEqual({ best: 3, current: 2 });
    expect(streaksOf([true, true, false])).toEqual({ best: 2, current: 0 });
    expect(streaksOf([])).toEqual({ best: 0, current: 0 });
  });

  it('never lowers the best run when more losses follow (a record cannot go down)', () => {
    const before = streaksOf([true, true, true]).best;
    expect(streaksOf([true, true, true, false, false, false]).best).toBe(before);
  });
});

describe('medianOfBest', () => {
  it('is the median of the ten best, null under the minimum number of games', () => {
    expect(medianOfBest([10, 20])).toBeNull();
    expect(MIN_MEDIAN_GAMES).toBe(3);
    expect(medianOfBest([10, 20, 30])).toBe(20);
    expect(medianOfBest([10, 20, 30, 40])).toBe(25);
  });

  it('ignores everything past the ten best: a worse game cannot move it', () => {
    const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(medianOfBest([...ten, 500, 900])).toBe(medianOfBest(ten));
  });
});

describe('a loss summary', () => {
  const board = { width: 18, height: 32, mineCount: 150 };
  const ok = { durationMs: 30_000, cellsOpened: 100, minesFound: 5, flagsPlaced: 9 };

  it('works the share cleared out of the cells opened, below 100 for any loss', () => {
    expect(clearedPercent(213, board)).toBe(50);
    expect(clearedPercent(0, board)).toBe(0);
    expect(clearedPercent(425, board)).toBe(99);
  });

  it('accepts a possible summary and names why it refuses an impossible one', () => {
    expect(lossFactsFault(ok, board)).toBeNull();
    expect(lossFactsFault({ ...ok, cellsOpened: 426 }, board)).toMatch(/whole safe area/);
    expect(lossFactsFault({ ...ok, minesFound: 151 }, board)).toMatch(/more mines/);
    expect(lossFactsFault({ ...ok, durationMs: 86_400_001 }, board)).toMatch(/a day/);
  });
});

describe('withLosses', () => {
  it('adds the summaries to the wins totals for the player, and leaves the replay-only figures alone', () => {
    const wins = totalsOf({
      won: 2,
      counted: 2,
      mines: 300,
      cells: 852,
      playMs: 100_000,
      flags: 9,
      guesses: 1,
      noFlagWins: 1,
      fastestPace: 2.4,
    });
    const own = withLosses(wins, {
      ...NO_LOSSES,
      games: 2,
      mines: 11,
      cells: 200,
      flags: 5,
      playMs: 40_000,
    });
    expect(own).toMatchObject({
      minesFound: 311,
      cellsCleared: 1052,
      flagsPlaced: 14,
      playTimeMs: 140_000,
      guessesSurvived: 1,
      winsWithoutFlag: 1,
      wins: 2,
    });
    expect(withLosses(wins, NO_LOSSES)).toEqual(wins);
  });
});
