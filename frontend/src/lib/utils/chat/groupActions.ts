import { DELIVERY, addressedHistoryAnswer } from '$lib/mls-client/frameDelivery';
import { refusalStatus } from '$lib/utils/apiRefusal';
import { clearKindRewriteRefused } from './kindRewriteRefused.svelte';
import { AddressedUnsupportedError } from '$lib/mls-client/mlsDeliveryApi';
import { persistMlsStructuralCheckpoint } from '$lib/mls-client/mlsStatePersisterRegistry';
import type { IMlsService } from '$lib/mlsService';
import type { IStorage, StoredMessage } from '$lib/db';
import type { ReadWatermarks } from '$lib/types';
import type { Conversation } from '$lib/types';
import { encodeAppMessage, mkSystem } from '$lib/proto/codec';
import { pinEntries } from '$lib/stores/pinStore.svelte';
import {
  nicknameEntries,
  type NicknameWireEntry,
} from '$lib/utils/users/conversationNicknames.svelte';
import { buildUserGroupSyncIndex, isGroupEligibleForMlsRecovery } from './groupSyncEligibility';
import { dropGroupState } from './dropGroupState';
import { forgetGroupReconciliation } from './historyReconcile';
import { clearGroupNotReady } from './notReadyRegistry';
import { historyRangeStart, isWithinHistoryRange } from './historyWindow';
import { cachedHistoryStateKeyWithInputs, encodeUnentitledWindows } from './historyStateKey';
import type { ExclusionWindow } from '$lib/mls-client/mlsDeliveryApi';
import { sendVisibleNotice, type OwnNotice, type SentNotice } from './visibleNotices';
import { serverTimeSeen } from './serverClock';
import { readOwnWithheldWindows, readerHistorySelection } from './historyEntitlement';
import { mintHistoryRequestId, noteHistoryAsk } from './historyAddressing';
import {
  HISTORY_GRANT_ASK_EVENT,
  HISTORY_GRANT_EVENT,
  historyGrantPayload,
  mintGrantId,
  noteIssuedGrant,
  type HistoryGrant,
} from './historyGrant';
import {
  endSpentRegisterAsks,
  isRegisterOwed,
  noteRegisterAsked,
  registerNeverTaken,
} from './registerOwed';
import {
  historySealAad,
  mintHistoryAnswerKey,
  sealHistoryContent,
  type HistoryAnswerKey,
} from '$lib/crypto/historySeal';
import { canonicalUserId, treeHoldsUser, userIdOfLeaf } from '$lib/mls-client/leafIdentity';
import { digestIdentity } from './historyDigestRendezvous';
import {
  buildHistoryDigest,
  chunkIds,
  type HistoryDigest,
  type HistoryEntry,
} from './historyManifest';
import { holdsGroupState } from './groupUsability';
import { groupSkippedByReason, type SkippedDevice } from '$lib/mls-client/skippedKeyPackage';
import { isDeviceTrustRefusal } from '$lib/mls-client/deviceTrust';
import { rebuildableRefusal } from '$lib/mls-client/CommitRefusedError';
import {
  CommitOutcomeUnknownError,
  FollowerTabCommitError,
} from '$lib/mls-client/commitSubmission';
import { readConfirmedTree } from './confirmedTree';
import { anyHistoryWithheldIn, historyWithheldCause } from './historyWithheld';
import { MemberRemovalNotCommittedError } from './memberRemovalError';
import { isFrameFateUnknown, sendFrameFromThisTab } from '$lib/mls-client/frameFromAnyTab';
import { classifyOutgoingSendError } from '$lib/mls-client/mlsSendError';
import type { AnswerSender } from './serverGroupConversation';
import {
  GROUP_NAME_REFUSAL_TEXT,
  GroupRenameRefusedError,
  readRenameFrame,
  type PendingRename,
  restatedGroupName,
  type DatedGroupName,
  type NameStatementOutcome,
  type OwnNameStatement,
} from './groupName';
import {
  GROUP_IMAGE_REFUSAL_TEXT,
  groupImageFramePayload,
  readGroupImageFrame,
  restatedGroupImage,
  type DatedGroupImage,
  type GroupImageRef,
} from './groupImage';
import { conversationRowWritesSettled } from './conversationRowWrites';
import { announceGroupRemoved } from './groupFollowers';
import { mlsGestureHost } from '$lib/mls-client/mlsGestureHost';

/**
 * The trust refusals this session already reported, as `deviceId|reason` - a sweep re-derives the
 * same refusal at every pass, and an error repeated at each one is a line its reader learns to skip.
 */
const reportedSkippedRefusals = new Set<string>();

/** Test seam: forgets which skipped-package refusals were already reported. */
export function resetReportedSkippedRefusals(): void {
  reportedSkippedRefusals.clear();
}

/**
 * Reports (log + `console.warn`) devices skipped by `addMembersBulk` because their KeyPackage
 * was invalid/unreadable. Without this, a skipped device would vanish silently: never invited,
 * never retried. Last-resort vs one-time is NOT knowable here (the `LastResort` extension is
 * unreadable until a package validates); the server's `[KP] one-time pool EMPTY` line is its witness.
 * The remedy (republish a fresh KeyPackage then re-add) is deferred;
 * here we at least ensure visibility. [[C5]]
 *
 * @param tag Log prefix of the caller (e.g. `[ADD]`, `[SYNC]`, `[GROUP]`, `[REBOOT]`).
 */
export function warnSkippedKeyPackages(
  skipped: readonly SkippedDevice[],
  groupId: string,
  tag: string,
  log: (msg: string) => void
): void {
  if (skipped.length === 0) return;
  // ONE LINE PER CAUSE: an expired package (wait for its owner to reconnect) and a bad signature
  // (a defect) want opposite fixes, and a count collapsed them.
  for (const { reason, deviceIds } of groupSkippedByReason(skipped)) {
    // A REFUSED IDENTITY OR KEY IS NOT A STALE PACKAGE: republishing cannot lift it, because the
    // package named another device or a key this device never pinned for it (`deviceTrust.ts`).
    if (isDeviceTrustRefusal(reason)) {
      // Said once per device and reason per session; a repeat goes to `debug`.
      const fresh = deviceIds.filter((id) => !reportedSkippedRefusals.has(`${id}|${reason}`));
      if (fresh.length === 0) {
        console.debug(
          `${tag}[TRUST] KeyPackage ${reason} again for ${deviceIds.join(', ')} on ${groupId} (already reported)`
        );
        continue;
      }
      for (const id of fresh) reportedSkippedRefusals.add(`${id}|${reason}`);
      log(
        `${tag} ${fresh.length} device(s) REFUSED (${reason}): ${fresh.join(', ')} - not invited; nothing proves the package is that device's.`
      );
      console.error(
        `${tag}[TRUST] KeyPackage ${reason} for ${fresh.length} device(s) on ${groupId}:`,
        fresh
      );
      continue;
    }
    log(
      `${tag} ${deviceIds.length} device(s) skipped (KeyPackage ${reason}): ${deviceIds.join(', ')} - not invited, republish a fresh KeyPackage.`
    );
    console.warn(
      `${tag}[C5] KeyPackage ${reason} for ${deviceIds.length} device(s) on ${groupId}:`,
      deviceIds
    );
  }
}

/**
 * Delivers a Welcome to every added device in parallel. Each delivery is an independent
 * HTTP call carrying the same Welcome blob, so ordering is irrelevant for MLS - only the
 * preceding bulk commit must stay unique. Failures are logged per device without
 * aborting the remaining deliveries.
 *
 * @param ownerOf Resolves the owner userId of a device; devices without an owner are skipped.
 * @returns The set of owner userIds with at least one successfully delivered device.
 */
export async function deliverWelcomes(params: {
  mlsService: IMlsService;
  groupId: string;
  bulk: { welcome?: Uint8Array; ratchetTree?: Uint8Array; addedDeviceIds: string[] };
  ownerOf: (deviceId: string) => string | undefined;
  tag: string;
  log: (msg: string) => void;
}): Promise<Set<string>> {
  const { mlsService, groupId, bulk, ownerOf, tag, log } = params;
  const delivered = new Set<string>();
  if (!bulk.welcome) {
    log(`${tag} addMembersBulk returned no welcome (${bulk.addedDeviceIds.length} device(s))`);
    console.warn(`${tag} addMembersBulk returned no welcome`);
    return delivered;
  }
  const welcome = bulk.welcome;
  await Promise.all(
    bulk.addedDeviceIds.map(async (did) => {
      const owner = ownerOf(did);
      if (!owner) {
        // A DEVICE THAT GOT INTO THE COMMIT AND WILL NEVER GET ITS WELCOME, and it used to leave
        // NOTHING behind. The commit has already moved the epoch for everyone, so this device is in
        // the ratchet tree; without a Welcome it can decrypt nothing, and its owner is never added
        // to `delivered`, so `registerMember` never runs for them either - a member the group thinks
        // it has and who holds no key material. The only trace was arithmetic: `[SYNC]
        // bulk.addedDeviceIds` listing N ids and `[OK] Added ... (M user(s) delivered)` with M
        // short, and nobody subtracts two numbers in a log. Every swallowed branch logs.
        log(`${tag} no owner known for ${did} - added to the commit, Welcome NOT sent`);
        return;
      }
      try {
        await mlsService.sendWelcome(welcome, owner, groupId, did, bulk.ratchetTree);
        delivered.add(owner);
        log(`${tag} Welcome -> ${owner}:${did} OK`);
      } catch (e) {
        log(`${tag} Welcome failed -> ${owner}:${did}: ${String(e)}`);
        console.warn(`${tag} sendWelcome failed for ${owner}:${did}:`, e);
      }
    })
  );
  return delivered;
}

/**
 * The users holding an ACTIVE device row in a group - who the delivery service ROUTES to, deduplicated
 * (a user can have multiple devices). Not who is in the group: see {@link fetchGroupRoster}.
 */
export async function fetchUniqueGroupMembers(mlsService: IMlsService, groupId: string) {
  const members = await mlsService.getGroupMembers(groupId);
  return [...new Set(members.map((m) => m.userId))];
}

/**
 * The people IN a group: its user-level roster (`dm_group_members`), less the seats an invitation
 * link opened that no member has admitted yet. What every surface listing members shows (the group
 * panel, its count, the mention picker, a call's avatars).
 *
 * WHY NOT THE ACTIVE DEVICE ROWS ({@link fetchUniqueGroupMembers}): an Add's commit writes its
 * newcomers' device rows `pending`, and only the NEWCOMER's own client turns them `active`, when it
 * opens its Welcome - on its clock, possibly days later. Read right after the Add, that list held
 * whichever invitee happened to be quick, and the panel then offered no way to remove the others.
 * The roster is written by the adder ITSELF (`registerMember`, awaited before the Add returns), and
 * cut first by every removal and every departure, so it is current the moment either gesture ends.
 */
export async function fetchGroupRoster(
  mlsService: Pick<IMlsService, 'getGroupUserMembers'>,
  groupId: string,
  opts?: { fresh?: boolean }
): Promise<string[]> {
  return (await fetchGroupRosterView(mlsService, groupId, opts)).members;
}

/**
 * {@link fetchGroupRoster}'s people, and what the server said of their devices (`deviceState`):
 * `withoutDevice` holds the members with NO device in the group (the panel mutes them, never hides
 * them - owner, 2026-11-19, principle 2), `joining` those whose Add landed and whose Welcome is not
 * opened yet (labelled, not muted). Both are subsets of `members`. A server that predates the field
 * says neither, so nobody is muted by its silence.
 */
export async function fetchGroupRosterView(
  mlsService: Pick<IMlsService, 'getGroupUserMembers'>,
  groupId: string,
  opts?: { fresh?: boolean }
): Promise<{ members: string[]; withoutDevice: string[]; joining: string[] }> {
  const rows = (await mlsService.getGroupUserMembers(groupId, opts)).filter(
    (r) => r.awaitingAdmission !== true
  );
  const named = (state: 'none' | 'joining') => [
    ...new Set(rows.filter((r) => r.deviceState === state).map((r) => r.userId)),
  ];
  return {
    members: [...new Set(rows.map((r) => r.userId))],
    withoutDevice: named('none'),
    joining: named('joining'),
  };
}

/**
 * Deletes an MLS group:
 *  1. Broadcasts "groupDeleted" to all members BEFORE server deletion.
 *  2. Deletes the group server-side (DB + Redis).
 *  3. Forgets the local MLS state.
 *
 * Order 1->2 is critical: deleteGroupOnServer hard-deletes dm_group_members, stripping
 * the server of all routing info. A message sent afterwards would be lost.
 *
 * THE SERVER STEP'S FAILURE LEAVES THIS FUNCTION, and step 2 is the reason DEL-10 kept failing
 * after the mechanism built to fix it shipped. `exitGroupAndCleanup` writes down the owed exit,
 * calls this, and classifies what comes back - a status is an ANSWER, a transport failure is not -
 * and this `try/catch` had already turned "there was no server" into "done", so the classifier
 * never ran and the row it wrote was cleared by the happy path one line later. Measured on prod
 * 2026-08-27: the DELETE left the device, nothing answered it, no `[EXIT]` line was ever logged,
 * both reconnects replayed nothing, and `dm_groups` still held the group as live.
 *
 * The local steps still run unconditionally - a user who cannot leave a group because the network
 * is down would be worse than any of this - so the failure is HELD and rethrown after them rather
 * than aborting them. The only caller owns the decision about what it means.
 */
export async function deleteGroupAndBroadcast(params: {
  mlsService: IMlsService;
  groupId: string;
  userId: string;
  deviceKeyB64: string;
  log?: (msg: string) => void;
  /**
   * `self` for "Mes notes": the server deletes a self group only for a request that says it knows
   * the kind (`?kind=self`, `SELF_CONVERSATION_KIND_UNSTATED` otherwise).
   */
  kind?: 'self';
}): Promise<void> {
  const { mlsService, groupId, userId, log, kind } = params;

  // 1. Notify peers via MLS BEFORE server deletion, and AWAIT ITS ACCEPTANCE (`sendMessage` resolves
  // on the delivery service's answer, not on a queue write). Encryption requires WASM state (group
  // must be local), and routing requires dm_group_members (group must be on server). A failure is
  // lost rather than sent later, for the reason `leaveGroupAndBroadcast` gives: the peers then learn
  // the deletion from the server (a 410 on their next send, the group gone from their next pull).
  if (holdsGroupState(mlsService, groupId)) {
    try {
      // No row of our own: this device drops the conversation below, and our other devices
      // purge it on this frame - no device of ours holds the notice (`sendVisibleNotice`).
      await sendVisibleNotice(mlsService, groupId, 'groupDeleted', { deletedBy: userId });
    } catch (e) {
      if (classifyOutgoingSendError(e) === 'group-deleted') {
        // A 410 is an ANSWER: the server already holds the deletion (a replayed exit, or another
        // device, got there first), so no one is left to notify and nothing went wrong.
        log?.(
          `[DELETE] ${groupId.slice(0, 8)}… already deleted server-side (410 on the notice) - no notice owed`
        );
      } else {
        // ONE emission: `console.warn` is what the exported log records as a W line, so a second
        // `log?.(line)` of the same text only doubled it.
        console.warn(
          `[DELETE] groupDeleted notice for ${groupId.slice(0, 8)}… NOT delivered - deleting without it: ${String(e).slice(0, 120)}`
        );
      }
    }
  }

  // 2. Delete on server. HELD, NEVER SWALLOWED - see this function's doc. A wrapper object rather
  // than a sentinel value, because "no failure" and "a falsy error" must not be the same state.
  let serverExitFailure: { error: unknown } | null = null;
  try {
    if (kind === 'self') await mlsService.deleteGroupOnServer(groupId, 'self');
    else await mlsService.deleteGroupOnServer(groupId);
  } catch (e) {
    serverExitFailure = { error: e };
  }

  // 3. Drop the local state - after sending the message (encryption requires MLS state). Without
  // this, the group stays in the deleter's WASM state and keeps appearing in getLocalGroups(),
  // triggering phantom recovery attempts. The checkpoint is awaited, because the caller is told the
  // conversation is gone and a reload must not bring it back.
  await dropGroupState(mlsService, groupId, {
    reason: 'deleted here',
    checkpoint: 'awaited',
    release: true,
    log,
  });

  // 4. Forget any outstanding reconciliation state for this conversation - per-conversation state
  // may not outlive the conversation, and the group we have just deleted cannot answer anything.
  // NOT part of the drop: every other drop keeps the conversation and expects to re-join it.
  forgetGroupReconciliation(groupId);

  // AND ONLY NOW. Every local step above has run, so the caller gets the failure with the purge
  // already done - which is what lets it keep the owed exit without keeping the conversation.
  if (serverExitFailure) throw serverExitFailure.error;
}

/**
 * What a rename's `groupRenamed` frame came to:
 * - `delivered`: the server answered it - `nameAt` is its acceptance time (`null` when the answer
 *   named none);
 * - `unanswered`: the send got NO ANSWER, so the server may hold the frame or not. Its fate is
 *   UNKNOWN - never a failure, never a rename - and the frame is kept, under the id and `sentAt` it
 *   was minted with, to be re-sent as the SAME frame at the next connection (`PendingRename`).
 */
export type RenameResult =
  | { delivered: { nameAt: number | null } }
  | { unanswered: { messageId: string; sentAt: number; serverSeenAt?: number } };

/**
 * Sends one `groupRenamed` frame minted as `minted` and runs the receivers' check on its answer -
 * the one send path of a rename, the gesture's and the sweep's re-send alike.
 *
 * A SEND WITH NO ANSWER IS NOT A REFUSAL (`isFrameFateUnknown`, classified at the throw): the server
 * did not answer (a transport failure), or the frame was handed to a leader tab that died holding it
 * or failed without saying whether it posted - in both cases the frame may be on the server, routed
 * to every member. It returns `'unanswered'`, and the caller keeps the frame pending. Reading it as
 * "not renamed" split the group: the members took the name, this device told its user it failed.
 * Every OTHER error is a proof the frame was not taken (a status answer, a handover refused before
 * it ran), and is thrown.
 *
 * THE SENDER RUNS THE RECEIVERS' CHECK ON ITS OWN FRAME (`readRenameFrame`): a server time further
 * from the `sentAt` this device signed than every receiver believes - a clock off by more than a day -
 * means no member takes the name, so neither does this device: thrown as a
 * {@link GroupRenameRefusedError}. The NOTICE has gone out by then and is drawn everywhere, this
 * device included ("X renamed the group to Y") while the name stays the same everywhere: the frame
 * cannot be checked before the server has dated it, and every device agrees on what it shows.
 */
async function sendRenameFrame(params: {
  mlsService: IMlsService;
  groupId: string;
  newName: string;
  userId: string;
  deviceKeyB64: string;
  minted: { messageId: string; sentAt: number };
  ownNotice: OwnNotice;
}): Promise<SentNotice | 'unanswered'> {
  const { mlsService, groupId, newName, userId, deviceKeyB64, minted, ownNotice } = params;
  let sent: SentNotice;
  try {
    sent = await sendVisibleNotice(
      mlsService,
      groupId,
      'groupRenamed',
      { newName },
      ownNotice,
      minted
    );
  } catch (e) {
    if (isFrameFateUnknown(e)) {
      console.warn(
        `[GROUP_NAME] groupRenamed frame ${minted.messageId.slice(0, 8)} for ${groupId.slice(0, 8)}… got no answer - its fate is unknown: kept pending, re-sent under the same id at the next connection: ${String(e).slice(0, 120)}`
      );
      return 'unanswered';
    }
    console.error(
      `[GROUP_NAME] groupRenamed frame for ${groupId.slice(0, 8)}… refused - nothing was renamed for the members: ${String(e).slice(0, 120)}`
    );
    throw e;
  } finally {
    // Whatever the send did to the ratchet is checkpointed, delivered or not.
    await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, (line) =>
      console.error(`[GROUP_NAME] rename frame in ${groupId.slice(0, 8)}…: ${line}`)
    );
  }
  if (sent.receivedAt !== null) {
    const own = readRenameFrame(newName, sent.receivedAt, sent.sentAt);
    if ('refused' in own) {
      console.error(
        `[GROUP_NAME] own rename of ${groupId.slice(0, 8)}… refused by the receivers' own check - ${GROUP_NAME_REFUSAL_TEXT[own.refused]} (sentAt ${sent.sentAt}, server ${sent.receivedAt}): no member takes it, so neither does this device (the notice is drawn everywhere all the same)`
      );
      throw new GroupRenameRefusedError(own.refused);
    }
  }
  return sent;
}

/**
 * Renames the group: states the new name to every member in a `groupRenamed` frame, and writes this
 * device's own notice under the frame's id (`sendVisibleNotice`).
 *
 * THE FRAME IS THE RENAME. A member's device dates a group's name by the frame that stated it and
 * never lets the server's undated list override that (`groupName.ts`). A frame the
 * server REFUSED is a failed rename that changed nothing anywhere, thrown to the caller; a frame that
 * got NO ANSWER is `unanswered`, its fate unknown, and kept pending ({@link sendRenameFrame}).
 *
 * THE SERVER NEVER LEARNS THE NAME (sealed names, step 3; principle 1 of docs/principes.md): it used
 * to keep a plaintext copy for builds that read nothing else. Every build above the floor (`1.8.3`)
 * dates its name by the members' frames, so the copy is no longer written - an older build's undated
 * row keeps the name the server last held until a frame reaches it.
 */
export async function renameGroupAndBroadcast(params: {
  mlsService: IMlsService;
  groupId: string;
  newName: string;
  userId: string;
  deviceKeyB64: string;
  /** Where this device writes its own copy of the notice. */
  ownNotice: Omit<OwnNotice, 'actor'>;
}): Promise<RenameResult> {
  const { userId, ownNotice } = params;
  // Read BEFORE the frame is minted: a server time no later than its acceptance (`PendingRename`).
  const seen = serverTimeSeen(userId);
  const minted = { messageId: crypto.randomUUID(), sentAt: Date.now() };
  const sent = await sendRenameFrame({
    ...params,
    minted,
    ownNotice: { ...ownNotice, actor: userId },
  });
  if (sent === 'unanswered') {
    return { unanswered: { ...minted, ...(seen > 0 ? { serverSeenAt: seen } : {}) } };
  }
  return { delivered: { nameAt: sent.receivedAt } };
}

/**
 * What a re-send of a pending rename came to, typed so the sweep decides without reading an error:
 * - `sent`: the server answered it;
 * - `kept`: nothing proves anything about the frame - no answer again (`unanswered`), or this send
 *   was not made (`not-sent`: a handover refused before it ran, a status that is no verdict on the
 *   frame) - so it stays pending. A failed re-send proves something about the RE-SEND only, never
 *   about the first copy;
 * - `refused`: an answer that ends it - this device is no longer a member (`evicted`), the group is
 *   gone (`group-deleted`), or the receivers' bound refuses its server time (`clock`). The first copy
 *   may still have landed, so the sweep keeps it `unconfirmed`, never forgets it.
 */
export type RenameResendOutcome =
  | { sent: SentNotice }
  | { kept: 'unanswered' | 'not-sent' }
  | { refused: 'evicted' | 'group-deleted' | 'clock' };

/**
 * Re-sends a rename whose first send got no answer (`PendingRename`), as the SAME frame: the id and
 * the `sentAt` it was minted with, so a member that already took it draws no second notice and takes
 * the same name again, and the receivers bound its server time by the same signed instant. Run by
 * the connection sweep (`settleNameSync`), which decided the row still waits for it.
 */
export async function resendPendingRename(params: {
  mlsService: IMlsService;
  groupId: string;
  pending: PendingRename;
  userId: string;
  deviceKeyB64: string;
  ownNotice: Omit<OwnNotice, 'actor'>;
}): Promise<RenameResendOutcome> {
  const { groupId, pending, userId, ownNotice } = params;
  try {
    const sent = await sendRenameFrame({
      ...params,
      newName: pending.name,
      minted: { messageId: pending.messageId, sentAt: pending.sentAt },
      ownNotice: { ...ownNotice, actor: userId },
    });
    return sent === 'unanswered' ? { kept: 'unanswered' } : { sent };
  } catch (e) {
    if (e instanceof GroupRenameRefusedError) return { refused: 'clock' };
    const kind = classifyOutgoingSendError(e);
    if (kind === 'evicted' || kind === 'group-deleted') return { refused: kind };
    console.warn(
      `[GROUP_NAME] re-send of rename ${pending.messageId.slice(0, 8)} in ${groupId.slice(0, 8)}… not made (${kind}) - it stays pending: ${String(e).slice(0, 120)}`
    );
    return { kept: 'not-sent' };
  }
}

/**
 * Sends one SILENT `groupNamed` statement - "this group is called `minted.name`" - and runs the
 * receivers' check on its answer (sealed-names.md, step 2). The one send path of a statement: the
 * creation's, the sweep's one-time restatement and its re-send of an unanswered one.
 *
 * SILENT AND DURABLE (`DELIVERY.mutation`): it notifies nobody and draws no notice on any device - a
 * group that is merely being dated was not renamed - while the group's log still hands it to a
 * device that was offline and to the archive replay. It carries a signed `sentAt` like a rename, so
 * every receiver bounds the server's stamp by it ({@link readRenameFrame}), and the sender checks its
 * own answer by the same bound: a statement every member refuses dates nothing here either.
 *
 * Every outcome is a TYPE ({@link NameStatementOutcome}), decided at the throw: no answer
 * (`isFrameFateUnknown`), a refusal that ends it (`classifyOutgoingSendError`: `evicted`,
 * `group-deleted`), the receivers' bound (`clock`), or a send that was not made. An older build
 * acknowledges the unknown event and ignores it, so it keeps reading the server's list.
 */
export async function sendNameStatement(params: {
  mlsService: IMlsService;
  groupId: string;
  userId: string;
  deviceKeyB64: string;
  minted: Omit<OwnNameStatement, 'answered'>;
  /**
   * Set when this statement ANSWERS another (`statementAnswerDue`): the statement's id (`answers` on
   * the wire - an answer is never answered) and the date of the rename whose name it restates
   * (`renameAt`, which orders answers among themselves).
   */
  answer?: { to: string; renameAt: number };
}): Promise<NameStatementOutcome> {
  const { mlsService, groupId, userId, deviceKeyB64, minted, answer } = params;
  const id = `${minted.messageId.slice(0, 8)} in ${groupId.slice(0, 8)}…`;
  console.debug(`[GROUP_NAME] stating the group's name silently: ${id}`);
  const frame = {
    ...mkSystem(
      'groupNamed',
      JSON.stringify({
        name: minted.name,
        ...(answer ? { answers: answer.to, renameAt: answer.renameAt } : {}),
      })
    ),
    messageId: minted.messageId,
    sentAt: minted.sentAt,
  };
  let receivedAt: number | null;
  try {
    ({ receivedAt } = await sendFrameFromThisTab(mlsService, groupId, encodeAppMessage(frame), {
      delivery: 'mutation',
    }));
  } catch (e) {
    if (isFrameFateUnknown(e)) {
      console.warn(
        `[GROUP_NAME] name statement ${id} got no answer - its fate is unknown: kept, re-sent as the same frame at the next connection: ${String(e).slice(0, 120)}`
      );
      return { kept: 'unanswered' };
    }
    const kind = classifyOutgoingSendError(e);
    if (kind === 'evicted' || kind === 'group-deleted') {
      console.warn(`[GROUP_NAME] name statement ${id} refused (${kind}) - not stated`);
      return { refused: kind };
    }
    console.warn(
      `[GROUP_NAME] name statement ${id} not made (${kind}) - stated at a later connection: ${String(e).slice(0, 120)}`
    );
    return { kept: 'not-sent' };
  } finally {
    // Whatever the send did to the ratchet is checkpointed, delivered or not.
    await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, (line) =>
      console.error(`[GROUP_NAME] name statement in ${groupId.slice(0, 8)}…: ${line}`)
    );
  }
  if (receivedAt !== null) {
    const own = readRenameFrame(minted.name, receivedAt, minted.sentAt);
    if ('refused' in own) {
      console.error(
        `[GROUP_NAME] own name statement ${id} refused by the receivers' own check - ${GROUP_NAME_REFUSAL_TEXT[own.refused]} (sentAt ${minted.sentAt}, server ${receivedAt}): no member dates the name by it, so neither does this device`
      );
      return { refused: 'clock' };
    }
  } else {
    console.error(
      `[GROUP_NAME] name statement ${id} delivered, but the server answered no receive time - the members date the name by it, this device cannot and keeps it undated (never stated again from here)`
    );
  }
  return { sent: { receivedAt } };
}

/**
 * {@link sendNameStatement} as an ANSWER, bound to this device: what the connection sweep and the
 * drain after a statement both send an owed answer through (`settleOwedAnswer`).
 */
export function nameAnswerSender(
  mlsService: IMlsService,
  userId: string,
  deviceKeyB64: string
): AnswerSender {
  return (frame, to, groupId) =>
    sendNameStatement({
      mlsService,
      groupId,
      userId,
      deviceKeyB64,
      minted: { name: frame.name, messageId: frame.messageId, sentAt: frame.sentAt },
      answer: { to, renameAt: frame.renameAt },
    });
}

/** An encrypted group picture the device has uploaded: its id and the key material that opens it. */
export type SealedGroupPicture = { mediaId: string; ref: GroupImageRef };

/**
 * Sets the group picture: tells the server the id (an encrypted attachment this device uploaded,
 * which the server never opens), then broadcasts a `groupImageChanged` frame carrying the id AND the
 * key material inside the MLS content, and writes this device's own notice under the frame's id.
 * Pass `picture: null` to remove the photo.
 *
 * THE FRAME IS THE ONLY CARRIER OF THE KEY, so unlike the public picture it replaced (whose members
 * could read the id from the server's list) a frame that is not delivered is a picture nobody else
 * can open: the failure is THROWN, so the person is told and picks it again. The server row it
 * leaves is an id no member can use, replaced by the next attempt.
 *
 * @returns the statement dating the picture on THIS device (the server's acceptance of the frame,
 *   bounded like every member's), or `null` when the answer named no time - the row is then left
 *   undated, as the group name is, and the caller still shows it.
 */
export async function setGroupImageAndBroadcast(params: {
  mlsService: IMlsService;
  groupId: string;
  picture: SealedGroupPicture | null;
  userId: string;
  deviceKeyB64: string;
  /** Where this device writes its own copy of the notice. */
  ownNotice: Omit<OwnNotice, 'actor'>;
}): Promise<DatedGroupImage | null> {
  const { mlsService, groupId, picture, userId, deviceKeyB64, ownNotice } = params;
  const short = groupId.slice(0, 8);
  console.debug(
    `[GROUP_IMAGE] ${picture ? 'setting' : 'removing'} the picture of ${short}… (${picture ? 'sealed' : 'none'})`
  );
  // THE FRAME GOES FIRST, THE ROW FOLLOWS IT (reviewed 2026-12-30): the server row is written only
  // once the frame is delivered, dated by the frame's own server time, and only when newer than the
  // statement it holds - the rule every device orders by - so, for an honest client, the row and the
  // members' picture never name different objects, and a frame that fails leaves the row (and the picture the
  // members still show) untouched.
  const payload = groupImageFramePayload(picture);
  let sent: SentNotice;
  try {
    sent = await sendVisibleNotice(mlsService, groupId, 'groupImageChanged', payload, {
      ...ownNotice,
      actor: userId,
    });
  } finally {
    // Whatever the send did to the ratchet is checkpointed, delivered or not.
    await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64);
  }
  if (sent.receivedAt === null) {
    console.error(
      `[GROUP_IMAGE] the picture frame of ${short}… was delivered but the server answered no receive time - this device keeps it undated, as the members' bound would refuse a guess; the server still dates the row by its own receipt of the frame`
    );
  }
  // The row is stated by naming the frame: the server dates it by its OWN receipt of that frame,
  // never by a time this device names (not even the frame's answer: a lost answer changes nothing).
  await stateGroupImageOnServer({ mlsService, groupId, picture, frame: sent.messageId });
  if (sent.receivedAt === null) return null;
  const own = readGroupImageFrame(payload, sent.receivedAt, sent.sentAt);
  if ('refused' in own) {
    console.error(
      `[GROUP_IMAGE] own picture frame of ${short}… refused by the receivers' own check - ${GROUP_IMAGE_REFUSAL_TEXT[own.refused]}: no member dates the picture by it, so neither does this device`
    );
    return null;
  }
  return own.kept;
}

/**
 * Writes the group row's picture AFTER its frame was delivered ({@link setGroupImageAndBroadcast}).
 * Tried twice; a failure is logged at error and swallowed, never thrown: the members already show
 * the picture, and a toast saying "failed" would be false. What a miss leaves is an object the row
 * does not name (kept, never lost): the next statement replaces the row's older one.
 */
async function stateGroupImageOnServer(params: {
  mlsService: IMlsService;
  groupId: string;
  picture: SealedGroupPicture | null;
  /** The `messageId` of the delivered frame: the server dates the row by its receipt of it. */
  frame: string;
}): Promise<void> {
  const { mlsService, groupId, picture, frame } = params;
  const short = groupId.slice(0, 8);
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await mlsService.setGroupImage(groupId, picture?.mediaId ?? null, {
        sealed: picture !== null,
        frame,
      });
      return;
    } catch (e) {
      // A refusal (400/403: no receipt of that frame, an object that is not ours) is an ANSWER no
      // retry changes; only a transport failure or a 5xx is worth the second try.
      const status = refusalStatus(e);
      const final = status !== null && status >= 400 && status < 500 && status !== 429;
      console.error(
        `[GROUP_IMAGE] the row of ${short}… was not stated after its frame${final ? ` (refused ${status}, not retried)` : ` (attempt ${attempt} of 2)`}: ${String(e).slice(0, 120)}`
      );
      if (final) return;
      continue;
    }
  }
}

/**
 * Sends an MLS system message to notify a membership change, and resolves once the delivery service
 * has ACCEPTED it - `sendMessage` awaits the `POST /api/mls/send` answer itself, it is not the
 * durable outbox. That is what lets a leave end the membership right after it: the notice is on the
 * server, routed to the members, before the server step that would refuse it.
 *
 * Best-effort, and never silent: a failure is logged and the caller goes on, because a membership
 * change the user asked for must not wait on a notice. Never call after `forgetGroup`.
 */
async function notifyMembershipChange(
  mlsService: IMlsService,
  groupId: string,
  event: 'memberLeft' | 'memberRemoved',
  payload: Record<string, string>,
  log?: (msg: string) => void,
  ownNotice?: OwnNotice,
  minted?: { messageId: string; sentAt: number }
): Promise<boolean> {
  try {
    await sendVisibleNotice(mlsService, groupId, event, payload, ownNotice, minted);
    return true;
  } catch (e) {
    const line = `[GROUP] ${event} notice for ${groupId.slice(0, 8)}… NOT delivered, and not sent later - the members learn of it from the roster: ${String(e).slice(0, 120)}`;
    console.warn(line);
    log?.(line);
    return false;
  }
}

/**
 * Removes a member from the MLS group (admin action):
 *  1. Ends the membership on the server (dm_group_members + dm_device_group_memberships, and the
 *     membership interval that makes the removal hold against a later re-add).
 *  2. MLS remove commit - removes the leaf from the tree and advances the epoch for all, REBUILT on
 *     the epoch that beat it when it loses the race (see below).
 *  3. Broadcasts `memberRemoved` to remaining members.
 *
 * **THE SERVER RECORD COMES FIRST, AND A FAILURE THERE ABORTS THE REMOVAL** (user, 2026-10-14: a
 * Remove holds against a later re-add). The record used to be written LAST and best-effort: a
 * failed call left one log line, no exclusion window, and a later re-add was served the whole gap.
 * The window opens on the safe side: it starts BEFORE the commit, so nothing sent between the two can
 * later be served to the member as if they had still been in. And the order is what gates DELIVERY:
 * the record deletes the member's device rows, so no application frame reaches them from that
 * instant, while the server's parting hint (`group:parting`) still queues them the Remove commit
 * that names them. Committing first would leave the removed devices on the fan-out for as long as the
 * record took - or for good if it then failed - with a tree that says they are out.
 *
 * **A LOST RACE IS REBUILT, NOT LEFT TO A SWEEP** (CC-2, 1.4.1 dev campaign, 2026-10-25). Another
 * commit can take the epoch between the record and this commit - an Add, a leaf refresh, another
 * holder's collector - and the gate refuses ours. It used to reach the caller as a logged
 * `CommitRefusedError`: the member off the roster and still in the tree, the person who asked told
 * nothing, and `removeStrayLeaves` finishing the job at some holder's next connection. Now a refusal
 * whose catch-up MOVED the epoch (or an overtaken seat claim, each one an eviction) is staged again
 * on the tree that won - {@link rebuildableRefusal}, the one rule an admission follows too - so the
 * loop ends on a proof, never on a count.
 *
 * **"OUT" IS READ FROM THE TREE, AFTER ANY FAILURE, AND ONLY ONCE THE TREE IS CONFIRMED CURRENT.**
 * Two Removes of one person (CC-3) rarely end in a refusal: the loser waits for the MLS lock while
 * the winner's Remove is applied under it, and then its STAGE fails - openmls finds no leaf
 * (`NoSuchMember`, an untyped error from the platform). So every failure of the commit except an
 * unknown outcome asks the tree again ({@link memberStanding}), and a tree without the member
 * resolves `already-out`, quietly. That answer is trusted only at the server's epoch: a tree behind
 * an Add that re-admitted the member would say "out" of a member still in, so it is caught up first,
 * and a tree that cannot be confirmed is `tree-unconfirmed`, never "out".
 *
 * Every other ending throws {@link MemberRemovalNotCommittedError}, so the caller can say so; the
 * collector still completes it from durable state (roster against tree).
 *
 * **THE `memberRemoved` NOTICE FOLLOWS THE RECORD** (decided 2026-10-25): sent on `committed` AND when
 * the record landed but the commit did not - safe, because the record already cut the removed
 * device's rows - and NOT on `already-out`. So a collector's removal leaves no line, and two gestures
 * can both send one: a `concurrent_commit` that moved nothing is surfaced, not rebuilt, and there may
 * have been no winner at all - a duplicate line is accepted. On an unknown outcome the notice is still
 * attempted: the send settles the kept commit first and is refused only if it is still unanswered
 * (history-reconciliation, "The removal order").
 *
 * **A FOLLOWER TAB IS REFUSED BEFORE THE RECORD**: it may not commit (`FollowerTabCommitError`), and
 * learning that from the commit, after the record, was the half-removal itself.
 */
export async function removeMemberAndBroadcast(params: {
  mlsService: IMlsService;
  groupId: string;
  memberId: string;
  userId: string;
  deviceKeyB64: string;
  /** Where this device writes its own copy of the notice. */
  ownNotice: Omit<OwnNotice, 'actor'>;
}): Promise<MemberRemovalOutcome> {
  const { mlsService, groupId, memberId, userId, deviceKeyB64, ownNotice } = params;
  const short = groupId.slice(0, 8);
  // Every `memberRemoved` this device sends, it also holds, under the frame's id
  // (`sendVisibleNotice`) - on `committed` and on a record that landed uncommitted, never on
  // `already-out`, which sends nothing.
  const announce = () =>
    notifyMembershipChange(
      mlsService,
      groupId,
      'memberRemoved',
      { targetUser: memberId },
      undefined,
      { ...ownNotice, actor: userId }
    );

  // 0. Known from leadership, a fact here - never learnt from a commit refused after the record.
  if (!mlsGestureHost().runsHere()) {
    console.warn(`[REMOVE_MEMBER] ${short}… removal asked of a follower tab - nothing recorded`);
    throw new FollowerTabCommitError(groupId);
  }

  // 1. The server record. Propagates: a removal the server did not record is not a removal yet.
  try {
    await mlsService.removeMemberFromServer(groupId, memberId);
  } catch (e) {
    console.warn(
      `[REMOVE_MEMBER] Server refused or missed the removal in ${short}… - nothing committed, the removal is not done: ${String(e).slice(0, 120)}`
    );
    throw e;
  }

  // 2. MLS remove commit, rebuilt on the epoch that beat it (see above).
  let outcome: MemberRemovalOutcome;
  try {
    outcome = await commitMemberRemoval(mlsService, groupId, memberId, userId);
  } catch (e) {
    // The record stands, so its notice goes (see above), and the caller is told.
    if (e instanceof MemberRemovalNotCommittedError) {
      await announce();
      await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64);
    }
    throw e;
  }

  // 3. Notify remaining members - only when THIS commit removed them (see above) - and write our
  // own notice under the frame's id.
  if (outcome === 'committed') await announce();

  await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64);
  return outcome;
}

/**
 * How a removal the server recorded ended in the tree - both are a COMPLETE removal:
 * - `committed`: this device's Remove commit took the member's leaves out;
 * - `already-out`: the tree, confirmed at the server's epoch, held no leaf of theirs - another
 *   commit (a concurrent Remove of the same person, a holder's collector) removed them, or they
 *   never held one. Not a failure, and never reported as one: a lost race whose goal the winner
 *   reached.
 */
export type MemberRemovalOutcome = 'committed' | 'already-out';

/**
 * Commits the Remove of every leaf of `memberId` in `groupId`, for the reasons
 * {@link removeMemberAndBroadcast} gives.
 *
 * @param actingUserId - this device's user, for the catch-up that confirms a tree current.
 * @returns `committed` when this commit removed them, `already-out` when the confirmed tree holds no
 *   leaf of theirs - before the commit, or after any failure of it.
 * @throws {@link MemberRemovalNotCommittedError} for every other ending.
 */
async function commitMemberRemoval(
  mlsService: IMlsService,
  groupId: string,
  memberId: string,
  actingUserId: string
): Promise<MemberRemovalOutcome> {
  const short = groupId.slice(0, 8);
  const who = memberId.slice(0, 8);
  const standing = () => memberStanding(mlsService, groupId, memberId, actingUserId);
  for (;;) {
    const before = await standing();
    if (before === 'out') {
      console.log(
        `[REMOVE_MEMBER] ${short}… ${who} holds no leaf at epoch ${mlsService.getEpoch(groupId)} - nothing to commit`
      );
      return 'already-out';
    }
    if (before === 'unconfirmed') {
      console.warn(
        `[REMOVE_MEMBER] ${short}… the tree could not be confirmed before the Remove of ${who} - recorded, NOT committed`
      );
      throw new MemberRemovalNotCommittedError(groupId, memberId, 'tree-unconfirmed', before);
    }
    try {
      await mlsService.removeMember(groupId, [memberId]);
      console.log(
        `[REMOVE_MEMBER] ${short}… ${who} removed from the tree, now epoch ${mlsService.getEpoch(groupId)}`
      );
      return 'committed';
    } catch (e) {
      // AN UNKNOWN OUTCOME IS NOT READ FROM THE TREE: the stage is kept and a later settle decides
      // it, so "holds a leaf" now says nothing about whether this very commit lands.
      if (e instanceof CommitOutcomeUnknownError) {
        console.warn(
          `[REMOVE_MEMBER] ${short}… the Remove of ${who} has an unknown outcome - recorded, settled later`
        );
        throw new MemberRemovalNotCommittedError(groupId, memberId, 'commit-not-landed', e);
      }
      const rebuild = rebuildableRefusal(e, mlsService.getEpoch(groupId));
      if (rebuild !== null) {
        console.log(
          `[REMOVE_MEMBER] ${short}… the Remove of ${who} was refused (${rebuild}, now epoch ${mlsService.getEpoch(groupId)}) - re-reading the tree`
        );
        continue;
      }
      // ANY OTHER FAILURE ASKS THE TREE (see `removeMemberAndBroadcast`): a stage that found no leaf
      // and a refusal by the SAME removal both end here with the member already out.
      const after = await standing();
      if (after === 'out') {
        console.log(
          `[REMOVE_MEMBER] ${short}… the Remove of ${who} did not go (${String(e).slice(0, 80)}), and ${who} already holds no leaf - another commit removed them`
        );
        return 'already-out';
      }
      console.warn(
        `[REMOVE_MEMBER] ${short}… the Remove of ${who} did not land and cannot be rebuilt (${String(e).slice(0, 120)}; ${after}) - recorded, NOT committed`
      );
      throw new MemberRemovalNotCommittedError(
        groupId,
        memberId,
        after === 'unconfirmed' ? 'tree-unconfirmed' : 'commit-not-landed',
        e
      );
    }
  }
}

/**
 * What this device's tree says of `memberId`: `holds` a leaf, `out` - confirmed at the server's
 * epoch - or `unconfirmed`. A tree that holds the member needs no confirmation: the commit that
 * follows is decided by the gate. One that does NOT is trusted only once confirmed current, under the
 * MLS lock ({@link readConfirmedTree}, the one helper an Add's device filter uses too).
 */
async function memberStanding(
  mlsService: IMlsService,
  groupId: string,
  memberId: string,
  actingUserId: string
): Promise<'holds' | 'out' | 'unconfirmed'> {
  const reading = await readConfirmedTree(
    mlsService,
    groupId,
    actingUserId,
    '[REMOVE_MEMBER]',
    (identities) => treeHoldsUser(identities, memberId)
  );
  if (reading.status === 'unconfirmed') return 'unconfirmed';
  return treeHoldsUser(reading.identities, memberId) ? 'holds' : 'out';
}

/**
 * Leaves an MLS group (self-removal by the member):
 *  1. Broadcasts `memberLeft` to other members (before any deletion -
 *     WASM state must be valid to encrypt the message).
 *  2. Removes from the server registry (dm_group_members + dm_device_group_memberships).
 *  3. Forgets the group locally to avoid leaving an orphan leaf in
 *     getLocalGroups() that would trigger phantom recovery attempts.
 *
 * Unlike `removeMemberAndBroadcast`, this function generates no MLS remove commit, and it cannot:
 * a departing member is exactly the party that may not commit its own eviction. So the leaf stays
 * in every remaining member's tree - holding key material for a conversation its owner has walked
 * out of - and only a REMAINING member can collect it. `removeStrayLeaves` is that collector, run
 * by every holder on every connection off the same loop as the stale-base repair; the server-side
 * half below is immediate and needs no client.
 *
 * STEP 2'S FAILURE LEAVES THIS FUNCTION TOO - the same seam as `deleteGroupAndBroadcast`, which
 * carries the reasoning. The local exit is unconditional and completes first; whether the server
 * performed its half is `exitGroupAndCleanup`'s to classify, and only it can decide whether the
 * device still owes one.
 *
 * **STEP 2 WAITS FOR THE NOTICE'S DELIVERY, NOT ITS WRITE** - `notifyMembershipChange` resolves on
 * the delivery service's acceptance, so the notice is routed before the membership ends. The 403 the
 * GRP-6 row recorded on 2026-10-22 was NOT this notice: it was another entry of the same group in
 * the durable outbox (a read watermark queued as the leaver closed the conversation), which
 * `exitGroupAndCleanup` now settles (sends, or withdraws what cannot go) before calling this.
 *
 * **A NOTICE THAT FAILS IS NOT SENT LATER, AND THE LEAVE GOES ON.** It cannot be queued: a frame
 * needs this device's MLS state and its membership, and steps 3 and 2 remove exactly those. Holding
 * the leave until the notice goes would keep a user in a group they asked to leave for as long as the
 * network is down, which the exit forbids (see `deleteGroupAndBroadcast`). Instead the server half
 * names `noticeId` (here, or at the owed exit's replay), the server records the departure and each
 * member draws the "X left" line from it (`departureNotices.ts`, RM-8).
 */
export async function leaveGroupAndBroadcast(params: {
  mlsService: IMlsService;
  groupId: string;
  userId: string;
  deviceKeyB64: string;
  /** The id of this leave's notice, minted by the caller and kept with the owed exit. */
  noticeId: string;
  log?: (msg: string) => void;
}): Promise<void> {
  const { mlsService, groupId, userId, noticeId, log } = params;

  // 1. Notify BEFORE server deletion (WASM must be intact to encrypt), and AWAIT ITS ACCEPTANCE:
  // the server step below ends the membership, and a frame posted after it is refused. No row of
  // our own: none of our devices draws our own departure (`sendVisibleNotice`).
  // A failure is logged there and the leave goes on - see this function's doc for why it is lost.
  const delivered = await notifyMembershipChange(
    mlsService,
    groupId,
    'memberLeft',
    { userId },
    log,
    undefined,
    { messageId: noticeId, sentAt: Date.now() }
  );

  // 2. Clean the server registry. HELD AND RETHROWN BELOW, for the reason
  // `deleteGroupAndBroadcast` documents at length: this bare catch was the same defect with no log
  // at all, so a leave that met no server was indistinguishable from one the server confirmed.
  let serverExitFailure: { error: unknown } | null = null;
  try {
    // Only an undelivered notice asks the server to keep the departure: the line is drawn from it.
    await mlsService.removeMemberFromServer(groupId, userId, delivered ? undefined : noticeId);
  } catch (e) {
    serverExitFailure = { error: e };
  }

  // 3. Drop the local state. Awaited, for the reason `deleteGroupAndBroadcast` gives: the user has
  // been told they left, and a reload must not put them back in a group they can no longer read.
  await dropGroupState(mlsService, groupId, {
    reason: 'left by us',
    checkpoint: 'awaited',
    release: true,
    log,
  });

  // The local exit is complete either way; whether the SERVER performed its half is the caller's
  // to classify, and a 403/404 is one of the answers it reads as done.
  if (serverExitFailure) throw serverExitFailure.error;
}

/**
 * Persists the WASM MLS blob to encrypted storage after forgetGroup / commits.
 * Without this, IndexedDB still holds a stale OpenMLS tree on next reload.
 *
 * `_userId` is no longer needed - the platform owns where its checkpoint goes
 * (`IMlsService.persistCheckpoint`) - and is kept only because nineteen call sites pass it
 * positionally. Drop it, and them, in a commit that changes nothing else.
 */
export async function persistMlsStateAfterMutation(
  mlsService: IMlsService,
  _userId: string,
  deviceKeyB64: string,
  log?: (msg: string) => void
): Promise<void> {
  try {
    await persistMlsStructuralCheckpoint({ mlsService });
  } catch (e) {
    log?.(`[MLS] saveState failed after mutation: ${String(e)}`);
  }
}

/**
 * Drops one group from the in-memory WASM/OpenMLS state when the server no longer lists it.
 *
 * THE TREE AND THE DISTRIBUTION REGISTRATION GO TOGETHER, OR THE PREDICATE OUTLIVES THE GROUP.
 * A bare `forgetGroup` leaves the group's entry in `knownDistributionGroups`, which then answers
 * "this carries seeds" about state this device no longer holds - and the reconciliation sweep,
 * which spares a seed carrier by design, would spare that entry on every later load for ever.
 * `forgetDistributionGroupById` drops the pair, and for a group registered as nothing it is exactly
 * a {@link dropGroupState} with the same held-check in front of it.
 *
 * @returns true when the group was dropped. The MLS state is already durable by then - the drop
 *   checkpoints - so this answers "did anything change", not "is a save owed".
 */
export async function forgetMlsGroupIfPresent(
  mlsService: IMlsService,
  groupId: string,
  log?: (msg: string) => void
): Promise<boolean> {
  try {
    if (!(await mlsService.forgetDistributionGroupById(groupId, 'absent from server')))
      return false;
    log?.(`[MLS] forgetGroup ${groupId} (absent from server)`);
    return true;
  } catch (e) {
    log?.(`[MLS] forgetGroup failed for ${groupId}: ${String(e)}`);
    return false;
  }
}

/**
 * Removes a sidebar / IndexedDB conversation row only (no MLS mutation).
 * Safe to call even when WASM no longer knows the groupId.
 *
 * `userId` names the account whose recovery marker goes with the row: see the comment on
 * `clearGroupNotReady` below.
 */
export async function purgeLocalConversationRecord(params: {
  conversations: Map<string, Conversation>;
  contactKey: string;
  groupId: string;
  userId: string;
  deleteConversation?: (key: string) => Promise<void>;
  log?: (msg: string) => void;
}): Promise<void> {
  const { conversations, contactKey, groupId, userId, deleteConversation, log } = params;
  localStorage.removeItem(`discovery_pending:${groupId}`);
  // Same reason as the `discovery_pending` key above, and the same lifetime: per-conversation local
  // state may not outlive the conversation. This one was user-visible when it did.
  forgetGroupReconciliation(groupId);
  // THE RECOVERY MARKER IS THE IDENTITY OF EVERY LATER RE-ADD, AND IT DIES WITH THE ROW (ADM-2,
  // 2026-10-25). The SYNC_WATCHDOG enumerates the not-ready registry, which is persisted, so a
  // marker written while an invitation-link ask waited survived discovery removing the declined
  // ask: the next pass - after a reload, 27 s later - re-created the placeholder, tried an external
  // join the server refused (403) and left the conversation listed as `removed`. Every caller of
  // this function drops the row because the server no longer lists this account in the group, so no
  // recovery is owed for it. The in-memory cooldown (`lastReAddAt`) is a throttle, schedules
  // nothing, and stays.
  clearGroupNotReady(userId, groupId);
  // A refused heal dies with the row it described (`kindRewriteRefused.svelte.ts`).
  clearKindRewriteRefused(groupId);
  // THE MAP FIRST, THEN THE WRITES IN FLIGHT, THEN THE STORE - as `purgeConversation`, for the
  // reason `conversationRowWrites.ts` gives: a batch write that asked the map before this removal
  // lands before the clear, and none starts after it.
  conversations.delete(contactKey);
  // THE QUEUED ENTRIES OF THE GROUP GO WITH IT, on this remover's own evidence (the group id it is
  // removing), as `purgeConversation`: a held entry would ask for a re-add of a row that is gone.
  await announceGroupRemoved(groupId);
  await conversationRowWritesSettled(contactKey);
  if (deleteConversation) {
    // Best-effort, never silent: a row left in the local store comes back at the next restore.
    await deleteConversation(contactKey).catch((e: unknown) =>
      log?.(
        `[UI] Local conversation ${groupId} dropped from memory, but its stored row could not be deleted: ${String(e).slice(0, 120)}`
      )
    );
  }
  log?.(`[UI] Local conversation removed (${groupId})`);
}

/**
 * Full orphan cleanup: MLS state first (authoritative), then UI/IndexedDB row.
 */
export async function purgeOrphanGroup(params: {
  conversations: Map<string, Conversation>;
  mlsService: IMlsService;
  userId: string;
  deviceKeyB64: string;
  contactKey: string;
  groupId: string;
  deleteConversation?: (key: string) => Promise<void>;
  log?: (msg: string) => void;
}): Promise<void> {
  const { mlsService, userId, deviceKeyB64, groupId, log, ...uiParams } = params;
  const mlsChanged = await forgetMlsGroupIfPresent(mlsService, groupId, log);
  if (mlsChanged) {
    await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, log);
  }
  await purgeLocalConversationRecord({ ...uiParams, groupId, userId, log });
}

/**
 * A reader of "is this group still active on the server" that asks for the user's group list ONCE
 * per reader, however many groups it is asked about. A pass that loops over groups (the pending
 * invitation sweep) used to call {@link isGroupActiveOnServer} per group: serial, so no in-flight
 * join merged them, and the same whole list (the heaviest answer of the delivery service) crossed the
 * wire once per absent group. The reader is built per pass and dropped with it, so it is the pass's
 * own answer and never a cache across time; a failed read is not kept (the next question asks again).
 * THE ANSWER IS AS OLD AS THE PASS'S FIRST ABSENT GROUP: fine for every non-destructive branch, which
 * is why a `false` that leads to a delete must be confirmed by a fresh {@link isGroupActiveOnServer}.
 */
export function makeGroupActivityReader(
  mlsService: Pick<IMlsService, 'getUserGroups'>,
  userId: string,
  log?: (msg: string) => void
): (groupId: string) => Promise<boolean | null> {
  let index: ReturnType<typeof buildUserGroupSyncIndex> | null = null;
  return async (groupId) => {
    if (!index) {
      try {
        index = buildUserGroupSyncIndex(await mlsService.getUserGroups(userId));
        log?.('[GROUPS] activity reader: the server list read once for this pass');
      } catch (e) {
        log?.(
          `[GROUPS] activity reader: the server list is unreadable (${String(e).slice(0, 120)})`
        );
        return null;
      }
    }
    return isGroupEligibleForMlsRecovery(groupId, index);
  };
}

/** Returns whether the group is still active for this user on the server (null = unknown). */
export async function isGroupActiveOnServer(
  mlsService: IMlsService,
  userId: string,
  groupId: string
): Promise<boolean | null> {
  try {
    const groups = await mlsService.getUserGroups(userId);
    return isGroupEligibleForMlsRecovery(groupId, buildUserGroupSyncIndex(groups));
  } catch {
    return null;
  }
}

/**
 * Serialises a `StoredMessage` for transport in a `history_bundle`.
 *
 * Includes all metadata (reactions, isDeleted, isEdited, secondary timestamp) so the recipient gets
 * the complete state and can sort messages stably after a group migration. Read state is NOT here:
 * it belongs to the conversation, and travels once per bundle rather than once per message.
 */
function serializeForBundle(m: StoredMessage) {
  return {
    id: m.id,
    senderId: m.senderId,
    content: m.content,
    timestamp: typeof m.timestamp === 'number' ? m.timestamp : Number(m.timestamp),
    ...(m.reactions?.length ? { reactions: m.reactions } : {}),
    ...(m.isDeleted ? { isDeleted: true } : {}),
    ...(m.isEdited ? { isEdited: true } : {}),
    // The edit TIME travels with the edit flag. Sending one without the other left a device
    // restored from a bundle showing "edited" with no time, permanently - there is no second
    // source for it, since the sender's own edit is never echoed back over MLS.
    ...(m.editedAt ? { editedAt: m.editedAt } : {}),
    // Secondary timestamp: needed for stable post-migration sorting.
    ...(m.serverTimestamp ? { serverTimestamp: m.serverTimestamp } : {}),
    // The authors' own signatures, so the reader takes the message, the edit and the deletion from
    // their authors rather than from this relayer (history-reconciliation, authorship). A deleted
    // message relays its signed tombstone and never its original bytes.
    ...(m.authorship && !m.isDeleted ? { authorship: m.authorship } : {}),
    ...(m.editProof && !m.isDeleted ? { editProof: m.editProof } : {}),
    ...(m.deleteProof ? { deleteProof: m.deleteProof } : {}),
    // A row this device holds only as unverified is relayed as such. Without it the reader would
    // take the row on THIS device's word - as its author's own, when it names this device's user -
    // and one relay hop would erase the mark (`relayerVouches` in restoredAuthorship.ts). Not the
    // bundle-level `vouched` flag retired below: this one is per row and says less, not more.
    ...(m.restoredUnverified ? { authorUnproven: true } : {}),
  };
}

/**
 * Builds one `history_bundle` frame.
 *
 * **WHY EVERY BUNDLE CARRIES A `to`.** `to` is the requester's `digestIdentity` - user AND device,
 * because a user with three devices must be able to solicit from one of them and be answered on that
 * one. Since step A the frame is also ROUTED to that device alone (`recipientDevices`, see
 * {@link sendBundleChunks}); `to` stays in the payload because MLS still encrypts it for the whole
 * group, and an older server still broadcasts it. Neither is a secrecy boundary.
 *
 * **`requestId`, `last` and `join` are what the receiver checks an ADDRESSED answer against**
 * (`historyAddressing.ts`): the ask it answers (absent on the inviter's push, which `join` names),
 * and the chunk that closes that ask.
 *
 * The ratchet cost of addressing - a non-recipient skips the sender's generations - is bounded by
 * `maximum_forward_distance` (2 000) over CONSECUTIVE addressed frames of one epoch. Since the join
 * push follows every delivered Welcome, one bulk Add sends its pushes back to back, so the unit is the
 * Add: at least one frame per added device, `ceil(entitled / 200)` for a returning member. Nothing caps
 * the devices of one Add; the numbers that cross it are in
 * docs/wiki/protocols/history-answer-addressing.md ("The ratchet cost of addressing").
 *
 * There is no `vouched` flag any more, and its absence is the point. It existed to tell a durable
 * marker whether it might be discharged - "I compared my whole store and you are complete" as
 * opposed to "our stores merely look the same". Nothing carries a marker now: the comparison is
 * re-run on the next connection, so an answer no longer has to certify anything about the future.
 */
function bundleFrame(
  messages: unknown[],
  to: string,
  opts: { state?: ConversationHistoryState; answer?: BundleAnswer; last?: boolean } = {}
): Uint8Array {
  const { state, answer, last } = opts;
  return encodeAppMessage(
    mkSystem(
      'history_bundle',
      JSON.stringify({
        ...bundleContent(messages, { state, join: answer?.join === true }),
        ...bundleRouting(to, { answer, last }),
      })
    )
  );
}

/**
 * What ROUTES a bundle: the addressee, the ask it answers and whether it closes it. Never sealed -
 * the receiver needs it to find the ask whose secret opens the rest.
 */
function bundleRouting(
  to: string,
  { answer, last }: { answer?: BundleAnswer; last?: boolean }
): Record<string, unknown> {
  return {
    to,
    ...(answer?.requestId ? { requestId: answer.requestId } : {}),
    ...(answer?.join ? { join: true } : {}),
    ...(last ? { last: true } : {}),
  };
}

/**
 * What a bundle CARRIES: the messages and the conversation's state. This is the part an answer to
 * an ask that carried an `answerKey` seals (option B, `$lib/crypto/historySeal`).
 */
function bundleContent(
  messages: unknown[],
  {
    state,
    join,
    register,
  }: {
    state?: ConversationHistoryState;
    join: boolean;
    /**
     * The answer to a REGISTER ask (`registerOwed.ts`). Said INSIDE the sealed content, never in the
     * clear routing: a flag a relaying server could set would let it turn an ordinary answer into one
     * the reader takes the conversation's state from.
     */
    register?: RegisterAnswer;
  }
): Record<string, unknown> {
  return {
    messages,
    ...(register ? { register } : {}),
    // The conversation's own state - read watermarks and the shared history floor. A handful of
    // numbers, sent whole with every frame because both merges are `max` and therefore free to
    // repeat. Sending them once would make their delivery depend on which chunk survived.
    ...(state?.readWatermarks ? { readWatermarks: state.readWatermarks } : {}),
    // The server-clock marks beside them (readState.ts). An older reader ignores the field and
    // keeps the stamped map, which is all it can compare.
    ...(state?.serverReadWatermarks ? { serverReadWatermarks: state.serverReadWatermarks } : {}),
    ...(state?.historyFloor ? { floor: state.historyFloor } : {}),
    // Restated by every chunk like the two above, and for the same reason: sending it once
    // would make it depend on which chunk survived. Merged per entry on `at`, so repeating it
    // is free in exactly the way a `max` is.
    ...(state?.pins?.length ? { pins: state.pins } : {}),
    // The nickname register rides the JOIN PUSH and the REGISTER ANSWER only - the two bundles a
    // reader takes it from (`mergeBundleNicknames`): in a broadcast it would be a relayer's word
    // nobody believes. An older reader ignores the field.
    ...((join || register === true) && state?.nicknames?.length
      ? { nicknames: state.nicknames }
      : {}),
    // The group's dated name rides the join push AND the register answer (the consumer reads both): a member admitted after the last
    // `groupRenamed` frame was never sent it (`groupName.ts`). An older reader ignores the field
    // and keeps reading the server's list.
    ...((join || register === true) && state?.groupName ? { groupName: state.groupName } : {}),
    // The group's dated picture rides the join push AND the register answer, key material included:
    // the only routes by which a member that missed the last picture frame (admitted after it, or
    // offline past the queue's retention) learns an encrypted one - the server names none.
    ...((join || register === true) && state?.groupImage ? { groupImage: state.groupImage } : {}),
  };
}

/**
 * Builds one SEALED `history_bundle` frame: the routing in clear, the content sealed to the ask's
 * `answerKey` and bound to the conversation, the ask, the asker and this answerer (its user and device)
 * (`historySealAad`). Rejects with a `HistorySealError` when the engine cannot seal.
 */
async function sealedBundleFrame(
  groupId: string,
  messages: unknown[],
  to: string,
  mlsService: IMlsService,
  opts: {
    state?: ConversationHistoryState;
    answer: { requestId: string; seal: AnswerSeal; register?: RegisterAnswer };
    last: boolean;
  }
): Promise<Uint8Array> {
  const { state, answer, last } = opts;
  const sealed = await sealHistoryContent(
    mlsService.historySealEngine(),
    answer.seal.answerKey,
    historySealAad(groupId, answer.requestId, to, answer.seal.answerer),
    bundleContent(messages, { state, join: false, register: answer.register })
  );
  return encodeAppMessage(
    mkSystem('history_bundle', JSON.stringify({ ...bundleRouting(to, { answer, last }), sealed }))
  );
}

/**
 * Which ask a bundle answers: the asker's `requestId`, or `join` for the inviter's push, which nobody
 * asked an id for - the receiver's own admission solicited it (`historyAddressing.ts`).
 */
type BundleAnswer = KeyedAnswer | { join: true; requestId?: never; seal?: never };

/**
 * An answer to an ASK: its `requestId`, and the seal its `answerKey` asks for. Every ask carries a
 * key since option B (an ask without one is refused where it is parsed, `historyAskKey`), so every
 * answer to one is sealed - there is no unsealed answer to build.
 */
type KeyedAnswer = { requestId: string; seal: AnswerSeal; join?: never };

/**
 * What an answer to a REGISTER ask says, inside its sealed content: `true` hands over the register,
 * `'none'` declines - the answerer never took one - and `'withheld'` declines because the answerer
 * withholds history from the asker, an unvouched device (`historyWithheld.ts`, `registerOwed.ts`).
 */
type RegisterAnswer = true | 'none' | 'withheld';

/**
 * What an answer to a KEYED ask is sealed with: the key the ask carried (base64) and THIS answerer's
 * identity (`digestIdentity`: user and device), which the seal is bound to.
 */
export type AnswerSeal = { answerKey: string; answerer: string };

/** What a conversation carries beyond its messages, and what every bundle restates. */
type ConversationHistoryState = {
  readWatermarks?: ReadWatermarks;
  serverReadWatermarks?: ReadWatermarks;
  historyFloor?: number;
  /**
   * The pin register - every message this conversation has pinned OR unpinned, with its date.
   *
   * A pin is CONVERSATION state, like the watermarks beside it, and it belongs here for the same
   * reason the edit time does on a message: the `pin` frame that created it ages out of the
   * server's retention window while the pin itself does not, so a device that arrives later can
   * replay every frame it is entitled to and still never learn the message is pinned.
   *
   * **The unpins travel too, and that is what makes the merge symmetric.** Sending only what is
   * currently pinned would let a device holding a stale pin keep it for ever: the answerer's
   * `unpin` is precisely the entry its snapshot omits, so there would be nothing to beat it with.
   */
  pins?: Array<{ id: string; pinned: boolean; at: number }>;
  /**
   * The nickname register ("Modifier les pseudos"), resets included, for the pin register's reason:
   * the `nickname` frame that set a name ages out of the log, and a member admitted after it went out
   * was never sent it. THIS is how a late joiner learns the names - the inviter's join push carries
   * it even when every message is withheld - by a merge that converges, never by a re-announcement.
   */
  nicknames?: NicknameWireEntry[];
  /**
   * The group's name as an MLS frame dated it on this device (`Conversation.nameAt`), restated to a
   * newcomer by the join push. Absent while no frame has dated it.
   */
  groupName?: DatedGroupName;
  /**
   * The group's picture as an MLS frame dated it on this device (`Conversation.imageAt`), with the key
   * material of an encrypted one, restated to a newcomer by the join push (`groupImage.ts`). Absent
   * while no frame has dated it.
   */
  groupImage?: ReturnType<typeof restatedGroupImage>;
};

/**
 * The conversation-level state stored for `groupId`, read from its row rather than its messages.
 *
 * Returns an empty state when there is none or the read fails - a bundle carrying neither is a
 * perfectly ordinary bundle, and the receiver's own values are left where they were.
 */
async function storedConversationState(
  groupId: string,
  storage: IStorage
): Promise<ConversationHistoryState> {
  try {
    // ONE row, by key. This used to read every conversation and filter in JS, which is invisible on
    // a single call and quadratic in `reconcileAllGroups` - one whole-table read per group, on every
    // connection, even when the state key itself was cached and read nothing.
    const row = await storage.getConversation(groupId);
    // The pin register is not on the row: it is device-local state keyed by the same group id,
    // which is precisely why it needed carrying at all.
    const pins = pinEntries(groupId);
    // Device-local and keyed by the group id, like the pins - see `conversationNicknames.svelte.ts`.
    const nicknames = nicknameEntries(groupId);
    // On the row, beside the name it dates - only a group row ever carries one.
    const groupName = row ? restatedGroupName(row) : undefined;
    const groupImage = row ? restatedGroupImage(row) : undefined;
    return {
      readWatermarks: row?.readWatermarks,
      serverReadWatermarks: row?.serverReadWatermarks,
      historyFloor: row?.historyFloor,
      ...(pins.length > 0 ? { pins } : {}),
      ...(nicknames.length > 0 ? { nicknames } : {}),
      ...(groupName ? { groupName } : {}),
      ...(groupImage ? { groupImage } : {}),
    };
  } catch (e) {
    // The empty state is deliberate (see the docstring) but it must not be SILENT: an unreadable row
    // and a conversation with no floor produce the same answer here, and the caller then asks over a
    // wider window without anything saying why. This branch is all a failed read leaves behind.
    console.warn(
      `[HISTORY_WINDOW] conversation row unreadable for ${groupId.slice(0, 8)}… - asking over the bare window: ${String(e).slice(0, 120)}`
    );
    return {};
  }
}

/**
 * The instant THIS device asks from for `groupId` - the later of the conversation's shared floor and
 * its own retention window.
 *
 * Every frame this device sends as an ASKER states this value, and no answerer ever recomputes it:
 * the window slides, so two devices deriving it a second apart disagree by whatever was sent in
 * between. One exchange must use one number, and the asker is the only side entitled to say which.
 *
 * A store that cannot be read yields the bare window rather than throwing. That is the conservative
 * answer in the only direction that matters here: an absent floor asks for MORE than a known one
 * would, so the worst case is a few messages nobody needed - never a message nobody asked for.
 */
export async function historyRangeStartFor(
  groupId: string,
  storage: IStorage | null
): Promise<number> {
  if (!storage) return historyRangeStart(undefined);
  const { historyFloor } = await storedConversationState(groupId, storage);
  return historyRangeStart(historyFloor);
}

/**
 * The server's record of when `groupId` was created, as this device stored it, or `undefined` when
 * it is not known (no store, no row, a row written before the start was learned, or a failed read).
 *
 * Read from the conversation ROW, the same source as the floor, so an asker and an answerer reason
 * from one kind of fact. Unknown is the safe answer here: it keeps every shortfall a shortfall (see
 * `coverageFallsShort`), so the worst a failed read costs is the walk this value exists to avoid.
 */
export async function historyGroupStartFor(
  groupId: string,
  storage: IStorage | null
): Promise<number | undefined> {
  if (!storage) return undefined;
  try {
    return (await storage.getConversation(groupId))?.startedAt;
  } catch (e) {
    console.warn(
      `[HISTORY_WINDOW] conversation row unreadable for ${groupId.slice(0, 8)}… - the group's start is unknown: ${String(e).slice(0, 120)}`
    );
    return undefined;
  }
}

/**
 * Whether this tab must send no history-reconciliation frame: a follower, whose copy does not send
 * (`BaseMlsService.sendMessage` refuses, `FollowerTabSendError`). These frames answer or ask on
 * behalf of THIS DEVICE, and the leader holds the same conversations, sees the same frames live and
 * answers them itself - so a follower's is not handed over, it is simply not this tab's to send.
 * One line in the session log per frame not sent: the designed path, never a warning.
 */
function followerTabSendsNoHistoryFrame(
  what: string,
  groupId: string,
  log: (msg: string) => void
): boolean {
  if (mlsGestureHost().runsHere()) return false;
  log(
    `[HISTORY] ${what} for ${groupId.slice(0, 8)}… not sent from a follower tab - the leader tab answers for this device`
  );
  return true;
}

/**
 * The inviter's JOIN PUSH (`joinPush.ts`): the conversation's STATE - the nickname register, the
 * pins, the floor and the read marks - addressed to the admitted device, in one frame with no
 * message. The name is historical: it pushed the whole store until 2026-10-21, then the reader's
 * entitled messages until 2026-11-17, when the messages moved to the newcomer's own sealed
 * reconciliation (history-answer-addressing.md, "What is not sealed").
 *
 * @returns {@link JoinPushOutcome} - whether anything reached the device, and when nothing did
 *          because the server could not address it, that fact rather than a log line alone: an
 *          addressed frame is transport-only, so a device offline at the push never receives it.
 *
 * **An empty group is answered, not ignored**, and this is the one path where an empty bundle still
 * earns its frame: the receiver is a member being INVITED, so it has no conversation row yet, and
 * the bundle is what hands it the shared floor and the read watermarks. Everywhere else an empty
 * selection is simply not sent - see {@link sendHistoryBundleForIds}.
 */
export async function sendFullHistoryBundle(
  groupId: string,
  deps: {
    storage: IStorage | null;
    deviceKeyB64: string;
    mlsService: IMlsService;
    log: (msg: string) => void;
    /** The device that asked, as `digestIdentity` spells it - see {@link bundleFrame}. */
    to: string;
  }
): Promise<JoinPushOutcome> {
  const { storage, mlsService, log, to } = deps;
  if (followerTabSendsNoHistoryFrame('bundle', groupId, log)) return 'not-sent';
  if (!storage) {
    log(`[HISTORY_BUNDLE] No storage - cannot serve ${groupId.slice(0, 8)}…`);
    return 'not-sent';
  }
  // Not even the state-only frame (its floor and watermarks) goes to a withheld device.
  if (await historyWithheldAfterSettling(groupId, to, mlsService, log)) {
    log(
      `[HISTORY_BUNDLE] ${to} entered ${groupId.slice(0, 8)}... unvouched - no history pushed to it until a member vouches for it`
    );
    return 'not-sent';
  }

  const state = await storedConversationState(groupId, storage);
  // A group with no messages can still have read state, a floor and pins worth handing over - and
  // so can one whose every message was withheld, or whose exclusion windows could not be read: the
  // invitee has no conversation row yet, and this frame is what gives it one. It carries no message.
  // ADDRESSED like the rest of the push when the server routes it (step A), and closing the `join`
  // ask; broadcast when the windows could not be read, since nothing then says which - exactly the
  // frame this was before step A, and it carries no message.
  const sendStateOnly = async (why: string, addressed: boolean): Promise<JoinPushOutcome> => {
    if (
      !addressed &&
      (await anyHistoryWithheldIn(groupId, () => mlsService.getGroupMemberIdentities(groupId)))
    ) {
      log(
        `[HISTORY_BUNDLE] Not broadcasting the state-only frame in ${groupId.slice(0, 8)}... - a device there is withheld (${why})`
      );
      return 'not-sent';
    }
    const bytes = bundleFrame([], to, { state, answer: { join: true }, last: true });
    try {
      await mlsService.sendMessage(
        groupId,
        bytes,
        undefined,
        addressed ? addressedHistoryAnswer(to) : DELIVERY.transport
      );
      log(
        `[HISTORY_BUNDLE] Empty bundle sent for ${groupId.slice(0, 8)}… (${why})${addressed ? `, addressed to ${to}` : ''}`
      );
      return 'sent';
    } catch (e) {
      if (e instanceof AddressedUnsupportedError) {
        log(
          `[HISTORY_BUNDLE] ${to} cannot be addressed in ${groupId.slice(0, 8)}… (offline, or a session of it predates addressed answers) - pushing it nothing`
        );
        return 'unaddressable';
      }
      log(`[HISTORY_BUNDLE] Empty bundle send error: ${String(e).slice(0, 120)}`);
      return 'not-sent';
    }
  };
  // THE PUSH CARRIES THE STATE AND NO MESSAGE (2026-11-17). It answers no ask, so it cannot be
  // sealed to its reader (history-answer-addressing.md, "What is not sealed"), and a message in it
  // would be readable by any member a server handed it to - for a RETURNING member, messages from
  // before a later member's arrival. The messages reach the newcomer by its own reconciliation (a
  // fresh join is one of its edges), whose answers ARE sealed; the state left here is the
  // conversation's, which every member holds. The one read that decides how it is routed is here.
  const mode = await readerHistorySelection(groupId, [], { mlsService, log }, userIdOfLeaf(to));
  return sendStateOnly(
    mode === null
      ? 'exclusion windows unreadable'
      : `the push carries the state only - the messages come by the newcomer's own sealed reconciliation`,
    mode !== null
  );
}

/**
 * What {@link sendFullHistoryBundle} did for the device it pushes to: something reached it, nothing
 * did because the server could not address it (offline at the push, or a session of it predating
 * addressed answers - `addressed_unsupported`), or nothing did for any other reason, each said in
 * the log where it happened.
 */
export type JoinPushOutcome = 'sent' | 'unaddressable' | 'not-sent';

/**
 * Whether `to` is withheld in `groupId`, read only AFTER every device event already merged has been
 * decided (`settleDeviceEvents`): an answer scheduled in the drain that carried an unvouched entry
 * must not read the record before that entry wrote it. Events that could not be decided withhold:
 * fail closed, the next answer settles again.
 *
 * @returns `false` when nothing withholds; otherwise WHY - `'withheld'`, a record's verdict on
 *   `to`; `'sealed'`, the whole conversation sealed, which says nothing about `to`; or
 *   `'unsettled'`, a passing state of this device that says nothing about `to` either (the register
 *   decline names only the first, {@link sendRegisterAnswer}).
 */
async function historyWithheldAfterSettling(
  groupId: string,
  to: string,
  mlsService: IMlsService,
  log: (msg: string) => void
): Promise<false | 'withheld' | 'sealed' | 'unsettled'> {
  if (!(await mlsService.settleDeviceEvents('history answer'))) {
    log(
      `[HISTORY_BUNDLE] device events not decided before answering in ${groupId.slice(0, 8)}... - nothing answered, withheld until they are`
    );
    return 'unsettled';
  }
  const cause = historyWithheldCause(groupId, to);
  return cause === 'sealed' ? 'sealed' : cause === 'record' ? 'withheld' : false;
}

/** Shared deps of every history control frame: the group send and somewhere to say what happened. */
type HistorySendDeps = { mlsService: IMlsService; log: (msg: string) => void };

/** Everything a device needs to read its own store before it can describe or answer a diff. */
export type HistoryStoreDeps = HistorySendDeps & {
  storage: IStorage | null;
  deviceKeyB64: string;
};

/**
 * The most serialized bytes one `history_bundle` chunk may carry. A message count alone bounds
 * nothing: each message carries its body AND its proofs (about 2.5x), so 200 long messages are
 * megabytes, against a 10 MB request-body limit on the server and a frame every member's device
 * must decrypt whole. 1 MiB is the pending pull's own page budget (`PENDING_PAGE_MAX_BYTES`): the
 * one size this estate already decided a transfer unit may be. A message larger than the cap
 * travels alone, never dropped (the same "at least one" rule as the pull's page).
 */
export const HISTORY_BUNDLE_CHUNK_MAX_BYTES = 1024 * 1024;

/**
 * Cuts `selection` into the ranges of its chunks: at most `chunkSize` messages AND at most
 * `maxBytes` of serialized message per range, a message that alone exceeds the cap getting a range
 * of its own. Deterministic in the selection, so `totalChunks` and the `last` flag are known before
 * the first frame leaves. The size is measured BEFORE the per-chunk entitlement filter, which only
 * removes messages, so a frame is never larger than its range was measured to be.
 *
 * @returns `[start, end)` index pairs covering the selection in order, with no gap and no overlap.
 */
export function bundleChunkRanges(
  selection: readonly StoredMessage[],
  chunkSize: number,
  maxBytes = HISTORY_BUNDLE_CHUNK_MAX_BYTES
): Array<[number, number]> {
  const encoder = new TextEncoder();
  const ranges: Array<[number, number]> = [];
  let start = 0;
  let bytes = 0;
  for (let i = 0; i < selection.length; i++) {
    const size = encoder.encode(JSON.stringify(serializeForBundle(selection[i]))).length;
    const full = i - start >= chunkSize || (i > start && bytes + size > maxBytes);
    if (full) {
      ranges.push([start, i]);
      start = i;
      bytes = 0;
    }
    bytes += size;
  }
  if (start < selection.length) ranges.push([start, selection.length]);
  return ranges;
}

/**
 * Chunks `messages` into `history_bundle` frames and sends them, stopping at the first failure.
 *
 * Shared by the full bundle and the id-filtered one so a change to the wire shape cannot reach one
 * path and miss the other - the two differ only in WHICH messages they were handed.
 *
 * **AND IT IS WHERE ENTITLEMENT IS APPLIED** (user, 2026-10-14 and 2026-10-21): every selection passes
 * through {@link readerHistorySelection} before a frame is built, so no answer path - full, diff or
 * scrollback - can carry a message sent while its reader was out of the group, or before they arrived.
 *
 * **AND WHERE IT IS ADDRESSED** (step A, docs/wiki/protocols/history-answer-addressing.md): when the
 * server routes addressed answers, every chunk goes to `to` alone (`recipientDevices`) and is filtered
 * on that reader's windows. Every answer here names its ask's `requestId` and the seal its key asks
 * for, by TYPE ({@link KeyedAnswer}; the join push, which answers no ask, never comes through
 * here): an ask with no id or no key is refused where it is parsed (`historyAskId`,
 * `historyAskKey`), so no answer to one is ever built (D211). A server that would broadcast, or a
 * device it cannot address (a session of it predates the capability), is sent nothing: an answer
 * is sealed and addressed, or not sent.
 *
 * @returns the {@link BundleOutcome} - whether anything could be sent, and how much was.
 */
async function sendBundleChunks(
  groupId: string,
  selection: StoredMessage[],
  { mlsService, log }: HistorySendDeps,
  {
    chunkSize,
    to,
    state,
    answer,
    grantSince,
  }: {
    chunkSize: number;
    to: string;
    state?: ConversationHistoryState;
    /** The ask this answers, and the seal its key asks for - see {@link KeyedAnswer}. */
    answer: KeyedAnswer;
    /** The grant this answer is made under, when it is one (`historyGrant.ts`). */
    grantSince?: number;
  }
): Promise<BundleOutcome> {
  // HISTORY IS WITHHELD FROM AN UNVERIFIED DEVICE (`historyWithheld.ts`): whatever the answer path,
  // nothing from before is given to a device that let itself in until a member vouches for it.
  if (await historyWithheldAfterSettling(groupId, to, mlsService, log)) {
    log(
      `[HISTORY_BUNDLE] ${to} entered ${groupId.slice(0, 8)}... unvouched - no history answered to it until a member vouches for it`
    );
    return { kind: 'refused' };
  }
  // THE WINDOWS ARE READ AGAIN FOR EVERY CHUNK. A long answer spans seconds of network, and a
  // member re-added in the meantime decrypts every chunk sealed after their add commit - so the
  // windows that filter a chunk are the ones in force when THAT chunk leaves, never the ones read
  // when the answer began. Concurrent reads of one group share one request (`joinInFlight`).
  const reader = userIdOfLeaf(to);
  const ranges = bundleChunkRanges(selection, chunkSize);
  const totalChunks = ranges.length;
  if (totalChunks > Math.ceil(selection.length / chunkSize)) {
    log(
      `[HISTORY_BUNDLE] ${selection.length} message(s) for ${groupId.slice(0, 8)}... cut into ${totalChunks} chunk(s) by the ${HISTORY_BUNDLE_CHUNK_MAX_BYTES}-byte cap, not only by count`
    );
  }
  let sent = 0;
  let read = false;
  /** A frame flagged `last: true` has left: the asker's ask is closed. */
  let closed = false;
  for (const [chunkIndex, [i, end]] of ranges.entries()) {
    const chunkNo = chunkIndex + 1;
    const chosen = await readerHistorySelection(
      groupId,
      selection.slice(i, end),
      { mlsService, log },
      reader,
      grantSince
    );
    if (chosen === null) {
      if (!read) return { kind: 'unreadable' };
      log(
        `[HISTORY_BUNDLE] Chunk ${chunkNo}/${totalChunks} not sent - exclusion windows unreadable; stopping after ${sent} message(s)`
      );
      return { kind: 'sent', count: sent };
    }
    read = true;
    if (chosen.kept.length === 0) continue;
    const payload = chosen.kept.map(serializeForBundle);
    const last = end >= selection.length;
    // SEALED TO THE ASK'S KEY (option B): the routing keeps the frame from every other member; the
    // seal keeps it from them even if the server hands it on. Every ask carries a key, so there is no
    // unsealed answer to build.
    let bytes: Uint8Array;
    try {
      bytes = await sealedBundleFrame(groupId, payload, to, mlsService, {
        state,
        answer: { requestId: answer.requestId, seal: answer.seal },
        last,
      });
    } catch (e) {
      // A defect of this build (the key was checked where the ask was parsed): answering nothing
      // is the only honest answer - an unsealed one is what the asker asked not to receive.
      console.error(
        `[HISTORY_SEAL] Could not seal chunk ${chunkNo}/${totalChunks} to ${to} in ${groupId.slice(0, 8)}… - ${String(e).slice(0, 160)}; stopping after ${sent} message(s)`
      );
      return sent === 0 ? { kind: 'refused' } : { kind: 'sent', count: sent };
    }
    try {
      await mlsService.sendMessage(groupId, bytes, undefined, addressedHistoryAnswer(to));
      sent += payload.length;
      closed = last;
      log(
        `[HISTORY_BUNDLE] Chunk ${chunkNo}/${totalChunks} - ${payload.length} msg → ${groupId.slice(0, 8)}… (addressed to ${to}, sealed)`
      );
    } catch (e) {
      if (e instanceof AddressedUnsupportedError) {
        log(
          `[HISTORY_BUNDLE] ${to} cannot be addressed in ${groupId.slice(0, 8)}… (offline, or a session of it predates addressed answers) - answering nothing rather than broadcasting`
        );
        return sent === 0 ? { kind: 'unaddressable' } : { kind: 'sent', count: sent };
      }
      log(`[HISTORY_BUNDLE] Chunk send error ${chunkNo}: ${String(e)}`);
      return { kind: 'sent', count: sent };
    }
  }
  // THE ANSWER MUST END WITH A `last: true` FRAME. The flag is decided before a chunk's windows are
  // re-read, so when the final range turns out entirely withheld every frame sent said `last: false`
  // and the asker's ask stayed open for good. The byte cap makes that reachable on a short answer
  // (a big last message alone in its range). A closing frame with no message says only "that was all".
  if (sent > 0 && !closed) {
    log(
      `[HISTORY_BUNDLE] the last chunk of ${groupId.slice(0, 8)}… was withheld whole - closing the answer to ${to} with an empty last frame`
    );
    try {
      const bytes = await sealedBundleFrame(groupId, [], to, mlsService, {
        state,
        answer: { requestId: answer.requestId, seal: answer.seal },
        last: true,
      });
      await mlsService.sendMessage(groupId, bytes, undefined, addressedHistoryAnswer(to));
    } catch (e) {
      console.error(
        `[HISTORY_BUNDLE] Could not close the answer to ${to} in ${groupId.slice(0, 8)}… - the ask stays open: ${String(e).slice(0, 160)}`
      );
    }
  }
  if (sent === 0) {
    log(
      `[HISTORY_BUNDLE] Every message selected for ${groupId.slice(0, 8)}… was withheld - no message sent`
    );
    return { kind: 'withheld-all' };
  }
  return { kind: 'sent', count: sent };
}

/**
 * What {@link sendBundleChunks} did: no window could be read (nothing sent), every message was
 * withheld (nothing sent; `addressed` says how the last read said to route), the reader could not be answered at all (an addressed answer to no ask,
 * or a withheld device - nothing sent, and nothing must be sent in its place), the server could not
 * address the reader before a single chunk left (`unaddressable`: offline, or a session of it
 * predating addressed answers - never turned into a broadcast either), or `count` messages went out
 * before the end or the first failed chunk.
 */
type BundleOutcome =
  | { kind: 'unreadable' }
  | { kind: 'withheld-all' }
  | { kind: 'refused' }
  | { kind: 'unaddressable' }
  | { kind: 'sent'; count: number };

/**
 * Reads the local store for `groupId` as manifest entries - an id and the instant that buckets it.
 *
 * Returns `null` when the store is unreadable, which is NOT the same as an empty conversation: an
 * empty store is a fact worth telling a peer, a failed read is a claim we are not entitled to make.
 *
 * The WHOLE store, deliberately: the digest diff is computed over all of it and clipped only on the
 * way out (`answerHistoryDigest`), so a stored timestamp that differs by a hair between two devices
 * cannot make a message near the boundary read as missing on one side for ever.
 */
export async function readHistoryEntries(
  groupId: string,
  deps: HistoryStoreDeps
): Promise<HistoryEntry[] | null> {
  const messages = await readHistoryMessages(groupId, deps);
  if (messages === null) return null;
  return messages.map((m) => ({
    id: m.id,
    timestamp: typeof m.timestamp === 'number' ? m.timestamp : Number(m.timestamp),
  }));
}

/**
 * The most tombstones one digest answer carries beyond the ids the asker lacks
 * (`sendHistoryBundleForIds`, `withTombstones`): the NEWEST ones in the window.
 *
 * A tombstone carries no body, but it does carry its id, its author and the author's signed
 * deletion - a few hundred bytes - and a conversation's tombstones only ever grow, so an answer
 * that sent them all grew with the conversation's whole deletion history on every exchange whose
 * keys differed. 1000 is five bundle chunks (`chunkSize` 200): far above the deletions two devices
 * diverge on between two connections, and a fixed ceiling on what one exchange may cost. What is
 * past it is said at warn, with the count: the asker then converges on the newest 1000 and the
 * older ones stay divergent until the window moves past them - the limit is stated, not hidden.
 */
export const HISTORY_TOMBSTONES_PER_ANSWER = 1000;

/**
 * The rows a history exchange may describe, pull or relay: every row except the DEVICE-LOCAL ones
 * (`StoredMessage.deviceLocal`). Applied at the one funnel digests, state keys, diffs and bundles
 * read through, so a device-local row is absent from all four and no later reader can forget it.
 */
export function withoutDeviceLocal(rows: StoredMessage[]): StoredMessage[] {
  const kept = rows.filter((m) => m.deviceLocal !== true);
  if (kept.length !== rows.length) {
    console.debug(
      `[HISTORY_DIGEST] ${rows.length - kept.length} device-local row(s) left out of the exchange`
    );
  }
  return kept;
}

/**
 * Reads the local store for `groupId` from `since` on - the whole store when `since` is 0 - or
 * `null` when it cannot be read.
 *
 * Bounded by the ASKED window wherever one is known, so an answer reads the rows it may send and
 * nothing older (`getMessagesSince`, on the conversation-and-time index). The digest DIFF is the one
 * reader that reads it all (`readHistoryEntries`), and says why.
 *
 * The distinction {@link readHistoryEntries} rests on, kept in one place: an empty store is a fact
 * worth telling a peer, a failed read is a claim we are not entitled to make. Exposed separately
 * because the reconciliation needs the MESSAGES, not just their ids and dates - a state key covers
 * deletions, edits and reactions, none of which a manifest entry carries - and reading the store
 * twice for one exchange is the cost this whole mechanism exists to avoid.
 */
export async function readHistoryMessages(
  groupId: string,
  { storage, deviceKeyB64, log }: HistoryStoreDeps,
  since = 0
): Promise<StoredMessage[] | null> {
  if (!storage) return null;
  try {
    const rows =
      since > 0
        ? await storage.getMessagesSince(groupId, since, deviceKeyB64)
        : await storage.getMessages(groupId, deviceKeyB64);
    return withoutDeviceLocal(rows);
  } catch (e) {
    log(
      `[HISTORY_DIGEST] Store read failed for ${groupId.slice(0, 8)}…: ${String(e).slice(0, 120)}`
    );
    return null;
  }
}

/**
 * The state key for `groupId` over this device's own window, reading the store only on a cache miss.
 *
 * Both sides of the comparison go through here: the asker to say what it holds, the responder to
 * check whether it agrees. That is what makes the common case free - two devices that agree exchange
 * one small frame and neither opens its store.
 */
export async function historyStateKeyWithInputsFor(
  groupId: string,
  since: number,
  deps: HistoryStoreDeps,
  unentitled: readonly ExclusionWindow[] = []
): Promise<{ key: string; inputs: string } | null> {
  return cachedHistoryStateKeyWithInputs(
    groupId,
    since,
    () => readHistoryMessages(groupId, deps, since),
    unentitled
  );
}

/**
 * Tells the elected responder what this device holds, in 16 characters, and asks whether it agrees.
 *
 * The FIRST leg of every reconciliation and usually the only one. A digest describes a store in
 * proportion to its size and costs a walk on both sides; this costs one frame, one conversation row
 * for the window, and - on a cache hit - no read of the MESSAGES at all. Only when the two keys
 * differ is a digest worth exchanging - see `handleHistoryRequest`, which asks for one at that point
 * and not before.
 *
 * Like the digest it rides inside MLS and never over the WebSocket: what a device holds is metadata
 * the server does not have and must not learn.
 *
 * @returns `false` when nothing went out - an unreadable store, or a send that failed. The caller
 *          treats that as "this group was not reconciled", never as "we agree".
 */
export async function sendHistoryStateKey(
  groupId: string,
  from: string,
  deps: HistoryStoreDeps,
  /** This device holds frames of the group it cannot read - see `holdsUnrepairedProof`. */
  incomplete = false
): Promise<boolean> {
  const { mlsService, log, storage } = deps;
  if (followerTabSendsNoHistoryFrame('state key', groupId, log)) return false;
  const since = await historyRangeStartFor(groupId, storage);
  // THE SPANS THIS DEVICE WAS NOT ENTITLED TO are left out of what it says it holds, and stated so
  // the responder leaves them out too: the answering peers withhold them by policy, and counting
  // them made every connection's key differ for ever (the entitlement floor). A server that cannot
  // say (or a list too long) states none, which is today's behaviour, said by the read.
  const windows = await readOwnWithheldWindows(
    groupId,
    userIdOfLeaf(from),
    deps,
    undefined,
    'describing the store over everything, as before'
  );
  const stated = windows === null ? null : encodeUnentitledWindows(windows);
  const unentitled = stated === null || windows === null ? [] : windows;
  const keyed = await historyStateKeyWithInputsFor(groupId, since, deps, unentitled);
  if (keyed === null) {
    log(`[HISTORY_STATE] Cannot describe ${groupId.slice(0, 8)}… - no readable store`);
    return false;
  }
  const { key, inputs } = keyed;

  // `incomplete` only when true: the ordinary probe keeps its exact shape on the wire.
  const bytes = encodeAppMessage(
    mkSystem(
      'history_state',
      JSON.stringify({
        from,
        key,
        since,
        ...(stated !== null && stated.length > 0 ? { unentitled: stated } : {}),
        ...(incomplete ? { incomplete: true } : {}),
      })
    )
  );
  try {
    await mlsService.sendMessage(groupId, bytes, undefined, DELIVERY.transport);
    log(
      `[HISTORY_STATE] Sent for ${groupId.slice(0, 8)}… - ${key}, from ${new Date(since).toISOString()} (${inputs})`
    );
    return true;
  } catch (e) {
    log(`[HISTORY_STATE] Send failed for ${groupId.slice(0, 8)}…: ${String(e).slice(0, 120)}`);
    return false;
  }
}

/**
 * The first leg of a reconciliation: the state key - or, when this device holds NOTHING for the
 * group, its digest straight away.
 *
 * WHY THE DIGEST FIRST FOR AN EMPTY STORE. Its state key can only be answered two ways: an equally
 * empty peer stays silent, and every other peer answers "describe yourself"
 * (`history_digest_request`), to which this device sends the digest it could have sent at once.
 * The digest of an empty store is as small as a key, and a responder answers a digest probe
 * directly (`handleHistoryRequest`, its last branch, since `v0.14.0`), so the exchange is ONE round
 * trip instead of two. That is the common shape after a sign-in: the device rejoins every group with
 * nothing stored, and each extra leg arrived as its own drain and its own full checkpoint (Mi 9T,
 * 2026-10-13: ~4 checkpoints per rejoined group, 247 in 432 s).
 *
 * A store that holds anything keeps the state key: there, agreement is likely and costs one frame
 * where a digest costs a walk on both sides. A count that cannot be read is not "empty", so it also
 * keeps the state key, which reads the store itself and says so when it cannot.
 *
 * @returns what the leg it chose returned - `false` when nothing went out.
 */
export async function sendHistoryProbe(
  groupId: string,
  from: string,
  deps: HistoryStoreDeps,
  /** This device holds frames of the group it cannot read - carried on whichever leg is chosen. */
  incomplete = false
): Promise<boolean> {
  const { storage, log } = deps;
  // A REGISTER OWED ASKS WITH THE DIGEST (`registerOwed.ts`): a state key that matches is answered
  // by silence, which would never deliver the state this device was admitted without.
  const account = userIdOfLeaf(from);
  if (isRegisterOwed(account, groupId) && !endSpentRegisterAsks(account, groupId)) {
    const asked = await sendHistoryDigest(groupId, from, deps, incomplete, true);
    // Counted once it LEFT, given back by a decline: the bound ends the asking after that many
    // asks brought no answer at all.
    if (asked) noteRegisterAsked(account, groupId);
    return asked;
  }
  let held: number | null = null;
  if (storage) {
    try {
      held = await storage.countMessages(groupId);
    } catch (e) {
      log(
        `[HISTORY_STATE] Could not count ${groupId.slice(0, 8)}…: ${String(e).slice(0, 120)} - describing it by its state key`
      );
    }
  }
  if (held === 0) return sendHistoryDigest(groupId, from, deps, incomplete);
  return sendHistoryStateKey(groupId, from, deps, incomplete);
}

/**
 * The responder's answer to a state key that did NOT match: *"we differ - describe yourself
 * properly."*
 *
 * It is addressed at the asking device rather than broadcast, for the same reason every other leg
 * is: building a digest is the expensive half of this mechanism, and only one device was elected to
 * do it. The asker answers with `sendHistoryDigest`, which lands on the SAME rendezvous - the second
 * probe of one solicitation, not a new one.
 */
export async function sendHistoryDigestRequest(
  groupId: string,
  request: { from: string; to: string },
  { mlsService, log }: HistorySendDeps,
  /** Both keys and our inputs, so the line names what differs (see `summarizeStateKeyInputs`). */
  detail?: string
): Promise<void> {
  if (followerTabSendsNoHistoryFrame('digest request', groupId, log)) return;
  const bytes = encodeAppMessage(
    mkSystem('history_digest_request', JSON.stringify({ ...request }))
  );
  try {
    await mlsService.sendMessage(groupId, bytes, undefined, DELIVERY.transport);
    log(
      `[HISTORY_STATE] Keys differ for ${groupId.slice(0, 8)}… - asked ${request.to} to describe${detail ? ` (${detail})` : ''}`
    );
  } catch (e) {
    log(
      `[HISTORY_STATE] Could not ask ${request.to} to describe ${groupId.slice(0, 8)}…: ${String(e).slice(0, 120)}`
    );
  }
}

/**
 * Tells the asker where this device's completeness BEGINS, when that is later than the instant it
 * asked from.
 *
 * **This is the fact that makes "the answer was shorter than I asked for" decidable.** A phone
 * asking from five years back and a browser keeping ninety days will produce a clipped answer every
 * single time, by construction and not by fault. Without this frame the asker sees only an absence,
 * and an absence cannot be told apart from "the conversation has no more history" - so it either
 * believes itself complete, or re-asks the same peer for ever. Neither terminates on anything.
 *
 * The responder KNOWS its own window. Making the asker discover it by failing is exactly the shape
 * the durable rule forbids, so the discriminator is carried from where it is already known.
 *
 * **Sent LAST and only when narrower.** Last, because MLS orders one sender's frames: everything the
 * responder could give has already been sent when this lands, so it reads as *"that is all, and I am
 * complete only from here"*. Only when narrower, because silence must keep meaning *"I cover what
 * you asked"* - two devices of the same platform are the common case and must still cost one frame.
 */
export async function sendHistoryCoverage(
  groupId: string,
  answer: { from: string; to: string; since: number; coveredFrom: number },
  { mlsService, log }: HistorySendDeps
): Promise<void> {
  if (followerTabSendsNoHistoryFrame('coverage', groupId, log)) return;
  const bytes = encodeAppMessage(mkSystem('history_coverage', JSON.stringify({ ...answer })));
  try {
    await mlsService.sendMessage(groupId, bytes, undefined, DELIVERY.transport);
    log(
      `[HISTORY_COVERAGE] Told ${answer.to} we are complete only from ${new Date(answer.coveredFrom).toISOString()} in ${groupId.slice(0, 8)}…`
    );
  } catch (e) {
    // Losing this leaves the asker believing the answer covered its window - which is the state this
    // frame exists to end - so it is never swallowed silently.
    log(
      `[HISTORY_COVERAGE] Could not state our coverage to ${answer.to} for ${groupId.slice(0, 8)}…: ${String(e).slice(0, 120)}`
    );
  }
}

/**
 * Tells an asker that holds frames it cannot read that THIS member holds nothing in its window that
 * it lacks - so it cannot be the one that repairs them, and the asker should elect another.
 *
 * **The one case where silence would be a lie.** Silence means "we agree", and for an ordinary asker
 * agreeing is the end of the exchange. An asker that can PROVE its store incomplete is not done when
 * a peer agrees: two members can hold the same gap while a third holds the messages (HEAL-repair,
 * 2026-09-08: the random election reached the holder one time in three, and the walk stopped on the
 * other two). Sent only when the probe carried that proof, so the common agreement still costs one
 * frame. Answered by `noteCannotRepair` on the asker.
 */
export async function sendHistoryCannotRepair(
  groupId: string,
  answer: { from: string; to: string; since: number },
  { mlsService, log }: HistorySendDeps
): Promise<void> {
  if (followerTabSendsNoHistoryFrame('cannot-repair', groupId, log)) return;
  const bytes = encodeAppMessage(mkSystem('history_cannot_repair', JSON.stringify({ ...answer })));
  try {
    await mlsService.sendMessage(groupId, bytes, undefined, DELIVERY.transport);
    log(
      `[HISTORY_REQ] Told ${answer.to} we hold nothing it lacks in ${groupId.slice(0, 8)}… - it should ask another member`
    );
  } catch (e) {
    // Losing this leaves the asker waiting on a member that has finished - the silence this frame
    // exists to end - so it is never swallowed.
    log(
      `[HISTORY_REQ] Could not tell ${answer.to} we hold nothing it lacks in ${groupId.slice(0, 8)}…: ${String(e).slice(0, 120)}`
    );
  }
}

/**
 * The key ONE history ask carries (option B, `$lib/crypto/historySeal`), or `null` when the engine
 * cannot mint one - then the ask is NOT sent: an ask without a key invites an unsealed answer, and
 * an engine that cannot mint is a defect of this build, said at error. The next reconciliation asks
 * again; nothing here retries.
 */
async function askKeyOrNothing(
  groupId: string,
  tag: string,
  { mlsService }: HistorySendDeps
): Promise<HistoryAnswerKey | null> {
  try {
    return await mintHistoryAnswerKey(mlsService.historySealEngine());
  } catch (e) {
    console.error(
      `[${tag}] Could not mint the answer key of an ask in ${groupId.slice(0, 8)}… - ${String(e).slice(0, 160)}; nothing asked`
    );
    return null;
  }
}

/**
 * Asks the elected responder for a bounded slice of history OLDER than anything this device holds -
 * the scrollback, driven by a reader rather than by a connection.
 *
 * It states `before` (we hold nothing older than this) and `limit` (how much we will take at once),
 * so the answer is bounded whatever the conversation's size. `since` is stated too and is what stops
 * the ask from reaching below the shared floor.
 *
 * A range is a third kind of probe on the same rendezvous rather than a mechanism of its own,
 * because it is the same question asked at a different boundary - and it must go through the same
 * election, or every member would answer one reader's scroll.
 */
export async function sendHistoryRangeRequest(
  groupId: string,
  request: { from: string; before: number; limit: number; since: number },
  { mlsService, log }: HistorySendDeps
): Promise<boolean> {
  if (followerTabSendsNoHistoryFrame('range request', groupId, log)) return false;
  // The ask is recorded BEFORE it leaves, under the id the frame carries: an addressed answer is
  // accepted only against it (`historyAddressing.ts`), and it can arrive before the send resolves.
  const key = await askKeyOrNothing(groupId, 'HISTORY_RANGE', { mlsService, log });
  if (key === null) return false;
  const requestId = mintHistoryRequestId();
  noteHistoryAsk(
    groupId,
    requestId,
    { kind: 'range', since: request.since, before: request.before, askedAt: Date.now() },
    key.secret
  );
  const bytes = encodeAppMessage(
    mkSystem('history_range', JSON.stringify({ ...request, requestId, answerKey: key.answerKey }))
  );
  try {
    await mlsService.sendMessage(groupId, bytes, undefined, DELIVERY.transport);
    log(
      `[HISTORY_RANGE] Asked for up to ${request.limit} message(s) before ${new Date(request.before).toISOString()} in ${groupId.slice(0, 8)}…`
    );
    return true;
  } catch (e) {
    log(`[HISTORY_RANGE] Send failed for ${groupId.slice(0, 8)}…: ${String(e).slice(0, 120)}`);
    return false;
  }
}

/**
 * Broadcasts what this device holds for `groupId`, so whichever member the server elects can answer
 * with the DIFFERENCE instead of its entire store.
 *
 * `from` is carried in the payload because an MLS application message identifies its sender by USER
 * and this exchange is addressed per DEVICE - a user with three devices must be able to solicit from
 * one of them without the other two being answered in its place. The receiver checks the claimed
 * user id against the authenticated MLS sender, so the only thing a device can lie about is which of
 * its OWNER's devices it is.
 *
 * It rides inside MLS, never over the WebSocket: the ids of the messages a device kept are metadata
 * the server does not hold today and must not learn.
 *
 * **The digest says what we HAVE; `since` says what we WANT, and they are not the same set.** The
 * digest is deliberately NOT clipped: a device holding messages below its own window can still serve
 * them to a peer whose window reaches further back, and describing them truthfully is what lets it.
 * `since` bounds the ANSWER only.
 */
export async function sendHistoryDigest(
  groupId: string,
  from: string,
  deps: HistoryStoreDeps,
  /** This device holds frames of the group it cannot read - see `holdsUnrepairedProof`. */
  incomplete = false,
  /** This device is owed the conversation's state - see `registerOwed.ts`. */
  register = false
): Promise<boolean> {
  const { mlsService, log, storage } = deps;
  if (followerTabSendsNoHistoryFrame('digest', groupId, log)) return false;
  const entries = await readHistoryEntries(groupId, deps);
  if (entries === null) {
    log(`[HISTORY_DIGEST] Cannot describe ${groupId.slice(0, 8)}… - no readable store`);
    return false;
  }

  const digest = await buildHistoryDigest(entries);
  const since = await historyRangeStartFor(groupId, storage);
  const summary =
    digest.mode === 'ids'
      ? `${digest.ids.length} id(s)`
      : `${digest.ranges.length} slice(s) at depth ${digest.depth}`;
  // Recorded before it leaves - see `sendHistoryRangeRequest`. The answer to a digest is the diff
  // the responder computes, bounded by the `since` stated here.
  const key = await askKeyOrNothing(groupId, 'HISTORY_DIGEST', deps);
  if (key === null) return false;
  const requestId = mintHistoryRequestId();
  noteHistoryAsk(
    groupId,
    requestId,
    { kind: 'digest', since, askedAt: Date.now(), ...(register ? { register: true } : {}) },
    key.secret
  );
  const bytes = encodeAppMessage(
    mkSystem(
      'history_digest',
      JSON.stringify({
        from,
        digest,
        since,
        requestId,
        answerKey: key.answerKey,
        ...(incomplete ? { incomplete: true } : {}),
        ...(register ? { register: true } : {}),
      })
    )
  );
  try {
    await mlsService.sendMessage(groupId, bytes, undefined, DELIVERY.transport);
    log(
      `[HISTORY_DIGEST] Sent for ${groupId.slice(0, 8)}… - ${digest.mode} mode, ${summary}, asking from ${new Date(since).toISOString()}${register ? ', and for the register' : ''}`
    );
    return true;
  } catch (e) {
    log(`[HISTORY_DIGEST] Send failed for ${groupId.slice(0, 8)}…: ${String(e).slice(0, 120)}`);
    return false;
  }
}

/**
 * THE NEWCOMER'S ASK UNDER A HISTORY GRANT (`historyGrant.ts`, owner 2026-11-25): this device's
 * digest, sent to the GRANTING device alone, naming the grant. It is an ordinary keyed digest ask -
 * the same digest, request id and answer key `sendHistoryDigest` sends - so its answer is the
 * ordinary diff, sealed to this ask and addressed to this device; it differs in two things only:
 *
 * - it names `to` (the granter) and the `grantId`, and only that device answers it - no election,
 *   since the history given is the granter's own;
 * - the ask is kept WITH the grant (`grant` in {@link noteHistoryAsk}), so its answer is taken from
 *   the granter alone and checked against our windows lifted from the grant's date.
 *
 * `since` is the later of the grant's date and this device's own history window: "everything" is
 * bounded by the window every answer is bounded by, never more.
 */
export async function sendHistoryGrantAsk(
  groupId: string,
  grant: { grantId: string; granter: string; since: number },
  from: string,
  deps: HistoryStoreDeps
): Promise<boolean> {
  const { mlsService, log, storage } = deps;
  if (followerTabSendsNoHistoryFrame('grant ask', groupId, log)) return false;
  const entries = await readHistoryEntries(groupId, deps);
  if (entries === null) {
    log(`[HISTORY_GRANT] Cannot describe ${groupId.slice(0, 8)}… - no readable store, no ask`);
    return false;
  }
  const digest = await buildHistoryDigest(entries);
  const since = Math.max(grant.since, await historyRangeStartFor(groupId, storage));
  const key = await askKeyOrNothing(groupId, 'HISTORY_GRANT', deps);
  if (key === null) return false;
  const requestId = mintHistoryRequestId();
  noteHistoryAsk(
    groupId,
    requestId,
    {
      kind: 'digest',
      since,
      askedAt: Date.now(),
      grant: { grantId: grant.grantId, granter: grant.granter, since: grant.since },
    },
    key.secret
  );
  const bytes = encodeAppMessage(
    mkSystem(
      HISTORY_GRANT_ASK_EVENT,
      JSON.stringify({
        from,
        to: grant.granter,
        grantId: grant.grantId,
        digest,
        since,
        requestId,
        answerKey: key.answerKey,
      })
    )
  );
  try {
    await mlsService.sendMessage(groupId, bytes, undefined, DELIVERY.transport);
    log(
      `[HISTORY_GRANT] Asked ${grant.granter} for the history it granted in ${groupId.slice(0, 8)}… from ${since > 0 ? new Date(since).toISOString() : 'the beginning'}`
    );
    return true;
  } catch (e) {
    log(`[HISTORY_GRANT] Ask failed for ${groupId.slice(0, 8)}…: ${String(e).slice(0, 120)}`);
    return false;
  }
}

/**
 * THE PRESS OF "ENVOYER L'HISTORIQUE DES MESSAGES" (owner, 2026-11-25): grants `newcomer` the
 * messages THIS device holds in `groupId` from `since` (`0` = everything).
 *
 * The grant is recorded durably BEFORE it leaves (the newcomer's ask can come back before the send
 * resolves, and a reload must still answer it), then sent as a VISIBLE notice every member draws -
 * the acting device included, under the same id (`sendVisibleNotice`). Nothing else is sent here: the
 * messages leave when the newcomer's devices ask (`sendHistoryGrantAsk`), sealed to each ask.
 *
 * Throws when the grant could not be recorded or sent, so the caller can say so; a recorded grant
 * whose send failed is harmless - no newcomer device can name it.
 */
export async function grantHistoryToNewcomer(params: {
  mlsService: IMlsService;
  groupId: string;
  /** This account (the granter's user). */
  userId: string;
  newcomer: string;
  since: number;
  own: OwnNotice;
}): Promise<HistoryGrant> {
  const { mlsService, groupId, userId, newcomer, since, own } = params;
  const grant: HistoryGrant = {
    grantId: mintGrantId(),
    newcomer: canonicalUserId(newcomer),
    granter: digestIdentity(userId, mlsService.getDeviceId()),
    since: Math.max(0, Math.floor(since)),
  };
  if (!noteIssuedGrant(userId, groupId, grant)) {
    throw new Error('the grant could not be recorded on this device');
  }
  await sendVisibleNotice(
    mlsService,
    groupId,
    HISTORY_GRANT_EVENT,
    historyGrantPayload(grant),
    own
  );
  console.log(
    `[HISTORY_GRANT] ${groupId.slice(0, 8)}… - granted ${grant.newcomer.slice(0, 8)} our history from ${grant.since > 0 ? new Date(grant.since).toISOString() : 'the beginning'} (grant ${grant.grantId.slice(0, 8)})`
  );
  return grant;
}

/**
 * Asks one specific device for the messages this one is missing, by id or - when the digest could
 * only resolve to a slice of the id space - by slice.
 *
 * `depth` travels with the prefixes and is not optional for them: a prefix means nothing without the
 * depth it was computed at, and the answering device must re-slice its own store at exactly that
 * depth rather than at the one its own size would pick (see `diffHistoryDigest`).
 *
 * Split across several frames because a diff is unbounded (a device back after a month away can be
 * short thousands of messages) while an MLS application message is not.
 *
 * A pull is an ASK, so it states `since` exactly as a digest does - and it must state its OWN, never
 * the one that arrived on the digest it is answering. The two devices have different windows: a
 * phone diffing against a browser's digest asks back for five years, and reusing the browser's
 * ninety days would silently cap the phone at the shortest window in the conversation.
 */
export async function sendHistoryPull(
  groupId: string,
  request: {
    from: string;
    to: string;
    ids?: readonly string[];
    prefixes?: readonly string[];
    depth?: number;
    /** Where OUR window opens. Anything the answerer holds below it is not wanted. */
    since: number;
  },
  { mlsService, log }: HistorySendDeps
): Promise<void> {
  if (followerTabSendsNoHistoryFrame('pull', groupId, log)) return;
  const { from, to, ids, prefixes, depth, since } = request;
  const frames: Array<Record<string, unknown>> =
    ids && ids.length > 0
      ? chunkIds(ids).map((batch) => ({ from, to, ids: batch, since }))
      : prefixes && prefixes.length > 0 && depth
        ? [{ from, to, prefixes: [...prefixes], depth, since }]
        : [];

  if (frames.length === 0) return;

  for (const payload of frames) {
    // One ask per frame, each bounded by exactly what it names - see `sendHistoryRangeRequest`.
    const key = await askKeyOrNothing(groupId, 'HISTORY_PULL', { mlsService, log });
    if (key === null) return;
    const requestId = mintHistoryRequestId();
    noteHistoryAsk(
      groupId,
      requestId,
      {
        kind: 'pull',
        since,
        ids: (payload.ids as string[] | undefined) ?? [],
        prefixes: (payload.prefixes as string[] | undefined) ?? [],
        depth: payload.depth as number | undefined,
        askedAt: Date.now(),
      },
      key.secret
    );
    const bytes = encodeAppMessage(
      mkSystem('history_pull', JSON.stringify({ ...payload, requestId, answerKey: key.answerKey }))
    );
    try {
      await mlsService.sendMessage(groupId, bytes, undefined, DELIVERY.transport);
    } catch (e) {
      log(`[HISTORY_PULL] Send failed for ${groupId.slice(0, 8)}…: ${String(e).slice(0, 120)}`);
      return;
    }
  }
  log(
    `[HISTORY_PULL] Asked ${to} for ${ids?.length ?? 0} id(s) / ${prefixes?.length ?? 0} slice(s) in ${groupId.slice(0, 8)}… (${frames.length} frame(s))`
  );
}

/**
 * Sends only the messages named by `ids`, which is what a diff resolves to.
 *
 * `to` addresses the answer at the device that asked; see {@link bundleFrame}.
 *
 * **An empty selection sends nothing at all**, and that is a simplification the state key paid for.
 * An empty bundle used to be an ANSWER - "I compared my whole store and you are missing nothing" -
 * because a durable marker on the other side needed something authoritative to discharge it. There
 * is no marker: a device that receives nothing simply holds what it held, and the comparison runs
 * again on the next connection. So the three-way `emptyMeans` and the `vouched` flag it put on the
 * wire are both gone, along with the deadlock they existed to work around (two peers each entitled
 * to answer, neither able to vouch).
 *
 * **This is where the asker's window is honoured, and the only place it can be.** The clip is by
 * timestamp, and an id list carries no timestamps - only the device HOLDING a message knows when it
 * was sent. So an asker states `since` and the answerer drops what falls below it here, once, rather
 * than every caller filtering an id list it cannot date.
 *
 * **`since` is required, and has no default.** It used to fall back to 0 - answer in full - so that
 * an ask stating no window still got served. Nothing reaches this without one: every ask carries it,
 * and the one path that genuinely has no window to state pushes {@link sendFullHistoryBundle}
 * instead, which is a different function. A default here could therefore only ever have hidden a
 * malformed frame, and `0` is a legitimate window, so it hid it as a normal answer.
 */
export async function sendHistoryBundleForIds(
  groupId: string,
  ids: readonly string[],
  deps: HistoryStoreDeps,
  opts: {
    to: string;
    chunkSize?: number;
    since: number;
    /** The `requestId` of the ask this answers - echoed so the asker can accept it addressed. */
    requestId: string;
    /** The seal the ask's `answerKey` asks for: the answer is sealed to it, or not sent. */
    seal: AnswerSeal;
    /**
     * Also send every TOMBSTONE this device holds in the window, whether the asker lacks the id or
     * not - the answer to a digest. The digest names ids only, while the state key that asked for
     * it counts deletions too: two devices that differ only on a deletion compare equal ids, and the
     * ids alone never told the asker what it missed - it asked again at every connection, for ever.
     * A tombstone carries no body, and the asker applies it to the row it holds on its author's
     * proof (`vetBundle`, `tombstoneHeld`).
     */
    withTombstones?: boolean;
    /**
     * The start date of the HISTORY GRANT this answers (`historyGrant.ts`): the reader's arrival span
     * is lifted from it, and nothing else ({@link readerHistorySelection}).
     */
    grantSince?: number;
  }
): Promise<void> {
  const { storage, mlsService, log } = deps;
  const { to, chunkSize = 200, since, requestId, seal, withTombstones = false, grantSince } = opts;
  if (followerTabSendsNoHistoryFrame('bundle for ids', groupId, log)) return;
  if (!storage) {
    log(`[HISTORY_BUNDLE] No storage - cannot serve ${groupId.slice(0, 8)}…`);
    return;
  }

  const wanted = new Set(ids);
  if (wanted.size === 0 && !withTombstones) return;

  const held = await readHistoryMessages(groupId, deps, since);
  if (held === null) {
    // A read that FAILED proves nothing about the group: stay silent so the requester retries
    // against another member rather than concluding it is already complete.
    return;
  }
  const matching = held.filter((m) => wanted.has(m.id) || (withTombstones && m.isDeleted === true));
  const inWindow = matching.filter((m) => isWithinHistoryRange(Number(m.timestamp), since));
  const selected = withinTombstoneCeiling(groupId, inWindow, wanted, log);
  const clipped = matching.length - selected.length;
  if (clipped > 0) {
    log(
      `[HISTORY_BUNDLE] Held ${clipped} message(s) below the asker's window for ${groupId.slice(0, 8)}… - not sent`
    );
  }

  if (selected.length === 0) {
    log(
      `[HISTORY_BUNDLE] Nothing to add for ${groupId.slice(0, 8)}… - saying nothing, the comparison runs again on the next connection`
    );
    return;
  }

  const state = await storedConversationState(groupId, storage);
  const outcome = await sendBundleChunks(
    groupId,
    selected,
    { mlsService, log },
    { chunkSize, to, state, answer: { requestId, seal }, grantSince }
  );
  if (outcome.kind !== 'sent') return;
  log(
    `[HISTORY_BUNDLE] Diff sent for ${groupId.slice(0, 8)}…: ${outcome.count} of ${wanted.size} requested message(s)`
  );
}

/**
 * `selected` with the tombstones nobody asked for by id cut to the newest
 * {@link HISTORY_TOMBSTONES_PER_ANSWER}, in the order they came in; what is cut is said at warn.
 */
function withinTombstoneCeiling(
  groupId: string,
  selected: StoredMessage[],
  wanted: ReadonlySet<string>,
  log: (msg: string) => void
): StoredMessage[] {
  const extra = selected.filter((m) => !wanted.has(m.id));
  if (extra.length <= HISTORY_TOMBSTONES_PER_ANSWER) return selected;
  const kept = new Set(
    [...extra]
      .sort((a, b) => Number(b.timestamp) - Number(a.timestamp))
      .slice(0, HISTORY_TOMBSTONES_PER_ANSWER)
      .map((m) => m.id)
  );
  const line = `[HISTORY_BUNDLE] ${extra.length} tombstone(s) held in the window for ${groupId.slice(0, 8)}… - the newest ${HISTORY_TOMBSTONES_PER_ANSWER} sent, ${extra.length - HISTORY_TOMBSTONES_PER_ANSWER} older not`;
  console.warn(line);
  log(line);
  return selected.filter((m) => wanted.has(m.id) || kept.has(m.id));
}

/**
 * Answers a REGISTER ask (`registerOwed.ts`): a newcomer's digest that also asked for the
 * conversation's NICKNAME REGISTER, which the join push may never have brought it (an offline
 * newcomer is pushed nothing).
 *
 * ONE frame, no message, sent before the diff by the same elected responder: addressed to the asker
 * alone and sealed to its ask's key, like every answer to an ask, and never closing the ask (the
 * diff's last chunk does). A register ask is only ever made with a key (it is new with the seal), so
 * there is no unsealed form: the caller answers an unkeyed one with nothing. Sent ONLY addressed: the
 * register is a relayer's word about what others did, taken by its one reader on the strength of its
 * own ask, and a broadcast would hand it to every member without that. Withheld from an unvouched
 * device like everything else it could be told - and SAID to be: the asker is answered
 * `register: 'withheld'` through the same gates and the same seal, so its asking ends on a typed
 * cause it can name rather than on a silence it would have to read as a defect. The verdict is all
 * it learns, and the conversation already shows it the unvouched-device notice.
 *
 * **THE REGISTER AND NOTHING ELSE** - not the pins, the floor or the read marks the push carries. The
 * ask's key is public (it rides the ask), so ANY member can answer it and take one of its answerer
 * slots; the nickname merge bounds what such an answer can do (unverified, current members only,
 * dated within the bundle's server time), while a floor taken from it would hide history from this
 * device for good (history-answer-addressing.md, "The newcomer asks for its register").
 *
 * **DECLINED BY A DEVICE THAT NEVER TOOK ITS OWN REGISTER** (`registerNeverTaken` - whether or not
 * it still asks): it holds none to restate, and an empty one would end the asker's entry on nothing.
 * It answers instead, through the same gates and the same seal, with `register: 'none'` - a typed
 * decline the asker does not count against its bound (review of #3777, P2-b).
 *
 * @returns whether the frame left.
 */
export async function sendRegisterAnswer(
  groupId: string,
  deps: HistoryStoreDeps,
  opts: { to: string; requestId: string; seal: AnswerSeal }
): Promise<boolean> {
  const { mlsService, log } = deps;
  const { to, requestId, seal } = opts;
  const short = groupId.slice(0, 8);
  if (followerTabSendsNoHistoryFrame('register answer', groupId, log)) return false;
  const verdict = await historyWithheldAfterSettling(groupId, to, mlsService, log);
  // Undecided device events say nothing about the asker: nothing is sent, the next ask settles again.
  if (verdict === 'unsettled') return false;
  const withheld = verdict === 'withheld';
  // A sealed conversation answers no history to anyone, and its seal is permanent: the asker is
  // told 'none' (nothing to restate), never 'withheld', which promises a member's Add reopens it.
  const sealedHere = verdict === 'sealed';
  if (sealedHere) {
    log(
      `[REGISTER] ${to}'s register in ${short}… answered 'none' - history is sealed in this conversation`
    );
  }
  const routing = await readerHistorySelection(groupId, [], { mlsService, log }, userIdOfLeaf(to));
  if (routing === null) {
    log(
      `[REGISTER] ${to}'s register in ${short}… not answered - the windows could not be read, and a register is never broadcast`
    );
    return false;
  }
  const holds =
    !withheld && !sealedHere && !registerNeverTaken(userIdOfLeaf(seal.answerer), groupId);
  const nicknames = holds ? nicknameEntries(groupId) : [];
  const register: RegisterAnswer = withheld ? 'withheld' : holds ? true : 'none';
  // The group's dated picture, restated like the nicknames: an asker that missed the picture frame
  // takes it from this answer when it is newer than the one it holds (`withRestatedGroupImage`).
  const stored =
    holds && deps.storage ? await storedConversationState(groupId, deps.storage) : undefined;
  const groupImage = stored?.groupImage;
  const groupName = stored?.groupName;
  let bytes: Uint8Array;
  try {
    bytes = await sealedBundleFrame(groupId, [], to, mlsService, {
      state: {
        ...(nicknames.length > 0 ? { nicknames } : {}),
        ...(groupImage ? { groupImage } : {}),
        ...(groupName ? { groupName } : {}),
      },
      answer: { requestId, seal, register },
      last: false,
    });
  } catch (e) {
    console.error(
      `[REGISTER] Could not seal ${to}'s register in ${short}… - ${String(e).slice(0, 160)}; nothing sent`
    );
    return false;
  }
  try {
    await mlsService.sendMessage(groupId, bytes, undefined, addressedHistoryAnswer(to));
    log(
      register === 'withheld'
        ? `[REGISTER] Declined ${to}'s register in ${short}… - it entered unvouched, history is withheld from it until a member vouches for it (sealed)`
        : holds
          ? `[REGISTER] Answered ${to}'s register in ${short}… (${nicknames.length} nickname(s), sealed)`
          : `[REGISTER] Declined ${to}'s register in ${short}… - this device never took its own (sealed)`
    );
    return true;
  } catch (e) {
    if (e instanceof AddressedUnsupportedError) {
      log(
        `[REGISTER] ${to} cannot be addressed in ${short}… - its register waits for its next ask`
      );
      return false;
    }
    log(`[REGISTER] Send failed for ${to} in ${short}…: ${String(e).slice(0, 120)}`);
    return false;
  }
}

/**
 * Answers a scrollback ask: the newest messages strictly OLDER than `before`, at most `limit` of
 * them, never below `since`.
 *
 * Bounded from both ends on purpose, which is what makes it usable on a conversation of any size: a
 * reader scrolling up asks again when it reaches the top of what arrived, so the cost is paid one
 * page at a time by the person actually reading, rather than as one unbounded answer that has to be
 * chunked and freezes the list when it lands.
 *
 * NEWEST-first selection, oldest-first delivery: the page a reader wants is the one immediately
 * before what they can already see, and the messages inside it must still arrive in reading order.
 */
export async function sendHistoryRangeBundle(
  groupId: string,
  deps: HistoryStoreDeps,
  opts: {
    to: string;
    before: number;
    limit: number;
    since?: number;
    /** The `requestId` of the range ask this answers. */
    requestId: string;
    /** The seal the range ask's `answerKey` asks for: the answer is sealed to it, or not sent. */
    seal: AnswerSeal;
  }
): Promise<void> {
  const { storage, mlsService, log } = deps;
  const { to, before, limit, since = 0, requestId, seal } = opts;
  if (followerTabSendsNoHistoryFrame('range bundle', groupId, log)) return;
  if (!storage) {
    log(`[HISTORY_RANGE] No storage - cannot serve ${groupId.slice(0, 8)}…`);
    return;
  }

  const held = await readHistoryMessages(groupId, deps);
  if (held === null) return;

  const inRange = held.filter((m) => {
    const at = Number(m.timestamp);
    // An undated message cannot be placed in a range, and a scrollback is entirely about placement:
    // including it would put it at an arbitrary point of the reader's list on one device only.
    if (!Number.isFinite(at)) return false;
    return at < before && at >= since;
  });
  if (inRange.length === 0) {
    log(
      `[HISTORY_RANGE] Hold nothing before that point in ${groupId.slice(0, 8)}… - staying silent`
    );
    return;
  }

  const page = inRange.slice(-Math.max(1, limit));
  const state = await storedConversationState(groupId, storage);
  const outcome = await sendBundleChunks(
    groupId,
    page,
    { mlsService, log },
    { chunkSize: 200, to, state, answer: { requestId, seal } }
  );
  if (outcome.kind !== 'sent') return;
  log(
    `[HISTORY_RANGE] Sent ${outcome.count} of ${inRange.length} message(s) older than ${new Date(before).toISOString()} for ${groupId.slice(0, 8)}…`
  );
}

export type { HistoryDigest };
