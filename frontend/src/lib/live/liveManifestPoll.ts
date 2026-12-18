import { LIVE_MANIFEST_POLL_MS, LIVE_POLL_MAX_MS, LIVE_POLL_MIN_MS } from './constants';
import type { LiveManifest } from './types';

/**
 * HOW LONG TO WAIT BEFORE THE NEXT MANIFEST POLL, in ms: the server's `pollAfterMs` (it follows the
 * audience, live-scaling F3), clamped to [{@link LIVE_POLL_MIN_MS}, {@link LIVE_POLL_MAX_MS}]. A
 * server that does not send it (an older one) or sends something that is not a finite number gets
 * {@link LIVE_MANIFEST_POLL_MS}: the answer of the poll before this field existed, so no old server
 * changes behaviour.
 */
export function manifestPollMs(manifest: Pick<LiveManifest, 'pollAfterMs'>): number {
  const told = manifest.pollAfterMs;
  if (typeof told !== 'number' || !Number.isFinite(told)) return LIVE_MANIFEST_POLL_MS;
  const clamped = Math.min(LIVE_POLL_MAX_MS, Math.max(LIVE_POLL_MIN_MS, told));
  // Only a value OUTSIDE the bounds is a signal; a fractional one is rounded without a word.
  if (clamped !== told) {
    console.warn(`[LIVE] manifest pollAfterMs ${told} outside the bounds, using ${clamped}`);
  }
  return Math.round(clamped);
}
