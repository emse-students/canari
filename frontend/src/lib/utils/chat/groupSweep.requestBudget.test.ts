// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { Conversation } from '$lib/types';
import type { IMlsService } from '$lib/mlsService';
import { MlsDeliveryApi, type MlsDeliveryFetch } from '$lib/mls-client/mlsDeliveryApi';
import { distinctDynamicSegments, OPENING_CEILING } from '$lib/utils/crawlBudget';
import { discoverMissingGroups } from './actions';
import { forgetGroupsAbsentFromServer, readGroupSweepSnapshot } from './groupSweep';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

vi.mock('$lib/stores/toast.svelte', () => ({ showToast: vi.fn() }));
vi.mock('$lib/utils/hex', () => ({ saveMlsState: vi.fn().mockResolvedValue(undefined) }));

/**
 * THE START OF AN ACCOUNT WITH MANY COMMUNITIES AND SALONS (170 key-distribution groups, each absent
 * from the user's group list by construction) must not cost one distinct address per group.
 *
 * The REAL sweeps run here - `forgetGroupsAbsentFromServer` (the connection sync) and
 * `discoverMissingGroups` (discovery) - over a fake service whose reads go through the REAL
 * `MlsDeliveryApi` and a counting fetch. Removing the priming from either sweep fails this file.
 *
 * The ceiling is {@link OPENING_CEILING}: the host blocks at about 100 distinct non-static addresses
 * in a short time per source address, and people share one address, so one opening may spend a tenth
 * of the capacity at most. Before the batch each sweep cost 170.
 */
const COUNT = 170;
const ids = Array.from(
  { length: COUNT },
  (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
);
const OTHER = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

function rig() {
  const requests: Array<{ method?: string; url: string }> = [];
  const json = (v: unknown) =>
    new Response(JSON.stringify(v), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  const fetchImpl: MlsDeliveryFetch = async (input, init) => {
    const url = String(input);
    requests.push({ method: init?.method, url });
    const row = (g: string) => ({
      groupId: g,
      id: g,
      distributionWorkspaceId: 'w1',
      deletedAt: null,
    });
    if (url.endsWith('/group-rows')) {
      const { groupIds } = JSON.parse(String(init?.body)) as { groupIds: string[] };
      return json({ groups: Object.fromEntries(groupIds.map((g) => [g, row(g)])) });
    }
    const single = /\/api\/mls\/groups\/([^/?]+)$/.exec(url);
    return single ? json(row(single[1])) : json({});
  };
  const api = new MlsDeliveryApi({
    environment: testServiceEnvironment(),
    historyUrl: 'https://test.local',
    getToken: async () => 'tok',
    fetchImpl,
  });
  const service = {
    getUserGroups: vi.fn().mockResolvedValue([{ groupId: OTHER, deletedAt: null }]),
    getLocalGroups: vi.fn().mockReturnValue([...ids, OTHER]),
    getDismissedGroups: vi.fn().mockResolvedValue({ kind: 'listed', groupIds: [] }),
    isDistributionGroup: vi.fn().mockReturnValue(false),
    noteDistributionGroup: vi.fn(),
    registerDistributionGroup: vi.fn(),
    forgetGroup: vi.fn(),
    persistCheckpoint: vi.fn().mockResolvedValue(undefined),
    isGroupDrained: vi.fn().mockReturnValue(true),
    getGroupUserMembers: vi.fn().mockResolvedValue([]),
    notifyConversationAvailable: vi.fn(),
    getGroupServerStatus: (id: string) => api.getGroupServerStatus(id),
    primeGroupRows: (g: string[]) => api.primeGroupRows(g),
    releasePrimedGroupRows: async (g: string[]) => api.releasePrimedGroupRows(g),
  } as unknown as IMlsService;
  return { requests, service };
}

describe('the sweeps over absent local groups - request budget', () => {
  it('the connection sync (forgetGroupsAbsentFromServer) costs at most the ceiling', async () => {
    const { requests, service } = rig();
    const snapshot = await readGroupSweepSnapshot(service, 'me', () => {});
    requests.length = 0; // the list read is not the question: the per-group reads are
    await forgetGroupsAbsentFromServer(service, snapshot, () => {});
    expect(snapshot.absenceIsEvidence).toBe(true);
    expect(distinctDynamicSegments(requests).length).toBeLessThanOrEqual(OPENING_CEILING);
    expect(requests.some((r) => r.url.endsWith('/group-rows'))).toBe(true);
  });

  it('discovery (discoverMissingGroups) costs at most the ceiling', async () => {
    const { requests, service } = rig();
    const conversations = new Map<string, Conversation>(
      ids.map((id) => [
        id,
        {
          id,
          contactName: id,
          name: 'G',
          messages: [],
          lifecycle: 'active',
          mlsStateHex: null,
        } as unknown as Conversation,
      ])
    );
    await discoverMissingGroups({
      mlsService: service,
      userId: 'me',
      deviceKeyB64: 'k',
      conversations,
      saveConversation: vi.fn().mockResolvedValue(undefined),
      deleteConversation: vi.fn().mockResolvedValue(undefined),
      addMessageToChat: vi.fn(),
      log: () => {},
    }).catch(() => undefined);
    const perGroup = requests.filter((r) => /\/api\/mls\/groups\//.test(r.url));
    expect(perGroup).toHaveLength(0);
    expect(requests.some((r) => r.url.endsWith('/group-rows'))).toBe(true);
    expect(distinctDynamicSegments(requests).length).toBeLessThanOrEqual(OPENING_CEILING);
  });
});
