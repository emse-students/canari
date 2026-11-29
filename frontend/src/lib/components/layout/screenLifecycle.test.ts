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
  type ResumeStep,
  type ScreenLifecycleDeps,
} from './screenLifecycle';

/** A promise settled by hand, to hold a step at its await. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

function harness(steps: () => readonly ResumeStep[]) {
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
    resumeSteps: steps,
    resumeConnection: () => events.push('resume-connection'),
    log: (line) => events.push(`log ${line}`),
    error: (line) => events.push(`error ${line}`),
    now: () => 0,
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
      'error [RESUME] Stopped - the reload step failed; the next return resumes.'
    );
    expect(h.events).not.toContain('resume-connection');
  });

  it('signed out: a leave does nothing, a return only drains what the PIN gate owes', async () => {
    const h = harness(() => []);
    h.signOut();
    await h.edge(false);
    await h.edge(true);
    expect(h.events).toEqual(['signed-out-return']);
  });
});
