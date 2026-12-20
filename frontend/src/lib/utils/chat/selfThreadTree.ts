import { treeIsOnlyUser } from '$lib/mls-client/leafIdentity';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { Log } from '$lib/utils/Log';

/**
 * Whether `groupId` is really the account's own conversation: every leaf of its MLS tree belongs to
 * `userId`. A self conversation is decided from the group's own members, not from the server's label,
 * at every place a self row is chosen or a self-only frame is sent ("Tout marquer comme lu", the
 * Calendrier's personal layer, the notepad move).
 *
 * A group this device does not hold, or whose tree cannot be read, is NOT confirmed (logged): the
 * caller sends nothing and creates nothing on it.
 */
export async function selfTreeIsMine(
  mls: Pick<IMlsService, 'getGroupMemberIdentities'>,
  groupId: string,
  userId: string
): Promise<boolean> {
  try {
    const leaves = await mls.getGroupMemberIdentities(groupId);
    if (treeIsOnlyUser(leaves, userId)) return true;
    Log.w(
      'SELF',
      `${groupId.slice(0, 8)}... is typed as the account's own conversation but its MLS tree holds ${leaves.length} leaf(s) that are not all this account's: nothing is sent on it`
    );
    return false;
  } catch (e) {
    Log.w(
      'SELF',
      `${groupId.slice(0, 8)}... tree could not be read, not confirmed as own: ${String(e)}`
    );
    return false;
  }
}
