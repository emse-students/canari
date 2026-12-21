// @vitest-environment happy-dom
/**
 * OPENING A COMMUNITY (its members and its role grid), counted the way the host in front of Canari
 * counts: the distinct non-static last path segments asked for (`utils/crawlBudget.ts`).
 *
 * The admin panel loads members and then roles/permissions; both read the ONE workspace detail
 * (`getWorkspaceBySlug`), which carries every role WITH its permissions (`rolePermissionsOf`). The
 * grid used to ask `GET /api/channels/roles/:id/permissions` once per role (5 to 15 distinct
 * addresses). The REAL service and helper run here over a counting `apiFetch`: a role read per row
 * brings 15 distinct addresses back and fails this file.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { distinctDynamicSegments, OPENING_CEILING } from '$lib/utils/crawlBudget';

const requests = vi.hoisted(() => ({ list: [] as Array<{ method?: string; url: string }> }));
const ROLES = 15;

vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (url: string, init?: { method?: string }) => {
    requests.list.push({ method: init?.method, url });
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

import { channelService } from '$lib/services/ChannelService';
import { rolePermissionsOf } from './rolePermissionsOf';

beforeEach(() => {
  requests.list = [];
});

describe('the community opening - request budget', () => {
  it('members and the role grid together cost one distinct address, 15 roles or not', async () => {
    // The two loaders of SidebarCommunityAdminPanel: members, then roles with their permissions.
    const members = (await channelService.getWorkspaceBySlug('club')) as unknown as {
      roles: Array<{ id: string; permissions?: string[] }>;
    };
    const roles = (await channelService.getWorkspaceBySlug('club')) as unknown as {
      roles: Array<{ id: string; permissions?: string[] }>;
    };
    expect(members.roles).toHaveLength(ROLES);
    expect(Object.keys(rolePermissionsOf(roles.roles))).toHaveLength(ROLES);
    const distinct = distinctDynamicSegments(requests.list);
    expect(distinct.length).toBeLessThanOrEqual(OPENING_CEILING);
    expect(distinct).toEqual(['club']);
    expect(requests.list.some((r) => r.url.includes('/roles/'))).toBe(false);
  });
});
