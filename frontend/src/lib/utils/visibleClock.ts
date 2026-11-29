/**
 * TIME THE PAGE WAS ON SCREEN - the clock a "this is taking too long" alarm reads.
 *
 * The wall clock counts time the page never had. A hidden page is throttled, then frozen or put to
 * sleep with the machine, and runs nothing meanwhile; a phase that started just before is "stuck"
 * by the wall clock for as long as the page was away. That is how a hidden tab reported `[QUEUE]
 * STUCK in processMessage ... for 101s` the instant it came back (owner web log `1.8.3`,
 * 2026-11-27 18:02:05): the page had been hidden since 17:56:18, and the phase finished as soon as
 * it was shown. Every engine says when a page leaves and returns to the screen
 * (`visibilitychange`), and a page is only ever frozen while hidden, so the hidden time is the one
 * the page may not be blamed for - read from that event, never guessed from a gap between ticks.
 *
 * What this clock does NOT say: whether hidden work is SLOW. That is a real cost (a drain or a
 * checkpoint that stalls while hidden, docs/wiki/backlog.d), and a reader that wants it measures
 * the wall time beside this one - see {@link VisibleStopwatch.hiddenMs}.
 */

let installed = false;
/** Hidden time accumulated by the spells that have ended. */
let hiddenTotalMs = 0;
/** When the current hidden spell began, or `null` while the page is visible. */
let hiddenSince: number | null = null;

function install(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  hiddenSince = document.visibilityState === 'hidden' ? Date.now() : null;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hiddenSince ??= Date.now();
    } else if (hiddenSince !== null) {
      hiddenTotalMs += Date.now() - hiddenSince;
      hiddenSince = null;
    }
  });
}

/** Every millisecond this document has spent hidden since it started watching, the current spell included. */
function hiddenMsSoFar(): number {
  install();
  return hiddenTotalMs + (hiddenSince === null ? 0 : Date.now() - hiddenSince);
}

/** A stopwatch that tells the time the page was on screen from the time it was away. */
export interface VisibleStopwatch {
  /** Milliseconds since the start during which the page was visible: the time it could have worked. */
  visibleMs(): number;
  /** Milliseconds since the start during which the page was hidden (throttled, frozen or asleep). */
  hiddenMs(): number;
}

/**
 * Starts a {@link VisibleStopwatch}. Without a document (a worker, a unit test in node) nothing is
 * ever hidden and it reads the wall clock.
 */
export function startVisibleStopwatch(): VisibleStopwatch {
  const startedAt = Date.now();
  const hiddenAtStart = hiddenMsSoFar();
  const hiddenMs = () => hiddenMsSoFar() - hiddenAtStart;
  return {
    hiddenMs,
    visibleMs: () => Date.now() - startedAt - hiddenMs(),
  };
}
