import { describe, expect, it } from 'vitest';
import { chordsOnPress } from './chordOnPress';
import type { MinesweeperBoard } from './game';

function board(over: Partial<MinesweeperBoard> = {}, cell = {}): MinesweeperBoard {
  return {
    status: 'playing',
    minesPlaced: true,
    cells: [{ state: 'revealed', adjacent: 2, mine: false, ...cell }],
    ...over,
  } as unknown as MinesweeperBoard;
}

describe('chordsOnPress', () => {
  it('chords a revealed number at once when the whole board is in view', () => {
    expect(chordsOnPress(board(), 0, 1, 1)).toBe(true);
  });
  it('waits when zoomed in, where the touch may start a pan', () => {
    expect(chordsOnPress(board(), 0, 2, 1)).toBe(false);
  });
  it('never acts on a hidden cell, an empty cell, or before the mines exist', () => {
    expect(chordsOnPress(board({}, { state: 'hidden' }), 0, 1, 1)).toBe(false);
    expect(chordsOnPress(board({}, { adjacent: 0 }), 0, 1, 1)).toBe(false);
    expect(chordsOnPress(board({ minesPlaced: false }), 0, 1, 1)).toBe(false);
  });
  it('never acts once the game is over', () => {
    expect(chordsOnPress(board({ status: 'won' }), 0, 1, 1)).toBe(false);
  });
});
