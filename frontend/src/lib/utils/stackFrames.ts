/** A stack line that is a frame ("at f (url)" in V8, "f@url" in WebKit), not the header line. */
const FRAME = /\bat\s|@/;

/** How many frames are kept. */
const FRAMES = 6;

/**
 * The caller's frames out of a stack, for a log line that must name who asked: the header dropped,
 * lines naming any module in `skip` dropped by CONTENT (never a fixed count: a minified build has
 * another depth), every host removed, joined by ` < `.
 */
export function readerFrames(stack: string | undefined, skip: readonly string[] = []): string {
  return String(stack ?? '')
    .split('\n')
    .filter((line) => FRAME.test(line) && !skip.some((s) => line.includes(s)))
    .slice(0, FRAMES)
    .map((line) => line.trim().replace(/\(?https?:\/\/[^/]+/g, '('))
    .join(' < ');
}
