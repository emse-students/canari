/**
 * TEXTS typed during a notification landing's LOCAL PREVIEW (F1), held until the session is up.
 *
 * WHY HELD, AND WHY IN MEMORY. The send path keeps its rule: the optimistic echo and the outbox
 * entry are written in ONE transaction (`saveMessageWithOutboxEntry`), encrypted before it opens,
 * and only then is anything flushed. That write needs the session's store and the outbox
 * controller, which `loginImpl` registers in the same synchronous run that sets `isLoggedIn` - so a
 * send pressed before that instant cannot be made durable yet, and handing it to the outbox early
 * would be a send with no queue. It is held here, in order, and replayed through the ordinary path
 * when the session comes up (an event, not a timer).
 *
 * ONLY TEXT IS HELD: files, voice notes and shares are disabled until `mlsReady`. Holding them beside
 * texts made what a text carried depend on disk and network speed (determinism), and kept a message
 * in memory behind a preparation of unbounded length (principle 2: a text is durable at once).
 *
 * EACH SEND REMEMBERS ITS CONVERSATION AND IS RELEASED INTO IT. The ordinary path sends to whatever
 * is selected when it runs, so a send replayed after the selection moved would go to the WRONG
 * conversation - and discarding it instead loses what the member wrote. Each is handed its own
 * `target`: a tile tap at `localReady` moves the selection and can never orphan a hold.
 *
 * TYPED ORDER, ONE RELEASE AT A TIME. Each send settles at its durable enqueue before the next
 * starts, never at delivery, which may not settle on a salon gate. It stays in the queue, and in
 * the count, until it has settled.
 *
 * A HOLD BELONGS TO THE SESSION IT WAS TAKEN IN (`stillCurrent`), asked before each one runs. After
 * a sign-out an unstarted hold is DROPPED, not given back: the text's late draft writer refuses to
 * write into the next account, and the toast only counts it.
 */

/** One send waiting for the session. */
export interface HeldSend {
  /** What it is, for the log - never its content. */
  what: string;
  /** The conversation selected when it was pressed. */
  target: string | null;
  /**
   * The ordinary send, run when the session is up, into `target` (not into the current selection).
   * It may return a promise: the next hold waits for it. It settles at durable enqueue, never at
   * delivery. `keepCounted` keeps the hold in the queue until `until` settles too, without holding
   * the next one back (a text that could not be made durable). It is handed to a HELD run only,
   * never to a send made with the session up.
   */
  run: (
    target: string | null,
    keepCounted?: (until: Promise<unknown>) => void
  ) => void | Promise<void>;
  /** Called instead of `run` when the send is NOT run: the queue was dropped, or it expired. */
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

/** One {@link HeldSendQueue.release} call. */
export interface HeldSendReleaseCall {
  /** True when this call started the release; false when it joined the one running. */
  started: boolean;
  /** The result of that release, the same for every call on it. */
  done: Promise<HeldSendRelease>;
}

/** What a release tells its caller while it runs. */
export interface HeldSendHooks {
  /** A hold's run threw; the rest still go. */
  onError?: (send: HeldSend, error: unknown) => void;
  /** A hold left the queue: `size` and `targets` changed. */
  onSettled?: () => void;
}

/** The queue behind the chat page's held sends; pure, so its rules are tested without a page. */
export interface HeldSendQueue {
  /** Every hold not yet settled, whether or not it is running. */
  readonly size: number;
  /** The holds not started yet. */
  readonly waiting: number;
  /** The conversation each unsettled send goes to. */
  targets(): Array<string | null>;
  hold(send: HeldSend): void;
  /**
   * Runs the waiting sends in the order they were held, each into ITS OWN target, including those
   * held meanwhile. A call made while one is running JOINS it (its hooks are the first caller's),
   * and says so: only the starting call may report the result, or it is reported once per call.
   * A failure of one is reported to `onError` and never stops the rest.
   */
  release(hooks?: HeldSendHooks): HeldSendReleaseCall;
  /**
   * Empties the queue and returns the sends NOT STARTED, discarded: they will never run. One already
   * running cannot be called back and is not reported as unsent.
   */
  drop(): HeldSend[];
}

/** One queued send and whether it has started. */
interface Entry {
  send: HeldSend;
  started: boolean;
}

/** Creates an empty {@link HeldSendQueue}. */
export function createHeldSendQueue(): HeldSendQueue {
  let queue: Entry[] = [];
  let running: Promise<HeldSendRelease> | null = null;

  async function drain(hooks: HeldSendHooks): Promise<HeldSendRelease> {
    // Yields first, so `running` is set before this can end and clear it.
    await Promise.resolve();
    const result: HeldSendRelease = { sent: [], expired: [] };
    const settle = (entry: Entry) => {
      queue = queue.filter((e) => e !== entry);
      hooks.onSettled?.();
    };
    for (;;) {
      const entry = queue.find((e) => !e.started);
      if (!entry) break;
      entry.started = true;
      const h = entry.send;
      const kept: Array<Promise<unknown>> = [];
      try {
        if (h.stillCurrent && !h.stillCurrent()) {
          result.expired.push(h);
          h.discard?.();
        } else {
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
    // Cleared with no await after the last look at the queue: a later hold gets a release of its own.
    running = null;
    return result;
  }

  return {
    get size() {
      return queue.length;
    },
    get waiting() {
      return queue.filter((e) => !e.started).length;
    },
    targets() {
      return queue.map((e) => e.send.target);
    },
    hold(send) {
      queue.push({ send, started: false });
    },
    release(hooks = {}) {
      if (running) return { started: false, done: running };
      running = drain(hooks);
      return { started: true, done: running };
    },
    drop() {
      const unstarted = queue.filter((e) => !e.started).map((e) => e.send);
      queue = [];
      for (const h of unstarted) h.discard?.();
      return unstarted;
    },
  };
}
