import { MlsDeliveryApi, type MlsDeliveryFetch } from './mlsDeliveryApi';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/** The endings feed read classifies where it is made and the acknowledgement throws, like the dismiss pair. */
function makeApi(fetchImpl: MlsDeliveryFetch): MlsDeliveryApi {
  return new MlsDeliveryApi({
    environment: testServiceEnvironment(),
    historyUrl: 'https://test.local',
    getToken: async () => 'tok',
    fetchImpl,
  });
}

describe('getEndedGroups', () => {
  it('returns the entries it was answered and drops a malformed one', async () => {
    const api = makeApi(async () =>
      Response.json({
        entries: [
          { groupId: 'g1', reason: 'deleted' },
          { groupId: 7, reason: 'deleted' },
          { groupId: 'g2', reason: 'left' },
        ],
        through: '12',
        more: true,
        pending: 3,
      })
    );
    expect(await api.getEndedGroups()).toEqual({
      kind: 'listed',
      entries: [{ groupId: 'g1', reason: 'deleted' }],
      through: '12',
      more: true,
      pending: 3,
    });
  });

  it('classifies a refusal and a transport failure without throwing or logging', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const refusing = makeApi(async () => new Response('boom', { status: 500 }));
    expect(await refusing.getEndedGroups()).toEqual({ kind: 'refused', status: 500 });
    const unreachable = makeApi(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await unreachable.getEndedGroups()).toMatchObject({ kind: 'failed' });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('acknowledgeEndedGroups', () => {
  it('posts the sequence number it consumed', async () => {
    const seen: { url: string; body: string; device: string | null }[] = [];
    const api = makeApi(async (url, init) => {
      seen.push({
        url: String(url),
        body: String(init?.body),
        device: new Headers(init?.headers).get('X-Canari-Device'),
      });
      return Response.json({ ackedThrough: '12' });
    });
    await expect(api.acknowledgeEndedGroups('12')).resolves.toBeUndefined();
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toContain('/ended-groups/ack');
    expect(JSON.parse(seen[0].body)).toEqual({ through: '12' });
  });

  it('throws on a refusal, so the caller keeps the cursor and says so', async () => {
    const api = makeApi(async () => new Response('nope', { status: 403 }));
    await expect(api.acknowledgeEndedGroups('12')).rejects.toMatchObject({ status: 403 });
  });
});
