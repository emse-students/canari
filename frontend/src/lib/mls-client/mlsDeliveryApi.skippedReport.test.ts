import { MlsDeliveryApi, type MlsDeliveryFetch } from './mlsDeliveryApi';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * The inviter's TYPED skip reason travels to the server (`POST mls/invitations/skipped`), where the
 * hourly stranded-seat report partitions on it. The call is best effort: the Add has landed, so a
 * failure is logged and answered `false`, never thrown into the Add.
 */
function api(answer: () => Response | Promise<Response>) {
  const calls: Array<{ url: string; body: unknown }> = [];
  const fetchImpl: MlsDeliveryFetch = async (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return answer();
  };
  return {
    a: new MlsDeliveryApi({
      environment: testServiceEnvironment(),
      historyUrl: 'https://test.local',
      getToken: async () => 'tok',
      fetchImpl,
    }),
    calls,
  };
}

const skipped = [
  { deviceId: 'web-1', reason: 'expired' as const },
  { deviceId: 'web-2', reason: 'invalid-signature' as const },
];

describe('reportSkippedKeyPackages', () => {
  afterEach(() => vi.restoreAllMocks());

  it('posts the group and each device with its typed reason', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { a, calls } = api(() => new Response('{}', { status: 200 }));

    await expect(a.reportSkippedKeyPackages('g-1', skipped)).resolves.toBe(true);

    expect(calls).toEqual([
      { url: 'https://test.local/api/mls/invitations/skipped', body: { groupId: 'g-1', skipped } },
    ]);
  });

  it('sends nothing for an empty list', async () => {
    const { a, calls } = api(() => new Response('{}', { status: 200 }));
    await expect(a.reportSkippedKeyPackages('g-1', [])).resolves.toBe(true);
    expect(calls).toEqual([]);
  });

  it('a refusal is logged and answered false, never thrown', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { a } = api(() => new Response('{}', { status: 400 }));

    await expect(a.reportSkippedKeyPackages('g-1', skipped)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('REFUSED status=400'));
  });

  it('a transport failure is logged and answered false, never thrown', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { a } = api(() => Promise.reject(new TypeError('offline')));

    await expect(a.reportSkippedKeyPackages('g-1', skipped)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('UNANSWERED'));
  });
});
