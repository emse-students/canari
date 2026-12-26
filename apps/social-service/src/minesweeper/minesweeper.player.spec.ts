/**
 * The pure part of a player's profile (`minesweeper.player.ts`): the facts a replay leaves, against a KNOWN log, and the
 * shape of the answer for the player and for everybody else (owner, 2026-12-17).
 */
import { CHALLENGE, createBoard, revealCell } from './engine/game';
import { threeBv } from './minesweeper.figures';
import { honestWin } from './honest-play.it-fixture';
import {
  replayFacts,
  shapeProfile,
  totalsOf,
  type BoardOfWin,
  type RankedRecord,
} from './minesweeper.player';
import type { TimedMove } from './minesweeper.timings';

const SEED = '8601e326fcef5ef936a1c69d6ab6ac41';
const BOARD: BoardOfWin = {
  seed: SEED,
  width: CHALLENGE.width,
  height: CHALLENGE.height,
  mineCount: CHALLENGE.mineCount,
  generatorVersion: 2,
};

describe('replayFacts', () => {
  const honest = honestWin(SEED, 2, [9, 16]);

  it('reads an honest log with no flag: no flag put, none acted on, no guess', () => {
    expect(replayFacts(BOARD, honest)).toMatchObject({
      guessCount: 0,
      flagActions: 0,
      flagsPlaced: 0,
      wrongFlags: 0,
    });
  });

  it('counts a flag SET and not a flag LIFTED: set, lift, set again is two put, three acted on', () => {
    const board = createBoard(CHALLENGE, SEED, 2);
    revealCell(board, 9, 16);
    const i = board.cells.findIndex((c) => c.mine && c.state === 'hidden');
    const [x, y] = [i % board.width, Math.floor(i / board.width)];
    const flags: TimedMove[] = [
      { type: 'flag', x, y, t: 1 },
      { type: 'flag', x, y, t: 2 },
      { type: 'flag', x, y, t: 3 },
    ];
    // The flags sit right after the first dig, then the honest game goes on from the second move.
    const log = [honest[0], ...flags, ...honest.slice(1)];
    const facts = replayFacts(BOARD, log);
    expect(facts).toMatchObject({ flagsPlaced: 2, flagActions: 3, wrongFlags: 0 });
  });

  it('a flag on a safe cell is put (and wrong, even if lifted after); a flag on an open cell is not put', () => {
    const board = createBoard(CHALLENGE, SEED, 2);
    revealCell(board, 9, 16);
    const safe = board.cells.findIndex((c) => !c.mine && c.state === 'hidden');
    const open = board.cells.findIndex((c) => c.state === 'revealed');
    const at = (n: number) => ({ x: n % board.width, y: Math.floor(n / board.width) });
    const log = [
      honest[0],
      { type: 'flag' as const, ...at(safe), t: 1 },
      { type: 'flag' as const, ...at(open), t: 2 },
      { type: 'flag' as const, ...at(safe), t: 3 },
      ...honest.slice(1),
    ];
    expect(replayFacts(BOARD, log)).toMatchObject({
      flagsPlaced: 1,
      wrongFlags: 1,
      flagActions: 3,
    });
  });

  it("reads the board's 3BV from the replay, the one a board measured after the first dig has", () => {
    const board = createBoard(CHALLENGE, SEED, 2);
    revealCell(board, 9, 16);
    const facts = replayFacts(BOARD, honest);
    expect(facts?.bbbv).toBe(threeBv(board));
    expect(facts?.bbbv).toBeGreaterThan(0);
  });

  it('is null for a log that no longer replays to a win', () => {
    expect(replayFacts(BOARD, honest.slice(0, 3))).toBeNull();
  });
});

describe('totalsOf and shapeProfile', () => {
  const record: RankedRecord = {
    won: 3,
    bestMs: 100_000,
    rank: 2,
    firstMs: 200_000,
    bestRank: 1,
    promo: 2026,
    promoRank: 1,
    recent: [],
  };
  const totals = totalsOf({
    won: 3,
    counted: 2,
    mines: 450,
    cells: 1_000,
    playMs: 600_000,
    flags: 12,
    guesses: 4,
    noFlagWins: 1,
    fastestPace: 2.7449,
  });

  it('rounds the pace to one decimal and keeps the coverage next to the totals', () => {
    expect(totals).toMatchObject({
      countedWins: 2,
      wins: 3,
      fastestPace: 2.7,
      playTimeMs: 600_000,
    });
  });

  it('gives the player their games played, lost and rate, and another member NOT ONE KEY of them', () => {
    const records = { bestStreak: 4, bestBbbvPerSec: 3.2 };
    const figures = {
      currentStreak: 2,
      medianBestMs: 90_000,
      medianBestBbbvPerSec: 3,
      cleanestWinPercent: 95,
      bestLossClearedPercent: 80,
    };
    const losses = { played: 9, lost: 6, winRate: 1 / 3 };
    const own = shapeProfile(record, totals, true, records, losses, figures);
    expect(own).toMatchObject({ visible: true, self: true, played: 9, lost: 6, own: figures });
    const other = shapeProfile(record, totals, false, records, losses, figures);
    expect(other).toMatchObject({ visible: true, self: false, won: 3, records });
    for (const key of ['played', 'lost', 'winRate', 'own']) {
      expect(Object.keys(other)).not.toContain(key);
    }
    expect(JSON.stringify(other)).not.toMatch(/lost|played|winRate|bestLoss|median/i);
  });
});
