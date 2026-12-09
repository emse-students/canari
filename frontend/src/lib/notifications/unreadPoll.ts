import { createPausableInterval } from '$lib/utils/backgroundPausableInterval';
import { postNotifStore } from '$lib/stores/postNotifStore.svelte';
import { Log } from '$lib/utils/Log';

/** Poll period of the unread count, in milliseconds. */
export const UNREAD_POLL_MS = 60_000;

let holders = 0;
let stop: (() => void) | null = null;

/**
 * THE ONE OWNER OF THE UNREAD-COUNT POLL. Both bars that show the count (the desktop rail's
 * Notifications badge and the phone header's bell) are mounted in the same page and only CSS hides
 * one of them, so each starting its own interval ran two polls at once. Each bar acquires here;
 * the first acquirer starts the single interval, the last release stops it.
 *
 * @returns release function - call on unmount.
 */
export function acquireUnreadPoll(): () => void {
  holders += 1;
  Log.d('[unreadPoll] acquire, holders =', holders);
  if (stop === null)
    stop = createPausableInterval(() => void postNotifStore.load(), UNREAD_POLL_MS);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders -= 1;
    Log.d('[unreadPoll] release, holders =', holders);
    if (holders === 0 && stop !== null) {
      stop();
      stop = null;
    }
  };
}
