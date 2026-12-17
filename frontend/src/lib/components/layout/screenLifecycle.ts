/**
 * The app's leave/return sequence, keyed on the SCREEN edges (`onAppScreenChange`), with one rule:
 * **a later edge supersedes an earlier one's work, and the native guard is released last.**
 *
 * WHY A SEQUENCE AND A CHAIN (review of #4249). The return runs an ordered preparation of ~0.5 s
 * (the `mls.bin` reload, the outbox, the FCM cache, the read watermarks) before it lifts the socket's
 * pause. Run as a free-standing async block, a return followed by a leave inside that half second
 * (an Android permission dialog does exactly that) let the return finish AFTER the leave: it lifted
 * the pause and reopened the socket off screen, and its reload marked the native foreground active
 * after the leave had released it. Two facts close it, both durable state and no clock:
 *
 * - **every edge takes a sequence number**, and a return checks after each awaited step that its
 *   number is still the latest and the app still on screen - the step in flight finishes, nothing
 *   after it starts, and `resumeConnection` is never reached;
 * - **every edge's work joins ONE chain**, so the leave's checkpoint and guard release run after the
 *   return they interrupted has stopped: no step of that return runs after the release. (The release
 *   is not the last word on the guard in general - any foreground `write_account_mls_state` re-arms
 *   it through `mark_foreground_active` - which is why the leave also hands the outbox off first:
 *   `ChatBackgroundService`, and `offline-and-weak-network.md`.)
 *
 * The socket's pause itself is NOT chained: it is synchronous at the leave edge, so nothing keeps a
 * socket open off screen while a step settles.
 */

import { isCheckpointDeferredByHandOff } from '$lib/utils/hex';

/** One step of the return's preparation. `'stop'` ends the return there (a lost MLS session). */
export interface ResumeStep {
  readonly name: string;
  run(): Promise<void | 'stop'> | void | 'stop';
}

/** What the sequence acts on - the session, the native bridge and the page's own steps. */
export interface ScreenLifecycleDeps {
  isLoggedIn(): boolean;
  /** The screen fact now (`isAppOnScreen`), read at every step of a return. */
  isOnScreen(): boolean;
  /** Synchronous: the socket's pause, at the leave edge (a no-op where the runtime keeps it). */
  pauseSocket(): void;
  /** Chained: the leaving flushes, the outbox hand-off, the checkpoint, then the guard's release. */
  leave(isLatestEdge: () => boolean): Promise<void>;
  /**
   * A return stopped on a failed step is owed (`true`), or no longer is (`false`): the app is then
   * on screen with its MLS work parked, and the member must be shown it is reconnecting.
   */
  onReturnOwed(owed: boolean): void;
  /** A return while signed out (the PIN gate): what is owed there. */
  returnSignedOut(): void;
  /** The return's ordered preparation, built when the chain reaches that return (not at its edge). */
  resumeSteps(): readonly ResumeStep[];
  /** The last step of a return still current: lifts the pause, with the step timings. */
  resumeConnection(prepared: string): void;
  log(line: string): void;
  error(line: string, cause: unknown): void;
  now(): number;
}

/** The handle `ChatBackgroundService` subscribes to `onAppScreenChange`. */
export interface ScreenLifecycle {
  /** Records one screen edge and queues its work. Resolves when that work has settled (tests). */
  onScreenChange(onScreen: boolean): Promise<void>;
  /**
   * A return stopped by a FAILED step is owed again: run it now if the app is on screen and signed
   * in (a touch, the network coming back). `null` when nothing is owed - safe on every trigger;
   * otherwise resolves when that return has settled.
   */
  retryOwedReturn(trigger: string): Promise<void> | null;
  /**
   * The session ended (a sign-out, a lost MLS session) with no screen edge: a return it owed is owed
   * no more - the next session reconnects through its own login, never through this return - so its
   * notice goes too, or the next login would say "reconnecting" over a working connection.
   */
  sessionEnded(): void;
}

/** The leave's own steps, in the order {@link runLeave} runs them. */
export interface LeaveSteps {
  /**
   * The deliveries owed before the export (`runLeavingFlushes`: a DM read mark is a send). It
   * catches per delivery and never rejects today; a rejection is still met as one (no release).
   */
  deliverLeaving(): Promise<void>;
  /**
   * Stops the outbox and takes the MLS hold (`getOutbox().handOff()`; a no-op off mobile). Resolved,
   * nothing in this page advances the ratchet until the take-back; rejected, the hold may be absent.
   */
  handOff(): Promise<void>;
  /** Whether this tab owns the MLS state, so has a checkpoint to take (`refusesCommitsHere`). */
  ownsMlsState(): boolean;
  /** The export the background engines start from (`flushActiveMlsStateEncrypted`). */
  checkpoint(): Promise<void>;
  /**
   * CLOSES THE EXPORT (`closeHandOffExport`), whether the checkpoint wrote, had nothing to write or
   * failed: from here no page write reaches the state until the return's reload. Always runs before
   * {@link release}, so no late checkpoint can overwrite what an engine writes once it starts.
   */
  closeExport(): Promise<void>;
  /** Hands the state to the background engines (`pause_mls_foreground`), AWAITED so it is ordered before the reload. */
  release(): Promise<void> | void;
  /** Stops the foreground heartbeat that kept the guard held while the steps above ran. */
  stopHeartbeat(): void;
  log(line: string): void;
  error(line: string, cause: unknown): void;
}

/**
 * The leave: the deliveries, the hand-off, the checkpoint, then the release and the heartbeat stop -
 * in that order (`ChatBackgroundService` says why the order is the whole point).
 *
 * THE RELEASE IS OWED ONCE THE HAND-OFF IS HELD, AND ONLY THEN (reviews of #4254). Once the hold is
 * taken, nothing in this page advances the ratchet until the return's reload, so the release is in a
 * `finally`: a failed checkpoint is said and still releases - holding the guard over it would strand
 * background delivery, a worse failure. BEFORE the hold, a rejection means this page may still advance
 * the ratchet: nothing is released and the heartbeat is not stopped, said at ERROR. In process the
 * hold cannot reject (`BaseMlsService.holdForHandOff`), so only a hold that rejects across the MLS
 * port reaches that branch - and there it only POSTPONES the race: the guard lapses on its own clock
 * (`FOREGROUND_GRACE_MS`, 30 s) and the background engines may start from the last export while the
 * host still advances (`SecretReuseError` at the peer, `live-ahead` at the return). That is
 * `backlog.d/hand-off-hold-failure-stops-the-ratchet.md`; its fix belongs on the port side.
 *
 * The delivery and the hold are separate `try` blocks as a SHAPE, not a fix: a best-effort delivery
 * must not gate the parking. `runLeavingFlushes` catches per delivery and does not reject today.
 *
 * The heartbeat is stopped only by the NEWEST leave: one a return superseded (L1 in a quick
 * L1 -> R2 -> L3) would stop it while L3 still awaits its own steps, and the guard would lapse on its
 * clock.
 */
export async function runLeave(steps: LeaveSteps, isLatestEdge: () => boolean): Promise<void> {
  try {
    await steps.deliverLeaving();
  } catch (e) {
    // A leaving delivery is best effort: parking the ratchet must never wait on, or be skipped by, it.
    steps.error('[MLS] A leaving delivery failed - the hand-off still runs:', e);
  }
  try {
    await steps.handOff();
  } catch (e) {
    steps.error(
      '[MLS] The leave could not hand the MLS state off - NOT released: this page may still advance the ratchet, so the guard stays held and the background engines wait for the return.',
      e
    );
    return;
  }
  try {
    if (!steps.ownsMlsState()) {
      steps.log(
        '[MLS] Checkpoint before backgrounding skipped: this tab does not own the MLS state.'
      );
      return;
    }
    await steps.checkpoint();
  } catch (e) {
    // Loud, and the release still happens: holding the guard on a failed checkpoint would strand
    // background delivery entirely, which is a worse failure than the one above.
    if (isCheckpointDeferredByHandOff(e)) {
      steps.log(
        '[MLS] Checkpoint before backgrounding deferred: a previous leave still holds the hand-off.'
      );
    } else steps.error('[MLS] Checkpoint before backgrounding failed:', e);
  } finally {
    try {
      await steps.closeExport();
    } catch (e) {
      steps.error(
        '[MLS] The hand-off export could not be closed - a late page checkpoint may still write over the engines:',
        e
      );
    }
    try {
      await steps.release();
    } catch (e) {
      steps.error('[MLS] The native guard release failed:', e);
    }
    if (isLatestEdge()) steps.stopHeartbeat();
  }
}

/** Builds the leave/return sequence over `deps`. */
export function createScreenLifecycle(deps: ScreenLifecycleDeps): ScreenLifecycle {
  let latest = 0;
  let tail: Promise<void> = Promise.resolve();
  /**
   * What the chain is doing now, said when an edge queues behind it - a step that never settles
   * blocks every later edge, and NO CLOCK breaks it; the line names the edge and the step it waits on.
   */
  let busyWith: string | null = null;
  /** A return stopped on a failed step, with its socket still paused: owed at `retryOwedReturn`. */
  let returnOwed = false;
  /**
   * Which session a return belongs to: bumped by `sessionEnded`. A return already in the chain that
   * fails after its session ended owes nothing - marking it owed would show the next login
   * "reconnecting" over a working connection.
   */
  let session = 0;
  /** Every change of {@link returnOwed} goes through here, so the notice follows it exactly. */
  const setReturnOwed = (owed: boolean): void => {
    if (owed === returnOwed) return;
    returnOwed = owed;
    deps.onReturnOwed(owed);
  };

  const chain = (label: string, work: () => Promise<void>): Promise<void> => {
    if (busyWith) deps.log(`[LIFECYCLE] ${label} queued behind ${busyWith}.`);
    const run = async (): Promise<void> => {
      busyWith = label;
      try {
        await work();
      } finally {
        busyWith = null;
      }
    };
    // A synchronous throw in the work (building the steps, `resumeConnection`) must not leave a
    // rejected tail behind: it would re-surface on every later edge, signed-out ones included.
    tail = tail.then(run).catch((e: unknown) => {
      deps.error('[LIFECYCLE] edge work failed', e);
    });
    return tail;
  };

  /**
   * One return. `itsSession` is the session it was QUEUED in (review of #4254): read at its turn
   * instead, a return queued before a sign-out would run its steps against the next session.
   */
  async function resume(edge: number, label: string, itsSession: number): Promise<void> {
    const current = () => edge === latest && deps.isOnScreen();
    if (itsSession !== session) {
      deps.log('[RESUME] Not started - its session ended before its turn.');
      return;
    }
    if (!current()) {
      deps.log('[RESUME] Not started - the app left the screen again before its turn.');
      return;
    }
    const started = deps.now();
    let stepStart = started;
    const timings: string[] = [];
    for (const step of deps.resumeSteps()) {
      busyWith = `${label} at its ${step.name} step`;
      let outcome: void | 'stop';
      try {
        outcome = await step.run();
      } catch (e) {
        if (itsSession !== session) {
          deps.log(
            `[RESUME] The ${step.name} step failed after its session ended - nothing is owed: ${String(e)}`
          );
          return;
        }
        setReturnOwed(true);
        deps.error(
          `[RESUME] Stopped - the ${step.name} step failed; the socket stays paused, and the return runs again at the next touch, when the network comes back, or at the next return.`,
          e
        );
        return;
      }
      const now = deps.now();
      timings.push(`${step.name} ${Math.round(now - stepStart)}`);
      stepStart = now;
      if (outcome === 'stop') return;
      if (!current()) {
        deps.log(
          `[RESUME] Stopped after the ${step.name} step - the app left the screen again; the socket stays paused and the next return resumes.`
        );
        return;
      }
    }
    deps.resumeConnection(
      `resume prepared in ${Math.round(deps.now() - started)} ms: ${timings.join(', ')} ms`
    );
  }

  return {
    onScreenChange(onScreen: boolean): Promise<void> {
      const edge = ++latest;
      // Any edge supersedes an owed retry: a leave pauses, and the next return is the retry.
      setReturnOwed(false);
      if (!onScreen) {
        if (!deps.isLoggedIn()) return tail;
        deps.pauseSocket();
        return chain(`the leave (edge ${edge})`, () =>
          // Whether this leave is still the newest edge when it ends: what it may stop (the
          // foreground heartbeat) belongs to the LAST leave, never to one a return superseded.
          deps
            .leave(() => edge === latest)
            .catch((e) => {
              deps.error('[LIFECYCLE] The leave sequence failed:', e);
            })
        );
      }
      if (!deps.isLoggedIn()) {
        deps.returnSignedOut();
        return tail;
      }
      const label = `the return (edge ${edge})`;
      const itsSession = session;
      return chain(label, () => resume(edge, label, itsSession));
    },

    sessionEnded(): void {
      session++;
      if (returnOwed) {
        deps.log('[RESUME] The session ended - the return it owed is dropped.');
      }
      setReturnOwed(false);
    },

    retryOwedReturn(trigger: string): Promise<void> | null {
      if (!returnOwed || !deps.isLoggedIn() || !deps.isOnScreen()) return null;
      setReturnOwed(false);
      deps.log(
        `[RESUME] Running the return again (${trigger}) - the last one stopped on a failed step.`
      );
      // The same on-screen spell: no new edge, so a leave meanwhile still supersedes it.
      const edge = latest;
      const label = `the return retried on ${trigger} (edge ${edge})`;
      const itsSession = session;
      return chain(label, () => resume(edge, label, itsSession));
    },
  };
}
