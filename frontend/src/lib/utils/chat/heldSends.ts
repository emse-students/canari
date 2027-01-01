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
 * is never lost). `release` therefore runs every hold, handing each its own `target`: a tile tap at
 * `localReady` moves the selection and can never orphan a hold.
 *
 * TWO LANES: TEXTS NEVER WAIT FOR A PREPARATION. Files, voice notes and shares are prepared (an
 * upload-limit fetch with no timeout, a video re-encode) for as long as that takes, and a text held
 * behind one would live in memory only. Texts therefore run in their own typed order up to their
 * durable enqueue, and the preparations run in theirs, beside them. The accepted cost: A TEXT MAY
 * LAND BEFORE A SLOWER FILE PICKED BEFORE IT (principle 2: the text is durable at once). A text
 * released that way takes no file that is still being prepared: the file is staged afterwards, in
 * the composer of its conversation.
 *
 * A HOLD STAYS IN THE QUEUE, AND IN THE COUNT, UNTIL IT HAS SETTLED, so nothing still in memory only
 * is ever unseen. A release never waits for DELIVERY, which may not settle on a salon gate.
 *
 * A HOLD BELONGS TO THE SESSION IT WAS TAKEN IN (`stillCurrent`), asked before each one runs. After
 * a sign-out an unstarted hold is DROPPED, not given back: a text's late draft writer refuses to
 * write into the next account, and the toast only counts it.
 */

/** Which order a hold belongs to: typed texts, or the preparations (files, voice notes, shares). */
export type HeldSendLane = 'text' | 'prep';

/** One send waiting for the session. */
export interface HeldSend {
  /** What it is, for the log - never its content. */
  what: string;
  /** The conversation selected when it was pressed. */
  target: string | null;
  /** The lane it is ordered in: one lane never waits for the other. */
  lane: HeldSendLane;
  /**
   * The ordinary send, run when the session is up, into `target` (not into the current selection).
   * It may return a promise: the next hold OF ITS LANE waits for it. It settles at durable enqueue
   * or staging, never at delivery. `keepCounted` keeps the hold in the queue until `until` settles
   * too, without holding the lane back (a text that could not be made durable). It is handed to a
   * HELD run only, never to a send made with the session up.
   */
  run: (
    target: string | null,
    keepCounted?: (until: Promise<unknown>) => void
  ) => void | Promise<void>;
  /**
   * Called instead of `run` when the send is NOT run - the queue was dropped - for a send that
   * owns something to release (a share's copies on disk, which nothing else would delete).
   */
  discard?: () => void;
  /**
   * Whether the session the send was held in is still the current one; asked right before `run`.
   * False drops the hold (`discard`) and reports it in {@link HeldSendRelease.expired}.
   */
  stillCurrent?: () => boolean;
}

/** What {@link HeldSendQueue.release} did. */
export interface HeldSendRelease {
  sent: HeldSend[];
  /** Holds NOT run because their session had ended. */
  expired: HeldSend[];
}

/** What a release tells its caller while it runs. */
export interface HeldSendHooks {
  /** A hold's run threw; the rest still go. */
  onError?: (send: HeldSend, error: unknown) => void;
  /** A hold left the queue: `size` and `targets` changed. */
  onSettled?: () => void;
  /** The expired holds of one lane, as soon as that lane has ended. */
  onExpired?: (expired: HeldSend[]) => void;
}

/** The queue behind the chat page's held sends; pure, so its rules are tested without a page. */
export interface HeldSendQueue {
  /** Every hold not yet settled, whether or not it is running. */
  readonly size: number;
  /** The holds no release has taken yet. */
  readonly waiting: number;
  /** The conversation each unsettled send goes to. */
  targets(): Array<string | null>;
  hold(send: HeldSend): void;
  /**
   * Runs every waiting send INTO ITS OWN target, each lane in its own order. A failure of one is
   * reported to `onError` and never stops the rest.
   */
  release(hooks?: HeldSendHooks): Promise<HeldSendRelease>;
  /**
   * Empties the queue and returns every unsettled send. Those not started are discarded and will
   * never run; one already running cannot be called back, and is returned so the caller says it.
   */
  drop(): HeldSend[];
}

/** One queued send and how far it got. */
interface Entry {
  send: HeldSend;
  claimed: boolean;
  started: boolean;
}

/** Creates an empty {@link HeldSendQueue}. */
export function createHeldSendQueue(): HeldSendQueue {
  let queue: Entry[] = [];
  return {
    get size() {
      return queue.length;
    },
    get waiting() {
      return queue.filter((e) => !e.claimed).length;
    },
    targets() {
      return queue.map((e) => e.send.target);
    },
    hold(send) {
      queue.push({ send, claimed: false, started: false });
    },
    async release(hooks = {}) {
      const taken = queue.filter((e) => !e.claimed);
      for (const entry of taken) entry.claimed = true;
      const result: HeldSendRelease = { sent: [], expired: [] };
      const settle = (entry: Entry) => {
        queue = queue.filter((e) => e !== entry);
        hooks.onSettled?.();
      };
      const runLane = async (lane: HeldSendLane) => {
        const expired: HeldSend[] = [];
        for (const entry of taken.filter((e) => e.send.lane === lane)) {
          const h = entry.send;
          // Dropped while it waited its turn: already discarded and reported.
          if (!queue.includes(entry)) continue;
          const kept: Array<Promise<unknown>> = [];
          try {
            if (h.stillCurrent && !h.stillCurrent()) {
              expired.push(h);
              h.discard?.();
            } else {
              entry.started = true;
              result.sent.push(h);
              await h.run(h.target, (until) => void kept.push(until));
            }
          } catch (e) {
            // One hold failing never strands the others; the caller says what was lost.
            hooks.onError?.(h, e);
          }
          if (kept.length === 0) settle(entry);
          else void Promise.allSettled(kept).then(() => settle(entry));
        }
        if (expired.length > 0) {
          result.expired.push(...expired);
          hooks.onExpired?.(expired);
        }
      };
      await Promise.all([runLane('text'), runLane('prep')]);
      return result;
    },
    drop() {
      const taken = queue;
      queue = [];
      for (const e of taken) if (!e.started) e.send.discard?.();
      return taken.map((e) => e.send);
    },
  };
}
