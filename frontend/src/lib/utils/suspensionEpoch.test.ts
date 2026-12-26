// @vitest-environment happy-dom
/**
 * WORK THE OS CUT IS NOT A SERVER FAILURE (`suspensionEpoch.ts`, backlog 1.8.4).
 *
 * A request exposed to a suspension (in flight across an edge, or started off screen) whose transport
 * failure arrives before any answer since the last edge is marked on the ORIGINAL error, never feeds the
 * connectivity store, and never covers a real outage that starts after the return.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { trackRequestOutcome } from '$lib/utils/trackedFetch';
import * as epoch from './suspensionEpoch';
import { TransportFailureError, isTransportFailure } from './transportFailure';
import { RequestDeadlineError } from './requestDeadline';

/** The shell's foreground edge, as `canari:foreground` carries it. */
function foregroundEdge(foreground: boolean): void {
  (window as unknown as Record<string, unknown>).__canariForeground = foreground;
  window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground } }));
}

/** Starts a tracked request whose outcome the test settles by hand. */
function startRequest(): { settle: (error: unknown) => void; outcome: Promise<unknown> } {
  let reject!: (e: unknown) => void;
  const pending = new Promise<Response>((_, r) => (reject = r));
  const outcome = trackRequestOutcome('GET', '/x', 0, () => pending).catch((e: unknown) => e);
  return { settle: reject, outcome };
}

/** One answer from our API, which proves the link and ends the window of the last edge. */
async function answerFromApi(): Promise<void> {
  await trackRequestOutcome('GET', '/ok', 0, async () => Response.json({ ok: true }));
}

const noAnswer = () => new TypeError('Failed to fetch');

/** A subclass of the transport failure, as `UploadNetworkError` and `DeliveryUnreachableError` are. */
class UploadLikeError extends TransportFailureError {}

// ONE module instance for the file: the edge listener lives on `window`, which outlives a module reset,
// so a second instance would answer every edge too. State is read as deltas and settled in afterEach.
beforeEach(() => {
  (window as unknown as Record<string, unknown>).__canariForeground = true;
  connectivity.reset();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  // Back on screen and answered, so the next case starts from a settled window.
  foregroundEdge(true);
  await answerFromApi();
  connectivity.reset();
  vi.restoreAllMocks();
});

describe('a transport failure that straddles a suspension', () => {
  it('is marked ON THE ORIGINAL ERROR - still no answer, never the server', async () => {
    const { settle, outcome } = startRequest();
    foregroundEdge(false);
    const raw = new TransportFailureError(noAnswer());
    settle(raw);
    const thrown = await outcome;
    expect(thrown).toBe(raw);
    expect(isTransportFailure(thrown)).toBe(true);
    expect(epoch.isSuspendedFailure(thrown)).toBe(true);
    expect(connectivity.isOffline).toBe(false);
  });

  it('keeps the class of a subclass: UploadNetworkError-like errors still match', async () => {
    const { settle, outcome } = startRequest();
    foregroundEdge(false);
    settle(new UploadLikeError(noAnswer()));
    const thrown = await outcome;
    expect(thrown).toBeInstanceOf(UploadLikeError);
    expect(epoch.isSuspendedFailure(thrown)).toBe(true);
  });

  it('a wrapper that carries a cut error as its cause is seen as suspended too', async () => {
    const { settle, outcome } = startRequest();
    foregroundEdge(false);
    settle(noAnswer());
    const cut = await outcome;
    const wrapper = new TransportFailureError(cut);
    expect(epoch.isSuspendedFailure(wrapper)).toBe(true);
    expect(epoch.isSuspendedFailure(new TransportFailureError(noAnswer()))).toBe(false);
  });

  it('never marks the server unreachable, however many are cut', async () => {
    const requests = [startRequest(), startRequest(), startRequest()];
    foregroundEdge(false);
    for (const r of requests) r.settle(noAnswer());
    await Promise.all(requests.map((r) => r.outcome));
    expect(connectivity.isOffline).toBe(false);
  });

  it('keeps the connection verdict for a failure with no edge in between', async () => {
    const { settle, outcome } = startRequest();
    settle(noAnswer());
    const thrown = await outcome;
    expect(epoch.isSuspendedFailure(thrown)).toBe(false);
    expect(connectivity.isOffline).toBe(true);
  });

  it('does not cover a request that STARTED on screen after the edge: a real outage still shows', async () => {
    foregroundEdge(false);
    foregroundEdge(true);
    const { settle, outcome } = startRequest();
    settle(noAnswer());
    const thrown = await outcome;
    expect(epoch.isSuspendedFailure(thrown)).toBe(false);
    expect(connectivity.isOffline).toBe(true);
  });

  it('stops covering once an answer arrived since the return: a late straggler keeps its verdict', async () => {
    const straggler = startRequest();
    foregroundEdge(false);
    foregroundEdge(true);
    await answerFromApi();
    straggler.settle(noAnswer());
    const thrown = await straggler.outcome;
    expect(epoch.isSuspendedFailure(thrown)).toBe(false);
    expect(connectivity.isOffline).toBe(true);
  });

  it('covers a straggler that fails after the return but BEFORE any answer', async () => {
    const straggler = startRequest();
    foregroundEdge(false);
    foregroundEdge(true);
    straggler.settle(noAnswer());
    expect(epoch.isSuspendedFailure(await straggler.outcome)).toBe(true);
    expect(connectivity.isOffline).toBe(false);
  });

  it('leaves a failure that is not a transport failure alone', async () => {
    const { settle, outcome } = startRequest();
    foregroundEdge(false);
    const abort = new DOMException('aborted', 'AbortError');
    settle(abort);
    expect(await outcome).toBe(abort);
    expect(epoch.isSuspendedFailure(abort)).toBe(false);
  });
});

describe('a request started while the app is off screen', () => {
  it("is exposed: its failure is the suspension's until an answer arrives", async () => {
    foregroundEdge(false);
    const { settle, outcome } = startRequest();
    settle(noAnswer());
    expect(epoch.isSuspendedFailure(await outcome)).toBe(true);
    expect(connectivity.isOffline).toBe(false);
  });

  it('the very first request of a page born off screen (a push wake) is classified too', async () => {
    // A fresh module graph: nothing has installed the listener yet, and the shell says off screen.
    vi.resetModules();
    (window as unknown as Record<string, unknown>).__canariForeground = false;
    const fresh = await import('./suspensionEpoch');
    const stamp = fresh.suspensionStamp();
    expect(stamp.offScreen).toBe(true);
    const { TransportFailureError: Fresh } = await import('./transportFailure');
    const failure = new Fresh(noAnswer());
    expect(fresh.markIfSuspended(stamp, failure)).toBe(true);
    expect(fresh.isSuspendedFailure(failure)).toBe(true);
  });
});

describe('a deadline expiry that straddles a suspension', () => {
  it('is marked, and counts no stall towards the unreachable verdict', async () => {
    const expiries = [startRequest(), startRequest(), startRequest()];
    foregroundEdge(false);
    const errors = expiries.map(() => new RequestDeadlineError('read', 20000, 'GET', '/x', 0));
    expiries.forEach((r, i) => r.settle(errors[i]));
    const thrown = await Promise.all(expiries.map((r) => r.outcome));
    expect(thrown).toEqual(errors);
    expect(thrown.every((e) => epoch.isSuspendedFailure(e))).toBe(true);
    expect(isTransportFailure(thrown[0])).toBe(true);
    expect(connectivity.isOffline).toBe(false);
  });
});

describe('a deadline expiry while the app is STILL off screen', () => {
  // The 1.9.2 log: five GETs sent on screen, the app left, an answer to another request arrived,
  // each GET expired at 20 s as "slow, not unreachable" - and every answer came in one burst at the return.
  it('is marked even when another request was answered since the edge', async () => {
    const parked = startRequest();
    foregroundEdge(false);
    await answerFromApi();
    parked.settle(new RequestDeadlineError('read', 20000, 'GET', '/x', 0));
    const thrown = await parked.outcome;
    expect(epoch.isSuspendedFailure(thrown)).toBe(true);
    expect(connectivity.isOffline).toBe(false);
  });
});

describe('a dead server stays visible once the app is back on screen', () => {
  // The off-screen rule above ends with the screen: an answer to another request, once the app is
  // back, proves the link and the server, so a request that still fails is the failure it looks like.
  it('is NOT marked when another request was answered after the return', async () => {
    const parked = startRequest();
    foregroundEdge(false);
    foregroundEdge(true);
    await answerFromApi();
    parked.settle(new RequestDeadlineError('read', 20000, 'GET', '/x', 0));
    const thrown = await parked.outcome;
    expect(epoch.isSuspendedFailure(thrown)).toBe(false);
  });
});

describe('what the suspension says about itself', () => {
  const said = (info: { mock: { calls: unknown[][] } }): string[] =>
    info.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[SUSPENSION]'));

  it('says the first cut once, counts the rest, and sums them at the first answer after the return', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const requests = [startRequest(), startRequest(), startRequest()];
    foregroundEdge(false);
    for (const r of requests) r.settle(noAnswer());
    await Promise.all(requests.map((r) => r.outcome));
    expect(said(info)).toHaveLength(1);
    foregroundEdge(true);
    expect(said(info)).toHaveLength(1);
    await answerFromApi();
    expect(said(info)).toHaveLength(2);
    expect(said(info)[1]).toContain('3 request(s) were cut');
  });

  it('counts a cut that lands AFTER the return into the same suspension', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const early = startRequest();
    const late = startRequest();
    foregroundEdge(false);
    early.settle(noAnswer());
    await early.outcome;
    foregroundEdge(true);
    late.settle(noAnswer());
    await late.outcome;
    await answerFromApi();
    expect(said(info)[1]).toContain('2 request(s) were cut');
  });

  it('says nothing for a suspension that cut nothing', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    epoch.currentSuspensionEpoch();
    foregroundEdge(false);
    foregroundEdge(true);
    await answerFromApi();
    expect(said(info)).toHaveLength(0);
  });

  it('counts one edge per trip to the background', () => {
    const first = epoch.currentSuspensionEpoch();
    foregroundEdge(false);
    foregroundEdge(true);
    foregroundEdge(false);
    expect(epoch.currentSuspensionEpoch()).toBe(first + 2);
  });
});

describe('the resume window (isLinkUnprovenSinceEdge)', () => {
  it('is false at cold start on screen, true after a screen edge, false after the first gateway answer', async () => {
    vi.resetModules();
    (window as unknown as Record<string, unknown>).__canariForeground = true;
    const fresh = await import('./suspensionEpoch');
    expect(fresh.isLinkUnprovenSinceEdge()).toBe(false);
    foregroundEdge(false);
    foregroundEdge(true);
    expect(fresh.isLinkUnprovenSinceEdge()).toBe(true);
    fresh.noteAnswerAfterEdge();
    expect(fresh.isLinkUnprovenSinceEdge()).toBe(false);
  });
});
