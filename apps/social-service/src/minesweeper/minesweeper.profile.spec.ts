/**
 * THE PROFILE OF A GAME (owner, 2026-12-09). What these cases are built to catch: a histogram that loses gaps off its
 * axis, features that read a bot as a hand (no long pause, a peak rate no hand holds), a rank that counts itself, and a
 * distance that is not 0 between a set and itself or not 1 between disjoint ones.
 */
import {
  PROFILE_BINS,
  gameFeatures,
  gapsOf,
  histogramCounts,
  ksDistance,
  profileEdges,
  quantile,
  rankAmong,
  shares,
  spreadOf,
  thinned,
} from './minesweeper.profile';

const log = (gaps: number[]) => {
  let t = 0;
  return [0, ...gaps].map((g) => ({ type: 'reveal' as const, x: 0, y: 0, t: (t += g) }));
};

describe('profileEdges and histogramCounts', () => {
  const edges = profileEdges();

  it('has one more edge than bins, ascending, from 20 ms to a minute', () => {
    expect(edges).toHaveLength(PROFILE_BINS + 1);
    expect(edges[0]).toBe(20);
    expect(edges[PROFILE_BINS]).toBe(60_000);
    expect(edges.every((e, i) => i === 0 || e > edges[i - 1])).toBe(true);
  });

  it('keeps every gap, the ones off the axis in the first and last bin', () => {
    const counts = histogramCounts([0, 5, 100, 100, 500, 70_000, 1_000_000], edges);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(7);
    expect(counts[0]).toBe(2);
    expect(counts[PROFILE_BINS - 1]).toBe(2);
  });

  it('turns counts into shares that sum to one, and an empty set into zeros', () => {
    expect(shares([1, 3]).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(shares([0, 0])).toEqual([0, 0]);
  });
});

describe('gameFeatures', () => {
  it('is null under twenty moves', () => {
    expect(gameFeatures(log(Array.from({ length: 18 }, () => 300)))).toBeNull();
  });

  it('reads the median, the long pauses and the fast gaps of a hand-like game', () => {
    const gaps = [
      ...Array.from({ length: 80 }, () => 200),
      ...Array.from({ length: 10 }, () => 3000),
      ...Array.from({ length: 10 }, () => 100),
    ];
    const f = gameFeatures(log(gaps))!;
    expect(f.medianGapMs).toBe(200);
    expect(f.longShare).toBeCloseTo(0.1);
    expect(f.fastShare).toBeCloseTo(0.1);
  });

  it('reads a program at ten moves a second: no long pause, a peak rate no hand holds', () => {
    const f = gameFeatures(log(Array.from({ length: 900 }, () => 100)))!;
    expect(f.longShare).toBe(0);
    expect(f.peakRate).toBeGreaterThan(9);
  });

  it('measures the peak rate over 30 s, not over the whole game', () => {
    const slow = Array.from({ length: 200 }, () => 1000);
    const burst = Array.from({ length: 60 }, () => 250);
    const f = gameFeatures(log([...slow, ...burst, ...slow]))!;
    // 60 fast moves and the 15 slow ones that fit in the same 30 s: 75 moves, 2.5 a second.
    expect(f.peakRate).toBeCloseTo(2.5, 1);
  });
});

describe('rankAmong, spreadOf, quantile, thinned', () => {
  it('ranks a value by the share of the others strictly below it, null with none', () => {
    expect(rankAmong([1, 2, 3, 4], 3)).toBe(0.5);
    expect(rankAmong([5, 5], 5)).toBe(0);
    expect(rankAmong([], 5)).toBeNull();
  });

  it('gives the 5th, 50th and 95th percentile', () => {
    const s = spreadOf(Array.from({ length: 100 }, (_, i) => i))!;
    expect(s).toEqual({ p5: 5, p50: 50, p95: 95 });
    expect(spreadOf([])).toBeNull();
    expect(quantile([], 0.5)).toBeNaN();
  });

  it('thins evenly and leaves a short list whole', () => {
    expect(thinned([1, 2, 3], 10)).toEqual([1, 2, 3]);
    expect(
      thinned(
        Array.from({ length: 100 }, (_, i) => i),
        10
      )
    ).toHaveLength(10);
  });
});

describe('ksDistance', () => {
  it('is 0 for a set against itself and 1 for disjoint sets, null when one is empty', () => {
    const a = [100, 200, 300, 400];
    expect(ksDistance(a, a)).toBe(0);
    expect(ksDistance([100, 110], [5000, 6000])).toBe(1);
    expect(ksDistance([], a)).toBeNull();
  });

  it('puts a narrow band of gaps far from a wide human-like spread', () => {
    const wide = Array.from({ length: 400 }, (_, i) => 100 * Math.pow(1.012, i));
    const narrow = Array.from({ length: 400 }, (_, i) => 70 + (i % 60));
    expect(ksDistance(narrow, wide)!).toBeGreaterThan(0.5);
  });

  it('reads gaps from a log', () => {
    expect(gapsOf(log([100, 250]))).toEqual([100, 250]);
  });
});
