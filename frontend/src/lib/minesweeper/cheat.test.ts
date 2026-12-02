import { describe, expect, it } from 'vitest';
import {
  HONEST_ODDS_FLOOR,
  LEAP_LIMIT,
  PACE_LIMIT_MOVES,
  analyse,
  cheatVerdict,
  createCheatWatch,
  leapFault,
  paceFault,
  REGULAR_WINDOW,
  regularityFault,
  watchMove,
  watchReveal,
} from './cheat';
import { CHALLENGE, createBoard, revealCell } from './game';
import { boardFromLayout } from './tutorial/layout';

describe('the pace test', () => {
  const evenly = (count: number, gap: number) => Array.from({ length: count }, (_, i) => i * gap);

  it('lets a fast hand through: twelve moves a second is the limit, not a fault', () => {
    expect(paceFault(evenly(200, 1000 / PACE_LIMIT_MOVES + 1))).toBe(false);
    expect(paceFault(evenly(PACE_LIMIT_MOVES + 1, 84))).toBe(false);
  });

  it('refuses more than twelve moves inside one second, wherever in the game', () => {
    const slow = evenly(30, 400);
    const burst = [...slow, ...evenly(PACE_LIMIT_MOVES + 1, 70).map((t) => t + 12_000)];
    expect(paceFault(burst)).toBe(true);
  });

  it('refuses a loop that opens everything in the same millisecond', () => {
    expect(paceFault(Array.from({ length: 400 }, () => 5))).toBe(true);
  });

  it('has nothing to say about a short game', () => {
    expect(paceFault([0, 1, 2, 3])).toBe(false);
  });
});

describe('the regularity test', () => {
  /** Moves whose gaps average 150 ms, spread by `spread` (0 is a metronome): the golden-ratio sequence. */
  const rhythm = (count: number, spread: number) => {
    let t = 0;
    return Array.from({ length: count }, (_, i) => {
      t += 150 * (1 + spread * (((i * 0.6180339887) % 1) - 0.5) * 2);
      return { t };
    });
  };

  it('refuses a metronome: a program sleeping a fixed time between clicks', () => {
    expect(regularityFault(rhythm(REGULAR_WINDOW + 5, 0))).toBe(true);
  });

  it('refuses a small random jitter on a fixed sleep: a spread of about 6 percent is no hand', () => {
    expect(regularityFault(rhythm(REGULAR_WINDOW + 5, 0.1))).toBe(true);
  });

  it('lets a hand through: gaps spread across a half to one and a half times the mean are not a metronome', () => {
    expect(regularityFault(rhythm(400, 0.5))).toBe(false);
  });

  it('judges nothing before a full window of gaps, and finds an even stretch anywhere in the game', () => {
    expect(regularityFault(rhythm(REGULAR_WINDOW - 1, 0))).toBe(false);
    const irregular = rhythm(80, 0.9);
    const even = rhythm(REGULAR_WINDOW + 5, 0).map((m) => ({ t: m.t + irregular[79].t }));
    expect(regularityFault([...irregular, ...even])).toBe(true);
  });

  it('turns the watch to "regular" as the game goes, the same verdict as on the log', () => {
    const watch = createCheatWatch();
    rhythm(REGULAR_WINDOW + 5, 0).forEach((m, i) => watchMove(watch, m.t, i % 18, 0));
    expect(cheatVerdict(watch)).toBe('regular');
  });
});

describe('the leap test', () => {
  /** Moves `gap` ms apart, alternating between two corners of the 18x32 board. */
  const hops = (count: number, gap: number) =>
    Array.from({ length: count }, (_, i) => ({ x: i % 2 ? 17 : 0, y: i % 2 ? 31 : 0, t: i * gap }));

  it('refuses a game that hops between distant regions faster than a hand, many times', () => {
    expect(leapFault(hops(LEAP_LIMIT + 1, 80))).toBe(true);
  });

  it('lets two thumbs through: a few far hops in a blink are no pattern', () => {
    expect(leapFault(hops(LEAP_LIMIT - 1, 80))).toBe(false);
  });

  it('does not count a slow crossing, nor a fast move that stays close', () => {
    expect(leapFault(hops(200, 400))).toBe(false);
    const near = Array.from({ length: 200 }, (_, i) => ({ x: i % 2, y: 0, t: i * 80 }));
    expect(leapFault(near)).toBe(false);
  });

  it('turns the watch to "leaps" as the game goes, the same count as the log', () => {
    const watch = createCheatWatch();
    hops(LEAP_LIMIT + 1, 80).forEach((m) => watchMove(watch, m.t, m.x, m.y));
    expect(cheatVerdict(watch)).toBe('leaps');
  });
});

describe('what the numbers tell', () => {
  // A 1 with one hidden neighbour is a mine; the 1 beside it has then its mine, so its other cells are safe.
  const board = boardFromLayout(['1#...', '11...', '....#']);
  const at = (x: number, y: number) => y * 5 + x;

  it('tells a mine from a number with one unknown cell, and the cells of a satisfied number safe', () => {
    const told = analyse(board);
    expect(told.oddsOf(at(1, 0))).toBe(1);
    for (const [x, y] of [
      [2, 0],
      [2, 1],
      [0, 2],
      [1, 2],
      [2, 2],
    ])
      expect(told.toldSafe(at(x, y)), `(${x},${y})`).toBe(true);
  });

  it('tells nothing of a cell no number reaches: it is a guess, with the density the numbers leave it', () => {
    const told = analyse(board);
    expect(told.toldSafe(at(4, 0))).toBe(false);
    expect(told.oddsOf(at(4, 0))).toBeGreaterThan(0);
    expect(told.oddsOf(at(4, 0))).toBeLessThan(1);
  });

  it('closes the sum with the mines counter: with every mine found, whatever is left is safe', () => {
    const closed = boardFromLayout(['1#...', '11...', '.....']);
    const told = analyse(closed);
    for (const [x, y] of [
      [4, 0],
      [4, 2],
      [2, 2],
    ])
      expect(told.toldSafe(at(x, y))).toBe(true);
  });

  it('judges a position it cannot make sense of as unknown, never as a guess', () => {
    // A number claims two mines among cells that hold none: a position no real game reaches.
    const broken = boardFromLayout(['0..', '...']);
    broken.cells[0].adjacent = 5;
    expect(analyse(broken).oddsOf(1)).toBeNull();
  });
});

/** The first-click board of a ranked seed, opened by the cells the numbers tell safe, until it is won. */
function honestPlay(seed: string, first: [number, number]) {
  const board = createBoard(CHALLENGE, seed, 2);
  revealCell(board, first[0], first[1]);
  const watch = createCheatWatch();
  let moves = 0;
  while (board.status === 'playing') {
    const told = analyse(board);
    const index = board.cells.findIndex((c, i) => c.state === 'hidden' && told.toldSafe(i));
    if (index < 0) throw new Error(`nothing told safe after ${moves} moves`);
    watchReveal(watch, board, index);
    revealCell(board, index % board.width, Math.floor(index / board.width));
    moves++;
  }
  return { board, watch, moves };
}

describe('the numbers never lie, and they solve what the generator made', () => {
  it.each([
    ['8601e326fcef5ef936a1c69d6ab6ac41', [9, 16]],
    ['deadbeefdeadbeefdeadbeefdeadbeef', [2, 3]],
    ['cafebabecafebabecafebabecafebabe', [15, 28]],
  ] as const)(
    'a game played only on what is told safe is won with no guess: %s',
    (seed, first) => {
      const { board, watch, moves } = honestPlay(seed, [first[0], first[1]]);
      // Never a mine told safe (it would have been lost), and the board is cleared by deduction alone.
      expect(board.status).toBe('won');
      expect(moves).toBeGreaterThan(20);
      expect(watch.guesses).toBe(0);
      expect(cheatVerdict(watch)).toBeNull();
    },
    60_000
  );
});

describe('the verdict', () => {
  /** Every safe cell of the board, in the given order, the way the console loop opened them. */
  function loop(order: 'reading' | 'reverse') {
    const board = createBoard(CHALLENGE, '8601e326fcef5ef936a1c69d6ab6ac41', 2);
    revealCell(board, 9, 16);
    const watch = createCheatWatch();
    const cells = board.cells.map((_, i) => i);
    if (order === 'reverse') cells.reverse();
    for (const i of cells) {
      if (board.cells[i].mine || board.cells[i].state !== 'hidden') continue;
      watchReveal(watch, board, i);
      revealCell(board, i % board.width, Math.floor(i / board.width));
    }
    return { board, watch };
  }

  it('turns to "odds" on a win of safe cells nothing told, in reading order or the reverse', () => {
    for (const order of ['reading', 'reverse'] as const) {
      const { board, watch } = loop(order);
      expect(board.status).toBe('won');
      expect(cheatVerdict(watch), order).toBe('odds');
      expect(Math.exp(watch.logOdds)).toBeLessThan(HONEST_ODDS_FLOOR);
    }
  }, 60_000);

  it('turns to "pace" on a burst, whatever the odds', () => {
    const watch = createCheatWatch();
    for (let i = 0; i <= PACE_LIMIT_MOVES; i++) watchMove(watch, 100 + i, 0, 0);
    expect(cheatVerdict(watch)).toBe('pace');
  });

  it('does not turn to pace on twelve moves in a second', () => {
    const watch = createCheatWatch();
    for (let i = 0; i < PACE_LIMIT_MOVES; i++) watchMove(watch, 100 + i, 0, 0);
    expect(cheatVerdict(watch)).toBeNull();
  });

  it('has no opinion before the mines are placed, or of a cell that is already open', () => {
    const watch = createCheatWatch();
    const fresh = createBoard(CHALLENGE, 'abc', 1);
    watchReveal(watch, fresh, 5);
    expect(watch.guesses).toBe(0);
    const { board } = honestPlay('8601e326fcef5ef936a1c69d6ab6ac41', [9, 16]);
    watchReveal(watch, board, 0);
    expect(watch.guesses).toBe(0);
  }, 60_000);
});
