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
 *   return they interrupted has stopped - the release is always the last word on the guard.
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
  /** Chained: the checkpoint, then the native guard's release - in that order. */
  leave(): Promise<void>;
  /** A return while signed out (the PIN gate): what is owed there. */
  returnSignedOut(): void;
  /** The return's ordered preparation, built at the edge. */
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
}

/** Builds the leave/return sequence over `deps`. */
export function createScreenLifecycle(deps: ScreenLifecycleDeps): ScreenLifecycle {
  let latest = 0;
  let tail: Promise<void> = Promise.resolve();

  const chain = (work: () => Promise<void>): Promise<void> => {
    tail = tail.then(work, work);
    return tail;
  };

  async function resume(edge: number): Promise<void> {
    const current = () => edge === latest && deps.isOnScreen();
    if (!current()) {
      deps.log('[RESUME] Not started - the app left the screen again before its turn.');
      return;
    }
    const started = deps.now();
    let stepStart = started;
    const timings: string[] = [];
    for (const step of deps.resumeSteps()) {
      let outcome: void | 'stop';
      try {
        outcome = await step.run();
      } catch (e) {
        deps.error(`[RESUME] Stopped - the ${step.name} step failed; the next return resumes.`, e);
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
      if (!onScreen) {
        if (!deps.isLoggedIn()) return tail;
        deps.pauseSocket();
        return chain(() =>
          deps.leave().catch((e) => deps.error('[LIFECYCLE] The leave sequence failed:', e))
        );
      }
      if (!deps.isLoggedIn()) {
        deps.returnSignedOut();
        return tail;
      }
      return chain(() => resume(edge));
    },
  };
}
