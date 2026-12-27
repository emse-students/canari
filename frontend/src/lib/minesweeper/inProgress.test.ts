// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBoard, revealCell, toggleFlag } from './game';
import {
  IN_PROGRESS_MAX_AGE_MS,
  clearInProgress,
  decodeCells,
  encodeCells,
  loadInProgress,
  restoreBoard,
  saveInProgress,
  snapshotGame,
} from './inProgress';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

const USER = 'user-a';
const NOW = 1_800_000_000_000;

function playedBoard() {
  const board = createBoard({ width: 9, height: 9, mineCount: 10 }, 'seed-1', 1);
  revealCell(board, 4, 4);
  const hidden = board.cells.findIndex((c) => c.state === 'hidden');
  toggleFlag(board, hidden % 9, Math.floor(hidden / 9));
  return board;
}

function snap(overrides: Partial<Parameters<typeof snapshotGame>[1]> = {}) {
  return snapshotGame(playedBoard(), {
    moves: [
      { type: 'reveal', x: 4, y: 4, t: 0 },
      { type: 'flag', x: 0, y: 0, t: 900 },
    ],
    challengeId: 'c1',
    challengeUntil: NOW + 60_000,
    rankedMode: true,
    startedAtMs: NOW - 5000,
    nowMs: NOW,
    ...overrides,
  });
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('cell encoding', () => {
  it('round-trips every state, mine and count', () => {
    const board = playedBoard();
    expect(decodeCells(encodeCells(board.cells))).toEqual(board.cells);
  });
  it('refuses a character outside its alphabet', () => {
    expect(decodeCells('0~')).toBeNull();
  });
});

describe('restoreBoard', () => {
  it('rebuilds the board that was played, mines placed, counts derived', () => {
    const board = playedBoard();
    const back = restoreBoard(snap())!;
    expect(back.cells).toEqual(board.cells);
    expect(back.minesPlaced).toBe(true);
    expect(back.status).toBe('playing');
    expect(back.revealedCount).toBe(board.revealedCount);
    expect(back.flagCount).toBe(board.flagCount);
    expect(back.seed).toBe('seed-1');
  });
  it('drops a record whose size does not match its cells, and says so', () => {
    expect(restoreBoard({ ...snap(), width: 10 })).toBeNull();
    expect(console.error).toHaveBeenCalled();
  });
  it('drops a record with the wrong number of mines', () => {
    expect(restoreBoard({ ...snap(), mineCount: 3 })).toBeNull();
  });
});

describe('save and load', () => {
  it('reads back what was written', () => {
    saveInProgress(USER, snap());
    expect(loadInProgress(USER, NOW)).toEqual(snap());
  });
  it('is per account', () => {
    saveInProgress(USER, snap());
    expect(loadInProgress('user-b', NOW)).toBeNull();
  });
  it('drops a ranked game whose challenge has expired', () => {
    saveInProgress(USER, snap());
    expect(loadInProgress(USER, NOW + 61_000)).toBeNull();
    expect(localStorage.getItem(ACCOUNT_KEY.minesweeperInProgress(USER))).toBeNull();
  });
  it('drops an unranked game after a day', () => {
    saveInProgress(USER, snap({ rankedMode: false, challengeId: null, challengeUntil: null }));
    expect(loadInProgress(USER, NOW + IN_PROGRESS_MAX_AGE_MS - 1)).not.toBeNull();
    expect(loadInProgress(USER, NOW + IN_PROGRESS_MAX_AGE_MS + 1)).toBeNull();
  });
  it('drops a corrupt record and logs it', () => {
    localStorage.setItem(ACCOUNT_KEY.minesweeperInProgress(USER), '{nope');
    expect(loadInProgress(USER, NOW)).toBeNull();
    expect(console.error).toHaveBeenCalled();
  });
  it('drops a record with an unknown shape', () => {
    localStorage.setItem(ACCOUNT_KEY.minesweeperInProgress(USER), JSON.stringify({ v: 1 }));
    expect(loadInProgress(USER, NOW)).toBeNull();
  });
  it('clear forgets it', () => {
    saveInProgress(USER, snap());
    clearInProgress(USER);
    expect(loadInProgress(USER, NOW)).toBeNull();
  });
  it('logs a write that fails instead of throwing', () => {
    vi.stubGlobal('localStorage', {
      setItem: () => {
        throw new Error('quota');
      },
    });
    expect(() => saveInProgress(USER, snap())).not.toThrow();
    expect(console.error).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
