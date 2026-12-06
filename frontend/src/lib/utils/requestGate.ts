/**
 * A FIFO cap on how many of one kind of request may be in flight at once.
 *
 * WHY A CAP CHANGES ANYTHING AT ALL. Sixty media downloads issued together do not go faster than
 * three at a time - they go SLOWER for every one of them, because a narrow link divides itself
 * between whatever is asking. Fifty-seven of those sixty are for rows nobody is looking at, and the
 * one the reader IS looking at finishes last. A cap does not reduce the work; it decides the ORDER,
 * which is the only thing that was ever wrong. Opening "Medias, liens & fichiers" mounted up to 60
 * `SharedMediaThumb`s and fired 60 full-size downloads in one frame; scrolling a chat stepped the
 * render window by 140 groups and did the same for every media row in the step.
 *
 * AND IT LEAVES ROOM FOR THE APP. Media is never what the reader is waiting for - a message, a
 * page of history, a feed is. A cap below the connection budget is what keeps one of those from
 * queueing behind a photo.
 *
 * ABORT MEANS "NEVER START" HERE, AND "STOP" IS THE TASK'S OWN. A task still WAITING for a slot is
 * dropped and never runs, which is the whole win when a reader scrolls past thirty rows: those thirty
 * never ask. A task that has already started is the caller's to stop: the gate only frees its slot
 * when it ends. `mediaBlobCache`'s shared loads and `mediaHeadStore`'s heads hand their `fetch` the
 * same signal, so a load NOBODY holds any more is stopped on the wire too - the count of its holders
 * says nobody else's request is cancelled with it (lead decision, 2026-11-11).
 */
/**
 * Which queue a task waits in. A `background` task is work fetched AHEAD of the reader (the reel
 * viewer's next pages, `reels/reelAhead.ts`): it takes a slot only when no foreground task is
 * waiting, and never the LAST free slot - so a request for what is on screen always finds one at
 * once, however many pages are being fetched ahead.
 */
export type GateLane = 'foreground' | 'background';

/**
 * A task's lane that can be RAISED while the task waits - the cure for a priority inversion.
 *
 * Work fetched ahead waits in the background lane; when the reader reaches that page, its player
 * JOINS that same work (a head, a picture) rather than asking again - and would then wait behind
 * every foreground request queued after it, for bytes it is now watching. {@link promote} moves a
 * task still QUEUED into the foreground lane, at its tail; a task already running is unaffected (it
 * holds its slot already). Shared by the load and every joiner: the first foreground joiner raises
 * it, for good.
 */
export class GateRank {
  #lane: GateLane;
  readonly #watchers = new Set<() => void>();

  constructor(lane: GateLane) {
    this.#lane = lane;
  }

  /** The lane a task of this rank waits in now. */
  get lane(): GateLane {
    return this.#lane;
  }

  /** Moves the task to the foreground lane - once; idempotent. */
  promote(): void {
    if (this.#lane === 'foreground') return;
    this.#lane = 'foreground';
    // A snapshot: a watcher may unsubscribe itself (or another) while being told, and one that
    // subscribes while this loop runs is not told of this promotion.
    for (const watcher of Array.from(this.#watchers)) watcher();
  }

  /** Told when the rank is promoted; returns the unsubscribe. The gate's own use. */
  watch(onPromote: () => void): () => void {
    this.#watchers.add(onPromote);
    return () => this.#watchers.delete(onPromote);
  }
}

/**
 * WHAT A QUEUED REQUEST TELLS THE GATE ABOUT ITSELF, so that the next free slot goes to the request
 * the reader is waiting for rather than to the one asked for first (owner, 2026-12-06: scrolling
 * back up a conversation, "the media load one after the other, videos slow everything down").
 *
 * The gate reads it when a slot frees, never on a clock: `distance` is a function so the answer is
 * the row's position NOW, after the reader has scrolled, not where it was when it queued. A request
 * with no hint keeps first-come order, which is every caller that predates this.
 */
export interface LoadHint {
  /**
   * A BIG body (a video, or a file over {@link LARGE_BODY_BYTES}). Large bodies run in their own
   * class, capped by the gate's `largeLimit`, so one 40 MB clip never holds every slot a photo is
   * waiting for, and a photo never starves a clip either: the classes do not share slots.
   */
  large?: boolean;
  /** The size in bytes when known: at the same distance the smaller body goes first. */
  bytes?: number;
  /**
   * How far the row is from the visible area, in px, 0 when any part of it is visible. Read at
   * every pick; a row that throws is read as far away (and said).
   */
  distance?: () => number;
}

/** From this size a body is read as large whatever its type (a choice, not a measurement). */
export const LARGE_BODY_BYTES = 2 * 1024 * 1024;

/** One request waiting for a slot. `seq` keeps first-come order among equals. */
interface Waiter {
  release: () => void;
  hint: LoadHint | undefined;
  seq: number;
}

/**
 * Orders two waiters: VISIBLE before not-visible, then SMALL class before LARGE, then NEAREST,
 * then SMALLEST, then first asked. Exported for the tests: the order is the whole design, and it is
 * a pure function of the two hints.
 */
export function compareWaiters(
  a: { hint?: LoadHint; seq: number },
  b: { hint?: LoadHint; seq: number }
): number {
  return compareKeys(rankKey(a), rankKey(b));
}

/** A waiter's order key, its distance READ ONCE (a read costs a layout query). */
interface RankKey {
  distance: number;
  large: boolean;
  bytes: number;
  seq: number;
}

function rankKey(w: { hint?: LoadHint; seq: number }): RankKey {
  return {
    distance: distanceOf(w.hint),
    large: !!w.hint?.large,
    bytes: w.hint?.bytes ?? 0,
    seq: w.seq,
  };
}

function compareKeys(a: RankKey, b: RankKey): number {
  const visible = Number(a.distance > 0) - Number(b.distance > 0);
  if (visible) return visible;
  const cls = Number(a.large) - Number(b.large);
  if (cls) return cls;
  if (a.distance !== b.distance) return a.distance - b.distance;
  if (a.bytes !== b.bytes) return a.bytes - b.bytes;
  return a.seq - b.seq;
}

function distanceOf(hint: LoadHint | undefined): number {
  if (!hint?.distance) return 0;
  try {
    const d = hint.distance();
    return Number.isFinite(d) ? Math.max(0, d) : Number.MAX_SAFE_INTEGER;
  } catch (err) {
    console.warn(
      '[request-gate] a queued request could not say where its row is - read as far',
      err
    );
    return Number.MAX_SAFE_INTEGER;
  }
}

export class RequestGate {
  private active = 0;
  private activeLarge = 0;
  private seq = 0;
  private readonly waiting: Waiter[] = [];
  private readonly waitingBackground: Waiter[] = [];

  /**
   * @param limit How many tasks may run at once.
   * @param largeLimit How many of them may be LARGE ({@link LoadHint.large}); defaults to `limit`,
   *   which is no class at all.
   */
  constructor(
    private readonly limit: number,
    private readonly largeLimit: number = limit
  ) {}

  /** How many tasks are running right now. Exported for the tests and for a report. */
  get inFlight(): number {
    return this.active;
  }

  /** How many of the running tasks are large. */
  get inFlightLarge(): number {
    return this.activeLarge;
  }

  /** How many are queued behind them, in both lanes. */
  get queued(): number {
    return this.waiting.length + this.waitingBackground.length;
  }

  /**
   * Runs `task` once a slot is free, and rejects with `signal.reason` if `signal` aborts first.
   *
   * A slot is COUNTED at the moment it is handed over, so a task arriving between a release and
   * the woken waiter's resumption cannot take it from under that waiter.
   *
   * @param lane `background` waits behind every foreground task and leaves one slot free
   *   ({@link GateLane}); a {@link GateRank} may be promoted to the foreground while it waits.
   * @param hint What the task is, to be ordered by ({@link LoadHint}); none keeps first-come order.
   * @throws whatever `task` throws, or the abort reason when the wait was abandoned.
   */
  async run<T>(
    task: () => Promise<T>,
    signal?: AbortSignal,
    lane: GateLane | GateRank = 'foreground',
    hint?: LoadHint
  ): Promise<T> {
    if (signal?.aborted) throw signal.reason;
    const rank = typeof lane === 'string' ? null : lane;
    const startLane = rank ? rank.lane : (lane as GateLane);
    let queue = startLane === 'background' ? this.waitingBackground : this.waiting;
    const large = !!hint?.large;

    if (
      (startLane === 'foreground' ? this.waiting.length === 0 : this.queued === 0) &&
      this.admits(startLane, large)
    ) {
      this.take(large);
    } else {
      await new Promise<void>((resolve, reject) => {
        let unwatch = () => {};
        const onAbort = () => {
          // Leave the queue rather than taking a slot and doing nothing with it.
          const i = queue.indexOf(waiter);
          if (i >= 0) queue.splice(i, 1);
          unwatch();
          reject(signal?.reason);
        };
        const waiter: Waiter = {
          hint,
          seq: this.seq++,
          release: () => {
            signal?.removeEventListener('abort', onAbort);
            unwatch();
            resolve();
          },
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        queue.push(waiter);
        if (rank && queue === this.waitingBackground) {
          unwatch = rank.watch(() => {
            const i = this.waitingBackground.indexOf(waiter);
            if (i < 0) return;
            this.waitingBackground.splice(i, 1);
            queue = this.waiting;
            this.waiting.push(waiter);
            console.debug(
              '[request-gate] a queued background task was joined by the foreground - moved to its lane'
            );
            this.next();
          });
        }
        // A slot of THIS class may be free although others wait (they are of the other class).
        this.next();
      });
      // The slot was counted when it was handed over; the signal may have fired since.
      if (signal?.aborted) {
        this.leave(large);
        throw signal.reason;
      }
    }

    try {
      return await task();
    } finally {
      this.leave(large);
    }
  }

  private take(large: boolean): void {
    this.active++;
    if (large) this.activeLarge++;
  }

  /**
   * Whether a task of `lane` and class may take a slot now (the queue's order is the caller's).
   * With a large class (`largeLimit < limit`) the two classes do not share slots: large ones keep
   * `largeLimit`, small ones the rest, and a background task leaves one slot of ITS class free.
   */
  private admits(lane: GateLane, large: boolean): boolean {
    const classed = this.largeLimit < this.limit;
    if (!classed && this.active >= this.limit) return false;
    const cap = large ? this.largeLimit : classed ? this.limit - this.largeLimit : this.limit;
    const used = large ? this.activeLarge : classed ? this.active - this.activeLarge : this.active;
    // A background task leaves one slot of its class free - when the class HAS more than one: with a
    // single slot there is nothing to leave, and "cap - 1" would be a task that can never start.
    return lane === 'foreground' || cap <= 1 ? used < cap : used < cap - 1;
  }

  private leave(large: boolean): void {
    this.active--;
    if (large) this.activeLarge--;
    this.next();
  }

  /**
   * Hands free slots on: the best admissible foreground waiter first ({@link compareWaiters}),
   * then, only when no foreground waiter is left, background ones with one slot kept free. A waiter
   * of a full class is passed over, never blocking one of the other class behind it.
   */
  private next(): void {
    for (;;) {
      const w = this.pick(this.waiting, 'foreground');
      if (!w) break;
      this.take(!!w.hint?.large);
      w.release();
    }
    for (;;) {
      // Each class is picked on its own: a background small task is not held back by a foreground
      // LARGE waiter that is only waiting for its full class.
      const w = this.pick(this.waitingBackground, 'background', {
        large: this.waiting.some((x) => !!x.hint?.large),
        small: this.waiting.some((x) => !x.hint?.large),
      });
      if (!w) break;
      this.take(!!w.hint?.large);
      w.release();
    }
  }

  /** Removes and returns the best waiter of `queue` that may start now, or null. */
  private pick(
    queue: Waiter[],
    lane: GateLane,
    foregroundWaiting?: { large: boolean; small: boolean }
  ): Waiter | null {
    let best = -1;
    let bestKey: RankKey | null = null;
    for (let i = 0; i < queue.length; i++) {
      const large = !!queue[i].hint?.large;
      if (!this.admits(lane, large)) continue;
      // A foreground waiter of the same class goes first: it is only waiting for a slot of it.
      if (foregroundWaiting && (large ? foregroundWaiting.large : foregroundWaiting.small))
        continue;
      const key = rankKey(queue[i]);
      if (!bestKey || compareKeys(key, bestKey) < 0) {
        best = i;
        bestKey = key;
      }
    }
    return best < 0 ? null : queue.splice(best, 1)[0];
  }
}

/**
 * THE ONE GATE EVERY MEDIA BYTE GOES THROUGH, whether it is a post attachment, a chat bubble, a
 * shared-media thumbnail or an avatar.
 *
 * FOUR, ONE OF THEM FOR A LARGE BODY (a video; `LoadHint.large`), AND THE NUMBER IS A SHARE OF THE LINK
 * RATHER THAN A GUESS AT A LATENCY. A browser gives an origin six connections over HTTP/1.1 and one
 * multiplexed stream over HTTP/2; under either, three small downloads plus one large leave the app's
 * own requests - the next page of history, the feed, a message being sent - a share of the link they
 * otherwise had to fight sixty photos for, and a clip never holds the slots a photo waits for. The
 * slot is held to the END OF THE BODY for the whole-blob paths (`mediaBlobCache`), so the cap bounds
 * transfers, not only response heads. Being wrong costs a little throughput on a fast link and never
 * a wrong answer, which is why it is a constant here rather than anything adaptive.
 */
export const mediaRequestGate = new RequestGate(4, 1);
