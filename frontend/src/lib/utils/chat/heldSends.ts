/**
 * Sends made during a notification landing's LOCAL PREVIEW (F1), held until the session is up.
 *
 * WHY HELD, AND WHY IN MEMORY. The send path keeps its rule: the optimistic echo and the outbox
 * entry are written in ONE transaction (`saveMessageWithOutboxEntry`), encrypted before it opens,
 * and only then is anything flushed. That write needs the session's store and the outbox
 * controller, which `loginImpl` registers in the same synchronous run that sets `isLoggedIn` - so a
 * send pressed before that instant cannot be made durable yet, and handing it to the outbox early
 * would be a send with no queue. It is held here, in order, and replayed through the ordinary path
 * when the session comes up (an event, not a timer).
 *
 * EACH SEND REMEMBERS ITS CONVERSATION AND IS RELEASED INTO IT. The ordinary path sends to whatever
 * is selected when it runs, so a send replayed after the selection moved would go to the WRONG
 * conversation - and discarding it instead loses what the member wrote (principle 2: the essential
 * is never lost). `release` therefore runs EVERY hold, in order, handing each its own `target`: a tile
 * tap at `localReady` moves the selection and can never orphan a hold.
 */

/** One send waiting for the session. */
export interface HeldSend {
  /** What it is, for the log - never its content. */
  what: string;
  /** The conversation selected when it was pressed. */
  target: string | null;
  /**
   * The ordinary send, run when the session is up, into `target` (not into the current selection).
   * It may return a promise: the release waits for it before the next hold, so a held text never
   * overtakes the held files staged before it.
   */
  run: (target: string | null) => void | Promise<void>;
  /**
   * Called instead of `run` when the send is NOT run - the queue was dropped - for a send that
   * owns something to release (a share's copies on disk, which nothing else would delete).
   */
  discard?: () => void;
}

/** What {@link HeldSendQueue.release} did. */
export interface HeldSendRelease {
  sent: HeldSend[];
}

/** The queue behind the chat page's held sends; pure, so its rules are tested without a page. */
export interface HeldSendQueue {
  readonly size: number;
  hold(send: HeldSend): void;
  /**
   * Runs, in order, every send INTO ITS OWN target, each one settled before the next starts;
   * empties the queue at once. A failure of one is reported to `onError` and never stops the rest.
   */
  release(onError?: (send: HeldSend, error: unknown) => void): Promise<HeldSendRelease>;
  /** Empties the queue without running anything, and returns what it held. */
  drop(): HeldSend[];
}

/** Creates an empty {@link HeldSendQueue}. */
export function createHeldSendQueue(): HeldSendQueue {
  let queue: HeldSend[] = [];
  return {
    get size() {
      return queue.length;
    },
    hold(send) {
      queue.push(send);
    },
    async release(onError) {
      const taken = queue;
      queue = [];
      for (const h of taken) {
        try {
          await h.run(h.target);
        } catch (e) {
          // One hold failing never strands the others; the caller says what was lost.
          onError?.(h, e);
        }
      }
      return { sent: taken };
    },
    drop() {
      const taken = queue;
      queue = [];
      for (const h of taken) h.discard?.();
      return taken;
    },
  };
}
