/**
 * WHEN THE PAGE TAKES THE NATIVE PUSH CACHE WHILE IT IS ON SCREEN - on the native side's word,
 * never on a clock.
 *
 * The native writers of `fcm_message_cache.ndjson` (Android `appendFcmCacheEntry`, iOS
 * `CanariAppendFcmCacheEntry`) dispatch {@link NATIVE_FCM_CACHE_EVENT} on the live page once an
 * entry is ON DISK. The page takes the cache on that event, and on every return to the front (the
 * resume sequence's `fcm` step) and at login - the three moments an entry can be owed. Until
 * 1.9.0 a 5 s interval took it instead, all day, whether anything had been written or not
 * (backlog `p2-the-fcm-cache-take-is-driven-by-a-five-second-timer`).
 *
 * A signal the page cannot act on NOW is not dropped: off screen, the return's resume takes the
 * file; during a catch-up drain (`isMessageCatchupActive`, which `flushFcmCache` refuses to run
 * beside), the take is OWED and runs when the drain ends ({@link FcmCacheTaker.catchupEnded}). The
 * file itself is the durable state - a missed event costs a delay to the next resume, never an entry.
 */
import { appendLog } from '$lib/utils/sessionLog';

/** The event the native side dispatches once a cache entry is on disk. */
export const NATIVE_FCM_CACHE_EVENT = 'canari:fcm-cache';

/** What the taker reads from the page at each decision - read then, never captured. */
export interface FcmCacheTakeGate {
  /** Whether the app is on screen (`isAppOnScreen`): off screen, the return's resume takes the file. */
  onScreen(): boolean;
  /** Whether a catch-up drain runs (`isMessageCatchupActive`): the take waits for its end. */
  catchingUp(): boolean;
  /** Runs one take (`flushFcmCache`); `reason` is for its log line. */
  take(reason: string): void;
}

/** The decisions of {@link createFcmCacheTaker}. */
export interface FcmCacheTaker {
  /** The native side says an entry was written. */
  signal(): void;
  /** A catch-up drain ended: a take it held back runs now. */
  catchupEnded(): void;
  /** Whether a take is owed to the end of a catch-up drain (for tests and logs). */
  readonly owed: boolean;
}

/**
 * The page's half of the cache signal, as a pure state machine over {@link FcmCacheTakeGate}: a
 * signal on screen and outside a drain takes now; inside a drain it is owed to the drain's end; off
 * screen it is left to the return's resume. A repeated signal is harmless - `consumeFcmCache`
 * serializes its takes, and an empty take reads nothing.
 */
export function createFcmCacheTaker(gate: FcmCacheTakeGate): FcmCacheTaker {
  let owed = false;
  return {
    signal() {
      if (!gate.onScreen()) {
        // A take owed to a drain's end is the resume's now: it takes the whole file.
        owed = false;
        appendLog('[FCM_CACHE] an entry was written while off screen - the return takes it');
        return;
      }
      if (gate.catchingUp()) {
        owed = true;
        appendLog('[FCM_CACHE] an entry was written during a catch-up - taken at its end');
        return;
      }
      owed = false;
      gate.take('the native side wrote an entry');
    },
    catchupEnded() {
      if (!owed) return;
      owed = false;
      if (!gate.onScreen()) {
        appendLog('[FCM_CACHE] a catch-up ended off screen - the return takes the owed entry');
        return;
      }
      gate.take('a catch-up ended with an entry owed');
    },
    get owed() {
      return owed;
    },
  };
}

/**
 * Calls `onWritten` on every {@link NATIVE_FCM_CACHE_EVENT}. Returns the unsubscribe; a no-op
 * outside a browser.
 */
export function listenForNativeFcmCache(onWritten: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => onWritten();
  window.addEventListener(NATIVE_FCM_CACHE_EVENT, handler);
  return () => window.removeEventListener(NATIVE_FCM_CACHE_EVENT, handler);
}
