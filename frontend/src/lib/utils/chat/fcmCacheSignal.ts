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
 * **A REFUSED TAKE IS OWED, WHOEVER ASKED FOR IT.** A take cannot run beside a catch-up drain
 * (`isMessageCatchupActive`), and a pause does not end a drain: a return during a cold-start drain
 * asks for a take the drain refuses. Every take therefore goes through {@link FcmCacheTaker.attempt},
 * and a refusal there - from the signal, the resume or the drain's end - marks the take owed, paid
 * by the drain's end on screen, or by the next return. Only a take that RUNS clears the debt. A
 * signal off screen owes nothing of its own: the return's resume asks, and its refusal owes.
 *
 * The file itself is the durable state - a missed event costs a delay to the next return, never an
 * entry.
 */
import { appendLog } from '$lib/utils/sessionLog';

/** The event the native side dispatches once a cache entry is on disk. */
export const NATIVE_FCM_CACHE_EVENT = 'canari:fcm-cache';

/** What the taker reads from the page at each decision - read then, never captured. */
export interface FcmCacheTakeGate {
  /** Whether the app is on screen (`isAppOnScreen`): off screen, the return's resume takes the file. */
  onScreen(): boolean;
  /** Whether a catch-up drain runs (`isMessageCatchupActive`): a take refused by it is owed. */
  catchingUp(): boolean;
  /**
   * Asks for one take (`flushFcmCache`), which must call {@link FcmCacheTaker.attempt} before it
   * touches the cache; `reason` is for its log lines.
   */
  take(reason: string): void;
}

/** The decisions of {@link createFcmCacheTaker}. */
export interface FcmCacheTaker {
  /** The native side says an entry was written. */
  signal(): void;
  /**
   * Whether a take may run NOW: false during a catch-up drain, and the take is then owed. Every
   * caller of the take asks this first, so no refusal is silent and none is forgotten.
   */
  attempt(reason: string): boolean;
  /** A catch-up drain ended: a take it refused runs now, or at the next return when off screen. */
  catchupEnded(): void;
  /** Whether a refused take is still owed (for tests and logs). */
  readonly owed: boolean;
}

/**
 * The page's half of the cache signal, as a pure state machine over {@link FcmCacheTakeGate}. A
 * repeated take is harmless - `consumeFcmCache` serializes its takes, and an empty take reads
 * nothing.
 */
export function createFcmCacheTaker(gate: FcmCacheTakeGate): FcmCacheTaker {
  let owed = false;
  return {
    signal() {
      if (!gate.onScreen()) {
        appendLog('[FCM_CACHE] an entry was written while off screen - the return takes it');
        return;
      }
      gate.take('the native side wrote an entry');
    },
    attempt(reason) {
      if (gate.catchingUp()) {
        owed = true;
        appendLog(`[FCM_CACHE] ${reason} - refused during a catch-up, owed to its end`);
        return false;
      }
      owed = false;
      return true;
    },
    catchupEnded() {
      if (!owed) return;
      if (!gate.onScreen()) {
        // Still owed: the return's resume asks, and runs it or owes it again.
        appendLog('[FCM_CACHE] a catch-up ended off screen - the owed take waits for the return');
        return;
      }
      gate.take('a catch-up ended with a take owed');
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
