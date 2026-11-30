// @vitest-environment happy-dom
/**
 * WORK THE OS CUT IS NOT A SERVER FAILURE (`suspensionEpoch.ts`, backlog 1.8.4).
 *
 * A request in flight when the app leaves the screen fails in transport; it must be thrown as a
 * `SuspendedRequestError` (still "no answer" for every retry), never feed the connectivity store, and
 * never cover a real outage that merely overlaps a pause.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Modules = {
  connectivity: typeof import('$lib/stores/connectivity.svelte').connectivity;
  trackRequestOutcome: typeof import('$lib/utils/trackedFetch').trackRequestOutcome;
  epoch: typeof import('./suspensionEpoch');
  failure: typeof import('./transportFailure');
  deadline: typeof import('./requestDeadline');
};

let m: Modules;

/** The shell's foreground edge, as `canari:foreground` carries it. */
function foregroundEdge(foreground: boolean): void {
  (window as unknown as Record<string, unknown>).__canariForeground = foreground;
  window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground } }));
}

/** Starts a tracked request whose outcome the test settles by hand. */
function startRequest(): { settle: (error: unknown) => void; outcome: Promise<unknown> } {
  let reject!: (e: unknown) => void;
  const pending = new Promise<Response>((_, r) => (reject = r));
  const outcome = m.trackRequestOutcome('GET', '/x', 0, () => pending).catch((e: unknown) => e);
  return { settle: reject, outcome };
}

const noAnswer = () => new TypeError('Failed to fetch');

beforeEach(async () => {
  // ONE module instance for the file: the edge listener lives on `window`, which outlives a module
  // reset, so a second instance would answer every edge too. The epoch is read as a delta.
  (window as unknown as Record<string, unknown>).__canariForeground = true;
  m = {
    connectivity: (await import('$lib/stores/connectivity.svelte')).connectivity,
    trackRequestOutcome: (await import('$lib/utils/trackedFetch')).trackRequestOutcome,
    epoch: await import('./suspensionEpoch'),
    failure: await import('./transportFailure'),
    deadline: await import('./requestDeadline'),
  };
  m.connectivity.reset();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  // Back on screen, so the next case's first edge is a CHANGE the listener reports (it dedups).
  foregroundEdge(true);
  vi.restoreAllMocks();
});

describe('a transport failure that straddles a suspension', () => {
  it('is thrown as a SuspendedRequestError - still no answer, never the server', async () => {
    const { settle, outcome } = startRequest();
    foregroundEdge(false);
    settle(noAnswer());
    const thrown = await outcome;
    expect(thrown).toBeInstanceOf(m.epoch.SuspendedRequestError);
    expect(thrown).toBeInstanceOf(m.failure.TransportFailureError);
    expect(m.failure.isTransportFailure(thrown)).toBe(true);
    expect(m.epoch.isSuspendedFailure(thrown)).toBe(true);
    expect(m.connectivity.isOffline).toBe(false);
  });

  it('never marks the server unreachable, however many are cut', async () => {
    const requests = [startRequest(), startRequest(), startRequest()];
    foregroundEdge(false);
    for (const r of requests) r.settle(noAnswer());
    await Promise.all(requests.map((r) => r.outcome));
    expect(m.connectivity.isOffline).toBe(false);
  });

  it('keeps the connection verdict for a failure with no edge in between', async () => {
    const { settle, outcome } = startRequest();
    settle(noAnswer());
    const thrown = await outcome;
    expect(thrown).not.toBeInstanceOf(m.epoch.SuspendedRequestError);
    expect(m.epoch.isSuspendedFailure(thrown)).toBe(false);
    expect(m.connectivity.isOffline).toBe(true);
  });

  it('does not cover a request that STARTED after the edge: a real outage still shows', async () => {
    foregroundEdge(false);
    foregroundEdge(true);
    const { settle, outcome } = startRequest();
    settle(noAnswer());
    const thrown = await outcome;
    expect(m.epoch.isSuspendedFailure(thrown)).toBe(false);
    expect(m.connectivity.isOffline).toBe(true);
  });

  it('leaves a failure that is not a transport failure alone', async () => {
    const { settle, outcome } = startRequest();
    foregroundEdge(false);
    const abort = new DOMException('aborted', 'AbortError');
    settle(abort);
    expect(await outcome).toBe(abort);
  });
});

describe('a deadline expiry that straddles a suspension', () => {
  it('is marked, and counts no stall towards the unreachable verdict', async () => {
    const expiries = [startRequest(), startRequest(), startRequest()];
    foregroundEdge(false);
    const errors = expiries.map(
      () => new m.deadline.RequestDeadlineError('read', 20000, 'GET', '/x', 0)
    );
    expiries.forEach((r, i) => r.settle(errors[i]));
    const thrown = await Promise.all(expiries.map((r) => r.outcome));
    expect(thrown).toEqual(errors);
    expect(thrown.every((e) => m.epoch.isSuspendedFailure(e))).toBe(true);
    expect(m.failure.isTransportFailure(thrown[0])).toBe(true);
    expect(m.connectivity.isOffline).toBe(false);
  });
});

describe('what the suspension says about itself', () => {
  it('says the first cut once, counts the rest, and sums them at the return', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const requests = [startRequest(), startRequest(), startRequest()];
    foregroundEdge(false);
    for (const r of requests) r.settle(noAnswer());
    await Promise.all(requests.map((r) => r.outcome));
    const said = () =>
      info.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[SUSPENSION]'));
    expect(said()).toHaveLength(1);
    foregroundEdge(true);
    expect(said()).toHaveLength(2);
    expect(said()[1]).toContain('3 request(s) were cut');
  });

  it('says nothing for a suspension that cut nothing', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    m.epoch.currentSuspensionEpoch();
    foregroundEdge(false);
    foregroundEdge(true);
    expect(info.mock.calls.filter((c) => String(c[0]).startsWith('[SUSPENSION]'))).toHaveLength(0);
  });

  it('counts one edge per trip to the background', () => {
    const first = m.epoch.currentSuspensionEpoch();
    foregroundEdge(false);
    foregroundEdge(true);
    foregroundEdge(false);
    expect(m.epoch.currentSuspensionEpoch()).toBe(first + 2);
  });
});
