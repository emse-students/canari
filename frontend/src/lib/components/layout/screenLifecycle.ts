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

  async function resume(edge: number, label: string): Promise<void> {
    const current = () => edge === latest && deps.isOnScreen();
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
      return chain(label, () => resume(edge, label));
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
      return chain(label, () => resume(edge, label));
    },
  };
}
