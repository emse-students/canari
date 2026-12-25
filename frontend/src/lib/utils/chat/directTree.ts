import { directPeerOfTree } from '$lib/mls-client/leafIdentity';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { Log } from '$lib/utils/Log';

/** What the MLS tree says of a group a Welcome calls a direct conversation. */
export type DirectTreeVerdict =
  /** The tree is this account plus exactly one peer: a DM with `peer`. */
  | { state: 'confirmed'; peer: string }
  /** The tree holds a third user, no peer, or no leaf of this account: NOT a DM, whatever the server says. */
  | { state: 'foreign' }
  /** The tree could not be read: not confirmed, so not a DM now. */
  | { state: 'unreadable' };

/**
 * Whether the joined group is a DM, and with whom, decided from the group's own MLS members and
 * never from the `name` the server supplies (a server-supplied `me::alice` must not make the real
 * conversation with Alice adopt a foreign group). The peer is the tree's, not the name's.
 *
 * Deterministic and independent of conversation size: a 1:1 tree has two users whatever its history.
 */
export async function directTreeVerdict(
  mls: Pick<IMlsService, 'getGroupMemberIdentities'>,
  groupId: string,
  userId: string
): Promise<DirectTreeVerdict> {
  Log.d('DM_TREE', `${groupId.slice(0, 8)}... reading the tree to confirm a direct conversation`);
  try {
    const leaves = await mls.getGroupMemberIdentities(groupId);
    const peer = directPeerOfTree(leaves, userId);
    if (peer) return { state: 'confirmed', peer };
    Log.w(
      'DM_TREE',
      `${groupId.slice(0, 8)}... is offered as a direct conversation but its tree (${leaves.length} leaf(s)) is not this account plus one peer: treated as a group`
    );
    return { state: 'foreign' };
  } catch (e) {
    Log.w(
      'DM_TREE',
      `${groupId.slice(0, 8)}... tree could not be read, a direct conversation is not confirmed: ${String(e)}`
    );
    return { state: 'unreadable' };
  }
}
