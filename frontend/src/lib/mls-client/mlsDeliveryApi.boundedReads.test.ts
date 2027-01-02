import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Every read in here is sent "in the resume window", where a stuck one may be condemned.
vi.mock('$lib/utils/suspensionEpoch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/suspensionEpoch')>()),
  isLinkUnprovenSinceEdge: () => true,
}));

import { MlsDeliveryApi } from './mlsDeliveryApi';
import { testServiceEnvironment } from './mlsServiceEnvironment.testkit';
import { RequestDeadlineError, DEADLINE_MS } from '$lib/utils/requestDeadline';
import type { RoutedInit } from '$lib/utils/fetchRouting';

const answer = (body: unknown): Response =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

/** A request on a dead socket: no head and no error, until it is aborted. */
const never = (init?: RequestInit): Promise<Response> =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
  });

function api(fetchImpl: ReturnType<typeof vi.fn>): MlsDeliveryApi {
  const delivery = new MlsDeliveryApi({
    historyUrl: 'https://delivery.test',
    getToken: async () => 'token',
    environment: testServiceEnvironment(),
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });
  delivery.userId = 'me';
  delivery.deviceId = 'device';
  return delivery;
}

const urlsOf = (f: ReturnType<typeof vi.fn>) => f.mock.calls.map((c) => String(c[0]));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('MlsDeliveryApi reads are bounded', () => {
  it('ends a read that never settles, for every caller that joined it, and frees the key', async () => {
    const f = vi.fn((_url: string, init?: RequestInit) => never(init));
    const delivery = api(f);

    const first = delivery.getUserGroups('me').catch((e: unknown) => e);
    const joined = delivery.getUserGroups('me').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(DEADLINE_MS.read);

    expect(await first).toBeInstanceOf(RequestDeadlineError);
    expect(await joined).toBeInstanceOf(RequestDeadlineError);
    expect(f).toHaveBeenCalledTimes(1);

    f.mockImplementation(async () => answer([]));
    await expect(delivery.getUserGroups('me')).resolves.toEqual([]);
  });

  it('re-sends a read proven stuck once a later one has answered', async () => {
    let groupCalls = 0;
    const f = vi.fn((url: string, init?: RequestInit) => {
      if (!url.endsWith('/users/me/groups')) return Promise.resolve(answer([]));
      return ++groupCalls === 1 ? never(init) : Promise.resolve(answer([]));
    });
    const delivery = api(f);

    const stuck = delivery.getUserGroups('me');
    await vi.advanceTimersByTimeAsync(0);
    await delivery.getGroupMembers('g1');

    await expect(stuck).resolves.toEqual([]);
    expect(urlsOf(f).filter((u) => u.endsWith('/users/me/groups'))).toHaveLength(2);
  });

  it('never re-sends a claim, and marks it for the plugin; a peek is an ordinary read', async () => {
    const f = vi.fn((url: string, init?: RequestInit) =>
      url.includes('/devices/them') && !url.includes('peek')
        ? never(init)
        : Promise.resolve(answer([]))
    );
    const delivery = api(f);

    const claim = delivery.fetchUserDevices('them').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(0);
    await delivery.listUserDevices('them');
    await vi.advanceTimersByTimeAsync(DEADLINE_MS.read);

    expect(await claim).toBeInstanceOf(RequestDeadlineError);
    const claims = f.mock.calls.filter((c) => !String(c[0]).includes('peek'));
    expect(claims).toHaveLength(1);
    expect((claims[0][1] as RoutedInit).keepOnPlugin).toBe(true);
    const peek = f.mock.calls.find((c) => String(c[0]).includes('peek'))!;
    expect((peek[1] as RoutedInit).keepOnPlugin).toBeUndefined();
  });

  it('marks a single-device claim for the plugin, and not its peek', async () => {
    const f = vi.fn(async (_url: string, _init?: RequestInit) => new Response('', { status: 500 }));
    const delivery = api(f);

    await delivery.fetchDeviceKeyPackage('them', 'd');
    await delivery.fetchDeviceKeyPackage('them', 'd', { peek: true });

    expect(f.mock.calls.map((c) => (c[1] as RoutedInit).keepOnPlugin)).toEqual([true, undefined]);
  });
});
