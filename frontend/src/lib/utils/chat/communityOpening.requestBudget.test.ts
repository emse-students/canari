// @vitest-environment happy-dom
/**
 * THE ROLE GRID'S READ OF A COMMUNITY, counted the way the host in front of Canari counts: the
 * distinct non-static last path segments asked for (`utils/crawlBudget.ts`).
 *
 * What is guarded: `readCommunityRoles`, the read step `SidebarCommunityAdminPanel.loadRolesAndPermissions`
 * calls (`rolePermissionsOf.test.ts` pins that the panel calls it), over the REAL `ChannelService`
 * and a counting `apiFetch`. The workspace read carries every role with its permissions; the grid
 * used to ask `GET /api/channels/roles/:id/permissions` once per role (5 to 15 distinct addresses),
 * and a return to that fails here. NOT guarded: the panel's rendering, which is not mounted
 * (it needs the MLS session).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { distinctDynamicSegments, OPENING_CEILING } from '$lib/utils/crawlBudget';

const requests = vi.hoisted(() => ({ list: [] as Array<{ method?: string; url: string }> }));
const ROLES = 15;

vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (url: string, init?: { method?: string }) => {
    requests.list.push({ method: init?.method, url });
    if (url.includes('/state-records')) {
      return new Response(
        JSON.stringify({
          writerEnabled: true,
          records: [],
          plainRevs: { community: 0, roles: 0, salons: {} },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        workspace: { id: 'w1', slug: 'club' },
        channels: [],
        members: Array.from({ length: 200 }, (_, i) => ({ userId: `u${i}`, roleIds: ['r0'] })),
        roles: Array.from({ length: ROLES }, (_, i) => ({
          id: `r${i}`,
          name: `Role${i}`,
          priority: i,
          permissions: ['read'],
        })),
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }),
}));

import { setGraineRuntime } from '$lib/utils/graine/runtime';
import { readCommunityRoles } from './communityRolesRead';

beforeEach(() => {
  requests.list = [];
  // GRAINE READY, so the role labels' opened-record read really runs and its request is counted.
  setGraineRuntime({
    storage: { getGraineSession: async () => null } as never,
    deviceKey: () => 'key',
    userId: 'dave',
    mlsService: { graineSignatureEngine: () => ({}) } as never,
  });
});

afterEach(() => setGraineRuntime(null));

describe('the community role grid read - request budget', () => {
  it('15 roles cost one distinct address and no per-role route', async () => {
    const { roles, permissions } = await readCommunityRoles('w1');
    expect(roles).toHaveLength(ROLES);
    expect(Object.keys(permissions)).toHaveLength(ROLES);
    const distinct = distinctDynamicSegments(requests.list);
    expect(distinct.length).toBeLessThanOrEqual(OPENING_CEILING);
    // The workspace read, and the state-records read behind the role labels: 2 addresses.
    expect(distinct).toEqual(['detail', 'state-records']);
    expect(requests.list.some((r) => r.url.includes('/roles/'))).toBe(false);
  });
});

describe('the community role grid read - an empty id', () => {
  it('is refused before any request, and nothing is opened', async () => {
    requests.list = [];
    await expect(readCommunityRoles('')).rejects.toThrow('no community id');
    expect(requests.list).toEqual([]);
  });
});
