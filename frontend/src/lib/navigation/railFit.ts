/**
 * HOW MANY OF THE LEFT RAIL'S PLACES FIT (owner, 2026-12-09): on a short window or at a large zoom
 * the rail's lower buttons were cut off and unreachable. The places that do not fit go behind a
 * "More" button that is itself ALWAYS drawn, so nothing is hidden and the rail never scrolls.
 *
 * A pure function of measured heights (the rendered item, the rail's gap, the room the list has),
 * so the layout is deterministic and testable without a browser: no timer, no magic number.
 */

interface RailFitInput {
  /** How many places the rail would draw. */
  total: number;
  /** The room the list has, in px (its content box); `null` until the first measure. 0 is a measured "no room". */
  available: number | null;
  /** The measured height of one place button; the "More" button is drawn at the same height. */
  itemHeight: number;
  /** The measured gap between two buttons. */
  gap: number;
}

/**
 * The number of places drawn in the rail; the rest belong in the "More" menu. Returns `total` when
 * every place fits WITHOUT a "More" button; otherwise the largest n such that n places plus the
 * "More" button fit.
 */
export function railVisibleCount({ total, available, itemHeight, gap }: RailFitInput): number {
  if (total <= 0) return 0;
  // Not measured yet: draw everything rather than hide on a guess. A measured 0 is NOT this case.
  if (available === null || !(itemHeight > 0)) return total;
  const all = total * itemHeight + (total - 1) * gap;
  if (all <= available) return total;
  // n places and the "More" button: (n + 1) buttons and n gaps.
  const fit = Math.floor((available + gap) / (itemHeight + gap)) - 1;
  return Math.max(0, Math.min(total - 1, fit));
}
