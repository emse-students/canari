import { Log } from '$lib/utils/Log';
import { swallowed, routineFailure } from '$lib/utils/swallowed';
import { exportBackup, importBackup } from '$lib/backup';
import { showToast } from '$lib/stores/toast.svelte';
import { m } from '$lib/paraglide/messages';
import { formatRecoveryCode } from '$lib/crypto/backupRecoveryCode';
import {
  clearBackupOwedAfterKeyMove,
  deviceRecoveryCode,
  keepDeviceRecoveryCode,
  type RecoveryCodeOrigin,
} from '$lib/crypto/deviceRecoveryCode';
import { fromHex, saveMlsState, hasMlsState, exportMlsStateAsHex } from '$lib/utils/hex';
import type { IStorage } from '$lib/db';
import type { IMlsService } from '$lib/mlsService';
import type { OneDeviceAddResult } from '$lib/mls-client/IMlsService';
import type { Conversation } from '$lib/types';
import { isChannelConversationId } from '$lib/utils/chat/channelCrypto';
import {
  sendHistoryDigestRequest,
  sendHistoryRangeBundle,
  historyStateKeyWithInputsFor,
  persistMlsStateAfterMutation,
  purgeLocalConversationRecord,
  isGroupActiveOnServer,
  makeGroupActivityReader,
  resendPendingRename,
  nameAnswerSender,
  sendNameStatement,
} from '$lib/utils/chat/groupActions';
import {
  awaitProbe,
  digestIdentity,
  DIGEST_TTL_MS,
  noteDigestSolicited,
} from '$lib/utils/chat/historyDigestRendezvous';
import {
  answerHistoryDigest,
  stateOurCoverage,
  stateWeCannotRepair,
} from '$lib/utils/chat/historyDiffAnswer';
import { consumeEndedGroupsFeed } from '$lib/utils/chat/endedGroupsFeed';
import { pendingGroupExitIds } from '$lib/utils/chat/pendingGroupExits';
import { welcomeSentAt } from '$lib/utils/chat/welcomeSent';
import { pruneUnresolvedPasses } from '$lib/utils/chat/unresolvedRetries';
import {
  ensureConversationForServerGroup,
  newSweepClock,
  type NameSyncSettler,
} from '$lib/utils/chat/serverGroupConversation';
import type { NoticeWriter } from '$lib/utils/chat/visibleNotices';
import { isGroupInCreation } from '$lib/utils/chat/groupsInCreation';
import { takeLegacyServerCopyRows } from '$lib/utils/chat/groupName';
import { retireConversation } from '$lib/utils/chat/conversations';
import {
  refusalIsTemporary,
  refusalRetiresInvitation,
  type DeviceKeyPackage,
} from '$lib/mls-client/deviceKeyPackage';
import {
  classifyServerStatus,
  decideAbsentGroupFate,
  isDistributionGroupMeta,
  REMOVED_AWAITING_DELETION,
  readStillUserMember,
  type GroupServerStatus,
} from '$lib/utils/chat/groupLifecycle';
import {
  forgetGroupsAbsentFromServer,
  readGroupSweepSnapshot,
  type AbsentGroupVerdicts,
} from '$lib/utils/chat/groupSweep';
import { forEachBounded, NETWORK_READ_CONCURRENCY } from '$lib/utils/boundedConcurrency';
import { saveBlobAs } from '$lib/utils/fileDownload';
import { holdsGroupState } from '$lib/utils/chat/groupUsability';
import {
  isCommitRaceRefusal,
  isRedundantAdmit,
  refusedAdmits,
} from '$lib/mls-client/CommitRefusedError';
import { AddAbortedError, rebuildOnRace } from './commitRace';
import { readConfirmedTree, type TreeReading } from './confirmedTree';
import { sameDeviceIdentity, treeHoldsDevice, treeHoldsUser } from '$lib/mls-client/leafIdentity';
import { firstSightOfFlaggedAsk } from './joinRequests.svelte';
import {
  DeviceTrustRefusedError,
  isDeviceTrustRefusal,
  reportDeviceTrustRefusal,
  verdictAdmits,
} from '$lib/mls-client/deviceTrust';
import { KeyPackageLacksConversationKindError } from '$lib/mls-client/conversationKind';
import { MemberNotAdmittedError, type PendingInvitationRow } from '$lib/mls-client/mlsDeliveryApi';
import {
  isRefusedDevice,
  recordRefusedDevice,
  reportRefusedDeviceSkipped,
} from '$lib/mls-client/refusedDevices';
import { isNeverAdmitted, syncAdmissionFlags } from './admissionState';
import { createChangeLatch } from '$lib/utils/changeLatch';
import { mlsGestureHost } from '$lib/mls-client/mlsGestureHost';

/** The `[DISCOVERY] UI group ... kept` verdicts already said, by group - see `createChangeLatch`. */
export const uiKeptLatch = createChangeLatch();

/**
 * A NEW PERSON asking to join, as an AUTOMATIC Add has to see it - the approval a member gives to
 * bring them in, raised with {@link handleWelcomeRequest} and {@link processPendingInvitations}.
 */
export interface JoinApprovalRequest {
  groupId: string;
  requesterUserId: string;
  requesterDeviceId: string;
  /**
   * The ask's identity, the id of the seat its link wrote, as the server row or frame raising it
   * named it (`askId`): an ask the server settled is never raised again (`joinRequests.svelte.ts`).
   */
  askId?: string;
}

/**
 * Whether an AUTOMATIC Add may bring `userId`'s device into `groupId`, read from OUR tree.
 *
 * Both automatic adders act on what the delivery service says - a `pending` row, a roster row, a
 * relayed `welcome_request` - and a delivery service under hostile control writes all three. What it
 * cannot write is this device's ratchet tree. So the one question deciding an Add nobody asked for
 * is answered there: a user who already holds a leaf is a member, and this is their new or
 * recovering device (`member-device`); a user who holds none is a new person (`newcomer`), and
 * bringing a new person in is a member's gesture - `inviteMembersToGroup`, or approving the join -
 * never a reaction to a server row.
 *
 * THE GATE IS ON THE USER, NEVER ON THE DEVICE (owner, 2026-10-31: "la barriere est une barriere
 * utilisateur, pas appareil"). Any device of a member is added automatically, and every member sees
 * "X added a device" (`deviceNotices.svelte.ts`) - nothing asks a member about it. The 2026-10-27
 * interim asked a member about every device whose own leaf was not in the tree, a 1:1 included, and
 * is deleted. The user is read off the leaf credentials of THIS device's tree, which the requesting
 * device cannot write; that the device is the user's rests on the delivery service's authentication
 * of its enrolment, and the package's credential is bound to `userId:deviceId` by the Add itself
 * (`key_package_verdict`, `identity-mismatch`).
 *
 * `unreadable`: the tree could not be read, which proves no membership, so the caller adds nothing
 * and asks no one - another member, or the next sweep, answers.
 *
 * `confirmed` hands it a reading of the tree CONFIRMED at the server's epoch
 * ({@link readConfirmedTree}) instead of the local one: a tree behind a Remove still holds the
 * removed person, and an Add decided on it re-admits someone a member just took out. A reading that
 * could not be confirmed is `unreadable`.
 */
type AutomaticAdmission = 'member-device' | 'newcomer' | 'unreadable';

async function automaticAdmission(deps: {
  mlsService: Pick<IMlsService, 'getGroupMemberIdentities'>;
  groupId: string;
  userId: string;
  /** The caller's log tag, so the line reads in the sequence it belongs to. */
  tag: string;
  log: (message: string) => void;
  confirmed?: TreeReading;
}): Promise<AutomaticAdmission> {
  const { mlsService, groupId, userId, tag, log, confirmed } = deps;
  let identities: readonly string[];
  if (confirmed !== undefined) {
    if (confirmed.status === 'unconfirmed') {
      log(
        `${tag} Tree of ${groupId.slice(0, 8)}... not confirmed at the server's epoch, cannot say whether ${userId} is a member - nothing added`
      );
      return 'unreadable';
    }
    identities = confirmed.identities;
  } else {
    try {
      identities = await mlsService.getGroupMemberIdentities(groupId);
    } catch (e) {
      log(
        `${tag} Tree of ${groupId.slice(0, 8)}... unreadable, cannot say whether ${userId} is a member - nothing added: ${String(e).slice(0, 100)}`
      );
      return 'unreadable';
    }
  }
  return treeHoldsUser(identities, userId) ? 'member-device' : 'newcomer';
}

/**
 * {@link automaticAdmission} for a seat the server may flag as an invitation-link ask
 * (`awaitingAdmission`), with the one verdict such a seat adds: `ask-for-a-member`.
 *
 * A SEAT FLAGGED AS AN ASK IS NEVER AN AUTOMATIC ADD, whatever the tree says - only a member's gesture
 * answers it. AND IT IS NEVER A PERSON'S ASK FOR A USER WHO ALREADY HOLDS A LEAF (review of #2594,
 * 2026-10-27): the ask's Add re-plans the person's devices from the server's list and its Decline
 * removes the person's leaves, so one tap on such an entry would act on a member nobody asked about.
 * A member is not a new person; the flag is an anomaly, refused at a level that accuses, and nothing
 * is raised. Without the flag the verdict is {@link automaticAdmission}'s.
 */
async function admissionOfSeat(deps: {
  mlsService: Pick<IMlsService, 'getGroupMemberIdentities'>;
  groupId: string;
  userId: string;
  awaitingAdmission: boolean | undefined;
  tag: string;
  log: (message: string) => void;
}): Promise<AutomaticAdmission | 'ask-for-a-member'> {
  const { awaitingAdmission, ...rest } = deps;
  const verdict = await automaticAdmission(rest);
  if (awaitingAdmission !== true) return verdict;
  if (verdict === 'newcomer' || verdict === 'unreadable') return verdict;
  const what = `${deps.tag} ${deps.userId}'s seat in ${deps.groupId.slice(0, 8)}... is flagged as a join ask, but the user already holds a leaf there - no person's ask is raised for a member, nothing added`;
  // SAID ONCE PER SESSION AT A LEVEL THAT ACCUSES: a removed member's leaf can outlive the removal
  // until it is collected, and every sweep meets the same seat. The ask is raised again by the first
  // sweep after the leaf is gone, since the verdict is read from the tree on every pass.
  if (firstSightOfFlaggedAsk(deps.groupId, deps.userId)) console.error(what);
  else deps.log(`${what} (already reported this session)`);
  return 'ask-for-a-member';
}

/** What every automatic Add of one group rests on, as one read of the server gives it. */
export interface PendingAddFacts {
  /** The tree, confirmed at the server's epoch - or not. */
  tree: TreeReading;
  /** The pending rows the server still holds, or why they could not be read. */
  rows: PendingInvitationRow[] | { unreadable: string };
}

/**
 * Reads {@link PendingAddFacts} for one attempt of one row's Add.
 *
 * THE TREE IS READ ONCE PER PASS OF A GROUP, not once per row (round 3 of #2416): confirming it costs
 * a commit-log read under the global MLS lock, and every row of a group is judged against the same
 * tree until an epoch moves. A pass is an epoch: an Add (or the commit that beat it) moves it and the
 * next row reads afresh; a REBUILD always reads afresh (`fresh`), since an overtaken seat claim
 * rebuilds without moving it.
 *
 * AN UNCONFIRMED TREE IS NEVER KEPT FOR THE PASS (2026-11-11): it is the absence of an answer, not
 * an answer, so caching it aborted every later row of the group `tree-unconfirmed` in the same
 * sweep. The next row reads afresh; a CONFIRMED reading is still shared by the pass.
 *
 * THE PENDING LIST IS READ ON EVERY ATTEMPT, never cached (round 4): a removal deletes the pending row
 * BEFORE its commit lands, so that deletion moves no epoch - a list kept for the pass would tell row
 * B, staged after row A, that a device being removed is "still pending", and re-admit it.
 *
 * `.tree()` is the pass's tree ALONE, read under the same cache, with no pending list: what a row
 * that asks a member about a seat with no leaf needs ({@link askAMemberToAdmit}), so such a row
 * costs no extra read of the list.
 */
export function pendingAddFactsOf(deps: {
  mlsService: IMlsService;
  groupId: string;
  userId: string;
  myDeviceId: string;
  /** The sweep's own log, so the re-read line sits at the sweep's level beside its other lines. */
  log: (msg: string) => void;
}): ((fresh: boolean) => Promise<PendingAddFacts>) & { tree: () => Promise<TreeReading> } {
  const { mlsService, groupId, userId, myDeviceId, log } = deps;
  let pass: { epoch: number; tree: Promise<TreeReading>; unconfirmed?: true } | null = null;
  const treeOf = async (fresh: boolean): Promise<TreeReading> => {
    const epoch = mlsService.getEpoch(groupId);
    if (fresh || pass === null || pass.epoch !== epoch || pass.unconfirmed) {
      if (pass?.unconfirmed && !fresh && pass.epoch === epoch) {
        log(
          `[PENDING] Group ${groupId.slice(0, 8)}...: the pass tree was unconfirmed - this row reads it afresh`
        );
      }
      // Always confirmed: the one read serves every row, whichever user each names.
      pass = {
        epoch,
        tree: readConfirmedTree(mlsService, groupId, userId, '[PENDING]', () => false),
      };
    }
    const current = pass;
    const tree = await current.tree;
    if (tree.status === 'unconfirmed') current.unconfirmed = true;
    return tree;
  };
  const facts = async (fresh: boolean): Promise<PendingAddFacts> => {
    const tree = await treeOf(fresh);
    const rows = await mlsService
      .getPendingInvitations(userId, myDeviceId)
      .catch((e: unknown) => ({ unreadable: String(e).slice(0, 100) }));
    return { tree, rows };
  };
  return Object.assign(facts, { tree: () => treeOf(false) });
}

/**
 * What an automatic Add of a pending device rests on, re-checked in EVERY pass of its Add
 * (`rebuildOnRace`) - the commit that won a race may be the Remove of the very person:
 * - the user is still a MEMBER, read from the tree confirmed at the server's epoch
 *   ({@link automaticAdmission} on the confirmed reading) - a removed person is a new person again,
 *   and only a member's gesture brings one in;
 * - the pending row is still on the server - a removal deletes it, and an Add answering a row that
 *   is gone answers nobody.
 *
 * Read by {@link pendingAddFactsOf}: the tree once per pass of the group, the list on every attempt.
 *
 * @throws {@link AddAbortedError} when either no longer holds, or cannot be read: nothing is staged
 *   and nothing registered.
 */
async function confirmPendingAddPremise(deps: {
  mlsService: IMlsService;
  groupId: string;
  inv: PendingInvitationRow;
  facts: PendingAddFacts;
  log: (message: string) => void;
}): Promise<void> {
  const { mlsService, groupId, inv, facts, log } = deps;
  const admission = await automaticAdmission({
    mlsService,
    groupId,
    userId: inv.userId,
    tag: '[PENDING]',
    log,
    confirmed: facts.tree,
  });
  if (admission === 'unreadable') {
    throw new AddAbortedError(groupId, 'tree-unconfirmed', `membership of ${inv.userId} unknown`);
  }
  if (admission === 'newcomer') {
    throw new AddAbortedError(
      groupId,
      'not-a-member-device',
      `${inv.userId} holds no leaf at the server's epoch`
    );
  }
  if (!Array.isArray(facts.rows)) {
    throw new AddAbortedError(groupId, 'premise-unreadable', facts.rows.unreadable);
  }
  const stillPending = facts.rows.some(
    (r) =>
      r.groupId === groupId &&
      r.userId === inv.userId &&
      r.deviceId === inv.deviceId &&
      r.status === 'pending'
  );
  if (!stillPending) {
    throw new AddAbortedError(
      groupId,
      'invitation-withdrawn',
      `the pending row of ${inv.deviceId} is gone from the server`
    );
  }
}

/**
 * How the asker's seat stands, for {@link askAMemberToAdmit}: an invitation-link ask the server holds
 * (`link-ask`, the row's `awaitingAdmission`), or an ordinary seat (`seat`) - whose holder is asked
 * about only on a tree CONFIRMED at the server's epoch, read lazily and only for a group conversation.
 */
type AskerSeat = { kind: 'link-ask' } | { kind: 'seat'; confirmedTree: () => Promise<TreeReading> };

/** An invitation-link ask: the server's flag is the seat's whole standing. */
const LINK_ASK: AskerSeat = { kind: 'link-ask' };

/**
 * Puts the ask of a person who holds NO LEAF to this device's member ("X asks to join") - ONLY FOR A
 * GROUP CONVERSATION, read off its conversation row.
 *
 * The ask's two answers are a group's: Add is `inviteMembersToGroup`, which only a group takes, and
 * Decline removes the person's seat. Raised for anything else they are wrong on both counts:
 * a 1:1 conversation's `pending` rows are written for every group of a registering user, DMs
 * included, so a peer holding no leaf there raised an ask whose Add always failed and whose Decline
 * deleted the peer's own roster row of the DM. A key group has no conversation row at all - its
 * members enter by external commit, entitled by their community. And a row not loaded yet answers
 * nothing: the next sweep asks again, once the row is there.
 *
 * In none of those is the person added either: an automatic Add never brings in a user with no leaf.
 *
 * TWO KINDS OF SEAT ARE ASKED ABOUT (step 2 of the admission fix-forward, owner 2026-11-17). An
 * invitation link's ask (`link-ask`), as always. And an ORDINARY seat whose person holds no leaf -
 * a peer whose key package was skipped at creation, a member whose only device was revoked and swept,
 * an only leaf evicted while the seat stands, a link seat written before migration 038. Their only
 * door used to be their own external commit, which the admission rule is to refuse once nothing
 * legitimate produces one; a member's Add is the door that stays. Such a seat holds no flag that
 * says "nobody holds a leaf", and a tree behind the server lacks a person an Add just brought in, so
 * the ask is raised only on a tree CONFIRMED at the server's epoch: unconfirmed raises nothing this
 * pass, and a person the confirmed tree holds is a member (the local tree was behind). Since ADM-3 no
 * member's invite writes a seat ahead of its commit, so no Add in flight is mistaken for one.
 *
 * @returns whether an ask was raised.
 */
async function askAMemberToAdmit(
  conversations: ReadonlyMap<string, Conversation>,
  request: JoinApprovalRequest,
  seat: AskerSeat,
  tag: string,
  log: (message: string) => void,
  onJoinApprovalRequested: ((request: JoinApprovalRequest) => void) | undefined
): Promise<boolean> {
  const short = request.groupId.slice(0, 8);
  const who = `${tag} ${request.requesterUserId} has no leaf in ${short}...`;
  const convo = conversations.get(request.groupId);
  const kind = convo ? (convo.conversationType ?? 'group') : null;
  if (kind !== 'group') {
    log(
      `${who} - not added, and nobody is asked: ` +
        `${kind === null ? 'no conversation row is loaded for it' : `a ${kind} conversation`} takes no join ask`
    );
    return false;
  }
  if (seat.kind === 'seat') {
    const tree = await seat.confirmedTree();
    if (tree.status === 'unconfirmed') {
      log(
        `${who} - their seat is not an invitation-link ask, and the tree is not confirmed at the server's epoch: nobody is asked this pass`
      );
      return false;
    }
    if (treeHoldsUser(tree.identities, request.requesterUserId)) {
      log(
        `${tag} ${request.requesterUserId} holds a leaf in ${short}... at the server's epoch ${tree.epoch} - the local tree was behind, a member: nobody is asked`
      );
      return false;
    }
    log(
      `${who} at the server's epoch ${tree.epoch}, on a seat that is not an invitation-link ask - not added automatically, a member's approval is asked`
    );
  } else {
    log(`${who} - a new person is not added automatically, a member's approval is asked`);
  }
  onJoinApprovalRequested?.(request);
  return true;
}

/** An ask as the server announces it to every online admitted member (`group.join_ask`). */
export interface AnnouncedJoinAsk {
  groupId: string;
  /** The ask's identity, the id of the seat its link wrote. */
  askId: string;
  requesterUserId: string;
  requesterDeviceIds: string[];
}

/**
 * Raises the ask the server ANNOUNCED to every online admitted member (`group.join_ask`), so a member
 * sees it live rather than at its next pending-invitation sweep - any admitted member may answer.
 *
 * The announcement is the server's word that the seat is an invitation-link ask, as the `pending`
 * rows and the roster are ({@link askAMemberToAdmit}'s `link-ask`). What it cannot say is whether the
 * person already holds a leaf, which is read from THIS device's tree - a person a member already
 * added is not asked about. It adds nobody: this is the human-visible ask, and only a member's Add
 * brings the person in. One entry per (group, person) in the store, so the elected member's
 * `welcome_request` and the sweep raising the same ask make one entry; and an ask the server already
 * settled (`askId`) is not raised however late this lands.
 */
export async function raiseAnnouncedJoinAsk(params: {
  mlsService: Pick<IMlsService, 'getGroupMemberIdentities'>;
  conversations: ReadonlyMap<string, Conversation>;
  ask: AnnouncedJoinAsk;
  log: (msg: string) => void;
  onJoinApprovalRequested?: (request: JoinApprovalRequest) => void;
}): Promise<void> {
  const { mlsService, conversations, ask, log, onJoinApprovalRequested } = params;
  const admission = await automaticAdmission({
    mlsService,
    groupId: ask.groupId,
    userId: ask.requesterUserId,
    tag: '[JOIN_ASK]',
    log,
  });
  if (admission === 'unreadable') return;
  // ANY LEAF OF THE USER, not only this device's: a person's ask is never raised for a member
  // ({@link admissionOfSeat}).
  if (admission !== 'newcomer') {
    log(
      `[JOIN_ASK] ${ask.requesterUserId} already holds a leaf in ${ask.groupId.slice(0, 8)}... - a member, not a new person: nothing to ask`
    );
    return;
  }
  const [first, ...others] = ask.requesterDeviceIds;
  if (first === undefined) {
    log(`[JOIN_ASK] the ask of ${ask.requesterUserId} names no device - nothing to raise`);
    return;
  }
  const request = { groupId: ask.groupId, requesterUserId: ask.requesterUserId, askId: ask.askId };
  const asked = await askAMemberToAdmit(
    conversations,
    { ...request, requesterDeviceId: first },
    LINK_ASK,
    '[JOIN_ASK]',
    log,
    onJoinApprovalRequested
  );
  // The person's other devices join the same entry; the decision above was the person's, not theirs.
  if (asked) {
    for (const deviceId of others) {
      onJoinApprovalRequested?.({ ...request, requesterDeviceId: deviceId });
    }
  }
}

/**
 * Whether `userId:deviceId`'s leaf is in OUR copy of `groupId`'s ratchet tree.
 *
 * THE TREE IS THE AUTHORITY ON WHO IS IN A GROUP, and the two callers of this used to ask the
 * delivery service instead - `getGroupMembers`, which is the ROUTING table. `member_identities`'
 * own Rustdoc names that exact misuse: "a reconciliation deciding whether a leaf still belongs
 * must read this, never the routing table", and both callers are precisely such a reconciliation.
 *
 * The two answers diverge on the case both callers exist to handle. A device fresh-start clears
 * its routing rows while the tree stays full, so the routing table reports "not a member" of a
 * leaf that is sitting right there. The Add then goes out, OpenMLS declines the duplicate leaf,
 * and the caller learns by failing what the tree could have told it for free - which is the
 * `[RUST::WARN] Skipping KeyPackage already a member of the group` the campaign saw on GRP-5
 * (2026-08-23) and GRP-3 (2026-08-24), both times looking like a 1-in-5 flake. It is also a
 * network round-trip on a question whose answer is local, durable and already loaded.
 *
 * THREE ANSWERS, NOT TWO, for the same reason as {@link readLocalMembership}. `null` is "we cannot
 * say": this device does not hold the group, so the tree that would answer does not exist here.
 * Neither caller may read that as "not a leaf" without saying so out loud, so the branch logs -
 * under the CALLER's tag, because which decision it was about to inform is the useful part.
 */
async function leafIsInLocalTree(deps: {
  mlsService: Pick<IMlsService, 'getGroupMemberIdentities'>;
  groupId: string;
  userId: string;
  deviceId: string;
  /** The caller's log tag, so the line reads in the sequence it belongs to. */
  tag: string;
  log: (message: string) => void;
}): Promise<boolean | null> {
  const { mlsService, groupId, userId, deviceId, tag, log } = deps;
  try {
    const identities = await mlsService.getGroupMemberIdentities(groupId);
    // The WHOLE identity, never a bare device id: leaves are `userId:deviceId`, so a suffix or
    // substring test would let one id answer for another's. Compared under the ONE canonical
    // identity Rust binds and pins by, so a leaf Rust takes for this device is never read as absent
    // here - that would send an Add Rust then refuses.
    return treeHoldsDevice(identities, userId, deviceId);
  } catch (e) {
    log(
      `${tag} Tree of ${groupId.slice(0, 8)}... unreadable, cannot say whether ${deviceId.slice(0, 12)}... is a leaf: ${String(e).slice(0, 100)}`
    );
    return null;
  }
}

/**
 * Confirms to the server that an invitation is fulfilled because the device's leaf is already in our
 * tree - the vouch the server endpoint authorises ("adds no new authority"). Best-effort: a failure
 * leaves the row pending and the next sync says so again.
 */
function vouchInvitationFulfilled(
  mlsService: Pick<IMlsService, 'updateInvitationStatus'>,
  inv: { userId: string; deviceId: string },
  groupId: string,
  log: (message: string) => void
): void {
  mlsService
    .updateInvitationStatus(inv.deviceId, inv.userId, groupId, 'active')
    .catch((e: unknown) =>
      log(
        `[PENDING] ${inv.deviceId} in tree for ${groupId} but the vouch failed: ${String(e).slice(0, 120)}`
      )
    );
}

/**
 * Whose leaf carries the key an Add of `userId:deviceId` was refused as a DUPLICATE of.
 *
 * The refusal says the key is in the tree, never whose leaf holds it, and a tree that merely
 * CONTAINS this identity does not say the duplicate is its leaf: assuming so would vouch for, or
 * replace, a device on another device's key. So the tree is asked for the leaf carrying the
 * package's key (`leafHoldingKeyOf`), and only that leaf being this identity's makes it ours.
 *
 * - `this`: the key is this identity's own leaf - the invitation is fulfilled, or the leaf is
 *   repaired in ONE commit.
 * - `another`: another identity's leaf carries it - nothing is vouched, replaced or removed.
 * - `nowhere`: no leaf carries it any more (the tree moved since the refusal), and `unreadable`: the
 *   tree or the package could not be read - a destructive action is never taken on doubt.
 */
type DuplicateKeyHolder =
  | { kind: 'this' }
  | { kind: 'another'; holder: string }
  | { kind: 'nowhere' }
  | { kind: 'unreadable' };

async function duplicateKeyHolder(deps: {
  mlsService: Pick<IMlsService, 'leafHoldingKeyOf'>;
  groupId: string;
  keyPackage: Uint8Array;
  userId: string;
  deviceId: string;
  /** The caller's log tag, so the line reads in the sequence it belongs to. */
  tag: string;
  log: (message: string) => void;
}): Promise<DuplicateKeyHolder> {
  const { mlsService, groupId, keyPackage, userId, deviceId, tag, log } = deps;
  try {
    const holder = await mlsService.leafHoldingKeyOf(groupId, keyPackage);
    if (holder === null) return { kind: 'nowhere' };
    return sameDeviceIdentity(holder, `${userId}:${deviceId}`)
      ? { kind: 'this' }
      : { kind: 'another', holder };
  } catch (e) {
    log(
      `${tag} Cannot say whose leaf holds the duplicate key of ${deviceId.slice(0, 12)}... in ${groupId.slice(0, 8)}...: ${String(e).slice(0, 100)}`
    );
    return { kind: 'unreadable' };
  }
}

/**
 * Says why an Add refused as a duplicate signature key is NOT repaired here, from the holder lookup
 * that decided it ({@link duplicateKeyHolder}).
 *
 * A duplicate under the SAME identity is repaired by replacing that identity in one commit (or, for
 * a pending invitation, is already fulfilled). Here the key sits on ANOTHER identity's leaf, which no
 * legitimate flow produces - a device that changes id starts from a fresh state and a fresh key - so
 * that is an ERROR line of its own, and nothing is vouched, replaced or removed: the leaf holding it
 * is not this request's to touch. `nowhere` and `unreadable` are doubt, said at WARN, and the next
 * request decides.
 */
function reportDuplicateKeyNotRepaired(
  tag: string,
  groupId: string,
  identity: string,
  found: DuplicateKeyHolder
): void {
  if (found.kind === 'another') {
    console.error(
      `${tag} DUPLICATE KEY HELD BY ANOTHER DEVICE: the package for ${sanitizeLogIdentity(identity)} carries the key of ${sanitizeLogIdentity(found.holder)}'s leaf in ${groupId.slice(0, 8)}... - not vouched, not replaced, nothing removed`
    );
    return;
  }
  const why = {
    this: 'it is still its own leaf after a refused replace',
    nowhere: 'no leaf carries it now',
    unreadable: 'its holder is unreadable',
  }[found.kind];
  console.warn(
    `${tag} Duplicate signature key for ${sanitizeLogIdentity(identity)} in ${groupId.slice(0, 8)}... and ${why} - nothing removed, the next request decides`
  );
}

/** Shortens `userId:deviceId` for a log line the way the other lines of these paths do. */
function sanitizeLogIdentity(identity: string): string {
  const [user = '', device = ''] = identity.split(':');
  return `${user.slice(0, 8)}:${device.slice(0, 12)}`;
}

/**
 * Process pending device-group invitations.
 *
 * New paradigm: ANY online device of ANY group member can add a pending device.
 * This eliminates deadlocks - the first device to reconnect handles all pending
 * invitations for groups it belongs to.
 *
 * Flow:
 * 1. Fetch all pending invitations from server (devices waiting to join groups this device is in)
 * 2. For each pending device, acquire add-lock → addMember → sendWelcome → update status
 * 3. On WrongEpoch: check if someone else already handled it → skip
 *
 * @returns whether the sweep read the server's pending rows - `false` when it could not, so a
 *   caller settling what the sweep raised (`settleSweptJoinRequests`) settles nothing.
 */
export async function processPendingInvitations(params: {
  mlsService: IMlsService;
  userId: string;
  deviceKeyB64: string;
  conversations: Map<string, Conversation>;
  /**
   * The single recovery seam (`requestReAdd`), injected the way the outbox takes it.
   *
   * THIS PASS CAN DISCOVER THAT **THIS** DEVICE HOLDS NO STATE, and it used to answer that with a
   * bare `sendWelcomeRequest`: no self-service external join - the PRIMARY path, and the only one
   * that needs nobody online - no `readWelcomeOwed` (so it could race a member's in-flight Add into
   * the duplicate leaf that GRP-4 named), and no throttle, on a pass that runs on every connection.
   * It is a callback rather than an import because `RecoveryDeps` carries selection and persistence
   * hooks this function has no business knowing about.
   */
  requestReAdd: (groupId: string) => Promise<void>;
  log: (msg: string) => void;
  /**
   * A pending device whose USER holds no leaf in our tree is a new person, never added from a server
   * row (`automaticAdmission`): this asks a member to approve the join instead. The row is left as
   * it is - the approval, or the next sweep, is what answers it. A device of a member is never
   * asked about: it is added.
   */
  onJoinApprovalRequested?: (request: JoinApprovalRequest) => void;
  /**
   * A group whose rows this pass did NOT read through - another device held its add lock - so its
   * silence about an ask says nothing, and the asks shown for it stay (`settleSweptJoinRequests`).
   */
  onGroupNotSwept?: (groupId: string) => void;
}): Promise<boolean> {
  const {
    mlsService,
    userId,
    deviceKeyB64,
    conversations,
    requestReAdd,
    log,
    onJoinApprovalRequested,
    onGroupNotSwept,
  } = params;

  const myDeviceId = mlsService.getDeviceId();

  // 1. Fetch pending invitations for groups where this device is a full member
  let pendingInvitations: PendingInvitationRow[];
  try {
    pendingInvitations = await mlsService.getPendingInvitations(userId, myDeviceId);
  } catch (e) {
    log(`[PENDING] Error fetching pending invitations: ${e}`);
    return false;
  }

  // A GROUP THIS DEVICE IS CREATING IS NOT ABSENT, AND ITS ROWS ARE NOT THIS SWEEP'S. The creation
  // registers the membership first, which writes a `pending` row for each of the user's other
  // devices, while its conversation row is written only at the end. Read without this, the group
  // looked absent and a re-add recovery was requested for a group this device was building
  // (LEAF-REFRESH-1, 2026-11-16). Its rows are left to the creation's own Add; any row it does not
  // answer waits for the next sweep. Taken out BEFORE the count, so the sweep never announces work
  // it is not going to do, and reported `onGroupNotSwept`: its rows were not read through, so what
  // they say of an ask stays as shown. A group unmarked here cannot become marked later in this pass:
  // the mark is set before the server can list the group (`groupsInCreation.ts`).
  const inCreation = new Map<string, number>();
  pendingInvitations = pendingInvitations.filter((inv) => {
    if (!isGroupInCreation(inv.groupId)) return true;
    inCreation.set(inv.groupId, (inCreation.get(inv.groupId) ?? 0) + 1);
    return false;
  });
  for (const [groupId, rows] of inCreation) {
    Log.d(
      'Pending',
      `${groupId.slice(0, 8)}... is being created by this device - its ${rows} row(s) are left to the creation's own Add; any row it does not answer waits for the next sweep`
    );
    onGroupNotSwept?.(groupId);
  }

  if (pendingInvitations.length === 0) return true;

  log(`[PENDING] ${pendingInvitations.length} pending invitation(s) to process`);

  // Group by groupId for sequential processing per group (avoids epoch races within a group)
  const byGroup = new Map<string, typeof pendingInvitations>();
  for (const inv of pendingInvitations) {
    const list = byGroup.get(inv.groupId) ?? [];
    list.push(inv);
    byGroup.set(inv.groupId, list);
  }

  let totalWelcomes = 0;

  // A DEVICE THIS SWEEP LEARNED CANNOT BE ADDED IS NOT ASKED ABOUT AGAIN. The answer - a `revoked` or
  // `unregistered` key package, or a commit gate that did not admit it - is about the DEVICE, not the
  // group, and the rows read at the sweep's start can name it in many groups: one revoked device
  // cost one 404 and one line per group (DEV-3, 2026-10-25, six). Each further row is retired from
  // the same answer, counted, and said once at the end (`reportAnsweredAgain`).
  const cannotBeAdded = new Map<string, string>();
  const answeredAgain = new Map<string, number>();
  // `EXPIRED` IS CARRIED TOO, BUT LATER IN THE ROW, NOT AT ITS TOP. It is about the device, and a
  // sweep meets one device pending in many groups (344 asks for ONE device from five clients in a
  // production day). But unlike the three above it does not decide the row: a device whose pool
  // expired may STILL HAVE ITS LEAF in this group's tree, and that row is to be vouched `active`, not
  // deleted with its queued Welcome. So it is read only where the key package would have been
  // fetched - after the admission, refused-device and already-a-leaf branches AND after the Add lock
  // (a group whose lock another client holds keeps its rows, as on main).
  // THE WINDOW is the sweep: a device that publishes a package while later groups are processed is
  // retired from them on the earlier answer. Its rows come back when it next registers (every
  // `registerDevice` re-creates them) - until then it is not added to those groups, a delay of that
  // device's next connection, which the sweep's own `expired` answer already implied.
  const expiredThisSweep = new Set<string>();
  // The server group list, read once for the whole pass and only if a group is absent locally.
  const isActiveOnServer = makeGroupActivityReader(mlsService, userId, log);

  for (const [groupId, invitations] of byGroup) {
    // "Ready to invite" = conversation active AND group present in local WASM.
    // After a recovery forgetGroup, the conversation stays active but the group
    // has left WASM: calling addMember would loop on "Group not found". We fall into the
    // not-ready branch (recovery welcome_request already in flight).
    const readyForInvites =
      conversations.get(groupId)?.lifecycle === 'active' && holdsGroupState(mlsService, groupId);
    if (!readyForInvites) {
      // Group not ready locally. If completely absent (not even an active:false placeholder),
      // send a welcome_request. A placeholder indicates the Welcome may already be in transit
      // from the queue - do not resend.
      const isAbsent = !conversations.has(groupId);
      if (isAbsent) {
        let active = await isActiveOnServer(groupId);
        if (active === false) {
          // THE PASS'S LIST IS AS OLD AS ITS FIRST ABSENT GROUP, and "absent" leads to a DELETE:
          // the destructive branch rests on a fresh answer, never on the snapshot.
          log(
            `[PENDING] Group ${groupId} absent from the pass's list - confirming with a fresh read before deleting`
          );
          const fresh = await isGroupActiveOnServer(mlsService, userId, groupId);
          if (fresh !== false) {
            log(
              `[PENDING] STALE SNAPSHOT: group ${groupId} was absent from the pass's list but a fresh read says ${fresh === null ? 'unknown' : 'active'} - nothing deleted`
            );
            active = fresh;
          }
        }
        if (active === false) {
          log(`[PENDING] Group ${groupId} deleted or absent from server - cleaning up invitations`);
          for (const inv of invitations) {
            mlsService
              .deleteDeviceMembership(inv.userId, inv.deviceId, groupId)
              .catch(
                logSwallowed(log, `[PENDING] deleteDeviceMembership ${inv.deviceId} in ${groupId}`)
              );
          }
        } else {
          // Group present on server but absent from local WASM -> the recovery seam, which decides
          // between joining ourselves and asking a member. The SYNC_WATCHDOG keeps re-driving it
          // until the group is back, and the seam owns all the pacing.
          requestReAdd(groupId).catch((e: unknown) =>
            log(`[PENDING] Group ${groupId} recovery request failed: ${String(e).slice(0, 120)}`)
          );
          log(`[PENDING] Group ${groupId} absent locally -> recovery requested`);
        }
      } else {
        log(`[PENDING] Group ${groupId}: local conversation not ready - skip`);
      }
      continue;
    }

    // THE ADD LOCK IS TAKEN FOR AN ADD, NEVER FOR A READ - lazily, by the first row that needs a
    // commit (`takeLockForAnAdd` below), and never by a pass whose rows all end without one.
    //
    // It used to be taken here, before any row was read, and the commonest pass ends with no commit
    // at all: a row whose device already holds a leaf is only vouched for. A group's creation is
    // exactly that pass on the creator's other devices - its commit admitted them all, the ones not
    // yet `active` keep a `pending` row, and the first of them to process its Welcome swept the new
    // group and held its lock for that vouch, in the very second the creator's own invitation asked
    // for it: the invitation was refused and the group created holding its creator alone (1.7.0-alpha.10,
    // `docs/wiki/frontend/modules/chat-new-conversations.md`). Vouching, an ask raised for a
    // member and a refused package's cleanup commit nothing, so they serialise against nothing.
    // The server's ADD_LOCK_TTL_SEC covers the worst-case mobile Add once it is taken (H1).
    let lockHeld = false;
    const takeLockForAnAdd = async (): Promise<boolean> => {
      if (lockHeld) return true;
      lockHeld = await mlsService.acquireAddLock(groupId).catch(() => false);
      if (!lockHeld) {
        log(
          `[PENDING] Group ${groupId}: the add lock is held by another device - the rows left stay pending for the next sweep, its asks stay as shown`
        );
        onGroupNotSwept?.(groupId);
      }
      return lockHeld;
    };

    try {
      // ── Add pending devices ───────────────────────────────────────────────
      // Only 'pending' status exists now (stale removed - RFC 9420).
      const currentPending = invitations.filter((inv) => inv.status === 'pending');
      // The server state every Add of this group is judged against, read once per pass.
      const pendingAddFacts = pendingAddFactsOf({ mlsService, groupId, userId, myDeviceId, log });

      for (const inv of currentPending) {
        const deviceKey = `${inv.userId}:${inv.deviceId}`;
        if (cannotBeAdded.has(deviceKey)) {
          answeredAgain.set(deviceKey, (answeredAgain.get(deviceKey) ?? 0) + 1);
          retirePendingInvitation(mlsService, inv, groupId, log);
          continue;
        }
        // A SEAT FLAGGED AS AN ASK IS NEVER AN AUTOMATIC ADD, nor a person's ask for a member
        // ({@link admissionOfSeat}).
        const admission = await admissionOfSeat({
          mlsService,
          groupId,
          userId: inv.userId,
          awaitingAdmission: inv.awaitingAdmission,
          tag: '[PENDING]',
          log,
        });
        if (admission === 'unreadable' || admission === 'ask-for-a-member') continue;
        if (admission === 'newcomer') {
          await askAMemberToAdmit(
            conversations,
            {
              groupId,
              requesterUserId: inv.userId,
              requesterDeviceId: inv.deviceId,
              ...(inv.askId ? { askId: inv.askId } : {}),
            },
            inv.awaitingAdmission === true
              ? LINK_ASK
              : { kind: 'seat', confirmedTree: pendingAddFacts.tree },
            '[PENDING]',
            log,
            onJoinApprovalRequested
          );
          continue;
        }
        // A DEVICE THIS ONE REFUSED FOR A CHANGED KEY IS NOT FETCHED AGAIN: every package it has
        // carries the same key, so a fetch would only spend one. The row stays (it is this member's
        // judgement), and the line names who can lift it (`refusedDevices.ts`).
        if (
          await isRefusedDevice(
            { userId, deviceId: myDeviceId },
            inv.userId,
            inv.deviceId,
            mlsService
          )
        ) {
          reportRefusedDeviceSkipped('[PENDING]', groupId, inv.userId, inv.deviceId);
          continue;
        }
        // The package the Add is built from, kept for the catch: a duplicate key is attributed by
        // asking which leaf carries THIS package's key (`duplicateKeyHolder`).
        let packageAdded: Uint8Array | null = null;
        try {
          // Idempotence: if the device's leaf is already in the MLS tree, the invitation is
          // fulfilled - SKIP regardless of server status. Never kick here.
          //
          // An offline device will join via its already-queued Welcome when it reconnects;
          // a device that has truly lost its state will itself emit a welcome_request
          // (signal-driven path, with anti-livelock limiter in handleWelcomeRequest).
          // Proactively kicking a valid leaf is purely harmful: it inflates the epoch on
          // every sync, invalidates the queued Welcome (device receives a stale Welcome
          // -> re-welcome_request -> churn) and resends the history bundle for nothing. This
          // was the cause of repeated kick+re-add cycles on every reconnect for offline peer
          // devices (status stuck at 'pending' because they never confirm 'active').
          // Read the TREE, not the routing table - see `leafIsInLocalTree`. `=== true` because a
          // tree we could not read is not a "no": it falls through to the Add exactly as the
          // swallowed catch here used to, but says so first.
          const alreadyALeaf = await leafIsInLocalTree({
            mlsService,
            groupId,
            userId: inv.userId,
            deviceId: inv.deviceId,
            tag: '[PENDING]',
            log,
          });
          if (alreadyALeaf === true) {
            // AND THE ROW IS RETIRED, NOT JUST SKIPPED. Skipping answered this sync and left the
            // `pending` row exactly as it found it, so every member of the group re-derived the
            // same answer on every sync, for ever: production held 104 pending rows across 47
            // groups on 2026-09-15, 98 of them older than a day and 19 thirteen days old, and one
            // client's own startup trace spent 25 of its 31 invitations printing this line.
            //
            // The server has authorised this vouch since the endpoint was written - its docblock
            // says a member confirming a fulfilled invitation "adds no new authority; it only
            // stops getPendingInvitations from re-serving a device provably already in the tree
            // every sync" - and no caller was ever written for it. The authority argument holds
            // here specifically: this same local tree read is ALREADY trusted for the more
            // dangerous decision, which is not to Add. Vouching risks nothing the skip does not.
            //
            // Best-effort and re-driven: a failure leaves the row pending and the next sync says
            // this again, which is exactly today's behaviour.
            vouchInvitationFulfilled(mlsService, inv, groupId, log);
            log(
              `[PENDING] ${inv.deviceId} already in tree for ${groupId} - invitation fulfilled, vouching`
            );
            continue;
          }

          // THIS ROW NEEDS A COMMIT, so the lock is taken now - before the package is claimed. The
          // tree read above is as good as one read under the lock: the lock never made the local
          // tree current (a holder's commit may still be in this device's queue when it releases),
          // the server's epoch gate does - an Add staged on a tree another commit moved is refused
          // and rebuilt below, its premise re-checked. A refusal ends this group's pass: the rows
          // left stay `pending`, for the next sweep (`takeLockForAnAdd` says so, once).
          if (!(await takeLockForAnAdd())) break;

          // AN EXPIRED DEVICE ALREADY ANSWERED THIS SWEEP (see `expiredThisSweep`): this row needs a
          // package the device does not have, so the request is saved. It sits AFTER the lock on
          // purpose: a group whose add lock another client holds keeps its rows pending (the
          // `break` above), exactly as before - that client may be admitting this very device. And a
          // tree this device could not read (`alreadyALeaf === null`) is not a "no leaf": the row is
          // kept, like every unreadable premise here.
          if (expiredThisSweep.has(deviceKey)) {
            if (alreadyALeaf === null) {
              log(
                `[PENDING] ${inv.deviceId} in ${groupId}: the tree is unreadable and the device's package expired - invitation kept, next sweep retries`
              );
              continue;
            }
            answeredAgain.set(deviceKey, (answeredAgain.get(deviceKey) ?? 0) + 1);
            retirePendingInvitation(mlsService, inv, groupId, log);
            continue;
          }

          // CLAIM ONE DEVICE'S PACKAGE, NEVER THE ACCOUNT'S - and only for an Add that will be
          // built: AFTER the leaf check (a fulfilled invitation spends none) and AFTER the lock (a
          // refused lock spends none). A revoked device already in the tree is then vouched rather
          // than its row deleted, and that changes nothing: the server never serves its row
          // (`getPendingInvitations` filters revoked devices) and refuses to activate it.
          // This read used to be the user's whole device list, which claims a one-time package from
          // EVERY device of theirs: production
          // 2026-11-06, a new device admitted to 131 groups by another device of the account
          // emptied the account's three other pools, and every peer was then served their static
          // rows (`docs/wiki/protocols/key-package-pool.md`). The single-device
          // read has no 30-day cutoff either, which the list needed a second request for.
          const answer = await mlsService.fetchDeviceKeyPackage(inv.userId, inv.deviceId);

          // NOTHING WAS ESTABLISHED, SO NOTHING IS RETIRED. A status code is an answer and a
          // transport failure is not - and this seam read both as "the device was deregistered"
          // and DELETED the pending membership on it. One bad minute on one endpoint could
          // retire an invitation that was perfectly valid. The row stays; the next sweep asks
          // again, which is what a retry is for.
          if (answer.kind === 'unanswered') {
            log(
              `[PENDING] Device ${inv.deviceId}: the server did not answer (${answer.detail}) - ` +
                `invitation kept, next sweep retries`
            );
            continue;
          }

          // A REASON THIS BUILD CANNOT JUDGE RETIRES NOTHING. Retiring is destructive, so only
          // the allowlisted refusals do it; an `unrecognized` one keeps the row and the next
          // sweep asks again (the delivery client warned once about the unknown reason itself).
          if (answer.kind === 'none' && !refusalRetiresInvitation(answer.reason)) {
            // `lacks_conversation_kind` IS JUDGED, and it is the device's lag, not a reason this build
            // does not know: the server holds only a legacy package of it (the kind filter), which
            // it replaces at its next connection. The row stays, an event ends the wait (the
            // device publishing), never a clock, and the line says so instead of "cannot judge".
            log(
              answer.reason === 'lacks_conversation_kind'
                ? `[PENDING] Device ${inv.deviceId}: its only KeyPackage predates the conversation kind - ` +
                    `invitation kept, it joins once the device reconnects and publishes a current one`
                : `[PENDING] Device ${inv.deviceId}: refusal (${answer.reason}) this build cannot judge - ` +
                    `invitation kept, next sweep retries`
            );
            continue;
          }

          if (answer.kind === 'none') {
            // AND WHEN IT DID ANSWER, THE ANSWER NAMES ITS CAUSE. All three retire the row -
            // this device cannot be added right now and asking again this boot cannot change
            // that - but `expired` comes BACK on its own: the device mints a fresh package on
            // its next connection and `registerDevice` re-creates this very membership for every
            // group its owner is in. Reporting that as "deregistered" is what made a temporary
            // condition read as a permanent one in every log that recorded it.
            log(
              refusalIsTemporary(answer.reason)
                ? `[PENDING] Device ${inv.deviceId} has no usable KeyPackage (${answer.reason}) ` +
                    `-> cleanup; it returns by itself when it next connects`
                : `[PENDING] Device ${inv.deviceId} cannot be added (${answer.reason}) -> cleanup`
            );
            // Final for this id (`revoked`, `unregistered`): the rest of the sweep knows it, at the top
            // of the row. `expired` is carried only to the fetch point of later rows (above).
            if (refusalIsTemporary(answer.reason)) expiredThisSweep.add(deviceKey);
            else cannotBeAdded.set(deviceKey, answer.reason);
            // AN EXPIRED POOL WITH A TREE THAT COULD NOT BE READ KEEPS ITS ROW: the device may hold its
            // leaf here, and deleting the row would take its queued Welcome with it.
            if (refusalIsTemporary(answer.reason) && alreadyALeaf === null) {
              log(
                `[PENDING] ${inv.deviceId} in ${groupId}: the tree is unreadable - invitation kept, next sweep retries`
              );
              continue;
            }
            mlsService
              .deleteDeviceMembership(inv.userId, inv.deviceId, groupId)
              .catch(
                logSwallowed(log, `[PENDING] deleteDeviceMembership ${inv.deviceId} in ${groupId}`)
              );
            continue;
          }

          const targetDevice: DeviceKeyPackage = answer.device;

          // One staged transaction (C7-A): stage the Add, validate the epoch server-side, then
          // merge + broadcast on accept (excluding the inviter self and the newly-welcomed device)
          // or roll back on reject. A rejected commit throws WITHOUT advancing the local epoch (no
          // fork) and is handled by the outer catch as a benign retryable failure; the Welcome is
          // only sent once the commit is accepted. [[C7]]
          //
          // A LOST RACE IS REBUILT ON PROVEN PROGRESS (`rebuildOnRace`, the rule every gesture
          // shares): the refusal's catch-up moved the epoch, so the Add is staged again on the tree
          // that won. One that proved nothing reaches the catch below, and the row stays pending.
          // EVERY PASS RE-CHECKS THE PREMISE FIRST (`confirmPendingAddPremise`): the commit that won
          // may be the Remove of this very person, and a rebuild must never re-admit them.
          packageAdded = targetDevice.keyPackage;
          const device = targetDevice;
          const result = await rebuildOnRace(
            mlsService,
            groupId,
            `the pending Add of ${inv.deviceId}`,
            async (attempt) => {
              await confirmPendingAddPremise({
                mlsService,
                groupId,
                inv,
                facts: await pendingAddFacts(attempt > 0),
                log,
              });
              return mlsService.addMember(
                groupId,
                { keyPackage: device.keyPackage, userId: inv.userId, deviceId: inv.deviceId },
                [`${inv.userId}:${inv.deviceId}`]
              );
            },
            log
          );

          // THE GATE ACCEPTED THE COMMIT AND DID NOT ADMIT THE DEVICE (`notAdmitted`): its owner
          // revoked it while this Add was in flight. The commit merged - its leaf has no seat, and the
          // stray sweep removes it - so the state is saved, but no member is registered, no Welcome is
          // sent and no history goes to it: the answer said so, and nothing is learned by failing
          // (DEV-3, 2026-10-25). Its invitation is retired, and the rest of the sweep knows it.
          if (result.notAdmitted) {
            log(
              `[PENDING] Device ${inv.deviceId} was not admitted by the commit gate (${result.notAdmitted}) ` +
                `in ${groupId} -> no Welcome, cleanup`
            );
            await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, log);
            cannotBeAdded.set(deviceKey, result.notAdmitted);
            retirePendingInvitation(mlsService, inv, groupId, log);
            continue;
          }

          // Register member on server (upsert GroupMember row), keeping server state up to date.
          // NOT ADMITTED: the commit admitted them, and the server holds no seat for them now - a
          // departure since the merge, whose own Remove takes the leaf. No Welcome, no history.
          try {
            await mlsService.registerMember(groupId, inv.userId);
          } catch (e) {
            if (!(e instanceof MemberNotAdmittedError)) throw e;
            log(
              `[PENDING] [WARN] ${inv.userId} holds no seat after the accepted Add of ${inv.deviceId} in ${groupId.slice(0, 8)}... (a departure since) - Welcome withheld`
            );
            continue;
          }

          // Send the Welcome + post-merge ratchet tree to the newly added device.
          if (result.welcome) {
            await mlsService.sendWelcome(
              result.welcome,
              inv.userId,
              groupId,
              inv.deviceId,
              result.ratchetTree
            );
            totalWelcomes++;
            log(`[PENDING] Welcome → ${inv.deviceId} (user: ${inv.userId}) for ${groupId}`);
          }

          // Save MLS state after the merged commit (crash-safety). The join push follows the
          // Welcome's delivery itself (`joinPush.ts`), whichever path delivers it. [[C8]]
          await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, log);
        } catch (e) {
          // A REFUSED KEY IS NOT A RETRYABLE FAILURE AND RETIRES NOTHING: the package names
          // another device, or this device's key changed with nothing to prove it. The row stays,
          // because the refusal is this member's judgement and not a fact about the device.
          if (e instanceof DeviceTrustRefusedError) {
            reportDeviceTrustRefusal('[PENDING]', groupId, e);
            await recordRefusedDevice({ userId, deviceId: myDeviceId }, e, mlsService);
            continue;
          }
          // A LEGACY PACKAGE FOR A MARKED GROUP is the device's lag, not its fault: the row stays
          // (it joins once it publishes a current package) and the refusal was already said, once.
          if (e instanceof KeyPackageLacksConversationKindError) {
            log(
              `[PENDING] Add of ${inv.deviceId} to ${groupId.slice(0, 8)}... refused: its KeyPackage predates the conversation-kind type - row kept`
            );
            continue;
          }
          // THE GATE REFUSED TO ADMIT THIS PERSON (`admit_refused`): the whole commit was refused,
          // nothing advanced and nobody got a leaf. A one-device Add has nobody to rebuild without;
          // the row stays as the server holds it, and a removal or a member's answer settles it.
          if (refusedAdmits(e) !== null) {
            log(
              `[PENDING] Add of ${inv.deviceId} to ${groupId.slice(0, 8)}... refused: the server does not admit ${inv.userId} - nothing committed`
            );
            continue;
          }
          // THE SEAT ALREADY HOLDS THIS ADD'S ANSWER (`admit_redundant`): the device turned active
          // since this sweep read the row, or its admission's Welcome is still in its mailbox. Nothing
          // advanced. Skipped - never rebuilt, never retried: an active seat is not served again, and
          // a queued Welcome is the device's to take (or to name as spent when it asks again).
          if (isRedundantAdmit(e)) {
            log(
              `[PENDING] Add of ${inv.deviceId} to ${groupId.slice(0, 8)}... already answered (its seat holds the join or a queued Welcome) - skipped, nothing committed`
            );
            continue;
          }
          // THE PREMISE WENT BEFORE ANY STAGE: nothing committed, nothing registered, no history.
          // The row is left as the server holds it - the next sweep reads it again, or finds it gone.
          if (e instanceof AddAbortedError) {
            log(
              `[PENDING] Add of ${inv.deviceId} to ${groupId.slice(0, 8)}... abandoned before its stage (${e.why}) - nothing committed`
            );
            continue;
          }
          const errStr = String(e);

          // Device already a member: invitation fulfilled (its leaf is already in our MLS tree).
          // Promote the invitation to active so the server stops re-serving this stale pending
          // row on every sync (root cause of the repeated "already a member" reprocessing every
          // login). Best-effort; on failure it is simply retried next cycle. Do not kick.
          if (errStr.includes('ALREADY_MEMBER')) {
            vouchInvitationFulfilled(mlsService, inv, inv.groupId, log);
            log(
              `[PENDING] ${inv.deviceId} already a member of ${groupId.slice(0, 8)}... - invitation fulfilled, marked active`
            );
            continue;
          }

          if (errStr.includes('DuplicateSignatur')) {
            log(`[PENDING] ${inv.deviceId} already in MLS tree of ${groupId}`);
            // NOTHING IS KICKED, AND NO COMMIT IS MADE. The tree is asked WHOSE leaf carries the
            // package's key: this identity's, and the invitation is fulfilled - the `alreadyALeaf`
            // case above, which never repairs a valid leaf (a device that really lost its state asks
            // by welcome_request, and that path replaces it in ONE commit). Any other leaf, and
            // there is nothing this invitation may vouch for or remove.
            const found: DuplicateKeyHolder = packageAdded
              ? await duplicateKeyHolder({
                  mlsService,
                  groupId,
                  keyPackage: packageAdded,
                  userId: inv.userId,
                  deviceId: inv.deviceId,
                  tag: '[PENDING]',
                  log,
                })
              : { kind: 'unreadable' };
            if (found.kind === 'this') {
              vouchInvitationFulfilled(mlsService, inv, groupId, log);
            } else {
              reportDuplicateKeyNotRepaired(
                '[PENDING]',
                groupId,
                `${inv.userId}:${inv.deviceId}`,
                found
              );
            }
          } else if (
            // The server's refusal is TYPED (`isCommitRaceRefusal`: `epoch_mismatch` AND
            // `concurrent_commit`, one race seen at two instants - CC-4 lost an Add to the second);
            // `WrongEpoch` is openmls's own error, raised inside the WASM engine with no type
            // crossing that boundary.
            isCommitRaceRefusal(e) ||
            errStr.includes('WrongEpoch')
          ) {
            // Transient concurrent race (gap 1): another device committed simultaneously.
            // Check if the invitation is already fulfilled; otherwise let the next cycle retry
            // (the missing commit arrives via the queue and we catch up on our own).
            log(`[PENDING] WrongEpoch for ${inv.deviceId} in ${groupId} - checking...`);
            try {
              const memberships = await mlsService.getDeviceMemberships(inv.userId, inv.deviceId);
              const m = memberships.find((x) => x.groupId === groupId);
              if (m?.status === 'active') {
                log(`[PENDING] ${inv.deviceId} already active - skip`);
                continue;
              }
            } catch (statusErr) {
              // The status read is what would have told us the invitation was already fulfilled;
              // without it the WrongEpoch below is reported as non-recoverable and retried next
              // cycle, which is correct but indistinguishable from a genuinely stuck add unless
              // the reason the check never ran is said out loud.
              log(
                `[PENDING] Membership status of ${inv.deviceId} unreadable: ${String(statusErr).slice(0, 100)}`
              );
            }
            // Say what THIS branch knows, which is the WrongEpoch race its own comment describes:
            // the epoch moved under the Add, the invitation is still pending, the next sweep
            // retries. It called itself "Non-recoverable error" and was neither - and a line that
            // overstates its severity teaches its reader to discount the tag, which `[PENDING]`
            // cannot afford across eighteen lines. The raw error text is dropped with the name: it
            // was what carried this line into the classifier's generic `epoch` rule, so a rule can
            // now be anchored and exact instead of depending on how long an error string was.
            log(
              `[PENDING] Epoch moved under the Add for ${inv.deviceId} in ${groupId} - invitation still pending, next sweep retries`
            );
          } else {
            log(`[PENDING] Add error for ${inv.deviceId} to ${groupId}: ${errStr.slice(0, 100)}`);
          }
        }
      }
    } finally {
      if (lockHeld) {
        await mlsService
          .releaseAddLock(groupId)
          .catch(
            logSwallowed(log, `[ADD_LOCK] release for ${groupId} failed (it expires on its own)`)
          );
      }
    }
  }

  if (totalWelcomes > 0) {
    log(`[PENDING] ${totalWelcomes} Welcome(s) sent.`);
  }
  for (const [deviceKey, count] of answeredAgain) {
    log(
      `[PENDING] Device ${deviceKey.split(':')[1]} cannot be added (${cannotBeAdded.get(deviceKey) ?? 'expired'}): ` +
        `${count} more invitation(s) of it retired this sweep from that answer, not asked again`
    );
  }
  return true;
}

/**
 * Retires one pending invitation of a device that cannot be added: asks the server to delete the
 * membership row. Best-effort - a failed delete leaves the row, and the next sweep answers it again -
 * and said when it fails.
 */
function retirePendingInvitation(
  mlsService: IMlsService,
  inv: PendingInvitationRow,
  groupId: string,
  log: (msg: string) => void
): void {
  mlsService
    .deleteDeviceMembership(inv.userId, inv.deviceId, groupId)
    .catch((e: unknown) =>
      log(
        `[PENDING] Retiring the invitation of ${inv.deviceId} to ${groupId} failed - the next sweep answers it again: ${String(e).slice(0, 100)}`
      )
    );
}

/**
 * The handler of a best-effort call whose rejection nobody else reads: it logs what was lost, so a
 * swallowed failure leaves a line instead of nothing (CLAUDE.md, "every swallowed branch logs").
 */
export function logSwallowed(log: (msg: string) => void, what: string): (e: unknown) => void {
  return (e) => log(`${what}: ${String(e).slice(0, 120)}`);
}

/**
 * Force re-processing of pending device invitations.
 * Clears any stale local MLS autosave so the next reload starts fresh.
 */
export function forceSyncReset(_userId: string, log: (msg: string) => void) {
  log(`[SYNC] Forced reset. Reload the page to restart pending invitation processing.`);
}

/**
 * Discovers missing groups.
 *
 * Creates local placeholders for server groups absent from the client
 * (Welcome lost, new device, etc.) and immediately drops local groups
 * absent from the server (when the server list was successfully fetched).
 *
 * IMPORTANT: the unique identifier is the pair (userId, deviceId).
 * A given userId can have multiple devices - never use userId alone
 * to identify a participant or a leaf node.
 */
export async function discoverMissingGroups(params: {
  mlsService: IMlsService;
  userId: string;
  deviceKeyB64: string;
  conversations: Map<string, Conversation>;
  saveConversation?: (key: string) => Promise<void>;
  deleteConversation?: (key: string) => Promise<void>;
  /** Writes this device's own notice when the sweep re-sends a pending rename (`settleNameSync`). */
  addMessageToChat: NoticeWriter;
  log: (msg: string) => void;
  /** Optional: IndexedDB access to verify messages have been migrated before purge. */
  storage?: IStorage | null;
  /**
   * The answers the connection sync of THIS pass already had about absent local groups, so the
   * key-distribution groups are not asked about twice per connection ({@link AbsentGroupVerdicts}).
   * Absent when discovery is a pass of its own (the 35 s and 70 s retries), which asks afresh.
   */
  verdicts?: AbsentGroupVerdicts;
}) {
  const {
    mlsService,
    userId,
    deviceKeyB64,
    conversations,
    saveConversation,
    deleteConversation,
    log,
  } = params;

  // ── Phase 1: Create placeholders for server groups not present locally ────

  // THE LOCAL SET AND THE SERVER LIST COME FROM ONE SEAM, in the one order that is sound, with one
  // verdict on whether absence from the list may be believed. Both were written out here and in
  // `initializeConnection`, and the two copies disagreed on four points - including the guard that
  // refuses an empty list, which this side did not have. See `groupSweep.ts`.
  //
  // THE DISMISSED LIST LEAVES WITH THE GROUP LIST, not one round trip after it: the two reads are
  // independent, and the second used to wait for the first's answer (weak-network audit,
  // 2026-11-10). It never rejects and never logs (a typed `DismissedGroupsRead`): it is only
  // CONSULTED when the group list may be believed, exactly as before, and a failure is said there -
  // never on a dead-link boot whose group list failed too, where nothing reads it.
  const dismissedRead = mlsService.getDismissedGroups();
  // THE ENDINGS FEED, once per catch-up and independent of the list: the server's positive word that
  // conversations were deleted or excluded this person while the app was closed (it never rejects).
  const endedFeed = consumeEndedGroupsFeed(mlsService, log);
  const snapshot = await readGroupSweepSnapshot(mlsService, userId, log);
  void endedFeed; // settles when the banners are down; never rejects, never blocks discovery
  const uniqueServerGroups = snapshot.serverGroups;

  // Active groups only: exclude soft-deleted tombstones (kept server-side for the 90-day
  // recovery window but never re-created as local placeholders).
  const activeServerGroups = uniqueServerGroups.filter((g) => !g.deletedAt);

  // ── Orphan cleanup (server membership = source of truth) ─────────────────
  // Phase 1 - MLS WASM: drop OpenMLS trees for groupIds absent from the server.
  // Phase 2 - UI/IndexedDB: drop conversation rows (may exist without WASM state).
  // Only when getUserGroups succeeded (never purge on transient network errors).
  if (snapshot.fetchOk) {
    const serverGroupIds = snapshot.serverGroupIds;
    // Groups dismissed by THIS user (manual deletion/leave on one device): must be purged
    // on ALL their devices (rules 3 & 5), not shown with the banner.
    // Best-effort: a failed read is nothing dismissed (never purge on a doubt), said HERE, where the
    // list is used - a refusal at warn, a dropped link at debug (the link's own lines say it).
    //
    // NOT CONSULTED BY THE PLACEHOLDER LOOP BELOW, AND THAT IS CONSISTENT RATHER THAN A GAP: that
    // loop only builds rows for groups the server still lists this user in, and "dismissed AND a
    // member" is the RE-INVITE case, which this loop answers by lifting the dismiss and KEEPING the
    // conversation. A device with no row ends in the same state as one with a row.
    const dismissed = await dismissedRead;
    if (dismissed.kind === 'refused') {
      Log.w('Discovery', `dismissed-groups read answered ${dismissed.status} - treated as none`);
    } else if (dismissed.kind === 'failed' && !dismissed.transport) {
      Log.w(
        'Discovery',
        `dismissed-groups read failed - treated as none: ${String(dismissed.error)}`
      );
    } else if (dismissed.kind === 'failed') {
      Log.d('Discovery', 'dismissed-groups read did not reach the server - treated as none');
    }
    const dismissedGroupIds = new Set(dismissed.kind === 'listed' ? dismissed.groupIds : []);

    if (await forgetGroupsAbsentFromServer(mlsService, snapshot, log, params.verdicts)) {
      await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, log);
    }

    // ONE LINE PER SWEEP for the groups whose status went unanswered: a down service, a gateway
    // error or a captive portal answers every group alike, and a line per group was that one fact
    // repeated (`getGroupServerStatus` keeps the per-group status at debug).
    const unansweredStatus: string[] = [];
    const awaitingDeletion: string[] = [];

    // THE STATUS READS OF THIS SWEEP ARE ASKED TOGETHER, BEFORE THE LOOP THAT ACTS ON THEM. The loop
    // awaited one `GET /api/mls/groups/:id` per absent conversation, so a device holding N of them
    // paid N round trips in a row at every discovery - on a weak link, N x 500 ms (weak-network
    // audit, 2026-11-10). The read is a pure question; every purge and retirement below stays
    // sequential and in the map's order. Exactly the conversations the loop would ask about: a
    // listed one, a dismissed one (purged unasked), a never-admitted one and a removed one are
    // decided without the server.
    const statusAnswers = new Map<
      string,
      Awaited<ReturnType<IMlsService['getGroupServerStatus']>>
    >();
    const toAsk = new Set<string>();
    for (const [key, convo] of conversations.entries()) {
      if (
        !isChannelConversationId(key) &&
        !serverGroupIds.has(convo.id) &&
        !dismissedGroupIds.has(convo.id) &&
        !isNeverAdmitted(convo) &&
        convo.lifecycle !== 'removed'
      ) {
        toAsk.add(convo.id);
      }
    }
    // A read that THREW (rather than answering `'error'`) is thrown again at its conversation's turn
    // in the loop, exactly where the sequential loop would have thrown it - after the purges before
    // it, and before any after it.
    const statusThrew = new Map<string, unknown>();
    // ONE request for all the rows (`POST /api/mls/group-rows`) instead of one distinct address each.
    await mlsService.primeGroupRows?.([...toAsk]);
    try {
      for (const failure of await forEachBounded(
        [...toAsk],
        NETWORK_READ_CONCURRENCY,
        async (groupId) => {
          statusAnswers.set(groupId, await mlsService.getGroupServerStatus(groupId));
        },
        (groupId) => `${groupId.slice(0, 8)}…`
      )) {
        statusThrew.set(failure.item, failure.error);
      }
    } finally {
      await mlsService.releasePrimedGroupRows?.([...toAsk]);
    }

    for (const [key, convo] of conversations.entries()) {
      if (isChannelConversationId(key)) continue;

      // Dismissed by the user (manual deletion/leave on another device). Two cases:
      //  - no longer an active member -> PURGE (rules 3 & 5), no banner. Top priority.
      //  - active member again (RE-INVITE since) -> dismiss is stale: lift it
      //    server-side and keep the conversation (re-add rule). Do NOT purge here,
      //    or we would delete a group we just re-joined.
      if (dismissedGroupIds.has(convo.id)) {
        if (!serverGroupIds.has(convo.id)) {
          log(`[DISCOVERY] UI group "${convo.id}" dismissed by user - removing`);
          await purgeLocalConversationRecord({
            conversations,
            contactKey: key,
            groupId: convo.id,
            userId,
            deleteConversation,
            log,
          });
          continue;
        }
        log(
          `[DISCOVERY] "${convo.name || convo.id}" dismissed but we are a member again - dismiss lifted`
        );
        void mlsService.undismissGroup(convo.id).catch((e: unknown) => {
          log(
            `[DISCOVERY] undismissGroup(${convo.id}) failed - other devices keep purging it: ${String(e)}`
          );
        });
        // Let normal processing continue (active group).
      }

      if (!serverGroupIds.has(convo.id)) {
        // A NEVER-ADMITTED CONVERSATION THE SERVER NO LONGER LISTS was an ask that ended without an
        // admission - a member declined it, or it expired. This device was never in it, so there is
        // no past to keep and no exclusion to explain: the row goes. Only on a list that may be
        // believed, the guard every destructive reading of absence takes (`groupSweep.ts`).
        if (isNeverAdmitted(convo)) {
          if (!snapshot.absenceIsEvidence) {
            log(
              `[DISCOVERY] never-admitted "${convo.id}" absent from the list, kept - ${snapshot.unusableReason}`
            );
            continue;
          }
          log(
            `[DISCOVERY] never-admitted "${convo.id}" is no longer listed - the ask was declined or expired - removing`
          );
          await purgeLocalConversationRecord({
            conversations,
            contactKey: key,
            groupId: convo.id,
            userId,
            deleteConversation,
            log,
          });
          // SAID ONCE, IN PLAIN WORDS: the row was the person's only trace of their ask, and it is
          // gone. The row is purged just now, so no later pass can say it again.
          showToast(m.chat_admission_ended_toast(), 'info');
          continue;
        }
        // A KEY-DISTRIBUTION GROUP IS NO CONVERSATION, AND THIS DEVICE KNOWS IT WITHOUT ASKING. A row
        // already `removed` skips the status read below (it is never re-queried), so a seed carrier
        // that had been marked removed - one id was in BOTH this list and the sweep's `key-distribution
        // group` list in a 1.6.8 log - was kept "awaiting a manual deletion" on every connection, a
        // sidebar row nobody can have wanted. The device's own registry answers; the row alone goes,
        // never the MLS state (the sweep owns that and spares it).
        if (convo.lifecycle === 'removed' && mlsService.isDistributionGroup(convo.id)) {
          log(
            `[DISCOVERY] UI group "${convo.name || convo.id}" is a registered Graine distribution group, not a conversation - removing the removed row`
          );
          await purgeLocalConversationRecord({
            conversations,
            contactKey: key,
            groupId: convo.id,
            userId,
            deleteConversation,
            log,
          });
          continue;
        }
        // Fate decision centralised in `decideAbsentGroupFate` (single source shared with
        // other reconcilers). We only query the server for genuinely undecided cases: a conv
        // already `deletedRemotely` short-circuits without a network call.
        let serverStatus: GroupServerStatus = { kind: 'unknown' };
        if (convo.lifecycle !== 'removed') {
          // Read above with the rest of the sweep; a row that arrived since (a placeholder made
          // during the reads) is asked here, the way the loop always did.
          if (statusThrew.has(convo.id)) throw statusThrew.get(convo.id);
          serverStatus = classifyServerStatus(
            statusAnswers.get(convo.id) ?? (await mlsService.getGroupServerStatus(convo.id))
          );
        }

        // THE KIND OF GROUP IS DECIDED BEFORE ITS ROSTER IS ASKED FOR, from the row already in hand.
        // A key-distribution group has no conversation roster: the server refuses
        // `user-members` on it with a 403, and asking anyway printed that refusal at every boot of a
        // device holding such a row - a question whose answer the status read above already carried.
        if (
          (serverStatus.kind === 'active' || serverStatus.kind === 'tombstone') &&
          isDistributionGroupMeta(serverStatus.meta)
        ) {
          mlsService.noteDistributionGroup(convo.id);
          log(
            `[DISCOVERY] UI group "${convo.name || convo.id}" is a Graine distribution group - removing conversation row`
          );
          await purgeLocalConversationRecord({
            conversations,
            contactKey: key,
            groupId: convo.id,
            userId,
            deleteConversation,
            log,
          });
          continue;
        }

        // Anti-race: only re-validate our actual membership on a LIVE conversation group absent
        // from our getUserGroups snapshot (which may be stale for a group just created/joined).
        // THE ONE READER recovery uses too (`readStillUserMember`): the roster's typed 403 is a
        // "no", logged. A swallowing `.catch(() => null)` here read it as doubt, so the exclusion
        // branch below could never fire and the two seams disagreed (re-review of #2493).
        let isStillUserMember: boolean | null = null;
        if (serverStatus.kind === 'active') {
          isStillUserMember = await readStillUserMember(mlsService, convo.id, userId, log);
        }

        const fate = decideAbsentGroupFate({
          lifecycle: convo.lifecycle,
          serverStatus,
          isStillUserMember,
        });
        const label = convo.id;

        if (fate.action === 'purge') {
          log(`[DISCOVERY] UI group "${label}" - ${fate.reason} - removing`);
          await purgeLocalConversationRecord({
            conversations,
            contactKey: key,
            groupId: convo.id,
            userId,
            deleteConversation,
            log,
          });
          continue;
        }
        if (fate.action === 'markRemoved') {
          await retireConversation({
            conversations,
            key,
            groupId: convo.id,
            saveConversation,
            // A server tombstone, or an exclusion a 403 re-checked: the server's own answer.
            confirmed: true,
          });
          log(`[DISCOVERY] UI group "${label}" ${fate.reason} - marked removed`);
          continue;
        }
        // keep
        if (serverStatus.kind === 'unknown' && convo.lifecycle !== 'removed') {
          unansweredStatus.push(label.slice(0, 8));
          continue;
        }
        // ONCE PER CHANGE: a removed row awaiting its manual deletion was said again on every
        // connection (300 lines in one 1.6.8 log); the first line is the whole information.
        if (convo.lifecycle === 'removed' && fate.reason === REMOVED_AWAITING_DELETION) {
          awaitingDeletion.push(convo.id.slice(0, 8));
          continue;
        }
        if (uiKeptLatch.changed(convo.id, fate.reason)) {
          log(`[DISCOVERY] UI group "${label}" kept - ${fate.reason}`);
        }
        continue;
      }
    }
    // ONE LINE for every removed row, naming what to do: six lines said six times "awaiting a manual
    // deletion" at every start and never what the person owes (owner log 1.9.0). The set is latched,
    // so the line is said again only when it changes - a start says it once.
    if (
      awaitingDeletion.length > 0 &&
      uiKeptLatch.changed('*removed-awaiting*', awaitingDeletion.join(','))
    ) {
      log(
        `[DISCOVERY] ${awaitingDeletion.length} removed conversation(s) await a manual deletion (the person deletes each from the list; nothing else is pending): ${awaitingDeletion.join(', ')}`
      );
    }
    if (unansweredStatus.length > 0) {
      log(
        `[DISCOVERY] ${unansweredStatus.length} group(s) kept - server status unanswered, nothing purged: ${unansweredStatus.join(', ')}`
      );
    }
  }

  // Include both ready and placeholder conversations to avoid recreating
  // the same pending entry on each login. Only active groups get placeholders
  // (soft-deleted tombstones are skipped via activeServerGroups above).
  //
  // Read ONCE for the whole sweep and handed to the seam below, which owns the guard: a group this
  // device has already decided to leave is not "missing locally", it is on its way out
  // ({@link ensureConversationForServerGroup}). The question is per group, the round trip is not.
  const owedExits = await pendingGroupExitIds(params.storage);
  // THE ROWS ARE READ AFTER THE LAST AWAIT, in the same synchronous turn as the creation marks
  // below: a creation that wrote its row and released its mark during the read above is then seen
  // with its row, never as unmarked and rowless.
  const localGroupIds = new Set([...conversations.values()].map((c) => c.id));
  // A group this device is creating is listed and rowless by construction, not missing: the
  // creation writes its row (`groupsInCreation.ts`), and the seam below says so at debug.
  const missing = activeServerGroups.filter(
    (g) => !localGroupIds.has(g.groupId) && !isGroupInCreation(g.groupId)
  );

  if (missing.length > 0) {
    log(
      `[DISCOVERY] ${missing.length} server group(s) missing locally: ${missing.map((g) => g.name || g.groupId).join(', ')}`
    );
  }

  // ONE construction, shared with the recovery seam that joins a group. This loop used to build the
  // row itself, and the external-commit join took its row from HERE - two sweeps over the same
  // server list, each doing half the job, with no order between them.
  //
  // EVERY ACTIVE GROUP, NOT ONLY THE MISSING ONES, AND THAT IS THE WHOLE OF A DEFECT MEASURED ON
  // 2026-09-15. This loop ran over `missing`, so the seam only ever saw groups with NO local row -
  // for which it CREATES one, already correctly named. Its `existed` branch, and the label repair
  // #693 put there, were therefore unreachable from the sweep that is supposed to run them: a
  // device whose stored label was wrong had it silently corrected by the block below instead, which
  // logged nothing. Measured by writing a wrong label straight into a device's store and reloading
  // it with an observer attached: the label came back right, six other `[DISCOVERY]` lines were
  // captured in the same window, and not one of them was the repair. Two mechanisms for one job,
  // the reachable one mute and the one that speaks dead.
  //
  // The `existed` branch is a map scan, plus one MLS tree read for a HELD direct row (the direct-row
  // invariant, `reconfirmDirectRowFromTree`), memoised per group at its epoch: a sweep re-reads only
  // the groups whose epoch moved.
  // What a rename still owes - a frame whose send got no answer, a server copy - is settled here,
  // by the connection sweep only (`EnsureConversationDeps.nameSync`).
  const nameSync: NameSyncSettler = {
    resend: (pending, groupId, contactName) =>
      resendPendingRename({
        mlsService,
        groupId,
        pending,
        userId,
        deviceKeyB64,
        ownNotice: { contactName, addMessageToChat: params.addMessageToChat },
      }),
    // The one-time silent restatement of a group's undated name (sealed-names.md, step 2), against
    // the server's clock read once for this whole sweep.
    clock: newSweepClock(),
    state: (statement, groupId) =>
      sendNameStatement({ mlsService, groupId, userId, deviceKeyB64, minted: statement }),
    // An answer this device owes to a statement that named the group otherwise (`settleOwedAnswer`).
    answer: nameAnswerSender(mlsService, userId, deviceKeyB64),
  };
  for (const g of activeServerGroups) {
    await ensureConversationForServerGroup(g, {
      mlsService,
      userId,
      conversations,
      saveConversation,
      owedExits,
      log,
      nameSync,
    });
  }
  // THE COUNTS OF A GROUP THAT LEFT THE SERVER'S LIST go with it (`unresolvedRetries.ts`): this sweep
  // saw the whole list, so a key it does not name describes a retry that no longer exists.
  pruneUnresolvedPasses(userId, new Set(activeServerGroups.map((g) => g.groupId)));

  // A ROW READ BACK WITH AN OLDER BUILD'S OWED SERVER COPY is saved once, so the half, dropped on
  // read (sealed names, step 3), leaves the store and its `[LEGACY]` line goes quiet - every such
  // row, a group this account left included, which the pass above never visits.
  const legacyNoted = takeLegacyServerCopyRows();
  const legacyRows = legacyNoted.filter((key) => conversations.has(key));
  if (legacyRows.length < legacyNoted.length) {
    // A row read back but no longer in memory (removed since): its next read notes it again.
    log(
      `[LEGACY] ${legacyNoted.length - legacyRows.length} row(s) with an owed server copy are no longer in memory - not saved, noted again at their next read`
    );
  }
  if (legacyRows.length > 0 && !saveConversation) {
    // The set was emptied above: with no store to write to, these rows keep the half until the next
    // start reads them again. A sweep with no store is a wiring fault, said as one.
    console.error(
      `[LEGACY] ${legacyRows.length} row(s) hold an owed server copy and this sweep has no store to save them - the next start drops it again`
    );
  } else if (legacyRows.length > 0 && saveConversation) {
    for (const key of legacyRows) {
      await saveConversation(key).catch((e: unknown) =>
        console.warn(
          `[GROUP_NAME] ${key.slice(0, 8)} legacy server copy dropped in memory, not yet in the store - the next start drops it again: ${String(e).slice(0, 120)}`
        )
      );
    }
    log(
      `[LEGACY] owed server copy of an older build removed from the store on ${legacyRows.length} row(s)`
    );
  }

  // Whether each row is an invitation-link ask no member has answered, as the list says of THIS
  // device's seat: the sidebar reads it as waiting rather than established, and the sweep above
  // removes such a row once the list stops naming it.
  for (const key of syncAdmissionFlags(conversations, activeServerGroups, log)) {
    const state = conversations.get(key)?.awaitingAdmission
      ? 'awaits a member admission'
      : 'no longer awaits a member';
    log(`[DISCOVERY] "${key}" ${state}`);
    if (saveConversation) {
      await saveConversation(key).catch((e) =>
        log(`[WARN] Admission state persistence failed for ${key}: ${String(e)}`)
      );
    }
  }

  // ── Seed the group AVATAR from the server (source of truth) ───────────
  // Re-seeded from getUserGroups on every discovery so a device that missed the one-shot
  // `groupImageChanged` MLS message (stuck in SYNC, offline, or joined late) still converges on the
  // authoritative photo. Live changes still arrive via the MLS system message; this is the durable
  // fallback. THE NAME IS NEVER SEEDED HERE: the server names no group (sealed names, slice C), and
  // a DM's server name is its canonical `self::peer` KEY, not a label. Groups only.
  for (const g of activeServerGroups) {
    if (!g.isGroup) continue;
    const convo = conversations.get(g.groupId);
    if (!convo) continue;
    // A PICTURE A FRAME STATED IS NOT THE LIST'S TO OVERWRITE, except by a NEWER one. The server
    // names no encrypted picture, so its list says null for a group whose members hold one, and the
    // row it still holds between a frame and its PATCH is the OLDER public picture: either would erase
    // the frame's picture, which then never comes back (the frame is its only carrier). So a row a
    // frame dated (or sealed) yields only to a public picture the list DATES later than its own
    // statement - an older client's set, which the device missed. Undated rows follow the list, as
    // they always did (`groupImage.ts`).
    const nextImage = g.imageMediaId ?? null;
    if (convo.imageAt !== undefined || convo.imageRef) {
      const listAt = typeof g.imageAt === 'number' ? g.imageAt : null;
      const newer = listAt !== null && listAt > (convo.imageAt ?? 0);
      if (nextImage === null || !newer) {
        if (nextImage !== null && (convo.imageMediaId ?? null) !== nextImage) {
          log(
            `[DISCOVERY] the list names a public picture of "${g.groupId.slice(0, 8)}" that is not newer than the dated one this device holds: kept`
          );
        }
        continue;
      }
      log(
        `[DISCOVERY] the list dates a public picture of "${g.groupId.slice(0, 8)}" after the one this device holds: replaced`
      );
    }
    if ((convo.imageMediaId ?? null) !== nextImage) {
      const { imageRef: _sealed, imageAt: _at, ...rest } = convo;
      conversations.set(g.groupId, { ...rest, imageMediaId: nextImage });
      // Persisted, so the next start draws it from the local row rather than waiting for this list.
      if (saveConversation) {
        await saveConversation(g.groupId).catch((e) =>
          log(`[WARN] Group photo persistence failed for ${g.groupId}: ${String(e)}`)
        );
      }
    }
  }
}

/**
 * Exports the user's full backup (conversations + messages + MLS state) as a `.canari` file. In Tauri
 * opens a folder picker; in the browser triggers an anchor download.
 *
 * The file is sealed under THIS DEVICE'S recovery code (`deviceRecoveryCode.ts`): the same code for
 * every backup the device exports, generated at the first one and kept sealed under the device key.
 * It is returned with where it came from, so the surface says whether it is the code the user already
 * holds. `null` when the save was cancelled: a code for a file that does not exist is neither shown
 * nor kept.
 */
export async function exportUserBackup(params: {
  storage: IStorage;
  userId: string;
  deviceKeyB64: string;
  myDeviceId: string;
  log: (msg: string) => void;
}): Promise<{ recoveryCode: string; codeOrigin: RecoveryCodeOrigin } | null> {
  const { storage, userId, deviceKeyB64, myDeviceId, log } = params;
  const mlsStateHex = await exportMlsStateAsHex(userId);
  const code = await deviceRecoveryCode(userId, deviceKeyB64, log);
  const blob = await exportBackup(
    storage,
    userId,
    deviceKeyB64,
    myDeviceId,
    mlsStateHex,
    code.bytes
  );
  const date = new Date().toISOString().split('T')[0];
  const filename = `canari-backup-${userId}-${date}.canari`;

  // One path for both runtimes: `saveBlobAs` owns the split, because an anchor download is a
  // no-op inside the Tauri WebView (no download handler on either mobile platform) and a
  // directory picker is not something Android's SAF offers in the first place.
  const saved = await saveBlobAs(
    new Blob([blob.buffer as ArrayBuffer], { type: 'application/octet-stream' }),
    filename
  );
  log(saved ? `[OK] Backup exported: ${filename}` : '[..] Backup export cancelled');
  if (!saved) return null;
  await keepDeviceRecoveryCode(userId, code, deviceKeyB64);
  clearBackupOwedAfterKeyMove(userId);
  return { recoveryCode: formatRecoveryCode(code.bytes), codeOrigin: code.origin };
}

/** Imports a `.canari` backup file: decrypts conversations/messages, restores the MLS state if this is the same device, then reloads the conversation list. */
export async function importUserBackup(params: {
  file: File;
  /** The code shown at export; required for a v3 file. */
  recoveryCode?: string;
  deviceKeyB64: string;
  storage: IStorage;
  myDeviceId: string;
  userId: string;
  log: (msg: string) => void;
  /**
   * Rebuilds the conversation map from the store the import just merged into. NEVER preceded by a
   * clear (rows before ratchet, review of #3887): the inbound pipeline keeps running during an
   * import, and a frame whose conversation was missing from the map in between was handled as one
   * the reader had deleted. The restore prunes and re-seeds the map in one synchronous loop, so no
   * conversation is ever absent from it.
   */
  reloadConversations: () => Promise<void>;
}): Promise<{ conversations: number; messages: number; isSameDevice: boolean }> {
  const {
    file,
    recoveryCode,
    deviceKeyB64,
    storage,
    myDeviceId,
    userId,
    log,
    reloadConversations,
  } = params;

  const arrayBuffer = await file.arrayBuffer();
  const {
    data: backup,
    isSameDevice,
    mlsStateUsable,
  } = await importBackup(
    new Uint8Array(arrayBuffer),
    deviceKeyB64,
    storage,
    myDeviceId,
    recoveryCode
  );

  if (isSameDevice) {
    const existingMlsState = await hasMlsState(userId);
    if (backup.mlsState && !existingMlsState && !mlsStateUsable) {
      log('MLS state in the backup is sealed under another key - not restored.');
    } else if (backup.mlsState && !existingMlsState) {
      // THROUGH THE LATCH: only the tab that owns the account's state writes it, read at the put
      // (`refusesCommitsHere`). The restore is a new lineage (an untagged write): every live client
      // is refused at its next write and reloads onto it.
      const outcome = await saveMlsState(userId, fromHex(backup.mlsState), {
        isEnded: () => false,
        holdsNoLead: () => !mlsGestureHost().runsHere(),
      });
      log(
        outcome === 'written'
          ? 'MLS state restored (same device).'
          : `MLS state NOT restored (${outcome}) - restore it from the tab that owns the session.`
      );
    } else if (existingMlsState) {
      log('Local MLS state preserved (device already active).');
    }
  } else {
    log(
      '[WARNING] New device detected. Conversations are imported as read-only. ' +
        'Reconnect the exporting device to trigger automatic group invitation.'
    );
  }

  // THE IMPORT'S OUTCOME IS THE STORE MERGE ABOVE, which has landed (review of #3887). A restore
  // that fails now - a group list the server did not answer - is the RESTORE's failure: said as
  // such, and caught up by the next restore, which reads the same store. Reported as the import's,
  // it had the reader import again a file that was already in.
  try {
    await reloadConversations();
  } catch (e) {
    const line = `[BACKUP] the backup is imported, but the conversation list could not be restored from it now: ${String(e)} - the next restore shows it`;
    // AT ERROR TOO: `log` is the in-app log ring, a plain line - a failure must accuse.
    console.error(line, e);
    log(line);
  }

  log(
    `[OK] Backup imported: ${backup.conversations.length} conversation(s), ` +
      `${backup.messages.length} message(s).`
  );

  // Returned rather than only logged: the caller has to be able to TELL the user what happened,
  // and the counts and the device verdict are the only facts the sentence needs.
  return {
    conversations: backup.conversations.length,
    messages: backup.messages.length,
    isSameDevice,
  };
}

// In-process guard: prevents the same tab from handling two welcome_requests
// for the same group concurrently (e.g. rapid retries arriving before the
// first one finishes).  Cross-device races are handled by acquireAddLock below.
const welcomeRequestInProgress = new Set<string>();

/** Re-add attempts keyed by `${groupId}:${requesterDeviceId}` within the sliding window. */
const reAddAttempts = new Map<string, { count: number; first: number }>();

/** Maximum re-add attempts for the same device within the window before suspending. */
const MAX_READD_ATTEMPTS = 3;

/** Sliding window duration for the re-add anti-livelock guard. */
const READD_WINDOW_MS = 3 * 60_000;

/**
 * Cooldown after which a freshly-invited device is presumed "still joining".
 * While it runs, further welcome_requests from that device are ignored: its leaf is fresh,
 * not stale, and kicking it would cause UseAfterEviction on send. Must cover Welcome
 * decryption + history bundle ingestion (several seconds).
 */
const WELCOME_COOLDOWN_MS = 30_000;

/**
 * Handles a welcome_request received from a device that wants to join a group.
 *
 * Nominal case: addMember -> sendWelcome -> sendCommit.
 *
 * "Leaf already present" case: if the device was previously in the group
 * (stale, crash, etc.), its leaf node is still in the MLS tree but its
 * local state is lost. In this case:
 *   1. removeMemberDevice (kick the stale leaf)
 *   2. kickStaleDevice (reset server membership to pending)
 *   3. addMember with a fresh KeyPackage -> sendWelcome -> sendCommit
 *
 * IMPORTANT: the unique identifier is (userId, deviceId), not userId alone.
 *
 * Security: refuses to re-add a requester absent from dm_group_members (a removed user).
 * The gateway authenticates the sender but does not check their membership before relaying.
 */
export async function handleWelcomeRequest(params: {
  mlsService: IMlsService;
  userId: string;
  deviceKeyB64: string;
  conversations: Map<string, Conversation>;
  log: (msg: string) => void;
  requesterUserId: string;
  requesterDeviceId: string;
  groupId: string;
  /** Called when the terminal group exists but is not ready yet (Welcome in transit). */
  onNotReady?: (terminalGroupId: string) => void;
  /**
   * A requester whose USER holds no leaf in our tree is a new person, never added on a relayed
   * request (`automaticAdmission`): this asks a member to approve the join instead. A device of a
   * member is never asked about: it is added.
   */
  onJoinApprovalRequested?: (request: JoinApprovalRequest) => void;
}) {
  const {
    mlsService,
    userId,
    deviceKeyB64,
    conversations,
    log,
    requesterUserId,
    requesterDeviceId,
    groupId: requestedGroupId,
    onNotReady,
    onJoinApprovalRequested,
  } = params;

  // Anti-self guard: the gateway broadcasts welcome_requests to ALL devices of the user,
  // including the sender. A device must never handle its own request: it would add itself
  // to the MLS tree and kick its own leaf (self-eviction), leaving the group it just created.
  if (requesterUserId === userId && requesterDeviceId === mlsService.getDeviceId()) {
    log(`[WELCOME_REQ] Request from self (${requesterDeviceId.slice(0, 12)}...) - ignored`);
    return;
  }

  const terminalId = requestedGroupId;
  // A failed read is NOT "not found": it propagates to the entrance, which reports it as a
  // FAILED line (`welcomeRequestQueue`) - the requester re-asks every 60 s.
  const terminalMeta = await mlsService.getGroupMeta(requestedGroupId);

  // Group not found on server.
  if (!terminalMeta) {
    log(`[WELCOME_REQ] Group ${requestedGroupId.slice(0, 8)}... not found - refusing`);
    return;
  }

  // Group is deleted - refuse to invite into a dead group.
  if (terminalMeta.deletedAt) {
    log(`[WELCOME_REQ] Group ${requestedGroupId.slice(0, 8)}... deleted - refusing`);
    return;
  }

  const groupId = terminalId;

  // ── Membership guard (security) ─────────────────────────────────────────────
  // The gateway authenticates the sender (no spoofing) but relays the request without checking
  // membership; we must therefore refuse here to re-add a REMOVED user. The source of truth is
  // dm_group_members (user-level): a removed user no longer has a row, whereas a legitimate
  // invited/pending user has one BEFORE emitting any welcome_request (addGroupMember /
  // acceptGroupInvite create it first). We cannot gate on group:members / the MLS tree: the very
  // purpose of a welcome_request is to serve someone absent from routing (lost WASM state).
  // Fail-closed: if the list is unavailable (network), refuse - the requester retries (60s cadence)
  // and another peer can honor it. Never re-add on doubt.
  const userMembers = await mlsService.getGroupUserMembers(groupId).catch((e: unknown) => {
    swallowed('[WELCOME_REQ]', 'member list read (the request is refused)', 'w', routineFailure)(e);
    return null;
  });
  if (userMembers === null) {
    log(
      `[WELCOME_REQ] Members of ${groupId.slice(0, 8)}… unavailable - refused (requester will retry)`
    );
    return;
  }
  if (!userMembers.some((m) => m.userId === requesterUserId)) {
    log(
      `[WELCOME_REQ] ${requesterUserId} not a member of ${groupId.slice(0, 8)}… (removed) - re-add refused`
    );
    return;
  }

  // Defence in depth: verify we have a ready conversation for this terminal group.
  // If this device is not yet in the terminal group (Welcome in transit or initial sync
  // not complete), signal via onNotReady so the caller defers and retries.
  if (conversations.get(groupId)?.lifecycle !== 'active') {
    log(`[WELCOME_REQ] No ready conversation for ${groupId.slice(0, 8)}... - deferring`);
    onNotReady?.(groupId);
    return;
  }

  // ── Admission guard (security) ──────────────────────────────────────────────
  // The roster guard above reads the server, and so does everything that brought this request
  // here. Whether the requester is a MEMBER is read from our own tree: a new person is brought in by
  // a member's gesture, never by a relayed request (`automaticAdmission`).
  // A SEAT FLAGGED AS AN ASK IS NEVER AN AUTOMATIC ADD, nor a person's ask for a member
  // ({@link admissionOfSeat}).
  const seat = userMembers.find((m) => m.userId === requesterUserId);
  const admission = await admissionOfSeat({
    mlsService,
    groupId,
    userId: requesterUserId,
    awaitingAdmission: seat?.awaitingAdmission,
    tag: '[WELCOME_REQ]',
    log,
  });
  if (admission === 'unreadable' || admission === 'ask-for-a-member') return;
  if (admission === 'newcomer') {
    await askAMemberToAdmit(
      conversations,
      {
        groupId,
        requesterUserId,
        requesterDeviceId,
        ...(seat?.askId ? { askId: seat.askId } : {}),
      },
      seat?.awaitingAdmission === true
        ? LINK_ASK
        : {
            kind: 'seat',
            confirmedTree: () =>
              readConfirmedTree(mlsService, groupId, userId, '[WELCOME_REQ]', () => false),
          },
      '[WELCOME_REQ]',
      log,
      onJoinApprovalRequested
    );
    return;
  }

  // Guard in-process: prevents two concurrent handles for the same group
  // in the same tab (rapid retries arrive before the first one finishes)
  if (welcomeRequestInProgress.has(groupId)) {
    log(`[WELCOME_REQ] Already in progress for ${groupId} - skip`);
    return;
  }
  welcomeRequestInProgress.add(groupId);

  // THE ADD LOCK IS TAKEN ONCE AN ADD IS DECIDED, never for the checks that answer without one
  // (the cooldown, a refused device, the anti-livelock limit): those are local reads, and a lock
  // held for them refuses another device's real Add - an invitation included - in that second
  // (`docs/wiki/frontend/modules/chat-new-conversations.md`).
  // It is taken BEFORE the requester's package is claimed, so a refused lock spends none.
  let lockHeld = false;

  // The package the Add or the replace is built from, kept for the catch: a duplicate key is
  // attributed by asking which leaf carries THIS package's key (`duplicateKeyHolder`).
  let packageSent: Uint8Array | null = null;
  try {
    const attemptKey = `${groupId}:${requesterDeviceId}`;
    const now = Date.now();

    // Post-Welcome cooldown: if we sent a Welcome to this device recently, it is almost
    // certainly still processing it (decryption + history bundle take several seconds).
    // Kicking now would evict a freshly-added leaf -> the invitee falls into
    // UseAfterEviction on send. Let it finish joining. WHICHEVER PATH SENT IT - a creation fan-out,
    // a pending invitation or an admission as much as an earlier welcome_request (`welcomeSent`).
    const lastWelcome = welcomeSentAt(groupId, requesterDeviceId);
    if (lastWelcome && now - lastWelcome < WELCOME_COOLDOWN_MS) {
      log(
        `[WELCOME_REQ] ${requesterDeviceId.slice(0, 12)}... Welcome sent ${Math.round((now - lastWelcome) / 1000)}s ago - still joining, skip`
      );
      return;
    }

    // A requester this device refused for a changed key is not fetched again, and is told by the
    // line what lifts it (`refusedDevices.ts`). Before the anti-livelock count: it is not an attempt.
    const ownDevice = { userId, deviceId: mlsService.getDeviceId() };
    if (await isRefusedDevice(ownDevice, requesterUserId, requesterDeviceId, mlsService)) {
      reportRefusedDeviceSkipped('[WELCOME_REQ]', groupId, requesterUserId, requesterDeviceId);
      return;
    }

    // Anti-livelock guard: limits repeated re-adds of the same device within a sliding
    // window. If the invitee loops (their published KeyPackages are orphaned from their
    // private key -> NoMatchingKeyPackage client-side), re-adding is pointless and would
    // saturate the server (Welcome + history bundle each round). The fix is client-side
    // (republish); here we simply stop looping.
    const prev = reAddAttempts.get(attemptKey);
    const attempt = prev && now - prev.first < READD_WINDOW_MS ? prev : { count: 0, first: now };
    if (attempt.count + 1 > MAX_READD_ATTEMPTS) {
      log(
        `[WELCOME_REQ] ${requesterDeviceId.slice(0, 12)}... re-added ${attempt.count}x in vain on ${groupId.slice(0, 8)}... - re-add suspended (fix needed client-side)`
      );
      return;
    }

    // The Add is decided: the lock now (see above). A refusal is another device's Add in progress
    // - this request is not counted as an attempt, and the requester asks again by itself.
    lockHeld = await mlsService.acquireAddLock(groupId).catch(() => false);
    if (!lockHeld) {
      log(`[WELCOME_REQ] Lock busy for ${groupId} - another device in progress, skip`);
      return;
    }
    attempt.count += 1;
    reAddAttempts.set(attemptKey, attempt);

    // Fetch a fresh KeyPackage for the requesting device.
    // If absent: the device has not yet published its KP -> cannot invite it.
    // Causality is guaranteed upstream: syncConnectionAfterWsOpen does not send a
    // welcome_request until generateKeyPackage has succeeded.
    // ONE DEVICE IS ASKED, NOT THE ACCOUNT: the user's device list claims a one-time package from
    // every device of theirs, and this answer uses one (see the pending sweep above, and
    // `docs/wiki/protocols/key-package-pool.md` for the production night that measured it).
    const answer = await mlsService.fetchDeviceKeyPackage(requesterUserId, requesterDeviceId);
    if (answer.kind !== 'package') {
      // Aborting either way - this path never retires anything - but the line says WHICH, because
      // "the server was unreachable" and "this device has nothing usable" send a reader looking
      // in two different places, and they were one sentence until 2026-09-16.
      log(
        answer.kind === 'unanswered'
          ? `[WELCOME_REQ] No KeyPackage answer for ${requesterDeviceId} (${answer.detail}) - aborting`
          : `[WELCOME_REQ] No KeyPackage for ${requesterDeviceId} (${answer.reason}) - aborting`
      );
      return;
    }
    const targetDevice: DeviceKeyPackage = answer.device;

    // ── Check if the device's leaf is already in the MLS tree ────────────
    // This device does not judge whether the requester still needs the Add: the commit gate does,
    // from the requester's seat under the seat lock, and refuses a redundant one whole
    // (`admit_redundant`, handled in the catch below) - an `active` seat, or one whose admission's
    // Welcome is still queued. What reaches the gate from here is a replace when the leaf is in our
    // tree (remove + add, ONE commit): the device consumed its Welcome without joining, or it was
    // never stored.
    // Read the TREE, not the routing table - see `leafIsInLocalTree`. This decides a REMOVAL, and the
    // Rustdoc on `member_identities` is explicit that a decision to remove a leaf reads the tree.
    // `=== true` keeps the old fall-through: on an unreadable tree the Add is still attempted.
    const leafPresent = await leafIsInLocalTree({
      mlsService,
      groupId,
      userId: requesterUserId,
      deviceId: requesterDeviceId,
      tag: '[WELCOME_REQ]',
      log,
    });
    if (leafPresent === true) {
      // THE REPLACEMENT IS VETTED BEFORE THE LEAF IT REPLACES IS REMOVED. A device that lost its
      // state comes back under the same id with a NEW signature key, and nothing proves that key
      // is the device's (the old one went with the state): the replace would refuse it, so it is
      // refused here, with its typed cause, and nothing is staged.
      const verdict = await mlsService.vetKeyPackage(
        targetDevice.keyPackage,
        requesterUserId,
        requesterDeviceId
      );
      if (!verdictAdmits(verdict)) {
        if (isDeviceTrustRefusal(verdict)) {
          const refusal = new DeviceTrustRefusedError(verdict, requesterUserId, requesterDeviceId);
          reportDeviceTrustRefusal('[WELCOME_REQ]', groupId, refusal);
          await recordRefusedDevice(ownDevice, refusal, mlsService);
        } else {
          log(
            `[WELCOME_REQ] KeyPackage for ${requesterDeviceId.slice(0, 12)}... refused (${verdict}) - no kick, no re-add`
          );
        }
        return;
      }
      // WHICH OF THE TWO CAUSES THIS REPAIRS, said from where it is already known: a Welcome this
      // session sent to the device long enough ago to be past the cooldown means the device lost
      // or failed to process it; none sent here means the leaf came from another path or session.
      log(
        `[WELCOME_REQ] ${requesterDeviceId.slice(0, 12)}... leaf in MLS tree - remove + re-add in one commit (` +
          (lastWelcome
            ? `last Welcome sent here ${Math.round((now - lastWelcome) / 1000)}s ago`
            : 'no Welcome sent from here this session') +
          ')'
      );
    }

    // ── Add (or replace) the device in the MLS group (staged transaction, C7-A) ─────
    // Stage, validate the epoch server-side, then merge + broadcast on accept (excluding the inviter
    // self and the invitee) or roll back on reject. A rejected commit throws WITHOUT advancing the
    // local epoch (no fork) and is handled by the outer catch as a retryable failure; the Welcome is
    // only sent once the commit is accepted. [[C7]]
    //
    // A LEAF STILL IN THE TREE IS REPLACED IN ONE COMMIT, never kicked then re-added: no epoch has
    // the device out of the tree, so the repair is no departure (`removalEpochs`) and the server
    // cannot steer an honest member into a two-commit shape that would read as one.
    const invitee = {
      keyPackage: targetDevice.keyPackage,
      userId: requesterUserId,
      deviceId: requesterDeviceId,
    };
    packageSent = invitee.keyPackage;
    const exclude = [`${requesterUserId}:${requesterDeviceId}`];
    let result: OneDeviceAddResult;
    if (leafPresent === true) {
      result = await mlsService.replaceMember(groupId, invitee, exclude);
    } else {
      try {
        result = await mlsService.addMember(groupId, invitee, exclude);
      } catch (e) {
        // A DUPLICATE SIGNATURE KEY: the Add met a leaf already carrying this key. The tree is
        // asked WHOSE leaf carries it. This identity's (the first read was unreadable, or the leaf
        // arrived since), and it is the repair above, in ONE commit - never a kick and a re-add,
        // which left the device out of the group for an epoch. Any other leaf, and nothing is
        // replaced or removed (`reportDuplicateKeyNotRepaired`).
        if (!String(e).includes('DuplicateSignatur')) throw e;
        const found = await duplicateKeyHolder({
          mlsService,
          groupId,
          keyPackage: invitee.keyPackage,
          userId: requesterUserId,
          deviceId: requesterDeviceId,
          tag: '[WELCOME_REQ]',
          log,
        });
        if (found.kind !== 'this') {
          reportDuplicateKeyNotRepaired('[WELCOME_REQ]', groupId, exclude[0], found);
          return;
        }
        log(
          `[WELCOME_REQ] ${requesterDeviceId.slice(0, 12)}... leaf in MLS tree - remove + re-add in one commit (found by a duplicate key)`
        );
        result = await mlsService.replaceMember(groupId, invitee, exclude);
      }
    }
    // The commit merged but the gate did not admit the requester (revoked while this was in flight):
    // the state is saved, and no member, Welcome or history follows (`OneDeviceAddResult`).
    if (result.notAdmitted) {
      log(
        `[WELCOME_REQ] ${requesterDeviceId.slice(0, 12)}... was not admitted by the commit gate (${result.notAdmitted}) in ${groupId} - no Welcome`
      );
      await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, log);
      return;
    }
    // NOT ADMITTED: the commit admitted them, and the server holds no seat for them now - a
    // departure since the merge, whose own Remove takes the leaf. No Welcome, no history.
    try {
      await mlsService.registerMember(groupId, requesterUserId);
    } catch (e) {
      if (!(e instanceof MemberNotAdmittedError)) throw e;
      log(
        `[WELCOME_REQ] [WARN] ${requesterUserId} holds no seat after the accepted Add of ${requesterDeviceId.slice(0, 12)}... in ${groupId.slice(0, 8)}... (a departure since) - Welcome withheld`
      );
      return;
    }

    // Send the Welcome + post-merge ratchet tree to the requesting device.
    if (result.welcome) {
      await mlsService.sendWelcome(
        result.welcome,
        requesterUserId,
        groupId,
        requesterDeviceId,
        result.ratchetTree
      );
      log(`[WELCOME_REQ] Welcome -> ${requesterUserId}:${requesterDeviceId} for ${groupId}`);
    }

    // Save MLS state after the merged commit (crash-safety). The history goes to the requester as
    // the join push that follows the Welcome's delivery itself (`joinPush.ts`). [[C8]]
    await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, log);
  } catch (e) {
    if (e instanceof DeviceTrustRefusedError) {
      reportDeviceTrustRefusal('[WELCOME_REQ]', groupId, e);
      await recordRefusedDevice({ userId, deviceId: mlsService.getDeviceId() }, e, mlsService);
      return;
    }
    if (e instanceof KeyPackageLacksConversationKindError) {
      log(
        `[WELCOME_REQ] ${requesterDeviceId.slice(0, 12)}... refused: its KeyPackage predates the conversation-kind type - no kick, no re-add`
      );
      return;
    }
    // THE GATE REFUSED TO ADMIT THE REQUESTER (`admit_refused`): nothing advanced, nobody got a
    // leaf, and this request is not answered - only a member's Add brings the person back.
    if (refusedAdmits(e) !== null) {
      log(
        `[WELCOME_REQ] ${requesterDeviceId.slice(0, 12)}... refused: the server does not admit ${requesterUserId} in ${groupId.slice(0, 8)}... - nothing committed`
      );
      return;
    }
    // THE ASK WAS ALREADY ANSWERED (`admit_redundant`): the device's seat holds what this Add would
    // give - it joined, or its Welcome is queued for it. The server judged it from durable state;
    // this ask is typically a copy stored before the device was admitted and drained here later.
    // Nothing advanced, and the ask is DROPPED here - never rebuilt, never retried.
    if (isRedundantAdmit(e)) {
      log(
        `[WELCOME_REQ] ${requesterDeviceId.slice(0, 12)}... in ${groupId.slice(0, 8)}... already answered (its seat holds the join or a queued Welcome) - ask dropped, nothing committed`
      );
      return;
    }
    const errStr = String(e);

    if (errStr.includes('ALREADY_MEMBER')) {
      // Device already a member: request fulfilled (will join via queued Welcome).
      log(
        `[WELCOME_REQ] ${requesterDeviceId} already a member of ${groupId.slice(0, 8)}... - skip`
      );
    } else if (errStr.includes('DuplicateSignatur')) {
      // Reached only from a REPLACE: it removed every leaf of this identity in the same commit, so a
      // leaf still carrying the key is another identity's - named from the tree, not assumed.
      const found: DuplicateKeyHolder = packageSent
        ? await duplicateKeyHolder({
            mlsService,
            groupId,
            keyPackage: packageSent,
            userId: requesterUserId,
            deviceId: requesterDeviceId,
            tag: '[WELCOME_REQ]',
            log,
          })
        : { kind: 'unreadable' };
      reportDuplicateKeyNotRepaired(
        '[WELCOME_REQ]',
        groupId,
        `${requesterUserId}:${requesterDeviceId}`,
        found
      );
    } else {
      log(`[WELCOME_REQ] Error for ${requesterDeviceId}: ${errStr.slice(0, 100)}`);
    }
  } finally {
    if (lockHeld) {
      await mlsService
        .releaseAddLock(groupId)
        .catch(
          logSwallowed(log, `[ADD_LOCK] release for ${groupId} failed (it expires on its own)`)
        );
    }
    welcomeRequestInProgress.delete(groupId);
  }
}

/**
 * How long the elected responder waits for the MLS half of a solicitation.
 *
 * The two halves travel by different transports - the election over the WebSocket, the probe inside
 * MLS - and nothing orders them, so the responder has to wait for an EVENT rather than guess a
 * delay. The bound on that wait is the one duration a probe already has: beyond `DIGEST_TTL_MS` it
 * describes a store that has moved and would be refused anyway.
 *
 * Reaching it is not a tuning question. It means the MLS frame never arrived, and the answer to that
 * is silence: the requester asks again on its next edge, which costs one small frame, where
 * answering a device that named nothing means dumping a whole store on a peer that may need none of
 * it. That fallback is what this rework removed.
 */
const HISTORY_PROBE_WAIT_MS = DIGEST_TTL_MS;

/**
 * Handles an incoming history_request: a device asks whether it holds the same history as us, and
 * for whatever it turns out to be missing. We are already co-members (it is in the MLS tree), so we
 * only resend messages re-encrypted at the current epoch - no re-add, no commit. Guarded to active
 * members holding the group locally; the delivery service already picks a single online responder,
 * so no throttle is needed here.
 *
 * **THE ANSWER DEPENDS ON WHICH PROBE ARRIVES**, and there are three:
 *
 * - `state` - a 64-bit key over the asker's window. We compute ours over the SAME window and, when
 *   they match, say NOTHING AT ALL. That is the common case on every connection of every device,
 *   and it costs one frame and no store read on either side. When they differ we ask for a digest
 *   and the exchange continues below;
 * - `digest` - the hierarchical manifest, either as the second leg of the above or from a device
 *   that went straight to it. We diff it against our store and send what it lacks;
 * - `range` - scrollback, a bounded page below what the asker holds.
 *
 * **We answer from a settled store.** `waitForMessageQueueIdle` is awaited first because an
 * external-commit self-join lands the requester one epoch ahead of a peer that has not yet applied
 * its commit, and a bundle re-encrypted at the old epoch is undecryptable to it and wasted. The
 * requester used to compensate with a 2.5 s pause before asking - a delay standing in for an
 * ordering neither side could observe. The ordering IS observable, on this side, and this is it.
 *
 * Because the diff is symmetric, the same exchange also tells US what the requester has and we do
 * not, so one solicitation repairs both devices instead of pushing history one way.
 */
export async function handleHistoryRequest(params: {
  mlsService: IMlsService;
  storage: IStorage | null;
  deviceKeyB64: string;
  conversations: Map<string, Conversation>;
  log: (msg: string) => void;
  requesterUserId: string;
  /** The requesting DEVICE - a user with several devices must be answered on the right one. */
  requesterDeviceId: string;
  /** OUR user id - the responder's, not the requester's. */
  selfUserId: string;
  groupId: string;
  /** Overridable for tests only. */
  probeWaitMs?: number;
}): Promise<void> {
  const {
    mlsService,
    storage,
    deviceKeyB64,
    conversations,
    log,
    requesterUserId,
    requesterDeviceId,
    selfUserId,
    groupId,
    probeWaitMs = HISTORY_PROBE_WAIT_MS,
  } = params;
  const short = groupId.slice(0, 8);
  if (!holdsGroupState(mlsService, groupId)) {
    log(`[HISTORY_REQ] ${short}... not local - cannot serve history, skip`);
    return;
  }
  if (conversations.get(groupId)?.lifecycle !== 'active') {
    log(`[HISTORY_REQ] ${short}... not active locally - skip`);
    return;
  }

  const deps = { storage, deviceKeyB64, mlsService, log };
  const requesterIdentity = digestIdentity(requesterUserId, requesterDeviceId);
  const selfIdentity = digestIdentity(selfUserId, mlsService.getDeviceId());

  // WHEN THE ELECTION REACHED US, taken before any await. Every probe older than this belongs to an
  // earlier ask - this device stores every probe it can decrypt, elected or not - and answering with
  // one would compare against a state key up to `DIGEST_TTL_MS` old. See `awaitProbe`.
  //
  // The asker ORDERS the two - `reconcileGroup` awaits the election's HTTP response before sending
  // the probe, and the server publishes the election before answering that request - so a probe for
  // THIS ask should postdate this line. `awaitProbe` treats that as a preference and not a rule: if
  // the order is ever broken it waits, then uses the older probe anyway rather than going silent.
  const electedAt = Date.now();

  // Answer from a settled store, not from one still being written - see the note above.
  // `null`: this leg is already deferred past the drain by `answerAfterMailboxDrained` and owns no
  // catch-up session, so a session open on this group belongs to somebody else and will close.
  await mlsService
    .waitForMessageQueueIdle('history request answer', null)
    .catch(logSwallowed(log, '[HISTORY_REQ] queue-idle wait failed - answering anyway'));

  let probe = await awaitProbe(groupId, requesterIdentity, probeWaitMs, electedAt);
  if (!probe) {
    log(`[HISTORY_REQ] no probe from ${requesterIdentity} for ${short}... - nothing to answer`);
    return;
  }

  /**
   * Our coverage, stated to this asker - the shared one bound to this exchange.
   *
   * Awaited at every point this device ANSWERS and at none where it stays silent, which is what
   * makes it read as the end of an answer rather than as one.
   */
  const ourCoverage = (since: number): Promise<void> =>
    stateOurCoverage({ groupId, selfIdentity, requesterIdentity, since, deps });

  if (probe.kind === 'range') {
    await sendHistoryRangeBundle(groupId, deps, {
      to: requesterIdentity,
      before: probe.before,
      limit: probe.limit,
      since: probe.since,
      requestId: probe.requestId,
      seal: { answerKey: probe.answerKey, answerer: selfIdentity },
    }).catch((e) => log(`[HISTORY_RANGE] Answer failed for ${short}...: ${String(e)}`));
    await ourCoverage(probe.since);
    return;
  }

  if (probe.kind === 'state') {
    // OUR key over THE ASKER'S window. Computing it over our own would compare two different
    // questions and never match, which is why `since` is stated by the asker and obeyed here.
    const ours = await historyStateKeyWithInputsFor(groupId, probe.since, deps, probe.unentitled);
    const ourKey = ours?.key ?? null;
    if (ours === null || ourKey === null) {
      // A read that FAILED proves nothing about the group. Staying silent lets the requester ask
      // another member on its next edge.
      log(`[HISTORY_REQ] ${short}... store unreadable - staying silent so another member answers`);
      return;
    }
    if (ourKey === probe.key) {
      log(
        `[HISTORY_REQ] ${short}... same state as ${requesterIdentity} (${ourKey}) - nothing to do`
      );
      // AND AGREEMENT IS NOT A REPAIR for an asker that holds frames it cannot read. Two members can
      // hold the same gap while a third holds the messages: HEAL-repair healed one run in three
      // because the walk stopped here. So that asker is TOLD, and elects another member - see
      // `noteCannotRepair`. The answer replaces the coverage statement below rather than adding one.
      if (probe.incomplete) {
        await stateWeCannotRepair({
          groupId,
          selfIdentity,
          requesterIdentity,
          since: probe.since,
          deps,
        });
        return;
      }
      // AGREEMENT IS NOT COMPLETENESS, and this is the one case where nothing else would say so. Two
      // devices can hold exactly the same messages over the asker's window and both be missing the
      // years below OUR window - the key is computed over what each store holds, so it agrees
      // happily. Stating our coverage here is what lets the asker go and ask a member with a longer
      // memory instead of reading a match as "I am complete".
      await ourCoverage(probe.since);
      return;
    }

    // Same rule for the second leg, dated from OUR request rather than from the election: a digest
    // that predates the request cannot be an answer to it.
    // THE SECOND LEG DOES NOT WAIT, AND THERE IS NOTHING LEFT FOR IT TO WAIT FOR.
    //
    // It used to send this request and then block on `awaitProbe` for `DIGEST_TTL_MS`, ending the
    // exchange if the digest was late. That deadline cost three messages permanently on 2026-09-05:
    // the asker answers only once its own mailbox has drained, and a device that has just rejoined
    // an account is applying every group's external join at once - 67 s against a 60 s wait.
    //
    // The digest needs no continuation because it needs no memory: it carries the manifest and the
    // window, our store carries the rest. So the solicitation is recorded and this leg ENDS. The
    // frame is answered wherever it lands, by `systemMessageHandler` - one road instead of two, and
    // no line claiming an exchange failed while the repair was still on its way. On a device joining
    // twenty-five groups the old wait produced nine such lines per enrolment and repaired every one
    // of them seconds later.
    //
    // NOTHING IS LOGGED HERE. `[HISTORY_STATE] Keys differ ... asked <them> to describe` is written
    // one branch above by this same device, and the outcome arrives as `diff with <them>: N to send`
    // - one ask, one answer, per group. A third line saying the ask was made was pure duplication,
    // and on a device joining twenty-nine groups it was twenty-nine of them.
    noteDigestSolicited(groupId, requesterIdentity);
    await sendHistoryDigestRequest(
      groupId,
      { from: selfIdentity, to: requesterIdentity },
      deps,
      `ours ${ourKey} vs theirs ${probe.key}; ours over ${ours.inputs}`
    );
    return;
  }

  const { digest, since, requestId, answerKey, incomplete, register } = probe;
  await answerHistoryDigest({
    groupId,
    requesterIdentity,
    selfIdentity,
    digest,
    since,
    requestId,
    answerKey,
    incomplete,
    register: register === true,
    deps,
  });
}
