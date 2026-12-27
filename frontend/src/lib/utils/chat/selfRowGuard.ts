import type { IMlsService } from '$lib/mls-client/IMlsService';
import { Log } from '$lib/utils/Log';
import { retypedAsGroup } from './conversations';
import type { Conversation } from '$lib/types';
import { selfTreeState } from './selfThreadTree';

type TreeReader = Pick<IMlsService, 'getGroupMemberIdentities' | 'getLocalGroups'>;

/** How {@link confirmSelfRow} behaves at one call site. */
export interface ConfirmSelfOptions {
  /**
   * A WRITE is about to go into the row: a group this device does not hold yet (`not_held`) is refused too
   * (nothing can be sent into it, and a legacy server-labelled row must not take a foreign group that a
   * Welcome installs later), but not demoted. Absent: a group not held yet is left as it is.
   */
  strict?: boolean;
  /** Told WHY a row was refused, so the screen can say what is true (still arriving, not readable, or not the account's own). */
  onRefused?: (why: 'not_held' | 'unreadable' | 'foreign') => void;
  /** Saves the demoted row, so the next restore does not rebuild "Mes notes" from the stored label. */
  persist?: (key: string) => Promise<void>;
}

/**
 * Whether the row `id`, if typed "Mes notes", is confirmed by its MLS tree; a row typed self whose tree is
 * FOREIGN is RE-TYPED as a group at once and the demotion is SAVED and warned (the discovery re-types it
 * back only from a tree that is the account's alone), so a stored or listed label can never draw an
 * ordinary group as the member's private notes. A tree that is UNREADABLE is transient (a state not
 * loaded yet): the row is refused for now and left as it is, never demoted nor saved on that.
 *
 * @returns false when the row was refused (demoted, or with `strict` not held yet), true otherwise
 */
export async function confirmSelfRow(
  conversations: Map<string, Conversation>,
  id: string,
  mls: TreeReader,
  userId: string,
  opts: ConfirmSelfOptions = {}
): Promise<boolean> {
  const row = conversations.get(id);
  if (!row || row.conversationType !== 'self') return true;
  const state = await selfTreeState(mls, row.id, userId);
  if (state === 'mine') return true;
  if (state === 'not_held') {
    if (opts.strict === true) opts.onRefused?.('not_held');
    return opts.strict !== true;
  }
  if (state === 'unreadable') {
    opts.onRefused?.('unreadable');
    Log.d(
      'SELF',
      `${id.slice(0, 8)}... its MLS tree cannot be read now: refused for now, not re-typed`
    );
    return false;
  }
  opts.onRefused?.('foreign');
  await demoteSelfRow(conversations, id, state, opts.persist);
  return false;
}

/**
 * Re-types the row `id`, if it is still typed "Mes notes", as an ordinary group, and saves it. The one
 * demotion of this seam: {@link confirmSelfRow} reaches it from a tree read after the group is held, and
 * the recovery join from the tree of the GroupInfo it refused to join (`not_own_tree`), so both leave
 * the row in the same state and say so in the same words.
 *
 * @param why What proved the row is not the account's own (a tree state, or the refused join).
 */
export async function demoteSelfRow(
  conversations: Map<string, Conversation>,
  id: string,
  why: string,
  persist?: (key: string) => Promise<void>
): Promise<boolean> {
  const now = conversations.get(id);
  if (!now || now.conversationType !== 'self') {
    Log.d('SELF', `${id.slice(0, 8)}... no row typed self to demote (${why})`);
    return false;
  }
  conversations.set(id, retypedAsGroup(now));
  Log.w(
    'SELF',
    `${id.slice(0, 8)}... typed as the account's own conversation is now drawn as a group (${why})`
  );
  try {
    await persist?.(id);
  } catch (e) {
    Log.w('SELF', `the demoted row of ${id.slice(0, 8)}... could not be saved: ${String(e)}`);
  }
  return true;
}

/** {@link confirmSelfRow} for every self row of the map (restore). */
export async function confirmSelfRows(
  conversations: Map<string, Conversation>,
  mls: TreeReader,
  userId: string,
  opts: ConfirmSelfOptions = {}
): Promise<void> {
  for (const [id, row] of conversations) {
    if (row.conversationType === 'self') await confirmSelfRow(conversations, id, mls, userId, opts);
  }
}
