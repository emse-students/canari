/**
 * THE TRIM A MEMBER ASKED FOR ON A PICKED VIDEO (post composer and editor).
 *
 * A trim is a start and an end, in seconds on the source's own timeline. It is remembered PER FILE
 * OBJECT in a `WeakMap` (never in the file's name or bytes): the composers snapshot their `File`
 * array before a long preparation and the snapshot holds the same objects, so the range follows the
 * file to `prepareFilesBeforeQueue` without a parallel array to keep aligned, and is forgotten with
 * the file. The range is applied by the ONE encoding pass (`PrepareVideoOptions.range`, mediabunny's
 * `trim`): a trimmed clip is never encoded twice.
 */

/** A kept span of a video, in seconds. */
export interface VideoRange {
  startSeconds: number;
  endSeconds: number;
}

/** The shortest clip a trim may keep, in seconds: a handle never crosses the other. */
export const MIN_TRIM_SECONDS = 1;
/** A range this close to the whole video is no trim at all (a frame or two of slack). */
const WHOLE_SLACK_SECONDS = 0.05;
/** The arrow keys move a handle by this much; Shift or PageUp/PageDown by {@link COARSE_STEP_SECONDS}. */
export const FINE_STEP_SECONDS = 1;
export const COARSE_STEP_SECONDS = 10;

const trims = new WeakMap<File, VideoRange>();

/** The trim of a file, or `undefined` when it is kept whole. */
export function getVideoTrim(file: File): VideoRange | undefined {
  return trims.get(file);
}

/** Remembers the trim of a file; `null` forgets it. */
export function setVideoTrim(file: File, range: VideoRange | null): void {
  if (range === null) {
    console.debug(`[VIDEO-TRIM] ${file.name}: trim cleared`);
    trims.delete(file);
    return;
  }
  console.debug(
    `[VIDEO-TRIM] ${file.name}: trim ${range.startSeconds.toFixed(2)}-${range.endSeconds.toFixed(2)} s`
  );
  trims.set(file, range);
}

/** Whether `range` keeps (almost) the whole of a `totalSeconds` video, so nothing is cut. */
export function isWholeVideo(range: VideoRange, totalSeconds: number): boolean {
  return (
    range.startSeconds <= WHOLE_SLACK_SECONDS &&
    range.endSeconds >= totalSeconds - WHOLE_SLACK_SECONDS
  );
}

/** The length a range keeps, in seconds. */
export function rangeSeconds(range: VideoRange): number {
  return Math.max(0, range.endSeconds - range.startSeconds);
}

/** The shortest clip a video of `totalSeconds` allows (a video shorter than the floor keeps itself). */
function minSpan(totalSeconds: number): number {
  return Math.min(MIN_TRIM_SECONDS, totalSeconds);
}

/**
 * Moves ONE handle to `toSeconds`, clamped to the video and kept {@link MIN_TRIM_SECONDS} away from
 * the other handle, so the range is valid after every move whatever drives it (pointer or key).
 */
export function moveHandle(
  range: VideoRange,
  handle: 'start' | 'end',
  toSeconds: number,
  totalSeconds: number
): VideoRange {
  const span = minSpan(totalSeconds);
  if (handle === 'start') {
    const startSeconds = Math.min(Math.max(0, toSeconds), range.endSeconds - span);
    return { startSeconds: Math.max(0, startSeconds), endSeconds: range.endSeconds };
  }
  const endSeconds = Math.max(Math.min(totalSeconds, toSeconds), range.startSeconds + span);
  return { startSeconds: range.startSeconds, endSeconds: Math.min(totalSeconds, endSeconds) };
}

/**
 * Where a key sends a handle sitting at `currentSeconds`, or `null` for a key a slider ignores:
 * arrows move one step (Shift: ten), PageUp/PageDown ten, Home and End the ends of the video.
 * The result is not clamped against the other handle: {@link moveHandle} does that.
 */
export function keyTarget(
  key: string,
  shiftKey: boolean,
  currentSeconds: number,
  totalSeconds: number
): number | null {
  const step = shiftKey ? COARSE_STEP_SECONDS : FINE_STEP_SECONDS;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return currentSeconds + step;
    case 'ArrowLeft':
    case 'ArrowDown':
      return currentSeconds - step;
    case 'PageUp':
      return currentSeconds + COARSE_STEP_SECONDS;
    case 'PageDown':
      return currentSeconds - COARSE_STEP_SECONDS;
    case 'Home':
      return 0;
    case 'End':
      return totalSeconds;
    default:
      return null;
  }
}

/** `m:ss` (or `h:mm:ss`), the clock a member reads a position or a length on. */
export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const h = Math.floor(whole / 3600);
  const mm = Math.floor((whole % 3600) / 60);
  const ss = String(whole % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}
