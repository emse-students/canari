/**
 * WHAT A MODERATOR IS ASKED TO LOOK AT (owner, 2026-12-03): the behavioural tests (`cheat.ts`) refuse what no
 * hand does, and a bot that plays like a hand passes them, so the top of the ranking is read by a person. This is
 * the rule that says which scores of the top are worth the read, so the replay is not opened blind.
 */

/** Only the places that count are read: a doubtful score far down the ranking costs nobody a rank. */
export const REVIEW_TOP_RANKS = 10;

/** A win more likely than this by luck alone is nothing to read; below it, the moves earn a look. */
export const REVIEW_ODDS_FLOOR = 1e-3;

/** Refused submits of one account, in the window, from which the account is worth a look (a forger probing the thresholds). */
export const REPEATED_REJECTIONS = 3;

/** A game whose time follows the distance of its moves LESS than this is worth a read: no human game measured came near it (lowest 0.27). */
export const REVIEW_TRAVEL_RHO_FLOOR = 0.15;

/** A game with FEWER long pauses than this share of its gaps is worth a read: no human game measured came near it (lowest 0.016). */
export const REVIEW_GAP_TAIL_FLOOR = 0.01;

/**
 * The four marks of 2026-12-10 (owner, after an attacker and defender review), each at 0 of 448 ranked wins of 15
 * players: a whole-game pace above this many moves a second (humans at most 2.74)...
 */
export const REVIEW_GAME_PACE_CEILING = 3.0;
/** ...a median gap between moves under this many ms (humans at least 179)... */
export const REVIEW_MEDIAN_GAP_FLOOR_MS = 160;
/** ...a 90th percentile of the gaps under this many times their median (humans at least 2.45)... */
export const REVIEW_GAP_SHAPE_FLOOR = 2.2;
/** ...and explicit flags plus taps without effect under this share of the moves (humans at least 0.118). */
export const REVIEW_FLAG_TAP_FLOOR = 0.1;

/** The window those refusals are counted in. */
export const REJECTION_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Why a score is on the review list; each reason is a key a client translates. */
export type ReviewReason =
  | 'unwitnessed'
  | 'low_odds'
  | 'repeated_rejections'
  | 'dom_tampered'
  | 'no_travel_time'
  | 'no_long_pauses'
  | 'fast_game_pace'
  | 'fast_median_gap'
  | 'narrow_rhythm'
  | 'no_flags_or_chords';

export interface ReviewInput {
  rank: number;
  /** Whether the server saw the game begin; null for a score that predates the mark. */
  witnessed: boolean | null;
  /** The chance an honest player survives the guesses of the game; null for a score that predates it. */
  honestOdds: number | null;
  /** Whether the client saw the board drawn on by something else; null for a build that did not say. */
  domTampered: boolean | null;
  /** How the time between moves follows their distance (`travelRho`); null for a score that predates it or a short game. */
  travelRho: number | null;
  /** The share of the gaps that are long pauses (`gapTailShare`); null for a score that predates it or a short game. */
  gapTail: number | null;
  /** Moves a second over the whole game (`gamePace`); null for a score that predates it or a short game. */
  gamePace: number | null;
  /** The median gap between moves, ms (`medianGapMs`); null for a score that predates it or a short game. */
  medianGapMs: number | null;
  /** The 90th percentile of the gaps over their median (`gapShape`); null for a score that predates it or a short game. */
  gapShape: number | null;
  /** Explicit flags plus taps without effect, over the moves (`flagTapShare`); null for a score that predates it or a short game. */
  flagTapShare: number | null;
  /** Refused submits of this account inside `REJECTION_WINDOW_MS`. */
  rejections: number;
}

/**
 * The reasons a score of the ranking is to be read, empty when none. Only the top ranks are judged. A
 * score that predates a mark (null) is never accused by it: nothing was measured.
 */
export function reviewReasons({
  rank,
  witnessed,
  honestOdds,
  domTampered,
  travelRho,
  gapTail,
  gamePace,
  medianGapMs,
  gapShape,
  flagTapShare,
  rejections,
}: ReviewInput): ReviewReason[] {
  if (rank > REVIEW_TOP_RANKS) return [];
  const reasons: ReviewReason[] = [];
  if (witnessed === false) reasons.push('unwitnessed');
  if (honestOdds !== null && honestOdds < REVIEW_ODDS_FLOOR) reasons.push('low_odds');
  if (domTampered === true) reasons.push('dom_tampered');
  if (travelRho !== null && travelRho < REVIEW_TRAVEL_RHO_FLOOR) reasons.push('no_travel_time');
  if (gapTail !== null && gapTail < REVIEW_GAP_TAIL_FLOOR) reasons.push('no_long_pauses');
  if (gamePace !== null && gamePace > REVIEW_GAME_PACE_CEILING) reasons.push('fast_game_pace');
  if (medianGapMs !== null && medianGapMs < REVIEW_MEDIAN_GAP_FLOOR_MS)
    reasons.push('fast_median_gap');
  if (gapShape !== null && gapShape < REVIEW_GAP_SHAPE_FLOOR) reasons.push('narrow_rhythm');
  if (flagTapShare !== null && flagTapShare < REVIEW_FLAG_TAP_FLOOR)
    reasons.push('no_flags_or_chords');
  if (rejections >= REPEATED_REJECTIONS) reasons.push('repeated_rejections');
  return reasons;
}
