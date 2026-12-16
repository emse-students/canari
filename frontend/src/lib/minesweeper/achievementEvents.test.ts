import { describe, expect, it } from 'vitest';
import { CELL_CLICKS_EVENT, lossEvents, noteCellClick, safeCellsLeft } from './achievementEvents';

describe('the events the phone owes', () => {
  it('fires the cell-tap event once, on the hundredth tap of the same cell', () => {
    const counts = new Map<number, number>();
    let fired = 0;
    for (let i = 0; i < CELL_CLICKS_EVENT + 20; i++) if (noteCellClick(counts, 7)) fired++;
    expect(fired).toBe(1);
  });

  it('counts each cell on its own', () => {
    const counts = new Map<number, number>();
    for (let i = 0; i < CELL_CLICKS_EVENT - 1; i++) noteCellClick(counts, 1);
    expect(noteCellClick(counts, 2)).toBe(false);
    expect(noteCellClick(counts, 1)).toBe(true);
  });

  it('counts the safe cells still to clear', () => {
    const cell = (mine: boolean, state: 'hidden' | 'revealed' | 'flagged') =>
      ({ mine, state, adjacent: 0 }) as never;
    const board = {
      cells: [
        cell(true, 'hidden'),
        cell(false, 'revealed'),
        cell(false, 'flagged'),
        cell(false, 'hidden'),
      ],
    };
    expect(safeCellsLeft(board)).toBe(2);
  });

  it('owes the second-move event only to a loss on the second reveal', () => {
    expect(lossEvents({ trapped: false, reveals: 2, safeLeftBeforeDig: 40 })).toEqual([
      'mine_on_second_move',
    ]);
    expect(lossEvents({ trapped: false, reveals: 3, safeLeftBeforeDig: 40 })).toEqual([]);
    expect(lossEvents({ trapped: false, reveals: 1, safeLeftBeforeDig: 40 })).toEqual([]);
  });

  it('owes the last-safe-cell event only when exactly one safe cell was left', () => {
    expect(lossEvents({ trapped: false, reveals: 30, safeLeftBeforeDig: 1 })).toEqual([
      'one_safe_cell_loss',
    ]);
    expect(lossEvents({ trapped: false, reveals: 30, safeLeftBeforeDig: 2 })).toEqual([]);
    expect(lossEvents({ trapped: false, reveals: 30, safeLeftBeforeDig: 0 })).toEqual([]);
  });

  it('owes a trapped game the trap and nothing else', () => {
    expect(lossEvents({ trapped: true, reveals: 2, safeLeftBeforeDig: 1 })).toEqual(['cheat_trap']);
  });
});
