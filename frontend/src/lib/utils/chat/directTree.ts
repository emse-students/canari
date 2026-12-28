import { directTreeShape } from '$lib/mls-client/leafIdentity';
import { applyConversationKind } from '$lib/mls-client/conversationKind';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { Log } from '$lib/utils/Log';
import type { Conversation } from '$lib/types';
import { holdsGroupState } from './groupUsability';
import { treeGenerationOf } from './treeGeneration';

/** What the MLS tree says of a group offered as a direct conversation. */
export type DirectTreeVerdict =
  /** The tree is this account plus exactly one peer (and a signed marker, when there is one, agrees): a DM with `peer`. */
  | { state: 'confirmed'; peer: string }
  /** POSITIVE evidence of a group (two users other than this account, or a signed `group` marker, or a `direct` marker the tree contradicts): re-types a row (as does an incomplete tree naming one OTHER user). */
  | { state: 'third-party' }
  /** A side is missing (revoked peer device, own eviction): proves nothing against a DM, nothing is confirmed. */
  | { state: 'incomplete'; lone?: string }
  /** The tree could not be read: nothing is confirmed. */
  | { state: 'unreadable' };

/** Groups whose unreadable tree was already warned about. */
const saidUnreadableTree = new Set<string>();

/**
 * Whether the group is a DM, and with whom, decided from the group's own MLS members and never from
 * the `name` or `isGroup` the server supplies (a server-supplied `me::alice` must not make the real
 * conversation with Alice adopt a foreign group). The peer is the tree's, not the name's.
 *
 * The tree is read NEXT TO the conversation-kind marker its creator signed into the group context
 * (`conversationKind.ts`): a signed `group` is never a DM whatever the tree holds, which is what a
 * two-person group the server flags `isGroup: false` needs. No marker is a LEGACY group and the tree
 * alone decides (absence never means "group").
 *
 * Deterministic and independent of conversation size: a 1:1 tree has two users whatever its history.
 */
export async function directTreeVerdict(
  mls: Pick<IMlsService, 'getGroupMemberIdentities' | 'getConversationKind'>,
  groupId: string,
  userId: string
): Promise<DirectTreeVerdict> {
  Log.d('DM_TREE', `${groupId.slice(0, 8)}... reading the tree to confirm a direct conversation`);
  let read = 'tree';
  try {
    const leaves = await mls.getGroupMemberIdentities(groupId);
    read = 'signed kind';
    const marker = await mls.getConversationKind(groupId);
    saidUnreadableTree.delete(groupId);
    const verdict = applyConversationKind(directTreeShape(leaves, userId), marker, userId);
    if (verdict.state === 'third-party') {
      Log.w(
        'DM_TREE',
        `${groupId.slice(0, 8)}... its tree (${leaves.length} leaf(s)) and signed kind (${marker.state}) say a group: not a DM`
      );
    }
    return verdict;
  } catch (e) {
    // Said once per group until a read succeeds: a boot or a sweep over a group without state would
    // otherwise repeat it at every pass.
    if (!saidUnreadableTree.has(groupId)) {
      saidUnreadableTree.add(groupId);
      Log.w(
        'DM_TREE',
        `${groupId.slice(0, 8)}... ${read} could not be read, a direct conversation is not confirmed: ${String(e)}`
      );
    }
    return { state: 'unreadable' };
  }
}

/** What a candidate DM (the server's flag or name says 1:1) is, given the tree's verdict. */
export type DirectCandidateDecision =
  | { direct: false }
  | { direct: true; peer: string; adoptOtherRows: boolean };

/**
 * Whether an `incomplete` tree names exactly ONE other user and that user is not `namePeer`: it is
 * then no DM with `namePeer`, whatever else it is missing. The one test shared by the candidate
 * decision and {@link reconfirmDirectRowFromTree}.
 */
function treeNamesAnotherPeer(verdict: DirectTreeVerdict, namePeer: string): boolean {
  return (
    verdict.state === 'incomplete' &&
    verdict.lone !== undefined &&
    verdict.lone !== namePeer.toLowerCase()
  );
}

/**
 * THE ONE DECISION for a candidate DM, shared by the Welcome and discovery so the two paths cannot
 * disagree: `confirmed` is a DM with the tree's peer (other rows of that peer may be adopted);
 * `third-party` is a group; `incomplete` or `unreadable` proves nothing against the 1:1, so the
 * candidate (unless the tree names a DIFFERENT lone user) stays a DM with the NAME's peer (when there is one) and adopts no other row.
 */
export function decideDirectCandidate(
  verdict: DirectTreeVerdict,
  namePeer: string
): DirectCandidateDecision {
  if (verdict.state === 'confirmed') {
    return { direct: true, peer: verdict.peer, adoptOtherRows: true };
  }
  if (verdict.state === 'third-party' || !namePeer) return { direct: false };
  // A tree that NAMES exactly one other user who is not the name's peer is not that peer's 1:1,
  // whatever else it is missing (me + mallory + a malformed leaf, offered as `me::bob`).
  if (treeNamesAnotherPeer(verdict, namePeer)) return { direct: false };
  return { direct: true, peer: namePeer, adoptOtherRows: false };
}

/**
 * Whether a row may be promoted to a DM from the server's flag: it carries the DURABLE marker
 * `neutralPlaceholder` (written only where a placeholder is created, cleared the moment any group
 * evidence lands - the Welcome resolving it, a name statement, a member notice), and the cheap
 * checks still agree (no dated name, name is only its id). A two-member tree is the same as a 1:1's,
 * so nothing else is promotable: a row from before the marker, an invitee's unnamed group, a row
 * demoted by {@link retypedAsGroup} stay what they are. The ONE predicate of the Welcome (which adds
 * `pending`) and the boot repair.
 */
export function lacksEvidenceOfGroup(
  row: Pick<Conversation, 'id' | 'name' | 'nameAt' | 'neutralPlaceholder'>
): boolean {
  return row.neutralPlaceholder === true && !row.nameAt && row.name === row.id;
}

/** The row with the neutral-placeholder marker cleared: group evidence landed, or it became a DM. */
export function withoutPlaceholderMark<T extends { neutralPlaceholder?: true }>(row: T): T {
  const { neutralPlaceholder: _mark, ...rest } = row;
  return rest as T;
}

/**
 * The row of a conversation put right as a group: no peer, labelled by its id. The ONE retype
 * (`retypedAsGroup` of `conversations.ts` re-exports it).
 */
export function retypedAsGroup(existing: Conversation): Conversation {
  const { directPeerId: _peer, neutralPlaceholder: _mark, ...rest } = existing;
  return { ...rest, conversationType: 'group', name: existing.id, contactName: existing.id };
}

/** What {@link reconfirmDirectRowFromTree} did. */
export type DirectReconfirmOutcome =
  /** Not a direct row, or its group is not held here: there is no tree to read. */
  | 'not-applicable'
  /** The tree (or the memo of an unchanged tree) confirms the row as it stands. */
  | 'confirmed'
  /** The tree confirms a DM with ANOTHER peer than the row's: the row takes the tree's peer. */
  | 'repeered'
  /** The tree holds two users besides this account, or names ONE user who is not the row's peer: the row is a group. */
  | 'retyped'
  /** A side of the 1:1 is missing, or the tree could not be read: the row is left as it is. */
  | 'left'
  /** The row left the map, or stopped being a live DM, while its tree was read. */
  | 'vanished';

/** A row left as it is is said once per group and state, not at every sweep. */
const saidLeft = new Set<string>();
/** Group id -> the tree-change generation, MLS epoch and peer at which the tree last confirmed the row. */
const confirmedAt = new Map<string, { generation: number; epoch: number; peer: string }>();

/**
 * Forgets what was said and memoised, for one group (its state was dropped or forgotten) or for all
 * (sign-out, tests).
 */
export function forgetDirectReconfirmations(groupId?: string): void {
  if (groupId === undefined) {
    saidLeft.clear();
    confirmedAt.clear();
    saidUnreadableTree.clear();
    return;
  }
  confirmedAt.delete(groupId);
  saidLeft.delete(`${groupId}|unreadable`);
  saidLeft.delete(`${groupId}|incomplete`);
  saidUnreadableTree.delete(groupId);
}

/**
 * THE ONE INVARIANT OF A DIRECT ROW: a row typed `direct` whose group this device HOLDS takes its
 * type and its peer from the group's own MLS tree ({@link directTreeVerdict}), never from the
 * server's name or `isGroup` flag. Every place a held direct row is known, or becomes held, calls this
 * (discovery of a known row, the boot repair, the READD join, the Welcome and the held-group row
 * write, see chat-group-lifecycle.md): `confirmed` keeps the row, or takes the tree's peer (keeping
 * its watermarks); ONLY `third-party` (two users besides this account) or an `incomplete` tree
 * naming ONE user who is not the row's peer re-types it as a group; any other `incomplete` (a revoked
 * peer device, this account's own eviction) and `unreadable` leave it, logged once.
 *
 * COST: a confirmed row is memoised at the group's tree-change generation (`noteGroupTreeChanged`:
 * every commit and Welcome) AND its MLS epoch, so a sweep re-reads only the groups whose tree changed. The row is RE-READ after the await (a live delivery may have written it,
 * and it may have stopped being a live DM). Persistence is the caller's (`save`), called only when
 * the row changed.
 */
export async function reconfirmDirectRowFromTree(
  mls: Pick<
    IMlsService,
    'getGroupMemberIdentities' | 'getConversationKind' | 'getLocalGroups' | 'getEpoch'
  >,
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
  // THE MEMO IS KEYED TO BOTH WITNESSES: the generation counts the changes this device NOTED, the
  // epoch is read from the MLS state itself, so a commit applied through a path that noted nothing
  // still moves the key (a tree only changes with an epoch). Both are read BEFORE the tree.
  const generation = treeGenerationOf(row.id);
  const epoch = mls.getEpoch(row.id);
  const memo = confirmedAt.get(row.id);
  if (
    memo &&
    memo.generation === generation &&
    memo.epoch === epoch &&
    memo.peer === (row.directPeerId ?? '').toLowerCase()
  ) {
    return 'confirmed';
  }
  const verdict = await directTreeVerdict(mls, row.id, userId);
  const latest = conversations.get(key);
  if (!latest || latest.conversationType !== 'direct' || latest.lifecycle === 'removed') {
    log(
      `[DM_TREE] ${row.id.slice(0, 8)}... left the map or stopped being a live DM while its tree was read - nothing changed`
    );
    return 'vanished';
  }
  if (verdict.state === 'incomplete' && treeNamesAnotherPeer(verdict, latest.directPeerId ?? '')) {
    confirmedAt.delete(row.id);
    conversations.set(key, retypedAsGroup(latest));
    log(
      `[DM_TREE] ${row.id.slice(0, 8)}... DM row for ${(latest.directPeerId ?? '?').slice(0, 8)}... but its tree names only ${(verdict.lone ?? '?').slice(0, 8)}... - re-typed as a group`
    );
    if (save) {
      await save(key).catch((e: unknown) => {
        log(
          `[DM_TREE] ${row.id.slice(0, 8)}... row not persisted after its re-typing: ${String(e)}`
        );
      });
    }
    return 'retyped';
  }
  if (verdict.state === 'unreadable' || verdict.state === 'incomplete') {
    const said = `${row.id}|${verdict.state}`;
    if (!saidLeft.has(said)) {
      saidLeft.add(said);
      log(
        `[DM_TREE] ${row.id.slice(0, 8)}... held DM row, tree ${verdict.state} (a side missing or unreadable proves nothing against a DM) - left as it is`
      );
    }
    return 'left';
  }
  saidLeft.delete(`${row.id}|unreadable`);
  saidLeft.delete(`${row.id}|incomplete`);
  let outcome: DirectReconfirmOutcome;
  if (verdict.state === 'third-party') {
    confirmedAt.delete(row.id);
    conversations.set(key, retypedAsGroup(latest));
    log(
      `[DM_TREE] ${row.id.slice(0, 8)}... was a DM row but its tree holds two users besides this account - re-typed as a group`
    );
    outcome = 'retyped';
  } else {
    confirmedAt.set(row.id, { generation, epoch, peer: verdict.peer });
    if ((latest.directPeerId ?? '').toLowerCase() === verdict.peer) return 'confirmed';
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
