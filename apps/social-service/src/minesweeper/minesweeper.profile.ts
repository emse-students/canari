/**
 * THE PROFILE OF ONE GAME AGAINST THE OTHERS (owner, 2026-12-09: "pouvoir voir les distributions d'une partie par
 * rapport a d'autres joueurs pour mieux determiner la triche"). Pure functions over timed move logs: the gaps between
 * moves, their histogram on one shared log axis, a handful of per-game features, where a game stands among others'
 * games, and a Kolmogorov-Smirnov distance between two sets of gaps. The service feeds them the stored replays; a
 * global admin reads the result. EVIDENCE for a person, never a verdict: docs/wiki/frontend/modules/minesweeper.md,
 * "The profile".
 */
import type { TimedMove } from './minesweeper.timings';

/** The histogram's axis: log-spaced edges from the shortest gap a hand makes to a minute. */
export const PROFILE_MIN_GAP_MS = 20;
export const PROFILE_MAX_GAP_MS = 60_000;
export const PROFILE_BINS = 48;

/**
 * THE REFUSAL ON THE RHYTHM'S DISTANCE (owner, 2026-12-09: "bloquer avec ks pour les scores sous 4 minutes, ou dans le
 * top N"; chosen: refuse above 0.5, for a win under 4 minutes OR that takes a place of the top 10). The distance of a
 * game's gaps to every OTHER player's pooled gaps was 0.32 at most on the 154 human games under 4 minutes (4 players),
 * and 0.48 for the one slow player holding the tenth place: 0.5 sits above all of them, thinly. The bots that go over
 * it are mostly already refused (a rate above 5 a second) or marked (no long pause); what this adds is the narrow
 * bounded noise at a human speed (a uniform 250-400 ms is at 0.43 and still passes). Silent without a reference:
 * fewer than {@link KS_MIN_REFERENCE_PLAYERS} other players or {@link KS_MIN_REFERENCE_GAPS} gaps, and under
 * {@link KS_MIN_MOVES} moves.
 */
export const KS_REFUSAL_DISTANCE = 0.5;
export const KS_REFUSAL_UNDER_MS = 240_000;
export const KS_MIN_MOVES = 100;
export const KS_MIN_REFERENCE_PLAYERS = 5;
export const KS_MIN_REFERENCE_GAPS = 5000;
/** The most gaps of the reference compared against, evenly thinned, so one submit stays cheap. */
export const KS_REFERENCE_GAPS_MAX = 60_000;

/** A game with fewer moves than this has too few gaps to profile. */
export const PROFILE_MIN_MOVES = 20;

/** A gap over this many times the game's median is a long pause (`gapTailShare`). */
const LONG_PAUSE_MULTIPLE = 5;
/** A gap under this is a fast one: a chord or a flick, below a hand's reflection. */
const FAST_GAP_MS = 150;
/** The window the peak rate is read over. */
const RATE_WINDOW_MS = 30_000;

/** The shared edges (PROFILE_BINS + 1 of them), identical for every histogram so they overlay. */
export function profileEdges(): number[] {
  const lo = Math.log(PROFILE_MIN_GAP_MS);
  const hi = Math.log(PROFILE_MAX_GAP_MS);
  return Array.from({ length: PROFILE_BINS + 1 }, (_, i) =>
    Math.round(Math.exp(lo + ((hi - lo) * i) / PROFILE_BINS))
  );
}

/** The gaps between consecutive moves, in ms, the ones at 0 included. */
export function gapsOf(moves: ReadonlyArray<{ t: number }>): number[] {
  const gaps: number[] = [];
  for (let i = 1; i < moves.length; i++) gaps.push(moves[i].t - moves[i - 1].t);
  return gaps;
}

/** Counts per bin of `edges`, gaps outside the axis going to the first or last bin. */
export function histogramCounts(
  gaps: ReadonlyArray<number>,
  edges: ReadonlyArray<number>
): number[] {
  const bins = edges.length - 1;
  const lo = Math.log(edges[0]);
  const hi = Math.log(edges[bins]);
  const counts = Array.from({ length: bins }, () => 0);
  for (const g of gaps) {
    const x = (Math.log(Math.max(g, 1)) - lo) / (hi - lo);
    counts[Math.min(bins - 1, Math.max(0, Math.floor(x * bins)))]++;
  }
  return counts;
}

/** Counts as shares of their total (all 0 when there is nothing), so sets of different sizes overlay. */
export function shares(counts: ReadonlyArray<number>): number[] {
  const total = counts.reduce((a, b) => a + b, 0);
  return counts.map((c) => (total === 0 ? 0 : c / total));
}

const sortedCopy = (values: ReadonlyArray<number>) => [...values].sort((a, b) => a - b);

/** The `p` quantile (0..1) of an ascending array, by nearest rank. */
export function quantile(sorted: ReadonlyArray<number>, p: number): number {
  if (sorted.length === 0) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * sorted.length)))];
}

/** What one game shows of its own rhythm. */
export interface GameFeatures {
  /** The median gap between moves, ms. */
  medianGapMs: number;
  /** The 95th percentile of the gaps, ms. */
  p95GapMs: number;
  /** The share of the gaps over five times the median (the long pauses a hand makes). */
  longShare: number;
  /** The share of the gaps under 150 ms. */
  fastShare: number;
  /** The most moves per second held over any 30 s of the game (the whole game when it is shorter). */
  peakRate: number;
}

/** The features of a log, or null under {@link PROFILE_MIN_MOVES} moves. */
export function gameFeatures(moves: ReadonlyArray<TimedMove>): GameFeatures | null {
  if (moves.length < PROFILE_MIN_MOVES) return null;
  const gaps = gapsOf(moves);
  const sorted = sortedCopy(gaps);
  const median = quantile(sorted, 0.5);
  // The most moves inside any 30 s (the rule `sustainedPaceFault` counts the same way), per second; a game shorter than
  // 30 s is read over its own length.
  const windowMs = Math.min(RATE_WINDOW_MS, Math.max(moves[moves.length - 1].t - moves[0].t, 1000));
  let most = 0;
  let j = 0;
  for (let i = 0; i < moves.length; i++) {
    while (moves[i].t - moves[j].t >= windowMs) j++;
    most = Math.max(most, i - j + 1);
  }
  const best = (most / windowMs) * 1000;
  return {
    medianGapMs: median,
    p95GapMs: quantile(sorted, 0.95),
    longShare: gaps.filter((g) => g > LONG_PAUSE_MULTIPLE * median).length / gaps.length,
    fastShare: gaps.filter((g) => g < FAST_GAP_MS).length / gaps.length,
    peakRate: best,
  };
}

/** Where a value stands among `others`: the share of them strictly below it (0..1); null with no others. */
export function rankAmong(others: ReadonlyArray<number>, value: number): number | null {
  if (others.length === 0) return null;
  return others.filter((o) => o < value).length / others.length;
}

/** The 5th, 50th and 95th percentile of `values`, or null when there are none. */
export function spreadOf(
  values: ReadonlyArray<number>
): { p5: number; p50: number; p95: number } | null {
  if (values.length === 0) return null;
  const sorted = sortedCopy(values);
  return { p5: quantile(sorted, 0.05), p50: quantile(sorted, 0.5), p95: quantile(sorted, 0.95) };
}

/**
 * The Kolmogorov-Smirnov distance between two sets of gaps, on a log scale (so a pause and a flick weigh by ratio):
 * the largest gap between their cumulative shares, 0 for the same distribution and 1 for disjoint ones. A DISTANCE to
 * be read against what hands measured, never a p-value: the gaps of a game are not independent and every player has a
 * signature, so the textbook test rejects nearly every honest game. Null when either set is empty.
 */
export function ksDistance(a: ReadonlyArray<number>, b: ReadonlyArray<number>): number | null {
  if (a.length === 0 || b.length === 0) return null;
  const x = sortedCopy(a.map((g) => Math.log(Math.max(g, 1))));
  const y = sortedCopy(b.map((g) => Math.log(Math.max(g, 1))));
  let i = 0;
  let j = 0;
  let worst = 0;
  while (i < x.length && j < y.length) {
    const v = Math.min(x[i], y[j]);
    while (i < x.length && x[i] <= v) i++;
    while (j < y.length && y[j] <= v) j++;
    worst = Math.max(worst, Math.abs(i / x.length - j / y.length));
  }
  return worst;
}

/** At most `limit` of `values`, evenly spaced, so a pooled reference stays cheap to sort. */
export function thinned<T>(values: ReadonlyArray<T>, limit: number): T[] {
  if (values.length <= limit) return [...values];
  const step = values.length / limit;
  return Array.from({ length: limit }, (_, i) => values[Math.floor(i * step)]);
}
