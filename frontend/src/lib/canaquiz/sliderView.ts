/**
 * How a slider question is drawn. Pure, so the arithmetic is tested without a screen.
 * The server sends the answers as a histogram of at most 10 equal-width bars across `[min, max]`
 * (`sliderCounts`, `canaquiz-game-view.ts` in social-service); this file mirrors its bucketing to
 * say which bars hold a value that earned points.
 */

/** One bar of the reveal histogram. */
export interface SliderBar {
  /** How many players answered in this bar. */
  count: number;
  /** Height as a share of the tallest bar, 0 to 100. */
  pct: number;
  /** The bar holds at least one value inside the right value's margin. */
  good: boolean;
}

/** The bars of a reveal, from the server's `counts`, the right value and its margin. */
export function sliderBars(
  counts: readonly number[],
  min: number,
  max: number,
  correct: number,
  margin: number
): SliderBar[] {
  const span = max - min + 1;
  const bars = counts.length;
  const tallest = Math.max(1, ...counts);
  const barOf = (v: number) => Math.floor(((v - min) * bars) / span);
  const lo = Math.max(min, correct - margin);
  const hi = Math.min(max, correct + margin);
  return counts.map((count, i) => ({
    count,
    pct: Math.round((count / tallest) * 100),
    good: bars > 0 && i >= barOf(lo) && i <= barOf(hi),
  }));
}

/** Where the thumb starts: the middle of the range, rounded down. */
export function sliderStart(min: number, max: number): number {
  return Math.floor((min + max) / 2);
}
