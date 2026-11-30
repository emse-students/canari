// @vitest-environment happy-dom
/**
 * THE RAW ROUTES OF THE DELIVERY API CLASSIFY A CUT BY THE SUSPENSION AT THE THROW (review of #4313).
 *
 * The user group list, the roster batch and the pending pull read the delivery API's own `fetch`, which
 * never passes `trackedFetch`: the type has to be given where THEY throw, or the catch sites that read it
 * are dead code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { isSuspendedFailure } from '$lib/utils/suspensionEpoch';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { MlsDeliveryApi } from './mlsDeliveryApi';
import { readGroupSweepSnapshot } from '$lib/utils/chat/groupSweep';

function foregroundEdge(foreground: boolean): void {
  (window as unknown as Record<string, unknown>).__canariForeground = foreground;
  window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground } }));
}

/** A fetch that rejects in transport only once the app has left the screen: the request straddles. */
function fetchCutByBackground(): typeof fetch {
  return vi.fn(async () => {
    foregroundEdge(false);
    throw new TransportFailureError(new TypeError('Failed to fetch'));
  }) as unknown as typeof fetch;
}

const api = (fetchImpl: typeof fetch) => {
  const a = new MlsDeliveryApi({
    historyUrl: 'https://example.test',
    getToken: async () => 'token',
    fetchImpl,
  });
  a.userId = 'u1';
  a.deviceId = 'd1';
  return a;
};

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__canariForeground = true;
  connectivity.reset();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  foregroundEdge(true);
  connectivity.reset();
  vi.restoreAllMocks();
});

describe('a request cut by the suspension on a raw route of the delivery API', () => {
  it("getUserGroups throws an error marked as the suspension's", async () => {
    const thrown = await api(fetchCutByBackground())
      .getUserGroups('u1')
      .catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(TransportFailureError);
    expect(isSuspendedFailure(thrown)).toBe(true);
  });

  it('the sweep says it was cut, not that the server gave no answer', async () => {
    const log = vi.fn();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const delivery = api(fetchCutByBackground());
    await readGroupSweepSnapshot(
      {
        getLocalGroups: () => [],
        getUserGroups: (userId: string) => delivery.getUserGroups(userId),
        isDistributionGroup: () => false,
      } as never,
      'u1',
      log
    );
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes("cut by the app's suspension"))).toBe(true);
    expect(lines.some((l) => l.includes('got no answer'))).toBe(false);
    expect(error).not.toHaveBeenCalled();
  });

  it('the roster batch says it was cut at info, never at warn, and decides nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const batch = await api(fetchCutByBackground()).fetchGroupRosters(['g1']);
    expect(batch.rosters.size).toBe(0);
    expect(info.mock.calls.some((c) => String(c[0]).includes('[ROSTER] batch'))).toBe(true);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('[ROSTER]'))).toBe(false);
  });

  it("the pending pull throws an error marked as the suspension's", async () => {
    const thrown = await api(fetchCutByBackground())
      .pullPendingMessagesJson()
      .catch((e: unknown) => e);
    expect(isSuspendedFailure(thrown)).toBe(true);
  });

  it('does not feed the connectivity store through the history batch notifier', async () => {
    await api(fetchCutByBackground())
      .getUserGroups('u1')
      .catch(() => undefined);
    expect(connectivity.isOffline).toBe(false);
  });
});
