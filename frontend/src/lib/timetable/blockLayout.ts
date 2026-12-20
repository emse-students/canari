/**
 * WHAT A LESSON BLOCK SHOWS FOR THE HEIGHT IT HAS (owner, 2026-12-19: the block was mostly empty under
 * its one-line title). The title wraps over as many lines as fit, then the time and room line, then
 * the teacher if there is still a line; a short block keeps its single title line.
 *
 * Lines are counted from the height in rem and the type scale, never from pixels: a text line is
 * `1rem * type-scale` here (`--text-xs--line-height`), and the block has 0.5rem of padding.
 */

/** Vertical padding of a block (`py-1`), in rem. */
const BLOCK_PADDING_REM = 0.5;

export interface BlockLayout {
  /** Lines the title may take before it is cut with an ellipsis. */
  titleLines: number;
  /** The time and room line fits. */
  showMeta: boolean;
  /** The teacher line fits (and the lesson has a teacher). */
  showTeacher: boolean;
}

/** Decides the content of a block `heightRem` tall, at the reader's `typeScale`. */
export function blockLayout(heightRem: number, hasTeacher: boolean, typeScale = 1): BlockLayout {
  const lines = Math.max(1, Math.floor((heightRem - BLOCK_PADDING_REM) / typeScale + 1e-9));
  if (lines < 2) return { titleLines: 1, showMeta: false, showTeacher: false };
  if (hasTeacher && lines >= 4) return { titleLines: lines - 2, showMeta: true, showTeacher: true };
  return { titleLines: lines - 1, showMeta: true, showTeacher: false };
}

/** The reader's type scale (`--type-scale` on the root), 1 when unset or unreadable. */
export function readTypeScale(): number {
  if (typeof document === 'undefined') return 1;
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--type-scale');
  const scale = Number.parseFloat(raw);
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}
