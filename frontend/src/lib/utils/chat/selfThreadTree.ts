import { deviceIdOfLeaf, treeIsOnlyUser } from '$lib/mls-client/leafIdentity';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { holdsGroupState } from './groupUsability';
import { Log } from '$lib/utils/Log';

/** What the MLS tree says of a group typed as the account's own conversation. */
export type SelfTreeState =
  /** Every leaf is this account's: it IS the account's own. */
  | 'mine'
  /** This device holds no state for it yet (its Welcome has not been installed): nothing to read, nothing wrong. */
  | 'not_held'
  /** A leaf is not this account's: it is NOT the account's own. Logged. */
  | 'foreign'
  /** The tree could not be read: not confirmed. Logged. */
  | 'unreadable';

/**
 * What the group's own MLS members say of `groupId`: a self conversation is decided from the members
 * of the MLS group, not from the server's label, at every place a self row is chosen or a self-only
 * frame is sent ("Tout marquer comme lu", the Calendrier's personal layer, the notepad move).
 *
 * A group this device does not hold yet is `not_held`, an expected state while a Welcome is on its
 * way, and says nothing in the log (a flush would otherwise warn on every pass).
 */
export async function selfTreeState(
  mls: Pick<IMlsService, 'getGroupMemberIdentities' | 'getLocalGroups'>,
  groupId: string,
  userId: string
): Promise<SelfTreeState> {
  if (!holdsGroupState(mls, groupId)) return 'not_held';
  try {
    const leaves = await mls.getGroupMemberIdentities(groupId);
    if (treeIsOnlyUser(leaves, userId)) return 'mine';
    Log.w(
      'SELF',
      `${groupId.slice(0, 8)}... is typed as the account's own conversation but its MLS tree holds ${leaves.length} leaf(s) that are not all this account's: nothing is sent on it`
    );
    return 'foreign';
  } catch (e) {
    Log.w(
      'SELF',
      `${groupId.slice(0, 8)}... tree could not be read, not confirmed as own: ${String(e)}`
    );
    return 'unreadable';
  }
}

/** Whether {@link selfTreeState} confirms the group as the account's own. */
export async function selfTreeIsMine(
  mls: Pick<IMlsService, 'getGroupMemberIdentities' | 'getLocalGroups'>,
  groupId: string,
  userId: string
): Promise<boolean> {
  return (await selfTreeState(mls, groupId, userId)) === 'mine';
}

/**
 * The device ids in the self thread's MLS tree (the device half of every leaf identity), for the note
 * tombstones' compaction by proof (`compactNoteTombstones`): `null` unless the tree was READ and is the
 * account's own, or when a leaf names no device. A tree that cannot be read compacts nothing.
 *
 * THE DEVICE ID IS THE ONE THE LAYER'S SNAPSHOTS CARRY: a leaf identity is `userId:deviceId`
 * (`mls-core/src/state.rs`) with the id `mlsService.getDeviceId()`, which `sessionAuth` stores as the
 * session's `myDeviceId`, the `d` of every snapshot. `selfThreadDevices.test.ts` pins the three together.
 */
export async function selfTreeDeviceIds(
  mls: Pick<IMlsService, 'getGroupMemberIdentities' | 'getLocalGroups'>,
  groupId: string,
  userId: string
): Promise<string[] | null> {
  if ((await selfTreeState(mls, groupId, userId)) !== 'mine') return null;
  try {
    const ids = (await mls.getGroupMemberIdentities(groupId)).map(deviceIdOfLeaf);
    return ids.every((d) => d !== '') ? [...new Set(ids)] : null;
  } catch (e) {
    Log.w('SELF', `${groupId.slice(0, 8)}... devices could not be listed: ${String(e)}`);
    return null;
  }
}
