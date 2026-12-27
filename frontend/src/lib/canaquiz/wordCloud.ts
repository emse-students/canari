/**
 * How a word cloud is drawn. Pure, so the sizing is tested without a screen. The server lists each
 * word with how many players gave it, the most given first (`typed` of the host's reveal); the screen
 * only decides how large each one is.
 */

/** The smallest and the largest a word is drawn, in cqw (the projector's unit). */
export const CLOUD_MIN_SIZE = 2.2;
export const CLOUD_MAX_SIZE = 6.4;

/** One word of the cloud with the size to draw it at. */
export interface CloudWord {
  text: string;
  count: number;
  /** Font size in cqw, between {@link CLOUD_MIN_SIZE} and {@link CLOUD_MAX_SIZE}. */
  size: number;
}

/**
 * Sizes the words by how often they came: the most frequent is largest, a word given once is the
 * smallest, in between on a square-root scale (a word given four times is not four times as tall).
 * When every word came as often as the rest there is no "most frequent", so all are one middle size.
 */
export function cloudWords(rows: readonly { text: string; count: number }[]): CloudWord[] {
  const counts = rows.map((r) => r.count);
  const top = Math.max(1, ...counts);
  const low = Math.min(top, ...counts);
  const mid = (CLOUD_MIN_SIZE + CLOUD_MAX_SIZE) / 2;
  return rows.map((r) => ({
    text: r.text,
    count: r.count,
    size:
      top === low
        ? mid
        : CLOUD_MIN_SIZE +
          ((CLOUD_MAX_SIZE - CLOUD_MIN_SIZE) * (Math.sqrt(r.count) - Math.sqrt(low))) /
            (Math.sqrt(top) - Math.sqrt(low)),
  }));
}
