import type { IMlsService } from '$lib/mls-client/IMlsService';
import { Log } from '$lib/utils/Log';
import { retypedAsGroup } from './conversations';
import type { Conversation } from '$lib/types';
import { selfTreeState } from './selfThreadTree';

type TreeReader = Pick<IMlsService, 'getGroupMemberIdentities' | 'getLocalGroups'>;

/**
 * Whether the row `id`, if typed "Mes notes", is confirmed by its MLS tree; a row typed self whose tree is
 * foreign or unreadable is RE-TYPED as a group at once (the discovery re-types it back only from a tree
 * that is the account's alone), so a stored or listed label can never draw an ordinary group as the
 * member's private notes. A group this device does not hold yet (`not_held`) has no state to send into and
 * is left as it is; the check runs again at every send and selection.
 *
 * @returns false when the row was refused (and demoted), true otherwise (not a self row, mine, not held)
 */
export async function confirmSelfRow(
  conversations: Map<string, Conversation>,
  id: string,
  mls: TreeReader,
  userId: string
): Promise<boolean> {
  const row = conversations.get(id);
  if (!row || row.conversationType !== 'self') return true;
  const state = await selfTreeState(mls, row.id, userId);
  if (state === 'mine' || state === 'not_held') return true;
  const now = conversations.get(id);
  if (now && now.conversationType === 'self') {
    conversations.set(id, retypedAsGroup(now));
    Log.w(
      'SELF',
      `${id.slice(0, 8)}... was typed as the account's own conversation but its tree says ${state}: drawn as an ordinary group`
    );
  }
  return false;
}

/** {@link confirmSelfRow} for every self row of the map (restore). */
export async function confirmSelfRows(
  conversations: Map<string, Conversation>,
  mls: TreeReader,
  userId: string
): Promise<void> {
  for (const [id, row] of conversations) {
    if (row.conversationType === 'self') await confirmSelfRow(conversations, id, mls, userId);
  }
}
