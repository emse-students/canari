/**
 * THE SUMMARY OF A LOST OR LEFT GAME (owner, 2026-12-26): what the phone reads off the board - cells opened, mines
 * flagged right, flags put - and never the moves.
 */
import { describe, expect, it } from 'vitest';
import { flagsPutBy, lossSummaryOf } from './lossSummary';
import type { CellState } from './game';

const cell = (mine: boolean, state: CellState) => ({ mine, adjacent: 0, state });

describe('lossSummaryOf', () => {
  it('counts the safe cells opened and the mines flagged right, not the mine that was hit or a wrong flag', () => {
    const cells = [
      cell(false, 'revealed'),
      cell(false, 'revealed'),
      cell(false, 'hidden'),
      cell(true, 'flagged'),
      cell(true, 'revealed'), // the mine that ended the game
      cell(false, 'flagged'), // a wrong flag
    ];
    expect(lossSummaryOf({ cells }, 0, 41_250.4)).toEqual({
      durationMs: 41_250,
      cellsOpened: 2,
      minesFound: 1,
      flagsPlaced: 2,
    });
  });

  it('keeps the running count of flags put when it is above the flags that stand (a lifted flag still counted)', () => {
    const cells = [cell(true, 'flagged'), cell(false, 'hidden')];
    expect(lossSummaryOf({ cells }, 5, 1000).flagsPlaced).toBe(5);
  });

  it('never reports a negative duration', () => {
    expect(lossSummaryOf({ cells: [] }, 0, -3).durationMs).toBe(0);
  });
});

describe('flagsPutBy', () => {
  it('counts the flags a chord added and ignores a lift', () => {
    expect(flagsPutBy(2, 5)).toBe(3);
    expect(flagsPutBy(5, 4)).toBe(0);
  });
});
