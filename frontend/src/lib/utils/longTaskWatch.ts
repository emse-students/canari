import { Log } from '$lib/utils/Log';

/** A main-thread task at least this long is said (the browser's own "long task" threshold is 50 ms). */
export const LONG_TASK_REPORT_MS = 250;

/** The shape of the entries this reads, so a test can feed it without a browser. */
export interface LongTaskEntry {
  startTime: number;
  duration: number;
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
  observe: (cb: (entries: LongTaskEntry[]) => void) => (() => void) | null = observeBrowserLongTasks
): () => void {
  Log.d('LONGTASK', 'watching main-thread stalls');
  const stop = observe((entries) => {
    for (const e of entries) {
      if (e.duration < LONG_TASK_REPORT_MS) continue;
      Log.i(
        'LONGTASK',
        `main thread busy ${Math.round(e.duration)} ms, from ${Math.round(e.startTime)} ms after the page began`
      );
    }
  });
  if (!stop) {
    Log.d('LONGTASK', 'the Long Tasks API is not available here - no stall is reported');
    return () => {};
  }
  return stop;
}

/** The browser's `longtask` observer, or `null` where it does not exist. */
function observeBrowserLongTasks(cb: (entries: LongTaskEntry[]) => void): (() => void) | null {
  if (typeof PerformanceObserver === 'undefined') return null;
  if (!PerformanceObserver.supportedEntryTypes?.includes('longtask')) return null;
  try {
    const observer = new PerformanceObserver((list) => cb(list.getEntries()));
    observer.observe({ type: 'longtask', buffered: true });
    return () => observer.disconnect();
  } catch (e) {
    Log.i('LONGTASK', `the observer could not start: ${String(e)}`);
    return null;
  }
}
