/**
 * How a word cloud is drawn. Pure, so the sizing is tested without a screen. The server lists each
 * word with how many players gave it, the most given first (`typed` of the host's reveal); the screen
 * only decides how large each one is, and shrinks the whole cloud until it fits the stage.
 */

/** The largest a word is drawn when the cloud is small, in cqw (the projector's unit). */
export const CLOUD_MAX_SIZE = 6.4;
/** Below this a word is not legible from the back of a room: the cloud never shrinks past it. */
export const CLOUD_FLOOR_SIZE = 1.2;
/** The smallest word is this share of the largest, before the floor. */
const CLOUD_RATIO = 0.34;
/**
 * The height, in cqw, the cloud may take on a 16:9 stage (56.25 cqw high): the stage minus its
 * padding, the question header, the counter and the hint under the cloud, with a margin.
 */
export const CLOUD_HEIGHT_BUDGET = 30;
/** The stage's usable width in cqw, and the gaps of the flex-wrapped cloud (`.typedl.cloud`). */
export const CLOUD_WIDTH = 91;
const COL_GAP = 1.4;
const ROW_GAP = 1;
/** A bold glyph is about this wide, in em, and a pill adds `.8em` each side and `.3em` top and bottom. */
const GLYPH_EM = 0.62;
const PAD_X_EM = 1.6;
const ROW_EM = 1.1 + 0.6;

/** One word of the cloud with the size to draw it at. */
export interface CloudWord {
  text: string;
  count: number;
  /** Font size in cqw, between {@link CLOUD_FLOOR_SIZE} and {@link CLOUD_MAX_SIZE}. */
  size: number;
}

/**
 * The height in cqw a cloud takes when its words are laid out left to right and wrapped, as the
 * flex container does (an estimate from the glyph width, kept on the safe side).
 */
export function cloudHeight(words: readonly { text: string; size: number }[]): number {
  let height = 0;
  let rowWidth = 0;
  let rowHeight = 0;
  for (const w of words) {
    const width = [...w.text].length * GLYPH_EM * w.size + PAD_X_EM * w.size;
    const tall = ROW_EM * w.size;
    if (rowWidth > 0 && rowWidth + COL_GAP + width > CLOUD_WIDTH) {
      height += rowHeight + ROW_GAP;
      rowWidth = 0;
      rowHeight = 0;
    }
    rowWidth += (rowWidth > 0 ? COL_GAP : 0) + width;
    rowHeight = Math.max(rowHeight, tall);
  }
  return height + rowHeight;
}

/** Sizes for a given largest size: most frequent at `top`, least at `top * CLOUD_RATIO`, square-root scale. */
function sized(rows: readonly { text: string; count: number }[], top: number): CloudWord[] {
  const counts = rows.map((r) => r.count);
  const most = Math.max(1, ...counts);
  const least = Math.min(most, ...counts);
  const small = Math.max(CLOUD_FLOOR_SIZE, top * CLOUD_RATIO);
  const mid = (small + top) / 2;
  return rows.map((r) => ({
    text: r.text,
    count: r.count,
    size:
      most === least
        ? mid
        : small +
          ((top - small) * (Math.sqrt(r.count) - Math.sqrt(least))) /
            (Math.sqrt(most) - Math.sqrt(least)),
  }));
}

/**
 * Sizes the words by how often they came: the most frequent is largest, a word given least is the
 * smallest, in between on a square-root scale. When every word came as often as the rest there is
 * no "most frequent", so all are one middle size. The largest size starts at
 * {@link CLOUD_MAX_SIZE} and steps down until the cloud fits {@link CLOUD_HEIGHT_BUDGET}, never
 * below {@link CLOUD_FLOOR_SIZE}: a full cloud of long words is smaller, never cut off the stage.
 */
export function cloudWords(rows: readonly { text: string; count: number }[]): CloudWord[] {
  let top = CLOUD_MAX_SIZE;
  let words = sized(rows, top);
  while (top > CLOUD_FLOOR_SIZE && cloudHeight(words) > CLOUD_HEIGHT_BUDGET) {
    top = Math.max(CLOUD_FLOOR_SIZE, top - 0.1);
    words = sized(rows, top);
  }
  return words;
}
