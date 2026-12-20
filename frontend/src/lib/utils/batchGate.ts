import { Log } from '$lib/utils/Log';

/**
 * ONE ROUND OF A BATCHED READ ON THE WIRE AT A TIME, per kind of read - the window every id-list
 * endpoint (`users/batch`, `avatar-presence`) shares.
 *
 * WHY (owner web log 1.12.0, one cold load): `users/batch` x13 and `avatar-presence` x9 in 15 s. A
 * microtask window coalesces what is asked in ONE turn of the event loop, and a boot asks in many
 * turns (tiles mount as their history lands), so each turn opened its own request while the previous
 * was unanswered: 22 requests competing on a link already reporting "24 in flight". The ids that
 * queue while a round is out now leave together, in ONE request, the moment it lands.
 *
 * THE WINDOW IS AN EVENT, NOT A CLOCK: the first id of an idle gate leaves on the next microtask
 * (no added latency when nothing is in flight); every later id waits until the round's RESPONSE
 * HEAD landed, which is exact. A waiter costs at most one extra round trip.
 *
 * THE GATE IS HELD UNTIL THE HEAD, NEVER UNTIL THE BODY. `apiFetch` bounds the head with its own
 * deadline; a body stalled mid-transfer (a radio drop) has no bound, and holding the gate for it
 * would block every later ask until a reload. So `flush` calls `round.release()` once the head is
 * in (or the request failed) and reads the body afterwards: a stalled body then costs only ITS OWN
 * waiters. They are settled by the round's `signal`, aborted by {@link BatchGate.reset} (the reader
 * changed) - the transport's own abort, no timer here.
 *
 * `flush` MUST settle every waiter it is given and never throw; a throw is logged and its waiters
 * are handed to `onFlushFailure` so none is left hanging.
 */
export interface BatchRound {
  /** Frees the gate for the next round: call when the response head is in, or the request failed. Idempotent. */
  release(): void;
  /** Aborted when the gate is reset: pass it to the request so a stalled body read rejects. */
  signal: AbortSignal;
}

/** Returns a function that calls `round.release()` once it has been called `count` times (one per request of the round). */
export function releaseAfter(round: BatchRound, count: number): () => void {
  let left = count;
  if (left <= 0) round.release();
  return () => {
    left--;
    if (left <= 0) round.release();
  };
}

export interface BatchGate<W> {
  /** Registers `waiter` for `id` in the batch that leaves next. */
  enqueue(id: string, waiter: W): void;
  /**
   * A reader change: frees the gate, aborts the bodies still being read (their waiters settle as
   * failed through the flush), and lets what is queued leave - no waiter is dropped.
   */
  reset(): void;
}

export function createBatchGate<W>(opts: {
  /** Names the read in the log. */
  name: string;
  /** Sends one round: every waiter of every id it is given must be settled when it returns. */
  flush: (batch: Map<string, W[]>, round: BatchRound) => Promise<void>;
  /** Settles a waiter whose round threw (it should reject or resolve with "unknown"). */
  onFlushFailure: (waiter: W, error: unknown) => void;
}): BatchGate<W> {
  let pending = new Map<string, W[]>();
  let roundOut = false;
  let scheduled = false;
  /** Bumped by reset so a round abandoned by a reader change does not free the next reader's gate. */
  let epoch = 0;
  /** The rounds whose body may still be being read. */
  const bodies = new Set<AbortController>();

  function schedule(): void {
    if (scheduled || roundOut || pending.size === 0) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      void run();
    });
  }

  async function run(): Promise<void> {
    if (roundOut || pending.size === 0) return;
    const batch = pending;
    pending = new Map();
    roundOut = true;
    const mine = epoch;
    const controller = new AbortController();
    bodies.add(controller);
    let release!: () => void;
    const headLanded = new Promise<void>((r) => (release = r));
    Log.d('BatchGate', `${opts.name}: round of ${batch.size} id(s)`);
    void (async () => {
      try {
        await opts.flush(batch, { release, signal: controller.signal });
      } catch (e) {
        Log.w(
          'BatchGate',
          `${opts.name}: a round threw, its waiters are settled as failed: ${String(e)}`
        );
        for (const waiters of batch.values()) for (const w of waiters) opts.onFlushFailure(w, e);
      } finally {
        bodies.delete(controller);
        release();
      }
    })();
    await headLanded;
    if (mine === epoch) {
      roundOut = false;
      // The ids that queued while this round was out leave now, together.
      if (pending.size > 0) {
        Log.d(
          'BatchGate',
          `${opts.name}: ${pending.size} id(s) queued during the round leave together`
        );
        void run();
      }
    }
  }

  return {
    enqueue(id, waiter) {
      const waiters = pending.get(id);
      if (waiters) waiters.push(waiter);
      else pending.set(id, [waiter]);
      schedule();
    },
    reset() {
      Log.d('BatchGate', `${opts.name}: reset, ${pending.size} queued id(s) stay`);
      epoch++;
      roundOut = false;
      for (const c of bodies) c.abort();
      bodies.clear();
      schedule();
    },
  };
}
