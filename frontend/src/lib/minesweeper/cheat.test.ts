import { describe, expect, it } from 'vitest';
import {
  DOUBLE_TAP_LIMIT,
  GAME_PACE_LIMIT,
  GAME_PACE_MIN_MOVES,
  HONEST_ODDS_FLOOR,
  LEAP_LIMIT,
  PACE_LIMIT_MOVES,
  analyse,
  cheatVerdict,
  chordEffect,
  createCheatWatch,
  doubleTapShare,
  gamePace,
  gapStatsFault,
  gapStatsOf,
  TRAVEL_SLOPE_FLOOR_MS,
  travelSlope,
  SLOPE_GAP_CEILING_MS,
  SLOPE_MIN_FITTED,
  gamePaceFault,
  leapFault,
  paceFault,
  REGULAR_WINDOW,
  SUSTAINED_LIMIT_MOVES,
  rhythmFault,
  sustainedPaceFault,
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

describe('the sustained pace test (owner, 2026-12-09: 899 moves in 93 s)', () => {
  const evenlyEvery = (n: number, gap: number) => Array.from({ length: n }, (_, i) => i * gap);

  it('refuses more than 150 moves in 30 s, a rate no one held in 448 ranked wins', () => {
    expect(sustainedPaceFault(evenlyEvery(SUSTAINED_LIMIT_MOVES + 1, 190))).toBe(true);
    expect(sustainedPaceFault(evenlyEvery(900, 103))).toBe(true);
  });

  it('lets 150 moves in 30 s through, and the fastest hand measured (3.8 a second)', () => {
    expect(sustainedPaceFault(evenlyEvery(SUSTAINED_LIMIT_MOVES + 1, 200))).toBe(false);
    expect(sustainedPaceFault(evenlyEvery(900, 262))).toBe(false);
  });

  it('has nothing to say of a game shorter than the limit', () => {
    expect(sustainedPaceFault(evenlyEvery(100, 20))).toBe(false);
  });

  it('turns the live verdict to "sustained" while the one-second pace stays quiet', () => {
    const watch = createCheatWatch();
    for (let i = 0; i <= SUSTAINED_LIMIT_MOVES; i++) watchMove(watch, i * 150, 0, 0);
    expect(cheatVerdict(watch)).toBe('sustained');
  });
});

describe('the whole-game pace test (owner, 2026-12-10)', () => {
  /** `n` move times, evenly spread, the last at `lastMs`. */
  const spread = (n: number, lastMs: number) =>
    Array.from({ length: n }, (_, i) => Math.round((i * lastMs) / (n - 1)));

  it('refuses a game over 3.5 moves a second, and lets exactly 3.5 through', () => {
    expect(GAME_PACE_LIMIT).toBe(3.5);
    // 350 moves, the last at 100 s: exactly 3.5 a second.
    expect(gamePace(spread(350, 100_000))).toBeCloseTo(3.5, 9);
    expect(gamePaceFault(spread(350, 100_000))).toBe(false);
    expect(gamePaceFault(spread(350, 99_990))).toBe(true);
  });

  it('has nothing to say of a game under 100 moves, whatever its pace', () => {
    expect(gamePace(spread(GAME_PACE_MIN_MOVES - 1, 9_000))).toBeNull();
    expect(gamePaceFault(spread(GAME_PACE_MIN_MOVES - 1, 9_000))).toBe(false);
    expect(gamePaceFault(spread(GAME_PACE_MIN_MOVES, 9_000))).toBe(true);
  });

  it('turns the live verdict to "game_pace" on the winning move only: a stretch of fast play is no whole game', () => {
    const watch = createCheatWatch();
    // 4 a second for 100 s: never 12 in a second, never 150 in 30 s.
    for (const t of spread(401, 100_000)) watchMove(watch, t, 0, 0);
    expect(cheatVerdict(watch, true)).toBe('game_pace');
    expect(cheatVerdict(watch)).not.toBe('game_pace');
  });
});

describe('double taps and the slope of time on distance (owner, 2026-12-11)', () => {
  /** 101 moves along a row, one cell apart, 300 ms apart, the gaps listed in `fast` made in `fastMs`. */
  const row = (fast: number[], fastMs: number) => {
    let t = 0;
    return Array.from({ length: 101 }, (_, i) => {
      t += i === 0 ? 0 : fast.includes(i) ? fastMs : 300;
      return { x: i % 2, y: Math.floor(i / 2) % 40, t };
    });
  };

  it('refuses more than 2% of the gaps under 50 ms between different cells, and lets 2% through', () => {
    expect(DOUBLE_TAP_LIMIT).toBe(0.02);
    const two = gapStatsOf(row([10, 20], 49));
    expect(doubleTapShare(two)).toBeCloseTo(0.02, 9);
    expect(gapStatsFault(two)).not.toBe('double_taps');
    expect(gapStatsFault(gapStatsOf(row([10, 20, 30], 49)))).toBe('double_taps');
  });

  it('counts neither a gap of 50 ms nor a tap on the same cell', () => {
    expect(gapStatsOf(row([10, 20, 30], 50)).doubleTaps).toBe(0);
    const twice = gapStatsOf([
      { x: 3, y: 3, t: 0 },
      { x: 3, y: 3, t: 10 },
    ]);
    expect(twice.doubleTaps).toBe(0);
  });

  /** 101 moves alternating 1 and 2 cells apart, the gaps `base` and `base + slope`. */
  const sloped = (base: number, slope: number) => {
    let t = 0;
    let x = 0;
    return Array.from({ length: 101 }, (_, i) => {
      const d = i % 2 ? 1 : 2;
      if (i > 0) {
        x += d;
        t += d === 1 ? base : base + slope;
      }
      return { x, y: 0, t };
    });
  };

  it('reads the least-squares slope and intercept, and refuses under 100 ms a cell', () => {
    expect(TRAVEL_SLOPE_FLOOR_MS).toBe(100);
    const line = travelSlope(gapStatsOf(sloped(300, 100)))!;
    expect(line.slope).toBeCloseTo(100, 6);
    expect(line.intercept).toBeCloseTo(200, 6);
    expect(gapStatsFault(gapStatsOf(sloped(300, 100)))).toBeNull();
    expect(gapStatsFault(gapStatsOf(sloped(300, 99)))).toBe('travel_slope');
  });

  it('leaves a pause out of the slope: an honest win idle for hours is no cheat (2026-12-19)', () => {
    expect(SLOPE_GAP_CEILING_MS).toBe(10_000);
    // An honest 110 ms a cell line, with a 20 minute pause before every tenth move: unread, the slope stays 110.
    const paused = sloped(300, 110).map((m, i) => ({
      ...m,
      t: m.t + Math.floor(i / 10) * 1_200_000,
    }));
    expect(travelSlope(gapStatsOf(paused))!.slope).toBeCloseTo(110, 6);
    expect(gapStatsFault(gapStatsOf(paused))).toBeNull();
    // A pause does not hide a cheat: the gaps that are read are still too flat.
    const cheat = sloped(300, 99).map((m, i) => ({
      ...m,
      t: m.t + Math.floor(i / 10) * 1_200_000,
    }));
    expect(gapStatsFault(gapStatsOf(cheat))).toBe('travel_slope');
  });

  it('reads no slope when pauses leave fewer read gaps than SLOPE_MIN_FITTED (2026-12-19)', () => {
    expect(SLOPE_MIN_FITTED).toBe(50);
    // 101 moves, every gap after the 40th over the ceiling: 40 read points are too few for a line.
    const mostlyPaused = sloped(300, 99).map((m, i) => ({
      ...m,
      t: m.t + Math.max(0, i - 40) * 20_000,
    }));
    expect(travelSlope(gapStatsOf(mostlyPaused))).toBeNull();
  });

  it('says nothing of a game under 100 moves, nor of one whose moves are all as far apart', () => {
    expect(travelSlope(gapStatsOf(sloped(300, 10).slice(0, 99)))).toBeNull();
    expect(doubleTapShare(gapStatsOf(row([1, 2, 3], 10).slice(0, 99)))).toBeNull();
    const straight = Array.from({ length: 101 }, (_, i) => ({ x: i, y: 0, t: i * 300 }));
    expect(travelSlope(gapStatsOf(straight))).toBeNull();
  });

  it('turns the live verdict on the winning move only', () => {
    // Gaps of 200-600 ms drawn by an LCG (never a regular or periodic rhythm), 10 ms more a cell of distance.
    const watch = createCheatWatch();
    let state = 99;
    let t = 0;
    let x = 0;
    for (let i = 0; i <= 100; i++) {
      state = (state * 1664525 + 1013904223) % 4294967296;
      const d = i % 2 ? 1 : 2;
      if (i > 0) {
        x += d;
        t += 200 + Math.floor((state / 4294967296) * 400) + 10 * d;
      }
      watchMove(watch, t, x, 0);
    }
    expect(cheatVerdict(watch, true)).toBe('travel_slope');
    expect(cheatVerdict(watch)).toBeNull();
  });
});

describe('the rhythm tests', () => {
  /** A deterministic standard normal, so no run differs from another. */
  let seed = 4242;
  const noise = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    const u = (seed + 1) / 4294967297;
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return Math.sqrt(-2 * Math.log(u)) * Math.cos((2 * Math.PI * (seed + 1)) / 4294967297);
  };
  /** Moves whose gap `i` is `gap(i)` ms. */
  const rhythm = (count: number, gap: (i: number) => number) => {
    let t = 0;
    return Array.from({ length: count + 1 }, (_, i) => ({ t: i === 0 ? 0 : (t += gap(i - 1)) }));
  };

  it('refuses a metronome, and a fixed sleep with a small random jitter: the spread is too narrow', () => {
    expect(rhythmFault(rhythm(REGULAR_WINDOW + 5, () => 150))).toBe('regular');
    expect(rhythmFault(rhythm(REGULAR_WINDOW + 5, () => 150 * (1 + 0.05 * noise())))).toBe(
      'regular'
    );
  });

  it('lets a hand through: heavy-tailed gaps, bursts and pauses, are neither narrow nor periodic', () => {
    // Independent log-normal draws: the shape of a hand's gaps, with no rhythm in them.
    expect(rhythmFault(rhythm(600, () => Math.exp(Math.log(300) + noise())))).toBeNull();
  });

  it('refuses alternating a slow and a fast gap - the spread cannot see it, the series does', () => {
    const alternating = rhythm(300, (i) => (i % 2 ? 400 : 80) * (1 + 0.2 * noise()));
    expect(rhythmFault(alternating)).toBe('periodic');
    // Even drowned in 40 percent noise: the strongest line is still the period of two.
    expect(rhythmFault(rhythm(300, (i) => (i % 2 ? 400 : 80) * (1 + 0.4 * noise())))).toBe(
      'periodic'
    );
  });

  it('refuses a cycle of five gaps and a slow breathing of the pace: any one frequency, however noisy', () => {
    const cycle = [100, 100, 100, 900, 250];
    expect(rhythmFault(rhythm(300, (i) => cycle[i % 5] * (1 + 0.15 * noise())))).toBe('periodic');
    const breathing = rhythm(300, (i) => 250 * (1 + 0.8 * Math.sin((2 * Math.PI * i) / 40)));
    expect(rhythmFault(breathing)).toBe('periodic');
  });

  it('judges nothing before a full window of gaps, and finds the rhythm anywhere in the game', () => {
    expect(rhythmFault(rhythm(REGULAR_WINDOW - 1, () => 150))).toBeNull();
    const human = rhythm(80, () => Math.exp(Math.log(300) + noise()));
    const bot = rhythm(300, (i) => (i % 2 ? 400 : 80));
    const lastHuman = human[human.length - 1].t;
    expect(rhythmFault([...human, ...bot.map((m) => ({ t: m.t + lastHuman }))])).not.toBeNull();
  });

  it('turns the watch to "regular" or "periodic" as the game goes, the same verdict as on the log', () => {
    const regular = createCheatWatch();
    rhythm(REGULAR_WINDOW + 5, () => 150).forEach((m, i) => watchMove(regular, m.t, i % 18, 0));
    expect(cheatVerdict(regular)).toBe('regular');
    const periodic = createCheatWatch();
    rhythm(300, (i) => (i % 2 ? 400 : 80) * (1 + 0.2 * noise())).forEach((m, i) =>
      watchMove(periodic, m.t, i % 18, 0)
    );
    expect(cheatVerdict(periodic)).toBe('periodic');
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

  it('has no opinion before the mines are placed, or of an open cell whose chord opens nothing', () => {
    const watch = createCheatWatch();
    const fresh = createBoard(CHALLENGE, 'abc', 1);
    watchReveal(watch, fresh, 5);
    expect(watch.guesses).toBe(0);
    const { board } = honestPlay('8601e326fcef5ef936a1c69d6ab6ac41', [9, 16]);
    watchReveal(watch, board, 0);
    expect(watch.guesses).toBe(0);
  }, 60_000);
});

describe('a chord is judged like the digs it makes (owner, 2026-12-10)', () => {
  it('names what a reveal on an open cell does, as the game does it', () => {
    // The 1 in the corner has its flag: a chord opens its two hidden neighbours.
    const board = boardFromLayout(['1.', 'F.']);
    expect(chordEffect(board, 0)).toEqual({ kind: 'opens', opens: [1, 3] });
    expect(chordEffect(board, 1)).toBeNull();
    // A 1 whose only hidden neighbour is its mine: the chord flags it.
    expect(chordEffect(boardFromLayout(['1#', '11']), 0)).toEqual({ kind: 'flags', placed: 1 });
    // A blank, or a number that can neither open nor flag, does nothing.
    expect(chordEffect(boardFromLayout(['0.', '..']), 0)).toEqual({ kind: 'none' });
    expect(chordEffect(boardFromLayout(['1#', '..']), 0)).toEqual({ kind: 'none' });
  });

  it('adds the odds of every cell a chord opens that the numbers could not tell safe', () => {
    // The flag is on the mine, but no number says so: each cell the chord opens was a one-in-three mine.
    const board = boardFromLayout(['1.', 'F.']);
    const watch = createCheatWatch();
    watchReveal(watch, board, 0);
    expect(watch.guesses).toBe(2);
    expect(watch.logOdds).toBeCloseTo(2 * Math.log(2 / 3), 9);
    // Enough such chords and the win is no luck.
    for (let i = 0; i < 20; i++) watchReveal(watch, board, 0);
    expect(cheatVerdict(watch)).toBe('odds');
  });

  it('adds nothing for a chord on a deduced flag: every cell it opens is told safe', () => {
    // The lower 1 has only the corner left, so the corner is a mine and the upper 1 is satisfied.
    const board = boardFromLayout(['F1.', '11.']);
    expect(chordEffect(board, 1)).toEqual({ kind: 'opens', opens: [2, 5] });
    const watch = createCheatWatch();
    watchReveal(watch, board, 1);
    expect(watch.guesses).toBe(0);
  });
});
