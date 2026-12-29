/**
 * How a scale question's reveal is drawn. Pure, so the arithmetic is tested without a screen.
 * The server sends one count per value from the lowest (`scaleSummary`, `canaquiz-game-view.ts`).
 */

/** One bar of the reveal: a value of the scale and how many players picked it. */
export interface ScaleBar {
  value: number;
  count: number;
  /** Height as a share of the tallest bar, 0 to 100. */
  pct: number;
}

/** The bars of a reveal from the server's `counts`, the first one being `min`. */
export function scaleBars(counts: readonly number[], min: number): ScaleBar[] {
  const tallest = Math.max(1, ...counts);
  return counts.map((count, i) => ({
    value: min + i,
    count,
    pct: Math.round((count / tallest) * 100),
  }));
}

/** The mean as shown: one decimal, a comma in French (the locale of the page decides). */
export function averageText(average: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(average);
}
