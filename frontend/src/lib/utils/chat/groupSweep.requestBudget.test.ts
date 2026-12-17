import { describe, expect, it, vi } from 'vitest';
import { MlsDeliveryApi, type MlsDeliveryFetch } from '$lib/mls-client/mlsDeliveryApi';
import { reconcileAbsentLocalGroup } from './groupLifecycle';
import { distinctDynamicSegments, OPENING_CEILING } from '$lib/utils/crawlBudget';
import { forEachBounded, NETWORK_READ_CONCURRENCY } from '$lib/utils/boundedConcurrency';

/**
 * THE START OF AN ACCOUNT WITH MANY COMMUNITIES AND SALONS (170 key-distribution groups, each absent
 * from the user's group list by construction) must not cost one distinct address per group.
 *
 * The ceiling is {@link OPENING_CEILING}: the host blocks at about 100 distinct non-static addresses
 * in a short time per source address, and people share one address, so one opening may spend a tenth
 * of the capacity at most. Before the batch this opening cost 170.
 */
describe('the sweep over absent local groups - request budget', () => {
  it('170 groups cost at most the ceiling in distinct dynamic addresses', async () => {
    const requests: Array<{ method?: string; url: string }> = [];
    const fetchImpl: MlsDeliveryFetch = async (input, init) => {
      const url = String(input);
      requests.push({ method: init?.method, url });
      if (url.endsWith('/group-rows')) {
        const { groupIds } = JSON.parse(String(init?.body)) as { groupIds: string[] };
        return new Response(
          JSON.stringify({
            groups: Object.fromEntries(
              groupIds.map((g) => [g, { groupId: g, id: g, distributionWorkspaceId: 'w1' }])
            ),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const api = new MlsDeliveryApi({
      historyUrl: 'https://test.local',
      getToken: async () => 'tok',
      fetchImpl,
    });
    const ids = Array.from(
      { length: 170 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    );
    const svc = {
      isDistributionGroup: () => false,
      getGroupServerStatus: (id: string) => api.getGroupServerStatus(id),
      registerDistributionGroup: vi.fn(),
      noteDistributionGroup: vi.fn(),
    };

    await api.primeGroupRows(ids);
    await forEachBounded(
      ids,
      NETWORK_READ_CONCURRENCY,
      (id) => reconcileAbsentLocalGroup(svc, id).then(() => undefined),
      (id) => id
    );
    api.releasePrimedGroupRows(ids);

    const segments = distinctDynamicSegments(requests);
    expect(segments.length).toBeLessThanOrEqual(OPENING_CEILING);
    expect(requests.filter((r) => (r.method ?? 'GET') === 'GET')).toHaveLength(0);
  });
});
