import { isAppOnScreen, onAppScreenChange } from '$lib/utils/appForeground';

/**
 * Creates an interval that automatically pauses when the app leaves the screen
 * (app backgrounded on Android/iOS, tab hidden on web) and resumes when it is back.
 *
 * Calls `fn` once immediately if the app is currently on screen, then every `ms`
 * milliseconds. Safe to call during SSR (no-op if `document` is unavailable).
 *
 * THE SCREEN FACT, NOT `visibilitychange` (1.8.4-alpha.1 reading, Mi 9T, 2026-11-29). An Android
 * activity can be paused while its WebView keeps reporting `visible`, so an interval keyed on the
 * visibility API kept polling presence into the link the OS was starving, and its request came back
 * as `server unreachable`. `onAppScreenChange` reports the edge whichever signal gives it - the
 * shell's `canari:foreground` or the page's visibility - once per change, and is exactly
 * `visibilitychange` on web and desktop (`utils/appForeground.ts`).
 *
 * @returns Cleanup function - call on component unmount or to stop the interval permanently.
 */
export function createPausableInterval(fn: () => void, ms: number): () => void {
  if (typeof document === 'undefined') return () => {};

  let timer: ReturnType<typeof setInterval> | null = null;

  function start() {
    if (timer !== null) return;
    fn();
    timer = setInterval(fn, ms);
  }

  function stop() {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  const offScreenChange = onAppScreenChange((onScreen) => {
    if (onScreen) start();
    else stop();
  });

  if (isAppOnScreen()) {
    start();
  }

  return () => {
    stop();
    offScreenChange();
  };
}
