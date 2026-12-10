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
  /** `IMlsService.whenGroupFrameApplied` bound to the call's group. */
  whenFrameApplied: (signal: AbortSignal) => Promise<void>;
  /** Derives the keys at the current epoch and hands them to the worker (`CallService.rollGroupKeys`). */
  roll: () => Promise<void>;
  /** Ends the loop: the call is over. */
  signal: AbortSignal;
}

/**
 * Runs until `signal` aborts (the returned promise then resolves) or `roll` / the waiter throws (it
 * then rejects, and the caller says so at ERROR: a rollover that failed leaves the call on keys of
 * an old epoch, which must never be silent). One rollover per epoch moved.
 */
export async function watchCallKeyEpoch(watch: CallKeyEpochWatch): Promise<void> {
  while (!watch.signal.aborted) {
    // ARM, THEN CHECK: a commit applied from here on wakes the waiter, so none is lost to the read.
    const applied = watch.whenFrameApplied(watch.signal);
    // Settled by the loop's own turn below; an abort during a roll must not leave it unhandled.
    applied.catch(() => undefined);
    if (watch.epochNow() !== watch.heldEpoch()) await watch.roll();
    try {
      await applied;
    } catch (e) {
      if (watch.signal.aborted) return;
      throw e;
    }
  }
}
