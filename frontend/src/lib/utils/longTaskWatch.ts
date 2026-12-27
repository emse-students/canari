import { Log } from '$lib/utils/Log';

/** A main-thread task at least this long is said (the browser's own "long task" threshold is 50 ms). */
export const LONG_TASK_REPORT_MS = 250;

/** The shape of the entries this reads, so a test can feed it without a browser. */
export interface LongTaskEntry {
  startTime: number;
  duration: number;
  /** Present on `long-animation-frame` entries only: the scripts that ran in the frame. */
  scripts?: FrameScript[];
  /** `long-animation-frame` only: when the render step began (ms since the page began). */
  renderStart?: number;
  /** `long-animation-frame` only: when style and layout began (ms since the page began). */
  styleAndLayoutStart?: number;
}

/** One script of a long animation frame (the fields the Chromium entry carries, all optional). */
interface FrameScript {
  duration: number;
  sourceURL?: string;
  sourceFunctionName?: string;
  invoker?: string;
  /** Character offset in the source: names the function in a minified chunk that has no name. */
  sourceCharPosition?: number;
}

/** How many of a slow frame's scripts are named, longest first. */
const FRAME_CULPRITS_SHOWN = 3;

/** Names the longest scripts of a slow frame, so the log says WHAT ran and not only how long. */
function describeFrameScripts(scripts: FrameScript[] | undefined): string {
  if (!scripts || scripts.length === 0) return 'no script attributed (layout, paint or style work)';
  return [...scripts]
    .sort((a, b) => b.duration - a.duration)
    .slice(0, FRAME_CULPRITS_SHOWN)
    .map((s) => {
      const file = (s.sourceURL ?? '').split('/').pop()?.split('?')[0] || 'inline';
      const fn = s.sourceFunctionName || s.invoker || 'anonymous';
      const at =
        typeof s.sourceCharPosition === 'number' && s.sourceCharPosition >= 0
          ? `:${s.sourceCharPosition}`
          : '';
      return `${fn} in ${file}${at} ${Math.round(s.duration)} ms`;
    })
    .join('; ');
}

/**
 * Splits a slow frame into script, render and style-and-layout time, so the log says WHICH phase held
 * the page and a frame with no script attributed is no longer a dead end. Empty when the browser gave
 * no phase marks (the split is only ever stated, never guessed).
 */
export function describeFramePhases(e: LongTaskEntry): string {
  const scriptMs = (e.scripts ?? []).reduce((sum, s) => sum + s.duration, 0);
  const end = e.startTime + e.duration;
  const hasMarks =
    typeof e.renderStart === 'number' &&
    typeof e.styleAndLayoutStart === 'number' &&
    e.renderStart > 0 &&
    e.styleAndLayoutStart >= e.renderStart;
  if (!hasMarks) return '';
  const parts = [
    `scripts ${Math.round(scriptMs)} ms`,
    `render ${Math.round(e.styleAndLayoutStart! - e.renderStart!)} ms`,
    `style and layout ${Math.round(Math.max(0, end - e.styleAndLayoutStart!))} ms`,
  ];
  return parts.length > 0 ? ` [${parts.join(', ')}]` : '';
}

/**
 * Says every main-thread stall of at least {@link LONG_TASK_REPORT_MS}, as one `[LONGTASK]` line with
 * when it started (ms since the page began) and how long it ran.
 *
 * WHY (owner web log 1.12.0): a ~2.5 s stall after `[RESTORE] ... seeded` showed only as three
 * responses logged in the same millisecond and a silent gap - the page was busy, and nothing said with
 * what. The line pins the stall's start and length against the log's own `[RESTORE]` / boot lines, so
 * the next log names the phase it falls in instead of a guess. A browser without the Long Tasks API
 * (Safari, WebKit WebViews) logs that at debug and watches nothing.
 *
 * @returns a function that stops the watch.
 */
export function watchLongTasks(
  observe: (
    cb: (entries: LongTaskEntry[]) => void
  ) => (() => void) | null = observeBrowserLongTasks,
  observeFrames: (
    cb: (entries: LongTaskEntry[]) => void
  ) => (() => void) | null = observeBrowserLongFrames
): () => void {
  Log.d('LONGTASK', 'watching main-thread stalls');
  // WHY frames first: a long animation frame (Chromium 123+) contains every long task and also names
  // WHICH script ran, so where it exists it is the ONLY reporter (one line per stall, never two).
  const stopFrames = observeFrames((entries) => {
    for (const e of entries) {
      if (e.duration < LONG_TASK_REPORT_MS) continue;
      Log.i(
        'LONGTASK',
        `slow frame ${Math.round(e.duration)} ms, from ${Math.round(e.startTime)} ms: ${describeFrameScripts(e.scripts)}${describeFramePhases(e)}`
      );
    }
  });
  // Where frames are unsupported (WebKit, Firefox) the long-task observer reports instead.
  const stop = stopFrames
    ? null
    : observe((entries) => {
        for (const e of entries) {
          if (e.duration < LONG_TASK_REPORT_MS) continue;
          Log.i(
            'LONGTASK',
            `main thread busy ${Math.round(e.duration)} ms, from ${Math.round(e.startTime)} ms after the page began`
          );
        }
      });
  if (!stop && !stopFrames) {
    Log.d('LONGTASK', 'the Long Tasks API is not available here - no stall is reported');
    return () => {};
  }
  return () => {
    stop?.();
    stopFrames?.();
  };
}

/** The browser's `longtask` observer, or `null` where it does not exist. */
function observeBrowserLongTasks(cb: (entries: LongTaskEntry[]) => void): (() => void) | null {
  return observeEntryType('longtask', cb);
}

/** The browser's `long-animation-frame` observer (script attribution), or `null` where it does not exist. */
function observeBrowserLongFrames(cb: (entries: LongTaskEntry[]) => void): (() => void) | null {
  return observeEntryType('long-animation-frame', cb);
}

function observeEntryType(
  type: string,
  cb: (entries: LongTaskEntry[]) => void
): (() => void) | null {
  if (typeof PerformanceObserver === 'undefined') return null;
  if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return null;
  try {
    const observer = new PerformanceObserver((list) =>
      cb(list.getEntries() as unknown as LongTaskEntry[])
    );
    observer.observe({ type, buffered: true });
    return () => observer.disconnect();
  } catch (e) {
    Log.i('LONGTASK', `the ${type} observer could not start: ${String(e)}`);
    return null;
  }
}
