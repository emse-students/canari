/**
 * THE SERVER'S READING OF HOW A MOUSE MOVED (owner, 2026-12-27, after sylvestre.dev/blog/human-mouse-movement). The
 * client measures (`frontend/src/lib/minesweeper/pointerSignals.ts`) and sends a summary of bounded integers with a
 * ranked win; this names the tells a script driving a browser leaves and a hand does not.
 *
 * OBSERVE-ONLY, on purpose: like the play context it is evidence for a moderator's log, NEVER a reason to refuse or
 * mark a win. Its thresholds come from the article's measurements of 2,350 real movements, not from OUR players, and
 * an honest game was already refused once by a rule calibrated too tightly (`impossible_travel_slope`, 2026-12-19).
 * It earns the right to refuse only after its tells have been counted against the real population.
 * docs/wiki/frontend/modules/minesweeper.md, "How the pointer moved".
 */

/** The summary the client sends; every field a bounded integer, the DTO's twin. */
export interface PointerSignals {
  presses: number;
  moves: number;
  holdMedianMs: number;
  instantHolds: number;
  pressureHalf: number;
  fractionalPct: number;
  samplesPerEvent100: number;
  mouseHz: number;
  eventHz: number;
  segments: number;
  straightMedian100: number;
  peakMedianPct: number;
  maxAvgMedian10: number;
}

/** The tells, by name. */
export type PointerTell =
  | 'instant_press'
  | 'no_pressure'
  | 'one_sample_per_event'
  | 'ruler_paths'
  | 'flat_speed'
  | 'whole_screen_fractions'
  | 'locked_rates';

/** Presses needed before the press tells mean anything. */
export const MIN_PRESSES = 20;
/** Move events needed before the sampling tells mean anything. */
export const MIN_MOVES = 200;
/** Long segments needed before the path tells mean anything. */
export const MIN_SEGMENTS = 15;

/** Share of presses (0-1) that make a press tell: nearly all of them. */
const PRESS_SHARE = 0.9;
/** A path median of 0.985 or more is a ruler; real hands measured 0.93 (0.68 to 0.99 over 80% of movements). */
const RULER_STRAIGHTNESS_100 = 98.5;
/** A peak under twice the mean speed is a constant speed; real hands measured 4.2 (2.9 to 6.5). */
const FLAT_MAX_AVG_10 = 20;
/** Whole-pixel pointers send fractions only from a script or a curve generator on a 1:1 page. */
const FRACTIONAL_SHARE_PCT = 50;

/**
 * The tells in a summary, none when it is silent or too thin to read. A field outside its range counts as absent: the
 * DTO bounds it, and a direct call must not throw on it.
 */
export function pointerTells(s: PointerSignals | null | undefined): PointerTell[] {
  if (!s) return [];
  const tells: PointerTell[] = [];
  if (s.presses >= MIN_PRESSES) {
    // A hand holds a button tens of milliseconds; a script presses and releases in the same instant.
    if (s.instantHolds >= PRESS_SHARE * s.presses) tells.push('instant_press');
    // Pointer Events: a pressed mouse reports a pressure of 0.5. A driver that does not say so reports 0.
    if (s.pressureHalf <= (1 - PRESS_SHARE) * s.presses) tells.push('no_pressure');
  }
  if (s.moves >= MIN_MOVES) {
    // The browser merges the positions of a frame into one event: a mouse faster than the screen sends several per
    // event, a script exactly one.
    if (s.samplesPerEvent100 > 0 && s.samplesPerEvent100 <= 101) tells.push('one_sample_per_event');
    // The mouse and the events run at the same rate only when the events ARE the samples.
    if (s.mouseHz > 0 && s.eventHz > 0 && s.mouseHz === s.eventHz && s.samplesPerEvent100 <= 101)
      tells.push('locked_rates');
    if (s.fractionalPct >= FRACTIONAL_SHARE_PCT) tells.push('whole_screen_fractions');
  }
  if (s.segments >= MIN_SEGMENTS) {
    if (s.straightMedian100 >= RULER_STRAIGHTNESS_100) tells.push('ruler_paths');
    if (s.maxAvgMedian10 > 0 && s.maxAvgMedian10 < FLAT_MAX_AVG_10) tells.push('flat_speed');
  }
  return tells;
}

/** Tells that make a game worth a warning rather than a mention: one alone is a quirk, three are a script. */
export const WARN_TELLS = 3;
