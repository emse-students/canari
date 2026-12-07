/**
 * One reconnect retry for every surface that downloads media.
 *
 * A download that failed because the media service was never reached (`'unreachable'`: offline
 * cold start, offline unlock, a dropped link) is repaired by the link coming back, so every such
 * surface must draw again on its own. This used to be a side effect of a token-presence gate
 * (the token arrived on reconnect and re-ran the download effect); the gate is gone, so the retry
 * is stated here, once, and each surface only says WHEN it is waiting and WHAT to do.
 *
 * The waiting surfaces share ONE `connectivity.onReconnect` subscription and ONE log line per
 * episode (the first to wait, then the reconnect that draws them all again), so an offline launch
 * with forty visible cards is two lines, not eighty.
 */
import { connectivity } from '$lib/stores/connectivity.svelte';
import type { MediaFailureCause } from '$lib/utils/mediaErrors';
import { Log } from '$lib/utils/Log';

/** The surfaces waiting for the link, each with its own "draw again". */
const waiting: Array<() => void> = [];
let unsubscribe: (() => void) | null = null;

/** Draws every waiting surface again, once, when the link is back. */
function onLinkBack(): void {
  const retries = [...waiting];
  Log.d('MEDIA_RETRY', `link back: drawing ${retries.length} waiting media again`);
  for (const retry of retries) {
    try {
      retry();
    } catch (err) {
      Log.w('MEDIA_RETRY', 'a media retry threw after the link came back', err);
    }
  }
}

function addWaiter(retry: () => void): () => void {
  if (waiting.length === 0) {
    Log.d('MEDIA_RETRY', 'media waiting for the link: they draw again on reconnect');
    unsubscribe = connectivity.onReconnect(onLinkBack);
  }
  waiting.push(retry);
  return () => {
    const at = waiting.indexOf(retry);
    if (at >= 0) waiting.splice(at, 1);
    if (waiting.length === 0 && unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  };
}

/**
 * While `failure()` is `'unreachable'`, runs `retry` when the link comes back. Any other cause
 * (`corrupt`, `expired`, `other`) is not repaired by the network and never retries here.
 * Call it during component initialisation (it registers an effect).
 *
 * @param failure  Reads the surface's current failure cause (reactive).
 * @param retry    Bumps the surface's attempt counter so its download effect runs again.
 */
export function retryMediaOnReconnect(
  failure: () => MediaFailureCause | null,
  retry: () => void
): void {
  $effect(() => {
    if (failure() !== 'unreachable') return;
    return addWaiter(retry);
  });
}
