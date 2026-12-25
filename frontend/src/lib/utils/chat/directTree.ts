import { directPeerOfTree } from '$lib/mls-client/leafIdentity';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { Log } from '$lib/utils/Log';
import type { Conversation } from '$lib/types';
import { holdsGroupState } from './groupUsability';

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

/**
 * The row of a conversation put right as a group: no peer, labelled by its id. The ONE retype
 * (`retypedAsGroup` of `conversations.ts` re-exports it).
 */
export function retypedAsGroup(existing: Conversation): Conversation {
  const { directPeerId: _peer, ...rest } = existing;
  return { ...rest, conversationType: 'group', name: existing.id, contactName: existing.id };
}

/** What {@link reconfirmDirectRowFromTree} did. */
export type DirectReconfirmOutcome =
  /** Not a direct row, or its group is not held here: there is no tree to read. */
  | 'not-applicable'
  /** The tree confirms the row as it stands. */
  | 'confirmed'
  /** The tree confirms a DM with ANOTHER peer than the row's: the row takes the tree's peer. */
  | 'repeered'
  /** The tree is not this account plus one peer: the row is a group. */
  | 'retyped'
  /** The tree could not be read: the row is left as it is. */
  | 'unreadable'
  /** The row left the map while its tree was read. */
  | 'vanished';

/** An unreadable tree is said once per group and device session, not at every pass. */
const saidUnreadable = new Set<string>();

/**
 * THE ONE INVARIANT OF A DIRECT ROW: a row typed `direct` whose group this device HOLDS takes its
 * type and its peer from the group's own MLS tree ({@link directTreeVerdict}), never from the
 * server's name or flag. Every place a held direct row is known, or becomes held, calls this
 * (discovery of a known row, the boot repair, the READD join, the Welcome and the held-group row
 * write, see chat-group-lifecycle.md): `confirmed` keeps the row, or takes the tree's peer (keeping
 * its watermarks); `foreign` re-types it as a group; `unreadable` leaves it, logged once.
 *
 * The row is RE-READ after the await: a live delivery may have written it while the tree was read.
 * Persistence is the caller's (`save`), called only when the row changed.
 */
export async function reconfirmDirectRowFromTree(
  mls: Pick<IMlsService, 'getGroupMemberIdentities' | 'getLocalGroups'>,
  conversations: Map<string, Conversation>,
  key: string,
  userId: string,
  log: (msg: string) => void,
  save?: (key: string) => Promise<void>
): Promise<DirectReconfirmOutcome> {
  const row = conversations.get(key);
  if (!row || row.conversationType !== 'direct' || !holdsGroupState(mls, row.id)) {
    return 'not-applicable';
  }
  const verdict = await directTreeVerdict(mls, row.id, userId);
  const latest = conversations.get(key);
  if (!latest) {
    log(
      `[DM_TREE] ${row.id.slice(0, 8)}... left the map while its tree was read - nothing changed`
    );
    return 'vanished';
  }
  if (verdict.state === 'unreadable') {
    if (!saidUnreadable.has(row.id)) {
      saidUnreadable.add(row.id);
      log(`[DM_TREE] ${row.id.slice(0, 8)}... held DM row, tree unreadable - left as it is`);
    }
    return 'unreadable';
  }
  saidUnreadable.delete(row.id);
  let outcome: DirectReconfirmOutcome;
  if (verdict.state === 'foreign') {
    conversations.set(key, retypedAsGroup(latest));
    log(
      `[DM_TREE] ${row.id.slice(0, 8)}... was a DM row but its tree is not this account plus one peer - re-typed as a group`
    );
    outcome = 'retyped';
  } else if ((latest.directPeerId ?? '').toLowerCase() !== verdict.peer) {
    conversations.set(key, {
      ...latest,
      directPeerId: verdict.peer,
      contactName: verdict.peer,
      name: verdict.peer,
    });
    log(
      `[DM_TREE] ${row.id.slice(0, 8)}... DM row named ${(latest.directPeerId ?? '?').slice(0, 8)}... but its tree holds ${verdict.peer.slice(0, 8)}... - the tree's peer is taken`
    );
    outcome = 'repeered';
  } else {
    return 'confirmed';
  }
  if (save) {
    await save(key).catch((e: unknown) => {
      log(
        `[DM_TREE] ${row.id.slice(0, 8)}... row not persisted after its re-confirmation: ${String(e)}`
      );
    });
  }
  return outcome;
}
