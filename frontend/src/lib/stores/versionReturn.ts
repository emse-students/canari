import { Log } from '$lib/utils/Log';
import { onAppViewChange } from '$lib/utils/appForeground';

/**
 * ONE `GET /api/version` PER RETURN TO THE APP, NOT ONE PER SIGNAL OF IT.
 *
 * Coming back to the app is announced by several signals at once: the window's `focus`, the page's
 * `visibilitychange`, and on a phone the shell's foreground edge. The root layout listened to
 * `focus` and `visibilitychange` separately (the login page to three more), and `inflight` dedupes
 * only requests that overlap, so a return that answered fast was asked twice. One production day
 * measured ~6 reads per client (2026-12-16, backlog `repeated-reads-of-the-same-answer`).
 *
 * The fact that makes a read worth taking is that the app LEFT: a blur, a hidden page, a
 * background edge. This latches it, and the first return signal after it consumes the latch, so
 * the second signal of the same return finds nothing to ask for. A `focus` with no departure
 * before it (a script's `window.focus()`, the first focus after the mount read) asks nothing: it
 * changed nothing about the answer. No clock decides any of it.
 *
 * @param refresh - Raises the forced read (`refreshAppVersionCheck`).
 * @returns The unsubscribe.
 */
export function watchVersionReturns(refresh: () => void): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  // The mount read already covers the app as it stands now: nothing is owed until it leaves.
  let left = false;

  const onLeave = (why: string) => {
    if (!left) Log.d('VERSION', `the app left (${why}) - a return will ask once`);
    left = true;
  };
  const onReturn = (why: string) => {
    if (!left) {
      Log.d('VERSION', `return signal (${why}) with no departure before it - nothing to ask`);
      return;
    }
    left = false;
    Log.d('VERSION', `the app returned (${why}) - asking once`);
    refresh();
  };

  const onBlur = () => onLeave('blur');
  const onFocus = () => onReturn('focus');
  window.addEventListener('blur', onBlur);
  window.addEventListener('focus', onFocus);
  // The combined edge reports a trip once even where the page API and the shell both speak
  // (iOS), and is the ONLY signal a phone's WebView gives (its page stays `visible`).
  const offView = onAppViewChange((inView) => (inView ? onReturn('view') : onLeave('view')));

  return () => {
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('focus', onFocus);
    offView();
  };
}
