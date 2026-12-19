/**
 * A flag toggled twice on one cell within this window is a double click, not two decisions: the second
 * toggle would take the flag straight back off (owner, 2026-12-19, quality of life). 150 ms sits under
 * a deliberate flag-then-unflag and over the gap of a fast double click.
 */
export const DOUBLE_FLAG_WINDOW_MS = 150;

/** The last flag toggle the player made, to judge the next one against. */
export interface LastFlag {
  cell: number;
  at: number;
}

/** Whether a flag toggle on `cell` at `now` repeats the previous one on the same cell too fast to be deliberate. */
export function isDoubleFlag(last: LastFlag | null, cell: number, now: number): boolean {
  if (!last || last.cell !== cell) return false;
  const gap = now - last.at;
  const double = gap >= 0 && gap < DOUBLE_FLAG_WINDOW_MS;
  if (double) console.debug('[minesweeper] double flag ignored', { cell, gap });
  return double;
}
