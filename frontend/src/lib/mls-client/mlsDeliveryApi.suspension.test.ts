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
import { DeliveryDeadlineError, MlsDeliveryApi, raceDeadline } from './mlsDeliveryApi';
import { readGroupSweepSnapshot } from '$lib/utils/chat/groupSweep';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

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

const api = (fetchImpl: typeof fetch, environment = testServiceEnvironment()) => {
  const a = new MlsDeliveryApi({
    environment,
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

  it('does not tell the environment the server is unreachable when the history batch was cut by the suspension', async () => {
    const environment = testServiceEnvironment();
    await api(fetchCutByBackground(), environment)
      .fetchHistoryBatch([{ groupId: 'g1' }])
      .catch(() => undefined);
    expect(environment.offline).toBe(false);
  });

  it('DOES tell it when the same transport failure was not the suspension (the contrast)', async () => {
    const environment = testServiceEnvironment();
    const fetchImpl = vi.fn(async () => {
      throw new TransportFailureError(new TypeError('Failed to fetch'));
    }) as unknown as typeof fetch;
    await api(fetchImpl, environment)
      .fetchHistoryBatch([{ groupId: 'g1' }])
      .catch(() => undefined);
    expect(environment.offline).toBe(true);
  });
});

describe('a key package round cut by the suspension', () => {
  it("marks its typed deadline error as the suspension's and keeps its class", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const raced = raceDeadline('key-package-round', new Promise<number>(() => {}), 1000, vi.fn());
      const settled = raced.catch((e: unknown) => e);
      foregroundEdge(false);
      await vi.advanceTimersByTimeAsync(1000);
      const thrown = await settled;
      expect(thrown).toBeInstanceOf(DeliveryDeadlineError);
      expect(isSuspendedFailure(thrown)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a deadline with no suspension in between as the server's", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const raced = raceDeadline('key-package-round', new Promise<number>(() => {}), 1000, vi.fn());
      const settled = raced.catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(1000);
      const thrown = await settled;
      expect(thrown).toBeInstanceOf(DeliveryDeadlineError);
      expect(isSuspendedFailure(thrown)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * THE FETCH THE APP REALLY GIVES THE DELIVERY API REJECTS WITH A BARE `TypeError` (owner's Android log,
 * 2026-12-09: `[ROSTER] batch of 170 group(s) could not be sent ... TypeError: Failed to fetch`, seven
 * times, 5-6 s after `App in background`; `[SYNC] E Failed to fetch user groups`). The tests above hand
 * it an already-typed failure, which is why they stayed green: only a typed failure can be marked.
 */
describe('a bare TypeError from the delivery fetch, cut by the suspension', () => {
  /** A fetch that rejects the way the engine does, with no wrapper typing it. */
  const bareFetchStartedOffScreen = (): typeof fetch => {
    foregroundEdge(false);
    return vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
  };

  it('the roster batch of a pass that STARTS off screen is info, not a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const batch = await api(bareFetchStartedOffScreen()).fetchGroupRosters(['g1']);
    expect(batch.rosters.size).toBe(0);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('[ROSTER]'))).toBe(false);
    expect(info.mock.calls.some((c) => String(c[0]).includes('cut by the app'))).toBe(true);
  });

  it('a history page cut off screen is an info line, not the no-answer warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const page = await api(bareFetchStartedOffScreen()).fetchHistory('g1');
    expect(page.rows).toEqual([]);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('[HISTORY]'))).toBe(false);
    expect(info.mock.calls.some((c) => String(c[0]).includes('[HISTORY]'))).toBe(true);
  });

  it('the user group list is typed and marked, and the sweep logs no error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.fn();
    const delivery = api(bareFetchStartedOffScreen());
    await readGroupSweepSnapshot(
      {
        getLocalGroups: () => [],
        getUserGroups: (userId: string) => delivery.getUserGroups(userId),
        isDistributionGroup: () => false,
      } as never,
      'u1',
      log
    );
    expect(error).not.toHaveBeenCalled();
    expect(log.mock.calls.some((c) => String(c[0]).includes("cut by the app's suspension"))).toBe(
      true
    );
  });

  it('a bare TypeError on screen with no edge stays the server-side failure it is, but typed', async () => {
    const f = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const thrown = await api(f)
      .getUserGroups('u1')
      .catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(TransportFailureError);
    expect(isSuspendedFailure(thrown)).toBe(false);
  });
});
