import { Log } from '$lib/utils/Log';
import { MlsDeliveryApi, type MlsDeliveryFetch } from './mlsDeliveryApi';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * The prune of orphaned prekeys used to end in an empty `.catch`, so a refused or unreachable
 * prune left no line and the caller still logged "purged". It now answers whether it happened and
 * says the loss itself.
 */
function makeApi(fetchImpl: MlsDeliveryFetch): MlsDeliveryApi {
  return new MlsDeliveryApi({
    environment: testServiceEnvironment(),
    historyUrl: 'https://test.local',
    getToken: async () => 'tok',
    fetchImpl,
  });
}

describe('pruneOwnPrekeys', () => {
  afterEach(() => vi.restoreAllMocks());

  it('answers true on a 2xx and true for nothing to prune', async () => {
    const api = makeApi(async () => Response.json({ pruned: 2 }));
    expect(await api.pruneOwnPrekeys(['a', 'b'])).toBe(true);
    expect(await api.pruneOwnPrekeys([])).toBe(true);
  });

  it('answers false and warns on a refusal', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const api = makeApi(async () => new Response('no', { status: 500 }));
    expect(await api.pruneOwnPrekeys(['a'])).toBe(false);
    expect(warn.mock.calls.flat().join(' ')).toContain('prune of 1 orphaned prekey(s) refused');
  });

  it('answers false and leaves a line on a transport failure, routine so no warning', async () => {
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    const debug = vi.spyOn(Log, 'd').mockImplementation(() => {});
    const api = makeApi(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await api.pruneOwnPrekeys(['a'])).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(debug.mock.calls.flat().join(' ')).toContain('no connection');
  });
});
