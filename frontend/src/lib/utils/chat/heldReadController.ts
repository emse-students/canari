/**
 * The ONE reading an open window holds for a server time, owned by the ACCOUNT that took it.
 *
 * Wraps the per-account bookkeeping of `serverClock.ts` for the receipt effect of `MainChatPage`:
 * the hold, its wake-up and the account are released together - when the reader leaves the
 * conversation, when the account signs out or switches (the release goes under the account that TOOK
 * the hold, never the current session's), or when the read is no longer blocked. A hold left under
 * an account that came back later in the same page life would keep a stale badge in the restore.
 */
import {
  holdReadForServerTime,
  onFirstServerTime,
  releaseReadHeldForServerTime,
} from './serverClock';

/** A controller for one window. `wake` is called when the first server time arrives. */
export function createHeldReadController(wake: () => void) {
  let held: { userId: string; conversationId: string } | null = null;
  let cancelWake: (() => void) | null = null;

  function release(reason: string): void {
    if (!held) return;
    const { userId, conversationId } = held;
    held = null;
    cancelWake?.();
    cancelWake = null;
    console.debug(`[READ] held read of ${conversationId.slice(0, 8)} released (${reason})`);
    releaseReadHeldForServerTime(userId, conversationId);
  }

  return {
    /**
     * Called first in every run of the effect: a hold under another account or another
     * conversation than the current one is released (sign-out, switch, leave).
     */
    follow(userId: string, conversationId: string | null | undefined): void {
      if (held && (held.userId !== userId || held.conversationId !== conversationId)) {
        release(held.userId !== userId ? 'account changed' : 'conversation left');
      }
    },
    /** Holds `conversationId` for `userId` and registers the one wake-up. */
    hold(userId: string, conversationId: string): void {
      if (held && (held.userId !== userId || held.conversationId !== conversationId)) {
        release('another read took the hold');
      }
      held = { userId, conversationId };
      holdReadForServerTime(userId, conversationId);
      if (!cancelWake) {
        cancelWake = onFirstServerTime(userId, () => {
          cancelWake = null;
          wake();
        });
      }
    },
    /** The read is no longer blocked (the mark can move): drop the hold and its wake-up. */
    unblocked(userId: string, conversationId: string): void {
      if (held && held.userId === userId && held.conversationId === conversationId) {
        release('no longer blocked');
      }
    },
    /** Whether anything is held (tests). */
    isHolding(): boolean {
      return held !== null;
    },
  };
}
