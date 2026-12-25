import { directTreeShape } from '$lib/mls-client/leafIdentity';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { Log } from '$lib/utils/Log';
import type { Conversation } from '$lib/types';
import { holdsGroupState } from './groupUsability';

/** What the MLS tree says of a group offered as a direct conversation. */
export type DirectTreeVerdict =
  /** The tree is this account plus exactly one peer: a DM with `peer`. */
  | { state: 'confirmed'; peer: string }
  /** POSITIVE evidence of a group (two users other than this account): the ONLY state that re-types a row. */
  | { state: 'third-party' }
  /** A side is missing (revoked peer device, own eviction): proves nothing against a DM, nothing is confirmed. */
  | { state: 'incomplete' }
  /** The tree could not be read: nothing is confirmed. */
  | { state: 'unreadable' };

/**
 * Whether the group is a DM, and with whom, decided from the group's own MLS members and never from
 * the `name` or `isGroup` the server supplies (a server-supplied `me::alice` must not make the real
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
    const shape = directTreeShape(leaves, userId);
    if (shape.kind === 'confirmed') return { state: 'confirmed', peer: shape.peer };
    if (shape.kind === 'third-party') {
      Log.w(
        'DM_TREE',
        `${groupId.slice(0, 8)}... its tree (${leaves.length} leaf(s)) holds two users besides this account: not a DM`
      );
      return { state: 'third-party' };
    }
    return { state: 'incomplete' };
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
  /** The tree (or the memo of an unchanged epoch) confirms the row as it stands. */
  | 'confirmed'
  /** The tree confirms a DM with ANOTHER peer than the row's: the row takes the tree's peer. */
  | 'repeered'
  /** The tree holds two users besides this account: the row is a group. */
  | 'retyped'
  /** A side of the 1:1 is missing, or the tree could not be read: the row is left as it is. */
  | 'left'
  /** The row left the map, or stopped being a live DM, while its tree was read. */
  | 'vanished';

/** A row left as it is is said once per group and state, not at every sweep. */
const saidLeft = new Set<string>();
/** Group id -> the epoch and peer at which the tree last confirmed the row: a sweep re-reads only a moved epoch. */
const confirmedAt = new Map<string, { epoch: number; peer: string }>();

/** Forgets what was said and memoised (sign-out, tests). */
export function forgetDirectReconfirmations(): void {
  saidLeft.clear();
  confirmedAt.clear();
}

/**
 * THE ONE INVARIANT OF A DIRECT ROW: a row typed `direct` whose group this device HOLDS takes its
 * type and its peer from the group's own MLS tree ({@link directTreeVerdict}), never from the
 * server's name or `isGroup` flag. Every place a held direct row is known, or becomes held, calls this
 * (discovery of a known row, the boot repair, the READD join, the Welcome and the held-group row
 * write, see chat-group-lifecycle.md): `confirmed` keeps the row, or takes the tree's peer (keeping
 * its watermarks); ONLY `third-party` (two users besides this account) re-types it as a group;
 * `incomplete` (a revoked peer device, this account's own eviction) and `unreadable` leave it,
 * logged once.
 *
 * COST: a confirmed row is memoised at the group's epoch (in memory), so a sweep re-reads only the
 * groups whose epoch moved. The row is RE-READ after the await (a live delivery may have written it,
 * and it may have stopped being a live DM). Persistence is the caller's (`save`), called only when
 * the row changed.
 */
export async function reconfirmDirectRowFromTree(
  mls: Pick<IMlsService, 'getGroupMemberIdentities' | 'getLocalGroups'> &
    Partial<Pick<IMlsService, 'getEpoch'>>,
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
  const epoch = typeof mls.getEpoch === 'function' ? safeEpoch(mls, row.id) : null;
  const memo = confirmedAt.get(row.id);
  if (
    memo &&
    epoch !== null &&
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
    if (epoch !== null) confirmedAt.set(row.id, { epoch, peer: verdict.peer });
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

/** The group's epoch, or `null` when the engine cannot say (the memo is then not used). */
function safeEpoch(mls: Partial<Pick<IMlsService, 'getEpoch'>>, groupId: string): number | null {
  try {
    const epoch = mls.getEpoch!(groupId);
    return Number.isFinite(epoch) ? epoch : null;
  } catch (e) {
    Log.d('DM_TREE', `${groupId.slice(0, 8)}... epoch unavailable, the tree is read: ${String(e)}`);
    return null;
  }
}
