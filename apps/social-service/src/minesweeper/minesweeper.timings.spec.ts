/**
 * MINESWEEPER MOVE TIMINGS (owner, 2026-11-17): every dig and flag carries the moment it was made, and
 * the log must end where the game did.
 *
 * What these cases are built to catch: a log whose clock does not start at the first dig, one that
 * runs backwards, and one whose last move is not the claimed game length - each of which is no record
 * of one play of one game, and would make the replay a moderator watches meaningless.
 */
import {
  gapShape,
  gapTailShare,
  implausiblePace,
  medianGapMs,
  timingsFault,
  travelRho,
  TRAVEL_MIN_MOVES,
  witnessedStart,
  WITNESS_SLACK_MS,
  type TimedMove,
} from './minesweeper.timings';

const at = (...times: number[]): TimedMove[] =>
  times.map((t, i) => ({ type: i % 2 === 0 ? 'reveal' : 'flag', x: i, y: 0, t }));

describe('timingsFault', () => {
  it('accepts a log that starts at 0, only moves forward and ends at the claimed length', () => {
    expect(timingsFault(at(0, 400, 1_250, 9_000), 9_000)).toBeNull();
  });

  it('accepts two moves in the same millisecond: a double event is not a fault', () => {
    expect(timingsFault(at(0, 500, 500, 900), 900)).toBeNull();
  });

  it('accepts a game of one move: the first dig can be the whole win', () => {
    expect(timingsFault(at(0), 0)).toBeNull();
  });

  it.each([
    ['an empty log', [], 0],
    ['a first move after the clock started', [10, 500, 900], 900],
  ])('refuses %s as timings_start', (_name, times, claimed) => {
    expect(timingsFault(at(...times), claimed)).toBe('timings_start');
  });

  it('refuses a move that precedes the one before it as timings_order', () => {
    expect(timingsFault(at(0, 900, 400, 1_000), 1_000)).toBe('timings_order');
  });

  it.each([
    ['shorter than the game', 5_000],
    ['longer than the game', 9_500],
  ])('refuses a log that ends %s as timings_length', (_name, claimed) => {
    expect(timingsFault(at(0, 400, 9_000), claimed)).toBe('timings_length');
  });
});

describe('implausiblePace', () => {
  it('is empty for a human pace', () => {
    expect(implausiblePace(at(0, 600, 1_300, 2_000), 2_000, 3_000)).toEqual([]);
  });
  it('names a median gap under 120 ms', () => {
    expect(implausiblePace(at(0, 50, 100, 150), 150, null)).toEqual(['median_gap']);
  });
  it('names a game under half the record', () => {
    expect(implausiblePace(at(0, 600, 1_300, 2_000), 2_000, 5_000)).toEqual(['beats_record']);
  });
});

describe('witnessedStart', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  const ago = (ms: number) => new Date(now.getTime() - ms);

  it('is true when the start was heard at least as long ago as the game took', () => {
    expect(witnessedStart(ago(90_000), now, 90_000)).toBe(true);
    expect(witnessedStart(ago(90_000), now, 90_000 + WITNESS_SLACK_MS)).toBe(true);
  });
  it('is false for a game longer than the time since the start was heard', () => {
    expect(witnessedStart(ago(90_000), now, 90_000 + WITNESS_SLACK_MS + 1)).toBe(false);
    expect(witnessedStart(ago(0), now, 60_000)).toBe(false);
  });
  it('is false when the server never heard the start', () => {
    expect(witnessedStart(null, now, 60_000)).toBe(false);
  });
});

describe('travelRho', () => {
  /** A deterministic noise in [0, 1), so the cases never depend on a clock or Math.random. */
  const noise = (() => {
    let seed = 7;
    return () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  })();
  /** A walk over a 18x32 board whose gaps are made by `gapOf(distance)`. */
  function walk(n: number, gapOf: (distance: number) => number) {
    const moves: Array<{ type: 'reveal'; x: number; y: number; t: number }> = [];
    let t = 0;
    let x = 9;
    let y = 16;
    for (let i = 0; i < n; i++) {
      const nx = Math.floor(noise() * 18);
      const ny = Math.floor(noise() * 32);
      t += i === 0 ? 0 : gapOf(Math.hypot(nx - x, ny - y));
      moves.push({ type: 'reveal', x: nx, y: ny, t });
      x = nx;
      y = ny;
    }
    return moves;
  }

  it('is high for a hand: the farther the move, the longer it took', () => {
    const rho = travelRho(walk(300, (d) => 150 + d * 60 + noise() * 300));
    expect(rho).not.toBeNull();
    expect(rho as number).toBeGreaterThan(0.5);
  });

  it('is near zero for times drawn without the board in mind', () => {
    const rho = travelRho(walk(300, () => 150 + noise() * 900));
    expect(Math.abs(rho as number)).toBeLessThan(0.15);
  });

  it('is 0 for a log whose gaps are all equal, never NaN', () => {
    expect(travelRho(walk(300, () => 200))).toBe(0);
  });

  it('says nothing for a short log', () => {
    expect(travelRho(walk(TRAVEL_MIN_MOVES - 1, (d) => d * 100))).toBeNull();
  });
});

describe('gapTailShare', () => {
  const noise = (() => {
    let seed = 11;
    return () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  })();
  const at = (gaps: number[]): TimedMove[] => {
    let t = 0;
    return gaps.map((g, i) => ({ type: 'reveal' as const, x: i % 18, y: i % 32, t: (t += g) - g }));
  };

  it('is null under the minimum number of moves', () => {
    expect(gapTailShare(at(Array.from({ length: TRAVEL_MIN_MOVES - 1 }, () => 300)))).toBeNull();
  });

  it('is 0 for a delay jittered uniformly or gaussianly around its mean: no long pause', () => {
    expect(gapTailShare(at(Array.from({ length: 400 }, () => 70 + noise() * 60)))).toBe(0);
    expect(gapTailShare(at(Array.from({ length: 400 }, () => 150 + (noise() - 0.5) * 120)))).toBe(
      0
    );
  });

  it('counts the gaps over five times the median, as a share of all of them', () => {
    // 90 gaps of 300 ms and 10 of 3 s: the median is 300 ms, the long ones are the 10 over 1.5 s.
    const gaps = [
      ...Array.from({ length: 90 }, () => 300),
      ...Array.from({ length: 10 }, () => 3000),
    ];
    expect(gapTailShare(at(gaps))).toBeCloseTo(10 / 100 + 0, 1);
  });
});

describe('medianGapMs and gapShape (owner, 2026-12-10)', () => {
  /** A log of `TRAVEL_MIN_MOVES` moves whose gaps cycle through `gaps`. */
  const cycling = (gaps: number[]): TimedMove[] => {
    let t = 0;
    return Array.from({ length: TRAVEL_MIN_MOVES }, (_, i) => ({
      type: 'reveal' as const,
      x: 0,
      y: 0,
      t: i === 0 ? 0 : (t += gaps[i % gaps.length]),
    }));
  };

  it('reads the median and the 90th percentile at floor(p * (n - 1)), the definition the thresholds were measured with', () => {
    // 99 gaps: 1..99 ms in some order; floor(0.5 * 98) = 49 -> 50 ms, floor(0.9 * 98) = 88 -> 89 ms.
    let t = 0;
    const moves: TimedMove[] = Array.from({ length: TRAVEL_MIN_MOVES }, (_, i) => ({
      type: 'reveal' as const,
      x: 0,
      y: 0,
      t: i === 0 ? 0 : (t += ((i * 37) % 99) + 1),
    }));
    expect(medianGapMs(moves)).toBe(50);
    expect(gapShape(moves)).toBeCloseTo(89 / 50, 9);
  });

  it('is flat for a narrow noise and skewed for a hand', () => {
    expect(gapShape(cycling([280, 300, 320]))!).toBeLessThan(1.1);
    expect(
      gapShape(cycling([200, 220, 240, 250, 260, 280, 300, 900, 1500, 3000]))!
    ).toBeGreaterThan(2.2);
  });

  it('says nothing of a short game, nor a shape when the median gap is 0', () => {
    expect(medianGapMs(cycling([300]).slice(0, TRAVEL_MIN_MOVES - 1))).toBeNull();
    expect(gapShape(cycling([300]).slice(0, TRAVEL_MIN_MOVES - 1))).toBeNull();
    expect(gapShape(cycling([0, 0, 0, 500]))).toBeNull();
    expect(medianGapMs(cycling([0, 0, 0, 500]))).toBe(0);
  });
});
