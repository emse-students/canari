/**
 * WHEN A GROUP CALL'S KEYS ARE ROLLED: the one loop that turns "the group's MLS epoch moved" into
 * "derive the call keys again", exactly once per move.
 *
 * The call keys are the group's exporter secret at ONE epoch (`utils/callKeys.ts`), so a call that
 * outlives a commit holds keys of an epoch the group has left: a member admitted since cannot derive
 * them (it would ring, join and hear nothing), and a member removed since still holds the very keys
 * the call goes on sealing under. The rollover is the fix of both, and this is its trigger.
 *
 * AN EVENT, NEVER A POLL, AND NEVER A CLOCK. `IMlsService.whenGroupFrameApplied` resolves when the
 * next frame of the group has been applied or its next commit settled (ours included), the only
 * moments the epoch can have moved. The loop ARMS that waiter first, THEN reads the epoch - the
 * order `callGroupCurrent.ts` uses - so a commit landing while the loop reads or rolls wakes the
 * next turn instead of being missed. It rolls when the epoch differs from the one the held keys were
 * derived at, and a wake with the same epoch (a message, not a commit) does nothing: exactly one
 * rollover per epoch moved, however many frames arrive.
 */

/** What the loop needs, narrowed so a test can drive it with plain functions. */
export interface CallKeyEpochWatch {
  /** The group's current MLS epoch (`IMlsService.getEpoch`). */
  epochNow: () => number;
  /** The epoch the call's keys are held at (`EpochGroupCallKeys.epoch`). */
  heldEpoch: () => number;
  /**
   * Sending is withdrawn after a failed roll (`CallService.sendHeld`): the next wake rolls even when
   * the epoch reads equal to the held one (a lagging cache that caught up since), because that
   * same-epoch roll is what restores sending. ONE attempt per wake - the loop then waits for the
   * next event - so a refusal that repeats cannot spin.
   */
  sendHeld: () => boolean;
  /** `IMlsService.whenGroupFrameApplied` bound to the call's group. */
  whenFrameApplied: (signal: AbortSignal) => Promise<void>;
  /** Derives the keys at the current epoch and hands them to the worker (`CallService.rollGroupKeys`). */
  roll: () => Promise<void>;
  /**
   * Said once per FAILED roll, with its error: the call keeps sealing under keys the new epoch does
   * not authorise until a roll succeeds, so the owner withdraws the send key and says so loudly
   * (`CallService.holdSending`). The loop itself goes on: the next wake retries.
   */
  onRollFailed: (e: unknown) => void;
  /** Ends the loop: the call is over. */
  signal: AbortSignal;
}

/**
 * Runs until `signal` aborts (the returned promise then resolves) or the waiter throws (it then
 * rejects: the group's own event source is gone). A FAILED roll never ends the loop - it is handed
 * to `onRollFailed` and the next wake tries again, the epoch still differing from the held one -
 * because a loop that stopped would leave the call sealing for good under the keys of an epoch the
 * group has left. One rollover per epoch moved.
 */
export async function watchCallKeyEpoch(watch: CallKeyEpochWatch): Promise<void> {
  while (!watch.signal.aborted) {
    // ARM, THEN CHECK: a commit applied from here on wakes the waiter, so none is lost to the read.
    const applied = watch.whenFrameApplied(watch.signal);
    // Settled by the loop's own turn below; an abort during a roll must not leave it unhandled.
    applied.catch(() => undefined);
    try {
      if (watch.sendHeld() || watch.epochNow() !== watch.heldEpoch()) await watch.roll();
    } catch (e) {
      if (watch.signal.aborted) return;
      watch.onRollFailed(e);
    }
    try {
      await applied;
    } catch (e) {
      if (watch.signal.aborted) return;
      throw e;
    }
  }
}

/** The group's own wake sources, narrowed for {@link whenGroupMayHaveMoved}. */
export interface GroupMoveSources {
  /** `IMlsService.whenGroupFrameApplied`: the next frame applied or commit settled. */
  frameApplied: (signal: AbortSignal) => Promise<void>;
  /** `IMlsService.groupDrainedNow`: a drained group has no pull to wait for. */
  drainedNow: () => boolean;
  /** `IMlsService.whenGroupDrained`: a pull ending (a frame of it landing, or its listing). */
  whenDrained: (signal: AbortSignal) => Promise<void>;
  /** `whenNextCatchUp`: the session catch-up ending, which can apply commits of every group. */
  catchUp: (signal: AbortSignal) => Promise<void>;
  /** Whether a rejection says the session itself ended (never a wake). */
  sessionEnded: (e: unknown) => boolean;
}

/**
 * Resolves at the first event after which the group's epoch can have moved: a frame applied or a
 * commit settled, a pull of the group ending, or a session catch-up ending - the same three events
 * `callGroupCurrent.ts` races to know the group is current, so a commit applied by a catch-up or a
 * drain (not through the frame path) wakes the watch too. Every waiter of the round is removed when
 * one fires or `signal` aborts. A drained group arms no pull waiter (it would resolve at once, for
 * ever). A pull that ends INCOMPLETE is a wake like a complete one; the session ending rejects.
 */
export function whenGroupMayHaveMoved(src: GroupMoveSources, signal: AbortSignal): Promise<void> {
  const round = new AbortController();
  const onOuter = () => round.abort(signal.reason);
  signal.addEventListener('abort', onOuter, { once: true });
  const pull = src.drainedNow()
    ? new Promise<void>(() => {})
    : src.whenDrained(round.signal).catch((e: unknown) => {
        if (round.signal.aborted || src.sessionEnded(e)) throw e;
      });
  const next = Promise.race([src.frameApplied(round.signal), pull, src.catchUp(round.signal)]);
  const done = () => {
    signal.removeEventListener('abort', onOuter);
    if (!round.signal.aborted) round.abort(new Error('the wake moved on'));
  };
  next.then(done, done);
  return next;
}
