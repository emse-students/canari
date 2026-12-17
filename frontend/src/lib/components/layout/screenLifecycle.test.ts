/**
 * The leave/return sequence keyed on the screen edges (`screenLifecycle.ts`).
 *
 * The defect the review of #4249 named: a return's ~0.5 s preparation, interrupted by a leave (an
 * Android permission dialog does it routinely), finished afterwards - it lifted the socket's pause off
 * screen, and its reload marked the native foreground active after the leave had released it.
 */
import { describe, expect, it } from 'vitest';
import {
  createScreenLifecycle,
  runLeave,
  type LeaveSteps,
  type ResumeStep,
  type ScreenLifecycleDeps,
} from './screenLifecycle';

/** A promise settled by hand, to hold a step at its await. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

function harness(
  steps: () => readonly ResumeStep[],
  overrides: Partial<Pick<ScreenLifecycleDeps, 'leave' | 'resumeConnection'>> = {}
) {
  let onScreen = true;
  let loggedIn = true;
  const events: string[] = [];
  const deps: ScreenLifecycleDeps = {
    isLoggedIn: () => loggedIn,
    isOnScreen: () => onScreen,
    pauseSocket: () => events.push('pause'),
    leave: async () => {
      events.push('checkpoint');
      events.push('release-guard');
    },
    returnSignedOut: () => events.push('signed-out-return'),
    onReturnOwed: (owed) => events.push(`owed ${owed}`),
    resumeSteps: steps,
    resumeConnection: () => events.push('resume-connection'),
    log: (line) => events.push(`log ${line}`),
    error: (line) => events.push(`error ${line}`),
    now: () => 0,
    ...overrides,
  };
  const lifecycle = createScreenLifecycle(deps);
  return {
    events,
    edge(next: boolean) {
      onScreen = next;
      return lifecycle.onScreenChange(next);
    },
    signOut() {
      loggedIn = false;
    },
    signIn() {
      loggedIn = true;
    },
    sessionEnded() {
      lifecycle.sessionEnded();
    },
    retry(trigger: string) {
      return lifecycle.retryOwedReturn(trigger);
    },
  };
}

describe('createScreenLifecycle', () => {
  it('a plain return runs every step in order, then lifts the pause once', async () => {
    const order: string[] = [];
    const h = harness(() => [
      { name: 'reload', run: () => void order.push('reload') },
      { name: 'outbox', run: async () => void order.push('outbox') },
    ]);
    await h.edge(false);
    await h.edge(true);
    expect(order).toEqual(['reload', 'outbox']);
    expect(h.events.filter((e) => e === 'resume-connection')).toHaveLength(1);
    expect(h.events.slice(0, 3)).toEqual(['pause', 'checkpoint', 'release-guard']);
  });

  it('off -> on -> off while a step awaits: the socket stays paused and nothing reconnects', async () => {
    const held = deferred();
    const ran: string[] = [];
    const h = harness(() => [
      {
        name: 'reload',
        run: async () => {
          ran.push('reload');
          await held.promise;
        },
      },
      { name: 'outbox', run: () => void ran.push('outbox') },
    ]);
    await h.edge(false);
    const returning = h.edge(true);
    await Promise.resolve();
    // The app leaves again while the reload is in flight: the pause is synchronous at the edge.
    const leaving = h.edge(false);
    expect(h.events.filter((e) => e === 'pause')).toHaveLength(2);
    held.resolve();
    await Promise.all([returning, leaving]);
    expect(ran).toEqual(['reload']);
    expect(h.events).not.toContain('resume-connection');
    expect(h.events.some((e) => e.startsWith('log [RESUME] Stopped after the reload step'))).toBe(
      true
    );
    // The guard's release comes AFTER the interrupted return stopped: it is the last word.
    const stopped = h.events.findIndex((e) => e.startsWith('log [RESUME] Stopped'));
    expect(h.events.lastIndexOf('release-guard')).toBeGreaterThan(stopped);
  });

  it('the return after that one is the one that reconnects', async () => {
    const held = deferred();
    let first = true;
    const h = harness(() => [
      {
        name: 'reload',
        run: async () => {
          if (first) {
            first = false;
            await held.promise;
          }
        },
      },
    ]);
    await h.edge(false);
    const a = h.edge(true);
    await Promise.resolve();
    const b = h.edge(false);
    const c = h.edge(true);
    held.resolve();
    await Promise.all([a, b, c]);
    expect(h.events.filter((e) => e === 'resume-connection')).toHaveLength(1);
    expect(h.events[h.events.length - 1]).toBe('resume-connection');
  });

  it('a step reporting a lost session stops the return without reconnecting', async () => {
    const h = harness(() => [
      { name: 'reload', run: () => 'stop' as const },
      { name: 'outbox', run: () => void h.events.push('outbox ran') },
    ]);
    await h.edge(false);
    await h.edge(true);
    expect(h.events).not.toContain('outbox ran');
    expect(h.events).not.toContain('resume-connection');
  });

  it('a step that throws is said and ends the return', async () => {
    const h = harness(() => [
      {
        name: 'reload',
        run: () => {
          throw new Error('boom');
        },
      },
    ]);
    await h.edge(false);
    await h.edge(true);
    expect(h.events).toContain(
      'error [RESUME] Stopped - the reload step failed; the socket stays paused, and the return runs again at the next touch, when the network comes back, or at the next return.'
    );
    expect(h.events).not.toContain('resume-connection');
  });

  // REVIEW OF #4249: a quick L1 -> R2 -> L3 stopped the heartbeat when L1's work ended, while L3 still
  // flushed and checkpointed - the guard then lapsed on its clock. Only the newest leave may stop it.
  it('L -> R -> L with the second leave held: only that leave, after its release, is the newest', async () => {
    const secondHeld = deferred();
    let leaves = 0;
    const h = harness(() => [{ name: 'reload', run: () => undefined }], {
      leave: async (isLatestEdge) => {
        const n = ++leaves;
        if (n === 2) await secondHeld.promise;
        h.events.push(`release ${n}`);
        if (isLatestEdge()) h.events.push(`heartbeat stopped after release ${n}`);
      },
    });
    const a = h.edge(false);
    const b = h.edge(true);
    const c = h.edge(false);
    await a;
    expect(h.events).toContain('release 1');
    expect(h.events.some((e) => e.startsWith('heartbeat stopped'))).toBe(false);
    secondHeld.resolve();
    await Promise.all([b, c]);
    expect(h.events.filter((e) => e.startsWith('heartbeat stopped'))).toEqual([
      'heartbeat stopped after release 2',
    ]);
  });

  it('a return stopped on a failed step runs again at the retry trigger, and only then', async () => {
    let fail = true;
    const h = harness(() => [
      {
        name: 'reload',
        run: () => {
          if (fail) throw new Error('boom');
        },
      },
    ]);
    await h.edge(false);
    await h.edge(true);
    expect(h.events).not.toContain('resume-connection');
    // The member is shown it reconnects while the return is owed, and no longer once it ran.
    expect(h.events.filter((e) => e.startsWith('owed'))).toEqual(['owed true']);
    fail = false;
    await h.retry('touch');
    expect(h.events.filter((e) => e.startsWith('owed'))).toEqual(['owed true', 'owed false']);
    expect(h.events).toContain(
      'log [RESUME] Running the return again (touch) - the last one stopped on a failed step.'
    );
    expect(h.events.filter((e) => e === 'resume-connection')).toHaveLength(1);
    // Nothing is owed any more: a second trigger does nothing.
    await h.retry('online');
    expect(h.events.filter((e) => e.includes('Running the return again'))).toHaveLength(1);
    expect(h.events.filter((e) => e === 'resume-connection')).toHaveLength(1);
  });

  // REVIEW OF #4249: a session ended with no screen edge kept the notice, and the next login said
  // "reconnecting" over a working connection - and a touch then re-ran the old session's return.
  it('a session that ends while a return is owed owes it no more: the notice goes, and no retry runs', async () => {
    let reloads = 0;
    const h = harness(() => [
      {
        name: 'reload',
        run: () => {
          reloads++;
          throw new Error('boom');
        },
      },
    ]);
    await h.edge(false);
    await h.edge(true);
    expect(h.events.filter((e) => e.startsWith('owed'))).toEqual(['owed true']);
    h.signOut();
    h.sessionEnded();
    expect(h.events.filter((e) => e.startsWith('owed'))).toEqual(['owed true', 'owed false']);
    expect(h.events).toContain('log [RESUME] The session ended - the return it owed is dropped.');
    // The next login, still on screen and with no edge: nothing is owed, a touch runs nothing.
    h.signIn();
    expect(h.retry('touch')).toBeNull();
    expect(reloads).toBe(1);
    // Ending a session that owed nothing says nothing.
    h.sessionEnded();
    expect(h.events.filter((e) => e.startsWith('owed'))).toHaveLength(2);
  });

  // REVIEW OF #4254: a return already in the chain that failed AFTER its session ended marked itself
  // owed for the dead session - the same stale "reconnecting", reached through the chain.
  it('a return whose step fails after its session ended owes nothing', async () => {
    const held = deferred();
    const h = harness(() => [
      {
        name: 'reload',
        run: async () => {
          await held.promise;
          throw new Error('manager gone');
        },
      },
    ]);
    await h.edge(false);
    const returning = h.edge(true);
    await Promise.resolve();
    h.signOut();
    h.sessionEnded();
    held.resolve();
    await returning;
    expect(h.events.filter((e) => e.startsWith('owed'))).toEqual([]);
    expect(h.events.filter((e) => e.startsWith('error'))).toEqual([]);
    expect(h.events).toContain(
      'log [RESUME] The reload step failed after its session ended - nothing is owed: Error: manager gone'
    );
    h.signIn();
    expect(h.retry('touch')).toBeNull();
  });

  // REVIEW OF #4254: a return QUEUED before a sign-out read the session at its turn, and so ran its
  // steps against the next session.
  it('a return queued before its session ended never starts, even once a new session is in', async () => {
    const leaveHeld = deferred();
    const ran: string[] = [];
    const h = harness(() => [{ name: 'reload', run: () => void ran.push('reload') }], {
      leave: () => leaveHeld.promise,
    });
    const leaving = h.edge(false);
    const returning = h.edge(true);
    h.signOut();
    h.sessionEnded();
    h.signIn();
    leaveHeld.resolve();
    await Promise.all([leaving, returning]);
    expect(ran).toEqual([]);
    expect(h.events).not.toContain('resume-connection');
    expect(h.events).toContain('log [RESUME] Not started - its session ended before its turn.');
  });

  it('nothing owed after a clean return: the retry trigger is a no-op', async () => {
    const h = harness(() => [{ name: 'reload', run: () => undefined }]);
    await h.edge(false);
    await h.edge(true);
    await h.retry('touch');
    expect(h.events.filter((e) => e.includes('Running the return again'))).toHaveLength(0);
    expect(h.events.filter((e) => e === 'resume-connection')).toHaveLength(1);
  });

  it('L -> R while the leave still checkpoints: the first step starts only after the leave, and the wait is named', async () => {
    const checkpoint = deferred();
    const order: string[] = [];
    const h = harness(() => [{ name: 'reload', run: () => void order.push('reload') }], {
      leave: async () => {
        order.push('leave started');
        await checkpoint.promise;
        order.push('leave done');
      },
    });
    const leaving = h.edge(false);
    await Promise.resolve();
    const returning = h.edge(true);
    expect(h.events).toContain(
      'log [LIFECYCLE] the return (edge 2) queued behind the leave (edge 1).'
    );
    await Promise.resolve();
    expect(order).toEqual(['leave started']);
    checkpoint.resolve();
    await Promise.all([leaving, returning]);
    expect(order).toEqual(['leave started', 'leave done', 'reload']);
    expect(h.events[h.events.length - 1]).toBe('resume-connection');
  });

  it('a return queued behind a step names the edge and the step it waits on', async () => {
    const held = deferred();
    const h = harness(() => [
      { name: 'reload', run: () => held.promise },
      { name: 'outbox', run: () => undefined },
    ]);
    await h.edge(false);
    const returning = h.edge(true);
    await Promise.resolve();
    const leaving = h.edge(false);
    expect(h.events).toContain(
      'log [LIFECYCLE] the leave (edge 3) queued behind the return (edge 2) at its reload step.'
    );
    held.resolve();
    await Promise.all([returning, leaving]);
  });

  it('L -> R -> L with the return superseded before its turn: it never starts', async () => {
    const checkpoint = deferred();
    const ran: string[] = [];
    let leaves = 0;
    const h = harness(() => [{ name: 'reload', run: () => void ran.push('reload') }], {
      leave: async () => {
        leaves++;
        if (leaves === 1) await checkpoint.promise;
      },
    });
    const a = h.edge(false);
    const b = h.edge(true);
    const c = h.edge(false);
    checkpoint.resolve();
    await Promise.all([a, b, c]);
    expect(ran).toEqual([]);
    expect(h.events).toContain(
      'log [RESUME] Not started - the app left the screen again before its turn.'
    );
    expect(h.events).not.toContain('resume-connection');
    expect(leaves).toBe(2);
  });

  it('a throwing resumeConnection is said once and does not poison later edges', async () => {
    let throwOnce = true;
    const h = harness(() => [], {
      resumeConnection: () => {
        if (throwOnce) {
          throwOnce = false;
          throw new Error('socket boom');
        }
        h.events.push('resume-connection');
      },
    });
    await h.edge(false);
    await expect(h.edge(true)).resolves.toBeUndefined();
    expect(h.events.filter((e) => e === 'error [LIFECYCLE] edge work failed')).toHaveLength(1);
    await h.edge(false);
    await h.edge(true);
    expect(h.events.filter((e) => e === 'resume-connection')).toHaveLength(1);
    h.signOut();
    await expect(h.edge(false)).resolves.toBeUndefined();
    await expect(h.edge(true)).resolves.toBeUndefined();
    expect(h.events.filter((e) => e === 'error [LIFECYCLE] edge work failed')).toHaveLength(1);
  });

  it('signed out: a leave does nothing, a return only drains what the PIN gate owes', async () => {
    const h = harness(() => []);
    h.signOut();
    await h.edge(false);
    await h.edge(true);
    expect(h.events).toEqual(['signed-out-return']);
  });
});

/** The leave's steps, each recorded; `fail` makes one of them reject. */
function leaveSteps(
  fail: Partial<Record<'deliverLeaving' | 'handOff' | 'checkpoint', Error>> = {}
) {
  const events: string[] = [];
  let ownsState = true;
  const step = (name: 'deliverLeaving' | 'handOff' | 'checkpoint') => async () => {
    events.push(name);
    if (fail[name]) throw fail[name];
  };
  const steps: LeaveSteps = {
    deliverLeaving: step('deliverLeaving'),
    handOff: step('handOff'),
    ownsMlsState: () => ownsState,
    checkpoint: step('checkpoint'),
    closeExport: async () => void events.push('close-export'),
    release: () => void events.push('release'),
    stopHeartbeat: () => events.push('stop-heartbeat'),
    log: (line) => events.push(`log ${line}`),
    error: (line) => events.push(`error ${line}`),
  };
  return {
    events,
    steps,
    follower() {
      ownsState = false;
    },
  };
}

describe('runLeave', () => {
  it('delivers, hands off, checkpoints, then releases and stops the heartbeat - in that order', async () => {
    const l = leaveSteps();
    await runLeave(l.steps, () => true);
    expect(l.events).toEqual([
      'deliverLeaving',
      'handOff',
      'checkpoint',
      'close-export',
      'release',
      'stop-heartbeat',
    ]);
  });

  it('a tab that does not own the MLS state takes no checkpoint, and still releases', async () => {
    const l = leaveSteps();
    l.follower();
    await runLeave(l.steps, () => true);
    expect(l.events).toEqual([
      'deliverLeaving',
      'handOff',
      'log [MLS] Checkpoint before backgrounding skipped: this tab does not own the MLS state.',
      'close-export',
      'release',
      'stop-heartbeat',
    ]);
  });

  it('a failed checkpoint is said, and the leave still releases and settles', async () => {
    const l = leaveSteps({ checkpoint: new Error('disk') });
    await runLeave(l.steps, () => true);
    expect(l.events).toEqual([
      'deliverLeaving',
      'handOff',
      'checkpoint',
      'error [MLS] Checkpoint before backgrounding failed:',
      'close-export',
      'release',
      'stop-heartbeat',
    ]);
  });

  it('a close of the export that throws is said, and the leave still releases', async () => {
    const l = leaveSteps();
    l.steps.closeExport = async () => {
      l.events.push('close-export');
      throw new Error('boom');
    };
    await runLeave(l.steps, () => true);
    expect(l.events.slice(-4)).toEqual([
      'close-export',
      expect.stringContaining('error '),
      'release',
      'stop-heartbeat',
    ]);
  });

  // REVIEW OF #4254: a release before the hold is held starts the native engines from the last
  // export while this page may still advance the ratchet (`SecretReuseError`, `live-ahead`). So a
  // rejected hand-off releases NOTHING, keeps the heartbeat (the guard must not lapse into the same
  // race), says it at ERROR, and settles - the return's reload settles the state.
  it('a rejected hand-off releases nothing, keeps the heartbeat, and says so', async () => {
    const l = leaveSteps({ handOff: new Error('hand-off') });
    await runLeave(l.steps, () => true);
    expect(l.events).toEqual([
      'deliverLeaving',
      'handOff',
      'error [MLS] The leave could not hand the MLS state off - NOT released: this page may still advance the ratchet, so the guard stays held and the background engines wait for the return.',
    ]);
  });

  // A failed leaving delivery must not skip the hold: that skip was a window in which this page
  // advanced the ratchet with nothing parked. The hold is taken, the leave then completes.
  it('a rejected leaving delivery is said, and the hold is still taken and released', async () => {
    const l = leaveSteps({ deliverLeaving: new Error('read mark') });
    await runLeave(l.steps, () => true);
    expect(l.events).toEqual([
      'deliverLeaving',
      'error [MLS] A leaving delivery failed - the hand-off still runs:',
      'handOff',
      'checkpoint',
      'close-export',
      'release',
      'stop-heartbeat',
    ]);
  });

  it('a leave a later edge superseded releases, and leaves the heartbeat to the newest leave', async () => {
    const l = leaveSteps();
    await runLeave(l.steps, () => false);
    expect(l.events).toEqual([
      'deliverLeaving',
      'handOff',
      'checkpoint',
      'close-export',
      'release',
    ]);
  });
});
