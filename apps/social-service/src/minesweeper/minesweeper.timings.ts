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
