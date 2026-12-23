import { GROUP_ROWS_MAX_GROUPS, MlsDeliveryApi, type MlsDeliveryFetch } from './mlsDeliveryApi';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * `primeGroupRows` turns one `GET /api/mls/groups/:id` per group (one distinct address each, which
 * the host's crawl protection counts one by one) into `ceil(n / GROUP_ROWS_MAX_GROUPS)` POSTs, and
 * every later single read of a primed id takes its row and sends nothing.
 */
function api(answer: (input: string, body?: { groupIds: string[] }) => Response) {
  const urls: string[] = [];
  const fetchImpl: MlsDeliveryFetch = async (input, init) => {
    const url = String(input);
    urls.push(url);
    return answer(url, init?.body ? JSON.parse(String(init.body)) : undefined);
  };
  return {
    api: new MlsDeliveryApi({
      environment: testServiceEnvironment(),
      historyUrl: 'https://test.local',
      getToken: async () => 'tok',
      fetchImpl,
    }),
    urls,
  };
}

const json = (v: unknown) =>
  new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });

describe('primeGroupRows', () => {
  it('reads 120 distinct group rows in the requests of the cap, never one address per group', async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `g${i}`);
    const { api: a, urls } = api((url, body) =>
      url.endsWith('/group-rows')
        ? json({
            groups: Object.fromEntries(
              (body?.groupIds ?? []).map((g) => [
                g,
                g === 'g3' ? { found: false } : { groupId: g, id: g },
              ])
            ),
          })
        : new Response('single read must not happen', { status: 500 })
    );

    await a.primeGroupRows(ids);
    const statuses = await Promise.all(ids.map((id) => a.getGroupServerStatus(id)));
    a.releasePrimedGroupRows(ids);

    expect(urls).toEqual(
      Array(Math.ceil(120 / GROUP_ROWS_MAX_GROUPS)).fill('https://test.local/api/mls/group-rows')
    );
    expect(statuses[3]).toBe('absent');
    expect(statuses[4]).toMatchObject({ groupId: 'g4' });
  });

  it('on a server without the route, warns once and leaves each group to its own read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { api: a, urls } = api((url) =>
      url.endsWith('/group-rows')
        ? new Response('nope', { status: 404 })
        : json({ groupId: 'g1', id: 'g1' })
    );
    await a.primeGroupRows(['g1']);
    expect(await a.getGroupServerStatus('g1')).toMatchObject({ groupId: 'g1' });
    // The 404 is remembered by the instance: the next sweep does not ask the route again.
    await a.primeGroupRows(['g1']);
    expect(await a.getGroupServerStatus('g1')).toMatchObject({ groupId: 'g1' });
    expect(urls).toEqual([
      'https://test.local/api/mls/group-rows',
      'https://test.local/api/mls/groups/g1',
      'https://test.local/api/mls/groups/g1',
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('a dead link is held for every group: one request, every read answers error', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { api: a, urls } = api(() => {
      throw new TypeError('Failed to fetch');
    });
    await a.primeGroupRows(['g1', 'g2']);
    expect(await Promise.all([a.getGroupServerStatus('g1'), a.getGroupServerStatus('g2')])).toEqual(
      ['error', 'error']
    );
    expect(urls).toHaveLength(1);
  });

  it('a server fault is held for every group, not answered by one read per group', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { api: a, urls } = api(() => new Response('boom', { status: 503 }));
    await a.primeGroupRows(['g1', 'g2']);
    expect(await Promise.all([a.getGroupServerStatus('g1'), a.getGroupServerStatus('g2')])).toEqual(
      ['error', 'error']
    );
    expect(urls).toHaveLength(1);
  });
});
