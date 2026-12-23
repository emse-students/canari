import { channelService } from '$lib/services/ChannelService';
import { Log } from '$lib/utils/Log';
import { listedRoleLabels, readOpenedState } from '$lib/utils/graine/stateReader';
import { rolePermissionsOf } from './rolePermissionsOf';

/** One role as the workspace read lists it. */
export interface ListedRole {
  id: string;
  name: string;
  displayLabel?: string | null;
  priority?: number;
  permissions?: string[];
}

/**
 * THE READ BEHIND A COMMUNITY'S ROLE GRID: the roles and each role's base permissions, from ONE
 * workspace read (`GET /api/channels/workspaces/:id/detail` carries every role with its
 * `permissions`). The grid used to ask `GET /api/channels/roles/:id/permissions` once per role,
 * 5 to 15 distinct addresses the host's crawl protection counts. The admin panel calls this, and
 * `communityOpening.requestBudget.test.ts` counts it.
 *
 * @throws when a role comes without its permission list (`rolePermissionsOf`): never drawn as granting nothing.
 */
export async function readCommunityRoles(
  workspaceId: string
): Promise<{ roles: ListedRole[]; permissions: Record<string, string[]> }> {
  if (!workspaceId) {
    Log.w(
      'STATE',
      'ERROR readCommunityRoles called with no community id: refused, nothing is read'
    );
    throw new Error('readCommunityRoles: no community id');
  }
  Log.d('readCommunityRoles', { workspaceId: workspaceId.slice(0, 8) });
  const wsData = (await channelService.getWorkspaceDetailById(workspaceId)) as {
    roles?: ListedRole[];
  };
  const plain = wsData.roles ?? [];
  // THE LABELS COME FROM THE DEVICE'S OPENED ROLES RECORD where the rules allow it (sealed-names,
  // slice E2); the permissions and identities stay the server's. Never throws: no record, the plaintext.
  // ONE FRESH READ, not the listing's: the listing's answer predates a role written since, and a
  // stale roles record at the old revision would show the old label over the new plaintext.
  const opened = await readOpenedState(workspaceId);
  const roles = listedRoleLabels(plain, opened);
  return { roles, permissions: rolePermissionsOf(roles) };
}
