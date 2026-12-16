import { Log } from '$lib/utils/Log';

type Listener = () => void;

const listeners = new Set<Listener>();

/**
 * Subscribes to "the member gateway socket just opened" (first open AND every reconnect); returns the
 * unsubscribe. A screen fed by signal-only frames (a live CanaQuiz game) refetches its own state on
 * it: a frame sent while the link was down or not yet open is never replayed, so the open itself is
 * the only moment such a screen knows it may have missed something.
 */
export function onGatewayOpen(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Called by the platform services when their gateway socket opens. A failing listener never starves the rest. */
export function publishGatewayOpen(): void {
  Log.d('GATEWAY', `link opened, ${listeners.size} listener(s)`);
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch (err) {
      Log.w('GATEWAY', 'a link-open listener failed', err);
    }
  }
}
