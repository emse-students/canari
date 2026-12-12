import type { MinesweeperMove } from './engine/game';

/** One dig or flag with the moment it was made: `t` is ms from the first dig (which is 0). */
export type TimedMove = MinesweeperMove & { t: number };

/** Why a timed move log cannot be the record of the game it claims to be. */
export type TimingsFault = 'timings_start' | 'timings_order' | 'timings_length';

/**
 * Whether the timestamps of a move log describe ONE game of the claimed length.
 *
 * The clock starts at the first dig, so the first move is at 0; time only moves forward, so a move
 * never precedes the one before it; and the log ends with the winning move, so its last timestamp
 * IS the game length the client claims (the client sends exactly that, to the millisecond). A log
 * that fails any of the three was not produced by one play of one game: it is refused, and the
 * fault is named so the rejection can be told from a bad replay.
 *
 * Returns null when the log holds together. Says nothing about whether the pace is humanly
 * possible: that judgement is the moderator's, watching the replay.
 */
export function timingsFault(
  moves: ReadonlyArray<TimedMove>,
  claimedDurationMs: number
): TimingsFault | null {
  if (moves.length === 0 || moves[0].t !== 0) return 'timings_start';
  for (let i = 1; i < moves.length; i++) {
    if (moves[i].t < moves[i - 1].t) return 'timings_order';
  }
  if (moves[moves.length - 1].t !== claimedDurationMs) return 'timings_length';
  return null;
}

/** A median gap between moves under this is not a hand. */
const MIN_PLAUSIBLE_MEDIAN_GAP_MS = 120;

/**
 * Why a VERIFIED win's pace looks inhuman, as names for a log line: `median_gap` (the median time
 * between consecutive moves is under 120 ms) and `beats_record` (the game is under half the best
 * time on the board). Empty when nothing stands out. A signal for moderators, never a refusal: the
 * server clock no longer bounds a game (late and offline wins are accepted), and this is what
 * makes the cost visible.
 */
export function implausiblePace(
  moves: ReadonlyArray<TimedMove>,
  durationMs: number,
  recordMs: number | null
): string[] {
  const reasons: string[] = [];
  if (moves.length >= 2) {
    const gaps = moves
      .slice(1)
      .map((mv, i) => mv.t - moves[i].t)
      .sort((x, y) => x - y);
    const mid = gaps.length >> 1;
    const median = gaps.length % 2 === 1 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
    if (median < MIN_PLAUSIBLE_MEDIAN_GAP_MS) reasons.push('median_gap');
  }
  if (recordMs !== null && durationMs < recordMs / 2) reasons.push('beats_record');
  return reasons;
}

/** Fewer moves than this say too little about how time follows distance: the rule is silent (null). */
export const TRAVEL_MIN_MOVES = 100;

/**
 * How much of a game's thinking time shows up as long pauses (owner, 2026-12-09): the share of the gaps between moves
 * that exceed {@link GAP_TAIL_MULTIPLE} times the median gap. A hand hesitates, reads, looks away: on 448 ranked
 * wins of 15 players it was 0.016 to 0.177 (median 0.077), never under 0.016. A program that adds uniform or gaussian
 * noise to a delay has NO long gap (0 on every simulated one), whatever its mean. Null under
 * {@link TRAVEL_MIN_MOVES} moves. A measurement for the review list, never a refusal: a forger who draws his
 * delays from a human-looking distribution passes it, and the lowest human game (0.016) is one player's.
 */
export const GAP_TAIL_MULTIPLE = 5;

export function gapTailShare(moves: ReadonlyArray<TimedMove>): number | null {
  if (moves.length < TRAVEL_MIN_MOVES) return null;
  const gaps: number[] = [];
  for (let i = 1; i < moves.length; i++) gaps.push(moves[i].t - moves[i - 1].t);
  const sorted = [...gaps].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return gaps.filter((g) => g > GAP_TAIL_MULTIPLE * median).length / gaps.length;
}

/** The sorted gaps between consecutive moves of a log, or null under {@link TRAVEL_MIN_MOVES} moves. */
function sortedGaps(moves: ReadonlyArray<TimedMove>): number[] | null {
  if (moves.length < TRAVEL_MIN_MOVES) return null;
  const gaps: number[] = [];
  for (let i = 1; i < moves.length; i++) gaps.push(moves[i].t - moves[i - 1].t);
  return gaps.sort((a, b) => a - b);
}

/** The `p` quantile (0..1) of ascending values, at the index `floor(p * (n - 1))`: the definition the thresholds were measured with. */
function lowerQuantile(sorted: readonly number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
}

/**
 * The median gap between moves, ms (owner, 2026-12-10): a hand reads before it clicks, and over 448 ranked wins of 15
 * players no game had a median under 179 ms. Null under {@link TRAVEL_MIN_MOVES} moves. A measurement for the review
 * list (`fast_median_gap`), never a refusal.
 */
export function medianGapMs(moves: ReadonlyArray<TimedMove>): number | null {
  const sorted = sortedGaps(moves);
  return sorted ? lowerQuantile(sorted, 0.5) : null;
}

/**
 * The SHAPE of the gaps (owner, 2026-12-10): their 90th percentile over their median. A hand is skewed, a few slow
 * reads for many quick clicks, and over 448 ranked wins no game was under 2.45; a program drawing its delays from a
 * narrow noise is flat. Scale-free, so a bot cannot pass it by playing slower. Null under {@link TRAVEL_MIN_MOVES}
 * moves, or when the median is 0 (the median mark already says it). For the review list (`narrow_rhythm`).
 */
export function gapShape(moves: ReadonlyArray<TimedMove>): number | null {
  const sorted = sortedGaps(moves);
  if (!sorted) return null;
  const median = lowerQuantile(sorted, 0.5);
  return median > 0 ? lowerQuantile(sorted, 0.9) / median : null;
}

/**
 * Whether the time a player takes depends on how far the pointer had to go (owner, 2026-12-08), as the rank
 * correlation (Spearman) between the gap before each move and its distance, in cells, from the previous move.
 *
 * A hand needs time to reach a cell, so far moves are slower: on 448 ranked wins of 15 players it was 0.27 to
 * 0.67 in EVERY game (median 0.52), none under 0.2. A log whose times were drawn without the board in mind
 * sits near 0. Null when the log is too short to say. A measurement for the review list, never a refusal: a
 * forger who models the distance passes it, and it is one population of players.
 */
export function travelRho(moves: ReadonlyArray<TimedMove>): number | null {
  if (moves.length < TRAVEL_MIN_MOVES) return null;
  const gaps: number[] = [];
  const dists: number[] = [];
  for (let i = 1; i < moves.length; i++) {
    gaps.push(moves[i].t - moves[i - 1].t);
    dists.push(Math.hypot(moves[i].x - moves[i - 1].x, moves[i].y - moves[i - 1].y));
  }
  return pearson(ranks(dists), ranks(gaps));
}

/** Ranks of `values`, ties sharing the average of the places they hold. */
function ranks(values: readonly number[]): number[] {
  const order = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = Array.from<number>({ length: values.length });
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    for (let k = i; k <= j; k++) out[order[k][1]] = (i + j) / 2;
    i = j + 1;
  }
  return out;
}

/** Pearson correlation; NaN-free: 0 when either side does not vary at all (every gap equal says nothing about distance). */
function pearson(x: readonly number[], y: readonly number[]): number {
  const n = x.length;
  const mx = x.reduce((s, v) => s + v, 0) / n;
  const my = y.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
}

/**
 * Slack between the first dig and the server hearing of it, and between the last move and the submit
 * arriving: two network latencies that differ. A forger gains at most this per game, which is a
 * rounding error on a time of minutes.
 */
export const WITNESS_SLACK_MS = 5_000;

/**
 * Whether the server SAW this game begin and the claimed length fits in the time since (owner,
 * 2026-12-03). The first-dig report is what the server dates, never the issue of the challenge (a
 * spare may be held for hours, so that bounds nothing): a game cannot be longer than the time between
 * the server hearing it start and the win arriving. False for a game played offline (the report came
 * late, or never): it is accepted and marked, never refused, because a win is never lost to a clock.
 * A forger who solves the seed offline is thereby made to wait out the length he claims AFTER the start
 * is reported, or be marked.
 */
export function witnessedStart(
  playedAt: Date | null,
  submittedAt: Date,
  claimedDurationMs: number
): boolean {
  if (playedAt === null) return false;
  return claimedDurationMs <= submittedAt.getTime() - playedAt.getTime() + WITNESS_SLACK_MS;
}
