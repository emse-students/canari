/**
 * THE FEED'S LIVE CARD IS TOLD WHEN THE LIST OF OPEN LIVES CHANGES, NEVER POLLING IT (owner web log
 * 1.8.3: 307 `GET /api/lives` in two days on an account with nothing on air, a read every 10 s, none
 * answering differently from the one before).
 *
 * Two things say "the list may have changed" and carry nothing else:
 * - the server's `live.list.changed` frame, sent to every account whose list may carry a live that
 *   just went on air (`signalLiveListChanged`, social-service);
 * - the gateway socket (re)opening: a frame sent while it was down is never replayed.
 *
 * On the web only the LEADER tab holds the socket (`tabLeader.ts`), so what it hears is passed to the
 * other tabs of the browser, content-free, as the admin badges do (`adminQueueCounts`). The end of a
 * live is not signalled: while one is listed the card reads on its preview period and sees the end
 * there ([live](docs/wiki/frontend/modules/live.md#the-feed-card-is-told-not-polling-2026-12-17)).
 */
import { Log } from '$lib/utils/Log';

/** The socket frame (`LIVE_LIST_CHANGED_EVENT` on the server): it carries nothing. */
export const LIVE_LIST_CHANGED_FRAME = 'live.list.changed';

/** Why the list may have changed: the server said so, or the socket reopened, or another tab heard one. */
export type LiveListChangeWhy = 'frame' | 'socket-open' | 'another-tab';

const TAB_CHANNEL = 'canari-live-list';
const listeners = new Set<(why: LiveListChangeWhy) => void>();
let tabChannel: BroadcastChannel | null = null;

function ensureTabChannel(): void {
  if (tabChannel || typeof BroadcastChannel === 'undefined') return;
  tabChannel = new BroadcastChannel(TAB_CHANNEL);
  tabChannel.onmessage = () => {
    Log.d('liveListSignal', 'another tab heard a change of the live list');
    for (const listener of Array.from(listeners)) listener('another-tab');
  };
}

/**
 * Registers a reader of the signal (the feed card, while mounted); returns its removal. With no
 * reader a change asks nothing: a signal heard with no card to read it is dropped, and the card's
 * own mount reads the list.
 */
export function followLiveListChanges(onChange: (why: LiveListChangeWhy) => void): () => void {
  listeners.add(onChange);
  ensureTabChannel();
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0 && tabChannel) {
      tabChannel.close();
      tabChannel = null;
    }
  };
}

/**
 * This tab's socket said the list may have changed (a `live.list.changed` frame, or the socket
 * reopening): the readers here read, and the other tabs of this browser are told. Never throws.
 */
export function liveListChanged(why: 'frame' | 'socket-open'): void {
  if (listeners.size === 0) {
    Log.d('liveListSignal', `${why}: no feed card is mounted here, nothing asked`);
  } else {
    Log.d('liveListSignal', `${why}: the feed card reads the list`);
    for (const listener of Array.from(listeners)) {
      try {
        listener(why);
      } catch (err) {
        Log.w('liveListSignal', 'a reader of the signal threw', err);
      }
    }
  }
  // THE LEADER TELLS THE OTHERS EVEN WITH NO CARD OF ITS OWN: the tab holding the socket may be on
  // another page while a follower tab shows the feed, so a short-lived channel carries the word.
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = tabChannel ?? new BroadcastChannel(TAB_CHANNEL);
  try {
    channel.postMessage('changed');
  } catch (err) {
    Log.w('liveListSignal', 'the other tabs could not be told', err);
  } finally {
    if (channel !== tabChannel) channel.close();
  }
}
