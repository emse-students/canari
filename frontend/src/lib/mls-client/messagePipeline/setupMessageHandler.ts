import {
  buildConversationRow,
  canRepresentThePeer,
  findConversationKeyByGroupId,
  findDirectConversationByPeer,
  isDirectConversationWith,
  moveDirectConversationRows,
  parseDirectPeerFromName,
  restoredConversationRow,
  retypedAsGroup,
  selfConversationIdentity,
} from '$lib/utils/chat/conversations';
import { noteGroupTreeChanged } from '$lib/utils/chat/groupTreeMembers';
import {
  absorbDuringDrain,
  closeTallyDrain,
  describeDrainTally,
  openTallyDrain,
  resetDrainTally,
} from './drainTally';
import {
  closeOwnWindowsDrain,
  openOwnWindowsDrain,
  readOwnWindowsMemo,
  resetOwnWindowsMemo,
} from '$lib/utils/chat/ownWindowsMemo';
import { decodeAppMessage, type IAppMessage } from '$lib/proto/codec';
import { recordAuthorship } from '$lib/crypto/messageAuthorship';
import { canonicalUserId } from '$lib/mls-client/leafIdentity';
import { isKindRewriteError } from '$lib/mls-client/conversationKind';
import { selfTreeState } from '$lib/utils/chat/selfThreadTree';
import {
  decideDirectCandidate,
  directTreeVerdict,
  lacksEvidenceOfGroup,
  reconfirmDirectRowFromTree,
  withoutPlaceholderMark,
} from '$lib/utils/chat/directTree';
import { drainForkFindings } from '$lib/mls-client/integrityFindings';
import {
  appMessageSentAtMs,
  appMsgToEnvelope,
  normalizeMessageId,
} from '$lib/utils/chat/messageUtils';
import { receivedNoticeTime } from '$lib/utils/chat/visibleNotices';
import {
  requestReAdd,
  cancelReAdd,
  reAddIsInFlight,
  endOnKindRewrite,
  resetReAddCooldowns,
  type ReAddOptions,
} from '$lib/utils/chat/recovery';
import {
  markEpochGap,
  clearEpochGap,
  resetEpochGapRegistry,
} from '$lib/utils/chat/epochGapRegistry';
import { replayAndRecord } from '$lib/utils/chat/commitReplay';
import { runExclusiveForGroup } from '$lib/utils/chat/groupMutationQueue';
import { settlePendingFor } from '$lib/utils/chat/pendingMutationStore';
import { SYSTEM_EVENTS_OWING_THEIR_ROW } from './systemEventsOwingTheirRow';
import { handleSystemEvent } from './systemMessageHandler';
import { handleChannelEvent } from './channelEventHandler';
import { noteUnackedFrame, refusedBacklogIsQueued } from './unackedFrames';
import type { IStorage, StoredMessage } from '$lib/db';
import { saveMessagesIfAbsentIsolated } from '$lib/db/rowWriteFailure';
import type { ChatMessage, Conversation } from '$lib/types';
import {
  frameFingerprint,
  hasFrameBeenProcessed,
  noteFrameProcessed,
  takeFrameDispatchFailed,
} from '../inboundFrameLedger';
import {
  answerAfterMailboxDrained,
  isReconcileRaised,
  noteOwnDeviceLive,
  raiseReconcile,
} from '$lib/utils/chat/historyReconcile';
import { digestIdentity } from '$lib/utils/chat/historyDigestRendezvous';
import { retryOverheardPull } from '$lib/utils/chat/historyDiffAnswer';
import { takeOwedPulls } from '$lib/utils/chat/historyOverheardPull';
import { noteJoinSolicited, startHistoryAskSession } from '$lib/utils/chat/historyAddressing';
import { noteRegisterOwed } from '$lib/utils/chat/registerOwed';
import { isInsideExclusion, readOwnWithheldWindows } from '$lib/utils/chat/historyEntitlement';
import { forgetBackgroundJoin, takeBackgroundJoined } from '$lib/utils/chat/backgroundJoins';
import { whoMarkedFrame } from '$lib/utils/chat/historySeenLedger';
import {
  hasHistoryFrameBeenConsumed,
  markHistoryFrameConsumed,
  retractFrameConsumed,
  noteFrameConsumed,
} from '$lib/utils/chat/history';
import type { IncomingDeliveryMeta } from '../incomingDelivery';
import { classifyIncomingDecryptError } from '../mlsDecryptError';
import { SenderMismatchError } from '../verifiedSender';
import { isFrameFromThisDevice } from '../ownDeviceFrame';
import { createMlsStatePersister } from '../mlsStatePersister';
import { receiveSkipBudgetForPlatform } from '../receiveCheckpointSkip';
import { installMlsStatePersisterLifecycle } from '../mlsStatePersisterLifecycle';
import { registerMlsStatePersister } from '../mlsStatePersisterRegistry';
import { applyReactionFrame } from './reactionFrame';
import { createCatchupWrites } from './catchupWrites';
import { isLiveDelivery } from '$lib/utils/chat/reactionNotification';
import type { MessageHandlerDeps } from './deps';
import {
  membershipIsDurablyLost,
  readLocalMembership,
  retireIfEvicted,
  retireIfServerRecordsRemoval,
  retractEvictionNotice,
} from '$lib/utils/chat/eviction';
import { isNotAGroupMember } from '$lib/mls-client/notAGroupMember';
import { dropGroupState } from '$lib/utils/chat/dropGroupState';
import { holdsGroupState } from '$lib/utils/chat/groupUsability';
import {
  awaitExternalCommitVerdict,
  externalCommitAwaitsVerdict,
} from '$lib/utils/chat/externalCommitVerdict';
import { isDistributionGroupMeta } from '$lib/utils/chat/groupLifecycle';
import type { GroupMeta, IMlsService, InvitationReportOutcome } from '../IMlsService';
import type { RowOwed } from '../rowsOwed';
import { channelScope, workspaceScope } from '../distributionScope';
import { workspaceForChannel } from '$lib/utils/graine/runtime';
import { noteServerTime } from '$lib/utils/chat/serverClock';
import { recordRekey } from '$lib/utils/chat/endedConversations';
import { recordConversationMove } from '$lib/utils/chat/conversationMoves';
import { swallowed } from '$lib/utils/swallowed';
export type { MessageHandlerDeps } from './deps';

/**
 * Short-lived message buffered while waiting for a Welcome. `deliveryMeta` is the delivery it
 * arrived with, replayed with it: an addressed history answer can reach a joining device before its
 * Welcome, and without it the replay read the answer as a broadcast.
 */
type PendingMsg = {
  sender: string;
  content: Uint8Array;
  deliveryMeta: IncomingDeliveryMeta | undefined;
};

/**
 * AN ADDRESSED CONVERSATION FRAME IS A HISTORY ANSWER OR NOTHING (step A, rule 5 of
 * docs/wiki/protocols/history-answer-addressing.md). The server routed it to this device alone, so
 * nobody else in the group sees it: a message, an edit or a reaction sent that way would show this
 * device a conversation the rest of the group never saw. No honest build sends one - every other
 * frame of a conversation reaches the whole group - so it is refused before any of it is applied,
 * and ACKed: redelivery would not change the answer. What a `history_bundle` may carry is decided
 * by its own handler (`systemMessageHandler`). Shared by the live path and the Welcome replay.
 *
 * @returns `true` when the frame was refused (logged at ERROR).
 */
function refusesAddressedNonAnswer(
  msg: IAppMessage,
  deliveryMeta: IncomingDeliveryMeta | undefined,
  convoKey: string,
  sender: string
): boolean {
  if (deliveryMeta?.addressed !== true || msg.system?.event === 'history_bundle') return false;
  console.error(
    `[HISTORY_ADDRESSED] REFUSED an addressed ${msg.system?.event ?? (msg.text || msg.reply || msg.media ? 'message' : 'frame')} in ${convoKey.slice(0, 8)}… from ${sender.slice(0, 8)} - only a history answer may be addressed in a conversation`
  );
  return true;
}

/**
 * Recovery action a failing Welcome defers to AFTER releasing the MLS lock (the recovery seams
 * re-acquire the same non-reentrant mutex). `readd` = clean rejoin (externalJoin first);
 * `nomatch` carries the per-group failure count so the first detection republishes key material.
 */
type DeferredRecovery =
  | { kind: 'readd'; target: string }
  | { kind: 'nomatch'; target: string; failures: number };

/**
 * Consecutive `NoMatchingKeyPackage` failures allowed per group before escalating
 * from a simple welcome_request (inviter re-adds us) to a full recovery
 * (requestReAdd). Prevents the Welcome ↔ welcome_request livelock when the re-add
 * fails persistently (published KeyPackage orphaned from its local private key).
 */
const MAX_NOMATCH_KP_RETRIES = 3;

/**
 * How long a group may remain in an epoch gap (`msg_epoch > group_epoch`)
 * before escalating to a full recovery. Beyond this threshold, missing commits
 * will not return (purged from the server queue): we forget the forked state
 * and request a new Welcome to rejoin at the current epoch.
 */
const EPOCH_GAP_ESCALATION_MS = 30_000;

/** Per-terminal-group NoMatchingKeyPackage failure counter, used for escalation. */
const noMatchKpFailures = new Map<string, number>();

/**
 * The own-windows read of a group, kept for the lifetime of a drain ({@link readOwnWindowsMemo}):
 * a re-joined device meets one past-epoch frame per historical message, and each would otherwise
 * make its own request.
 */
function readOwnWindowsOnce(
  groupId: string,
  userId: string,
  mlsService: MessageHandlerDeps['mlsService'],
  log: (msg: string) => void
): ReturnType<typeof readOwnWithheldWindows> {
  return readOwnWindowsMemo(
    groupId,
    userId,
    () =>
      readOwnWithheldWindows(
        groupId,
        userId,
        { mlsService, log },
        undefined,
        'a past-epoch frame is then treated as a loss'
      ),
    log
  );
}

/**
 * Installs the MLS message handler.
 *
 * Simplified architecture (RFC 9420 + OpenMLS fork-resolution):
 * - Welcome -> processing + buffer replay
 * - Unknown group -> immediate welcome_request (seam) + buffer; cadence owned by the SYNC_WATCHDOG
 * - Known group -> decrypt -> display / requestReAdd if out-of-sync
 *
 * Invariants:
 * 1. Every message is ACKed exactly once.
 * 2. `requestReAdd` replaces every escalation (no Poison Pill, no counters).
 * 3. Recovery state (cooldowns) is in-memory only - reset on every session.
 */
/** The device-wide freeze list a dev build of #2815 wrote; read by nothing since #2817. */
const LEGACY_ADMISSION_FREEZE_KEY = 'canari_admission_frozen';

/**
 * Removes {@link LEGACY_ADMISSION_FREEZE_KEY} once per session. It deafens nothing any more, but a
 * dead key is a question for the next reader of a dev device's storage, so it goes rather than
 * lingering. The mls-core half - a persisted `closed` classification - is dropped at load.
 */
function forgetLegacyAdmissionFreeze(log: (msg: string) => void): void {
  try {
    if (localStorage.getItem(LEGACY_ADMISSION_FREEZE_KEY) === null) return;
    localStorage.removeItem(LEGACY_ADMISSION_FREEZE_KEY);
    log('[ADMISSION] a freeze list left by an earlier build was removed - nothing read it');
  } catch (e) {
    log(`[ADMISSION] the freeze list left by an earlier build could not be removed: ${String(e)}`);
  }
}

export function setupMessageHandler(handlerDeps: MessageHandlerDeps): void {
  // THE CATCH-UP'S BATCHED STORE WRITES (`catchupWrites.ts`): registered here, BEFORE the UI render
  // buffer's observer (sessionAuth), so on a close and on a hold they land first. One handed in
  // (a test) is registered all the same, never replaced.
  const catchupWrites =
    handlerDeps.catchupWrites ??
    createCatchupWrites({
      storage: handlerDeps.storage,
      deviceKey: handlerDeps.deviceKey,
      conversations: handlerDeps.conversations,
      saveConversation: handlerDeps.saveConversation,
      log: handlerDeps.log,
    });
  const deps: MessageHandlerDeps = { ...handlerDeps, catchupWrites };
  deps.mlsService.addBulkIngestObserver(catchupWrites);
  // No `userId` here any more: its only consumer at this scope was the state persister's config, and
  // the platform now owns where a checkpoint lands (`IMlsService.persistCheckpoint`). The handlers
  // further down re-destructure their own from `deps`.
  const { mlsService, log } = deps;

  // Start from a clean epoch-gap registry: it is module-global (shared with the outbox) and must
  // not carry a stale entry over from a previous session.
  resetEpochGapRegistry();
  // Same rationale for the recovery cooldowns: a re-login must not inherit a stale throttle.
  resetReAddCooldowns();
  // And the open history asks: an answer is OPENED only by the page that asked, but the account's
  // durable records are bound, so an admission an earlier page recorded still solicits its push and
  // an answer to an ask an earlier page made is told from a forgery (`historyAddressing.ts`).
  startHistoryAskSession(deps.userId, () => mlsService.getDeviceId());
  // And what a dev build of #2815 left behind (review of #2817): nothing reads it any more.
  forgetLegacyAdmissionFreeze(log);

  // WP-CHECKPOINT-SKIP: always on native mobile (the server switch was removed 2026-12-26), 0 off
  // native mobile; read at every drain end, and the persister logs each change. Pinned by setupMessageHandler.checkpointSkip.test.ts.
  const statePersister = createMlsStatePersister({
    mlsService,
    log,
    receiveSkipBudget: receiveSkipBudgetForPlatform,
  });
  registerMlsStatePersister(statePersister);
  installMlsStatePersisterLifecycle(statePersister);

  // The persister satisfies BulkIngestObserver (onBulkIngestStart/End): it defers the encrypted
  // MLS checkpoint to one flush per window (per drain, per history replay). The UI render buffer registers its own observer in
  // sessionAuth; the two are independent subscribers, no longer multiplexed over one hook.
  mlsService.addBulkIngestObserver(statePersister);
  // The own-windows memo lives exactly as long as the drain's windows are open.
  resetOwnWindowsMemo();
  // And the lines a drain says once instead of once per frame (`drainTally.ts`).
  resetDrainTally();
  mlsService.addBulkIngestObserver({
    onBulkIngestStart: () => {
      openOwnWindowsDrain();
      openTallyDrain();
    },
    onBulkIngestEnd: () => {
      closeOwnWindowsDrain();
      closeTallyDrain((r) => log(describeDrainTally(r)));
    },
  });

  // Buffer of commits that arrived before their Welcome, replayed once the Welcome lands. No
  // expiry timer: the SYNC_WATCHDOG owns the re-add cadence; the entry is dropped on Welcome, and
  // the same frames also stay server-side (handleUnknownGroup returns false) as a fallback.
  const pendingBuffer = new Map<string, { msgs: PendingMsg[] }>();

  // Shared callback for all out-of-sync cases.
  const onOutOfSync = async (groupId: string, opts?: ReAddOptions) => {
    log(`[PIPELINE] Out-of-sync for ${groupId.slice(0, 8)}… - requestReAdd`);
    // Passed only when there is something to say: a caller that knows nothing more than the group
    // makes the same call it always made.
    await (opts ? requestReAdd(groupId, deps, opts) : requestReAdd(groupId, deps));
  };

  /**
   * Starts a recovery WITHOUT blocking the caller, and says so when it settles.
   *
   * The message callback runs inside the inbound drain, and the drain's `isDraining` flag is only
   * lowered once the callback returns - so an `await` here that never settles stops EVERY later
   * inbound message, in silence, exactly as the hidden-tab deadlock did (WP-HIDDEN-1). Measured on
   * the device 2026-08-06: one `requestReAdd` that never returned left `Drain start` with no
   * `Drain complete`, and the next two messages were enqueued and never processed.
   *
   * Nothing was ever gained by waiting: the recovery's result is not read, and what it waits for -
   * a Welcome, an external join - lands long after this frame has been answered. The callback's job
   * is to decide ACK or no-ACK, not to see the repair through.
   */
  const startRecovery = (groupId: string, opts?: ReAddOptions): void => {
    void onOutOfSync(groupId, opts).then(
      () => log(`[PIPELINE] Recovery attempt finished for ${groupId.slice(0, 8)}…`),
      (e) =>
        log(
          `[PIPELINE] Recovery attempt FAILED for ${groupId.slice(0, 8)}…: ${String(e).slice(0, 120)}`
        )
    );
  };

  // Channel events (channel membership, epoch_rejected, etc.)
  mlsService.onChannelEvent = (event) => {
    void handleChannelEvent(event, {
      conversations: deps.conversations,
      userId: deps.userId,
      addMessageToChat: deps.addMessageToChat,
      onChannelMemberJoined: deps.onChannelMemberJoined,
      onChannelMemberKicked: deps.onChannelMemberKicked,
      onChannelRemovalReleased: deps.onChannelRemovalReleased,
      onChannelUpdated: deps.onChannelUpdated,
      onRolePermissionsChanged: deps.onRolePermissionsChanged,
      onChannelDeleted: deps.onChannelDeleted,
      onWorkspaceUpdated: deps.onWorkspaceUpdated,
      onStateRecordWritten: deps.onStateRecordWritten,
      onSalonUnreadCleared: deps.onSalonUnreadCleared,
      onSalonArrivalUncounted: deps.onSalonArrivalUncounted,
      onWorkspaceRoleChanged: deps.onWorkspaceRoleChanged,
      onWorkspaceDeleted: deps.onWorkspaceDeleted,
      onChannelMessageDeleted: deps.onChannelMessageDeleted,
      log,
      onOutOfSync,
      onJoinAsk: deps.onJoinAsk,
      onJoinAskSettled: deps.onJoinAskSettled,
      onInboundReaction: deps.onInboundReaction,
      storage: deps.storage,
      deviceKey: deps.deviceKey,
    });
  };

  mlsService.onMessage(
    async (sender, content, groupId, isWelcome, ratchetTreeBytes, isCommit, deliveryMeta) => {
      // The ONE canonical user id (leafIdentity.ts): ASCII letters folded, as MLS and the replay do.
      const senderNorm = canonicalUserId(sender);
      // What the server says of every frame bounds the read marks this account may take (serverClock.ts).
      noteServerTime(deps.userId, deliveryMeta?.queuedCreatedAt);

      // ── Welcome ──────────────────────────────────────────────────────────────
      if (isWelcome) {
        return handleWelcome({
          sender: senderNorm,
          content,
          groupId,
          ratchetTreeBytes,
          deps,
          statePersister,
          pendingBuffer,
          startRecovery,
          admittedAt: deliveryMeta?.queuedCreatedAt,
          queuedMessageId: deliveryMeta?.queuedMessageId,
        });
      }

      if (!groupId) return true; // ACK without group - control frame

      // ── A frame THIS DEVICE sent ─────────────────────────────────────────
      // BEFORE every branch below, because none of them can do anything with it: MLS never hands a
      // member its own frame back, commits included. At the current epoch it says so
      // (`CannotDecryptOwnMessage`), but at a PAST one the epoch check refuses it first, and the
      // pipeline read that refusal as a frame this device LOST - a `LOST frame` line blaming a
      // re-join that never happened, and a reconcile asked of the group for nothing (campaign GAP-2).
      // The envelope already names the sender, so the answer is read from it rather than learnt by
      // handing MLS a frame it is certain to refuse.
      //
      // AT WARN, BECAUSE NOTHING SHOULD REACH IT. The fan-out excludes the sending device
      // (`isSender` in chat-delivery's `sendMessage`), so a frame here was addressed back to the
      // device that wrote it. Two suspects, and the line names both: a rig injecting the frame
      // (GAP-2 does, deliberately), or the sender exclusion missing - `isSender` compares
      // `body.senderId` with the membership row's `userId` case-SENSITIVELY, while the send route
      // accepts a `senderId` that matches the caller only case-insensitively. That mismatch is
      // UNMEASURED: no production line has shown it, and this one is what would.
      if (
        isFrameFromThisDevice(
          { userId: senderNorm, deviceId: deliveryMeta?.senderDeviceId },
          { userId: deps.userId, deviceId: mlsService.getDeviceId() }
        )
      ) {
        console.warn(
          `[MLS] Own frame for ${groupId.slice(0, 8)}… delivered back to this device (${deliveryMeta?.channel ?? 'unknown channel'}, queue ${deliveryMeta?.queuedMessageId ?? 'none'}) - ACKed, not offered to MLS; the fan-out excludes the sending device, so either a rig injected it or the sender exclusion missed (senderId case vs the membership userId)`
        );
        return true;
      }

      // ── A community's Graine key-distribution group ───────────────────────
      // BEFORE both branches below, and that order is the point. This group carries channel seeds
      // and never a chat message, so it has no conversation: `handleKnownGroup` would look one up,
      // find nothing, and return WITHOUT acknowledging - redelivering every seed for ever while
      // reading none of them. `handleUnknownGroup` would ask for a Welcome nobody sends, this group
      // being joined by external commit.
      if (mlsService.isDistributionGroup(groupId)) {
        // The sending DEVICE travels with it: a seed answer is addressed to the device that asked.
        return mlsService.routeDistributionFrame(
          groupId,
          senderNorm,
          content,
          deliveryMeta?.senderDeviceId,
          deliveryMeta?.aheadOfMailbox === true
        );
      }

      // ── Unknown group (not in the local WASM) ─────────────────────────────
      const inGroup = holdsGroupState(mlsService, groupId);
      if (!inGroup) {
        return handleUnknownGroup({
          sender: senderNorm,
          content,
          groupId,
          deps,
          pendingBuffer,
          startRecovery,
          deliveryMeta,
        });
      }

      // ── Groupe connu ─────────────────────────────────────────────────────
      return handleKnownGroup({
        sender: senderNorm,
        content,
        groupId,
        isCommit,
        deliveryMeta,
        deps,
        statePersister,
        startRecovery,
      });
    }
  );
}

// ── Internal handlers ────────────────────────────────────────────────────────

interface WelcomeArgs {
  sender: string;
  content: Uint8Array;
  groupId: string | undefined;
  ratchetTreeBytes: Uint8Array | undefined;
  deps: MessageHandlerDeps;
  statePersister: ReturnType<typeof createMlsStatePersister>;
  pendingBuffer: Map<string, { msgs: PendingMsg[] }>;
  /** Starts a recovery and returns immediately - never awaited, see `startRecovery`. */
  startRecovery: (groupId: string, opts?: ReAddOptions) => void;
  /**
   * The SERVER's time of this Welcome (`queuedCreatedAt`): the moment this account was admitted,
   * the same for each of its devices to within milliseconds (each holds its own queue row; ties
   * break by id). The joined row's ordering seed - see {@link admissionSeed}.
   */
  admittedAt: number | undefined;
  /**
   * This Welcome's queue row id, when the delivery carried one: named by the ask a failed install
   * leads to (`ReAddOptions.spentWelcomeId`), so the server acknowledges it before a member answers.
   */
  queuedMessageId: string | undefined;
}

/**
 * The ordering seed of a conversation this Welcome makes appear: the server time of the admission.
 *
 * WHY A JOINED ROW NEEDS ONE. It holds notices at most, and a notice is not activity
 * (`conversationRecency`), so with no seed its sort key was 0 - the LAST row of the list. On a phone
 * with a long list that is below the screen: the iPhone 12 (`1.7.0-alpha.5`, 2026-11-16) joined two
 * groups with the list in front and drew neither for minutes, then listed both on the first screen
 * after a resume, whose reconnect ran the group sweep that writes `startedAt` onto a row lacking one
 * (`recordGroupStart`). The creator's row is seeded with its creation moment
 * (`groupCreation`); this is the joiner's counterpart, on the server's clock like every sort key.
 *
 * A Welcome with no server time is a delivery that lost a field it always carries, so it is ACCUSED
 * and nothing is invented in its place: the row then sorts by its first real message.
 */
function admissionSeed(
  admittedAt: number | undefined,
  groupId: string,
  log: MessageHandlerDeps['log']
): number | undefined {
  if (admittedAt !== undefined) return admittedAt;
  const line = `[WELCOME] ${groupId.slice(0, 8)}... the Welcome carries no server time - the joined conversation has no ordering seed and sorts last until its first real message`;
  console.warn(line);
  log(line);
  return undefined;
}

/**
 * Registers a key group from its `dm_groups` row: the scope when it can be named, the kind alone
 * when it cannot - a private salon's row carries its channel, and the community behind it is known
 * only if this session loaded that channel.
 */
function registerFromServerRow(
  mlsService: MessageHandlerDeps['mlsService'],
  groupId: string,
  groupMeta: GroupMeta
): void {
  const workspaceId =
    groupMeta.distributionWorkspaceId ??
    (groupMeta.distributionChannelId ? workspaceForChannel(groupMeta.distributionChannelId) : null);
  if (groupMeta.distributionWorkspaceId) {
    mlsService.registerDistributionGroup(
      workspaceScope(groupMeta.distributionWorkspaceId),
      groupId
    );
  } else if (groupMeta.distributionChannelId && workspaceId) {
    mlsService.registerDistributionGroup(
      channelScope(workspaceId, groupMeta.distributionChannelId),
      groupId
    );
  } else {
    mlsService.noteDistributionGroup(groupId);
  }
}

/**
 * What a Welcome's install returns when it found, under the MLS lock, that this device's own
 * external commit of the group took the lock between the handler's settled read and the install
 * (`externalCommitAwaitsVerdict`): nothing was installed, and the handler starts over.
 */
const OWN_JOIN_TOOK_THE_LOCK = 'own-join-took-the-lock' as const;

/**
 * Waits for the gate's answer to this device's own external commit for `groupId`, if one is in
 * flight, before a Welcome handler asks whether the group is held.
 *
 * Until that answer the group is held by a commit nobody has accepted, and "held" there means "I
 * asked to be in", not "I am in": a Welcome ignored on it as a redelivery is gone when the gate then
 * refuses the commit and the state is dropped - the device then waits for good for the Welcome it
 * threw away. The line is the record that the race was met; its rate says how often.
 */
async function settleOwnExternalCommit(
  mlsService: Pick<IMlsService, 'getLocalGroups'>,
  groupId: string,
  label: string,
  log: (msg: string) => void
): Promise<void> {
  if (await awaitExternalCommitVerdict(mlsService, groupId)) {
    log(
      `[WELCOME] ${label} arrived while this device's own external commit awaited the gate - read after its answer, held now: ${String(holdsGroupState(mlsService, groupId))}`
    );
  }
}

/**
 * Installs a Welcome into a Graine key-distribution group - the admitter's door of
 * channel-encryption section 20 - WITHOUT the conversation machinery of {@link handleWelcome}.
 *
 * Three steps and nothing else: register the group as a seed carrier BEFORE installing it (so the
 * first seed frame behind the Welcome routes to the Graine handler rather than to the conversation
 * pipeline), install it under the MLS lock, then promote this device's membership row to `active`
 * so the seed fan-out reaches it. A redelivered Welcome for a group already held and live is
 * acknowledged and only re-promotes the row - the background Android join does not go through here.
 *
 * NO RECOVERY ON FAILURE, deliberately: an admitter's Welcome that cannot be installed is ACKed like
 * any other, which takes it off the queue, so this device's seat stops reading as "a Welcome is
 * owed" and its own next load joins by external commit - the door it had before section 20. Opening
 * that door from here would be a second path for one failure.
 *
 * ACKed once its join report is answered ({@link reportOwnSeatActive}), or on a failed install: its
 * KeyPackage is consumed and it cannot be reprocessed.
 */
async function handleDistributionWelcome(args: {
  content: Uint8Array;
  groupId: string;
  ratchetTreeBytes: Uint8Array | undefined;
  /**
   * The server row, or `null` when it could not be read and this session already names the group
   * as a key group - in which case the registration it holds is kept as it is.
   */
  groupMeta: GroupMeta | null;
  deps: MessageHandlerDeps;
  statePersister: ReturnType<typeof createMlsStatePersister>;
}): Promise<boolean> {
  const { content, groupId, ratchetTreeBytes, groupMeta, deps, statePersister } = args;
  const { mlsService, userId, log } = deps;
  const short = groupId.slice(0, 8);
  log(
    `[WELCOME] ${short}... is a KEY-DISTRIBUTION group (${groupMeta ? 'server row' : 'server row unreadable, named by this session'}) - installing it as a seed carrier`
  );

  // No row: the session's own registration is what classified the group, and it stays untouched.
  if (groupMeta) registerFromServerRow(mlsService, groupId, groupMeta);

  // Answered before the ACK, as a conversation's join ({@link reportOwnSeatActive}).
  const promote = () => reportOwnSeatActive(mlsService, userId, groupId, log, 'key-group Welcome');

  // SETTLED BEFORE IT IS READ: a group this device's own external commit holds while the gate has
  // not answered is not joined yet, and a refusal drops it - so the Welcome waits for that answer
  // (`externalCommitVerdict.ts`; iPhone 12, 2026-11-16).
  await settleOwnExternalCommit(mlsService, groupId, `key group ${short}...`, log);
  const held = holdsGroupState(mlsService, groupId);
  const live =
    held &&
    (await readLocalMembership({
      mlsService,
      groupId,
      context: 'before treating a key-group Welcome as a redelivery',
      log,
    })) !== false;
  if (live) {
    log(`[WELCOME] key group ${short}... already held - redelivered Welcome ignored (idempotent)`);
    return promote();
  }

  const installed = await mlsService.runUnderMlsLock(async () => {
    // RE-ASKED UNDER THE LOCK, where the window opens: the read above came before it.
    if (externalCommitAwaitsVerdict(mlsService, groupId)) return OWN_JOIN_TOOK_THE_LOCK;
    try {
      if (held) {
        await dropGroupState(mlsService, groupId, {
          reason: 'key-group Welcome re-admitting an evicted leaf',
          checkpoint: 'deferred',
          log,
        });
      }
      await mlsService.processWelcome(content, ratchetTreeBytes);
      statePersister.persistNow();
      return true;
    } catch (e) {
      log(
        `[WELCOME] key group ${short}... could NOT be installed (${String(e).slice(0, 150)}) - ACKed; this device's own load joins it by external commit`
      );
      return false;
    }
  });
  if (installed === OWN_JOIN_TOOK_THE_LOCK) {
    log(
      `[WELCOME] key group ${short}... this device's own external commit took the MLS lock before the install - read again after its answer`
    );
    return handleDistributionWelcome(args);
  }
  if (!installed) return true;

  log(
    `[WELCOME] key group ${short}... installed at epoch ${mlsService.getEpoch(groupId)} - seeds on it now open here`
  );
  return promote();
}

/**
 * Reports this device's seat in `groupId` as `active` - the join a Welcome just gave it - and says
 * whether the Welcome may now be ACKNOWLEDGED.
 *
 * THE REPORT IS ANSWERED BEFORE THE WELCOME LEAVES THE QUEUE, and that order is what the commit gate
 * relies on: it refuses a member's Add of a device whose seat is `active` or whose admission's
 * Welcome is still queued (`admit_redundant`), and lets one through for an admitted `pending` seat
 * with NO Welcome queued - the shape of a Welcome spent without a join. A device that ACKed after a
 * report nobody answered would wear that shape while holding a fresh leaf, and a stale ask drained
 * then would replace it. So:
 *
 * - `reported`, `refused` (an answer no retry changes - said by the report itself): ACK;
 * - `unanswered` (transport, 5xx) or a throw (an unresolved identity, `assertResolvedIdentity`):
 *   HOLD the ACK. The Welcome stays queued - the gate keeps refusing a re-Add as `welcome_queued` -
 *   and is redelivered at the next drain, where the held group takes the idempotent path and reports
 *   again.
 */
async function reportOwnSeatActive(
  mlsService: MessageHandlerDeps['mlsService'],
  userId: string,
  groupId: string,
  log: (message: string) => void,
  context: string
): Promise<boolean> {
  let outcome: InvitationReportOutcome;
  try {
    outcome = await mlsService.updateInvitationStatus(
      mlsService.getDeviceId(),
      userId,
      groupId,
      'active'
    );
  } catch (e) {
    log(
      `[WARN] [WELCOME] ${groupId.slice(0, 8)}... ${context}: the join could not be reported (${e instanceof Error ? e.name : typeof e}) - Welcome NOT acknowledged, redelivered and reported again: ${String(e).slice(0, 120)}`
    );
    return false;
  }
  if (outcome.kind === 'unanswered') {
    log(
      `[WARN] [WELCOME] ${groupId.slice(0, 8)}... ${context}: the join report got no answer (status ${outcome.status ?? 'none'}) - Welcome NOT acknowledged, redelivered and reported again`
    );
    return false;
  }
  if (outcome.kind === 'refused') {
    log(
      `[WELCOME] ${groupId.slice(0, 8)}... ${context}: the join report was refused (${outcome.reason ?? outcome.code ?? outcome.status}) - an answer; Welcome acknowledged`
    );
  }
  return true;
}

/**
 * Processes a Welcome message - for a known or unknown group.
 *
 * ACKed once the join's report is ANSWERED ({@link reportOwnSeatActive}) - held while it is not - and
 * always on a failing Welcome, which cannot be reprocessed (key package consumed); a re-invitation is
 * requested if needed.
 */
async function handleWelcome(args: WelcomeArgs): Promise<boolean> {
  const {
    sender,
    content,
    groupId,
    ratchetTreeBytes,
    deps,
    statePersister,
    pendingBuffer,
    startRecovery,
    admittedAt,
    queuedMessageId,
  } = args;
  const {
    mlsService,
    userId,
    saveConversation,
    onGroupReady,
    log,
    batchAddMessages,
    addMessageToChat,
  } = deps;

  // The delivery envelope groupId IS the group (no successor chain anymore).
  const terminalId = groupId ?? '';
  // A failed read THROWS (`getGroupMeta`: null is only "the server says there is no such group"):
  // it is said here, and the Welcome carries on as for an unreadable row (memory decides below).
  const groupMeta = await mlsService.getGroupMeta(terminalId).catch((e: unknown) => {
    log(
      `[WELCOME] ${terminalId.slice(0, 8)}… group row unreadable (${String(e).slice(0, 80)}) - continuing without it`
    );
    return null;
  });

  // Group deleted server-side - do not join a dead group.
  if (groupMeta?.deletedAt) {
    log(`[WELCOME] ${terminalId.slice(0, 8)}… deleted server-side - Welcome ignored`);
    cancelReAdd(terminalId);
    return true;
  }

  // A KEY-DISTRIBUTION GROUP'S WELCOME IS NOT A CONVERSATION, and until 2026-09-27 nobody sent
  // one: those groups were entered by external commit alone. Channel-encryption section 20 makes
  // the client that adds a community newcomer (or grants a private salon) Welcome their devices,
  // and every step below this line would build a sidebar row for it - a "Groupe" conversation
  // carrying seeds. The `dm_groups` row says which kind it is, and it is already in hand.
  //
  // AND WHEN THE ROW CANNOT BE READ, THIS SESSION MAY ALREADY KNOW. A restart re-delivers a key
  // group's Welcome after the startup walk registered the group; with the row unreadable
  // (`getGroupMeta` THROWS on a network failure or any non-2xx, caught above, and answers `null`
  // only for a group the server says does not exist) the row's test alone sent it down the
  // conversation path below,
  // which writes a sidebar row for it (`writeRowForHeldGroup`, `onGroupReady`). The row decides
  // when it was read - the server outranks what this session remembers - and memory only when it
  // was not; "row unreadable AND group unknown in memory" is the one case left unclassified here.
  const isKeyGroup = groupMeta
    ? isDistributionGroupMeta(groupMeta)
    : mlsService.isDistributionGroup(terminalId);
  if (isKeyGroup) {
    return handleDistributionWelcome({
      content,
      groupId: terminalId,
      ratchetTreeBytes,
      groupMeta,
      deps,
      statePersister,
    });
  }

  // Welcome redelivered for a group we already hold locally (typically a server requeue
  // after an app restart: the original Welcome re-enters the pending queue).
  // Attempting to (re)join would fail with NoMatchingKeyPackage - the Welcome's
  // KeyPackage was consumed at the initial join, and OpenMLS validates the key BEFORE
  // detecting GroupAlreadyExists - which would trigger a welcome_request, causing a kick +
  // re-add by the inviter. That re-add advances the epoch past us, forking us
  // permanently (group_epoch frozen < msg_epoch). We therefore treat the Welcome as idempotent.
  //
  // HELD IS NOT THE SAME AS USABLE, AND THIS GUARD USED TO ASK THE EASIER QUESTION. An EVICTED group
  // stays in the WASM store as an inactive group, so `getLocalGroups().includes` answers `true` for
  // it - and every Welcome re-admitting a device that had been kicked was dropped as a redelivery.
  // That is the one Welcome that could not possibly be a redelivery: a kick consumes the leaf, so
  // the re-add mints a FRESH KeyPackage, and the frame in hand is the only way back in. Dropping it
  // strands the device in the group for ever. `isGroupActive` is the fact that separates the two,
  // and it is the same fact the eviction policy already treats as authoritative - a group we were
  // removed from has nothing worth keeping, which is why forgetting it below costs nothing even if
  // this Welcome then fails to install. Measured on 2026-08-26 (GRP-4), where the kick that healed
  // the duplicate leaf was itself made permanent here.
  //
  // A FAILURE TO READ MEMBERSHIP IS NOT AN EVICTION: `null` keeps the idempotent path, because
  // treating "could not tell" as "removed" would forget the state of groups this device is still in.
  // SETTLED BEFORE IT IS READ - the same window as a key group's (`handleDistributionWelcome`).
  await settleOwnExternalCommit(mlsService, terminalId, `${terminalId.slice(0, 8)}…`, log);
  const heldLocally = holdsGroupState(mlsService, terminalId);
  const readmittedAfterEviction =
    heldLocally &&
    (await readLocalMembership({
      mlsService,
      groupId: terminalId,
      context: 'before treating a Welcome as a redelivery',
      log,
    })) === false;
  if (readmittedAfterEviction) {
    log(
      `[WELCOME] ${terminalId.slice(0, 8)}… held but EVICTED - this Welcome is a re-admission, not a redelivery`
    );
  }
  if (heldLocally && !readmittedAfterEviction) {
    cancelReAdd(terminalId);
    noMatchKpFailures.delete(terminalId);
    const convo = deps.conversations.get(terminalId);
    if (convo && convo.lifecycle !== 'active') {
      deps.conversations.set(terminalId, { ...convo, lifecycle: 'active' });
      await saveConversation(terminalId).catch(
        swallowed('[SYNC]', 'save of the re-activated conversation, the next write persists it')
      );
    }
    if (!findConversationKeyByGroupId(deps.conversations, terminalId)) {
      await writeRowForHeldGroup(
        terminalId,
        groupMeta,
        sender,
        deps,
        admissionSeed(admittedAt, terminalId, log)
      );
    }
    // Server-side promotion of the membership to 'active' - REQUIRED even on this idempotent path.
    // Real case: a device that joins the group in the BACKGROUND (Welcome via FCM/JNI) does not go
    // through the normal join path below (which calls updateInvitationStatus). When it returns to
    // the foreground the Welcome is redelivered but the group is already local -> we land here.
    // Without this call its dm_device_group_memberships row stays 'pending', so recipient
    // resolution (status='active') EXCLUDES it: it never receives messages in realtime or by push
    // (only through the history catch-up on reload). Idempotent, and ANSWERED BEFORE THE ACK like the
    // install's own report below ({@link reportOwnSeatActive}): unanswered, the Welcome is held.
    const heldReported = await reportOwnSeatActive(
      mlsService,
      userId,
      terminalId,
      log,
      'redelivered Welcome of a held group'
    );
    // HELD BECAUSE THE PUSH SERVICE JOINED IT, which the app was told at its start
    // (`backgroundJoins.ts`): this redelivery is the first Welcome the page sees for the group, so it
    // is the admission the background join made - the inviter's push solicited (from the user this
    // Welcome came from) and the fresh join announced, as on the install path below. The register
    // owed was written at the start.
    if (takeBackgroundJoined(terminalId)) {
      noteJoinSolicited(terminalId, sender);
      if (groupId) mlsService.noteWelcomeInstalled(groupId);
      log(
        `[WELCOME] ${terminalId.slice(0, 8)}… joined in the background - its redelivered Welcome taken as the admission`
      );
    }
    onGroupReady(terminalId);
    log(
      `[WELCOME] ${terminalId.slice(0, 8)}… already held - redelivered Welcome ignored (idempotent)`
    );
    return heldReported;
  }

  // Critical WASM section under the MLS lock. The recovery checks above run outside the lock
  // (pure network); only this contiguous WASM block (processWelcome → replay) must be exclusive.
  // The drain does not auto-lock Welcomes (see MlsPerGroupScheduler.drain), which
  // avoids holding the mutex during the network preamble and blocking catch-up.
  //
  // On failure, recovery (externalJoin / welcome_request / republish) MUST run OUTSIDE this lock:
  // those seams re-acquire the same NON-reentrant MLS mutex and would deadlock if invoked from
  // within it (cf. MlsPerGroupScheduler.acquireMlsLock). The locked catch only CLASSIFIES the
  // failure into `deferredRecovery`; it is executed once the lock is released. [[recovery-outside-lock]]
  // A 1:1 re-keyed by this Welcome: its stored rows move AFTER the lock (`runPendingRekey` below).
  let pendingRekey: PendingRekey | null = null;
  // THE JOIN IS REPORTED AND ANSWERED BEFORE THE WELCOME IS ACKNOWLEDGED ({@link
  // reportOwnSeatActive}). Started under the lock with the install, awaited after it (network is never
  // awaited under the MLS mutex), and an unanswered report HOLDS the ACK.
  let reportJoined: Promise<boolean> | null = null;
  const deferredRecovery = await mlsService.runUnderMlsLock<
    DeferredRecovery | null | typeof OWN_JOIN_TOOK_THE_LOCK
  >(async () => {
    // RE-ASKED UNDER THE LOCK, where the window opens - the key group's step, for the same reason.
    if (externalCommitAwaitsVerdict(mlsService, terminalId)) return OWN_JOIN_TOOK_THE_LOCK;
    try {
      // The evicted group's local state cannot read or send anything, so it is not state - it is the
      // only thing standing between this Welcome and a usable group. Forgotten HERE, under the lock
      // and adjacent to the call that installs its replacement, so no other operation on this group
      // can observe the gap. No `minEpoch` floor: a requeued PRE-eviction Welcome cannot install
      // anyway (its KeyPackage was consumed at the original join), and there is no state left to
      // protect from a fork.
      if (readmittedAfterEviction) {
        // Deferred: this runs under the MLS mutex, and the Welcome installing the replacement is
        // the very next statement.
        await dropGroupState(mlsService, terminalId, {
          reason: 'readmitted after an eviction',
          checkpoint: 'deferred',
          log,
        });
      }
      // processWelcome returns the effective MLS groupId (may differ from the delivery envelope).
      // Fall back to the envelope groupId if WASM returns undefined (should not happen).
      const joinedGroupId =
        (await mlsService.processWelcome(content, ratchetTreeBytes)) ?? groupId ?? '';
      // OUR ADMISSION IS WHAT SOLICITS THE INVITER'S PUSH, which is addressed to this device and
      // carries no request id: recorded here, before any frame of the group can be read, so the
      // push is accepted as the answer to it (`historyAddressing.ts`).
      noteJoinSolicited(joinedGroupId, sender);
      // AND OUR ADMISSION IS WHAT MAKES US OWE THE CONVERSATION'S STATE (`registerOwed.ts`), written
      // durably here so a device the push never reached - offline at the delivery, or reloaded
      // before it - asks for it by its own reconciliation. A key group has no conversation state.
      if (!mlsService.isDistributionGroup(joinedGroupId)) noteRegisterOwed(userId, joinedGroupId);
      // THE PAGE'S OWN INSTALL MAKES ANY BACKGROUND NOTE FOR THIS GROUP STALE (`backgroundJoins.ts`):
      // forgotten, so the next start does not owe again a register this device is about to take.
      void forgetBackgroundJoin(joinedGroupId);
      // A FRESH JOIN, told to the announcement as a fact (`onWelcomeProcessed`'s `installed`): it is
      // what runs the newcomer's reconciliation, which a redelivered Welcome must not.
      // Keyed by the ENVELOPE's id, the one the drain reads it by: a Welcome delivered without one is
      // not announced, so a mark under another id would never be read.
      if (groupId) mlsService.noteWelcomeInstalled(groupId);
      log(
        `[HISTORY_ADDRESSED] ${joinedGroupId.slice(0, 8)}… admitted - the inviter's push is solicited`
      );
      const seed = admissionSeed(admittedAt, joinedGroupId, log);

      // FIX 1 - Add the conversation to the map early, to avoid the race between the Welcome
      // (which adds the group to WASM) and the arrival of system messages
      // (a channel invitation card, say) that need handleKnownGroup to find the conversation.
      // THE STORE SPEAKS BEFORE A PLACEHOLDER (round 10): a Welcome landing before the restore seeded
      // memory must not write a fresh row over a stored real group. A stored row is put on screen as
      // the restore would build it; an unreadable store gets an in-memory placeholder only.
      let storedUnder: Awaited<
        ReturnType<NonNullable<MessageHandlerDeps['storage']>['getConversation']>
      > | null = null;
      let storeUnreadable = false;
      if (!deps.conversations.has(joinedGroupId) && deps.storage) {
        try {
          storedUnder = await deps.storage.getConversation(joinedGroupId);
        } catch (e: unknown) {
          storeUnreadable = true;
          log(
            `[WELCOME] ${joinedGroupId.slice(0, 8)}... stored row unreadable - an in-memory placeholder only, nothing saved over it: ${String(e)}`
          );
        }
      }
      if (!deps.conversations.has(joinedGroupId) && storedUnder) {
        deps.conversations.set(joinedGroupId, restoredConversationRow(storedUnder, userId));
        log(
          `[WELCOME] ${joinedGroupId.slice(0, 8)}... stored row put on screen instead of a placeholder`
        );
      }
      if (!deps.conversations.has(joinedGroupId)) {
        // THIS PLACEHOLDER KNOWS NOTHING YET, AND NOW SAYS SO. It used to test the group ID for
        // `::`, the shape of a DM's NAME - and an MLS group id is a uuid, so the test was dead and
        // every row came out `group` labelled with the literal `'Groupe'`. Two things wrong at
        // once: an invented label written to disk (in French, in a `.ts` file, where nothing types
        // a string as user-visible), and a distinction drawn from a field that cannot carry it.
        //
        // The id IS the honest label: `isRawId` recognises it and
        // `resolveConversationListPresentation` renders "Groupe" from it, through Paraglide, for
        // exactly as long as this row survives. `buildConversationRow` already defaults the type to
        // `group`, so saying nothing and saying `'group'` produce the same row - and only one of
        // them is a claim. The authoritative derivation runs a few lines below and replaces both.
        deps.conversations.set(
          joinedGroupId,
          buildConversationRow({
            id: joinedGroupId,
            lifecycle: 'pending',
            identity: { contactName: joinedGroupId, displayName: joinedGroupId },
            lastMessageAt: seed,
            admittedAt: seed,
            // THE DURABLE FACT that makes this row promotable to a DM: it was created as a placeholder,
            // and the resolution below (or any group evidence) clears it.
            neutralPlaceholder: true,
          })
        );
        if (!storeUnreadable) {
          saveConversation(joinedGroupId).catch(
            swallowed(
              '[SYNC]',
              'save of the seeded joined conversation, the next write persists it'
            )
          );
        }
      }

      // FIX 4 - Drain the orphan messages that arrived before the conversation was in the map
      // (system message / Welcome race).
      deps.drainOrphanMessages?.(joinedGroupId);

      // Drop the pending buffer for this group; cancel any recovery bookkeeping (cooldown + timer).
      const buf = pendingBuffer.get(joinedGroupId);
      if (buf) pendingBuffer.delete(joinedGroupId);
      cancelReAdd(joinedGroupId);
      noMatchKpFailures.delete(joinedGroupId); // Welcome processed - reset NoMatchingKeyPackage escalation

      // Persist immediately after Welcome (epoch initialised).
      statePersister.persistNow();
      noteGroupTreeChanged(joinedGroupId, 'a Welcome');

      // A stray in-memory duplicate for the same DM peer (independent group created concurrently)
      // is reconciled by upsertConversation (below): it re-keys the Map entry, and every stored row
      // moves onto the joined group once the lock is released (`runPendingRekey`);
      // mergeDirectConversationDuplicates decides at the next login which row survives. We do not
      // delete any IndexedDB row here - that would erase accumulated messages before they are
      // migrated.

      // A SAFETY NET THAT CANNOT CATCH THE CASE IT WAS WRITTEN FOR, so it is gone. It read
      // "idempotent - safety net if the inviter has not yet called registerMember for this userId",
      // and `assertCallerMayMutateMembership` on the delivery service refuses a caller who is not
      // already a member of the group: the creation bootstrap only applies to an EMPTY group, and a
      // group somebody is being welcomed into is not empty. So if the inviter had already
      // registered this user the call was redundant, and if it had not - the one case this line
      // existed for - the server answered 403. It could never do anything but fail or nothing.
      //
      // What it did do was speak: `registerMember refused: group=... user=... status=403` at ERROR
      // level plus a `POST .../members -> 403`, on joins where the inviter's own registration had
      // not yet landed. GRP-5 and GRP-8 recorded PASS-DIRTY on exactly that and nothing else
      // (2026-09-05), on rows about renaming a group and about adding a member twice.
      //
      // THE RESIDUAL RISK IS NAMED RATHER THAN PAPERED OVER: an inviter that dies between sending
      // the Welcome and registering the joiner leaves a member in the MLS tree with no server-side
      // membership. This line did not protect against that and could not; it is in the backlog.
      reportJoined = reportOwnSeatActive(
        mlsService,
        userId,
        joinedGroupId,
        log,
        'installed Welcome'
      );

      // groupMeta already fetched above - no second HTTP call.
      // H3: under the per-group lock so it does not interleave with a concurrent operation on the
      // same group (in-memory message overwrite).
      pendingRekey = await runExclusiveForGroup(joinedGroupId, () =>
        upsertConversation(joinedGroupId, groupMeta, sender, userId, deps, seed, storeUnreadable)
      );

      // Replay buffered messages (commits that arrived before the Welcome).
      if (buf?.msgs.length) {
        for (const msg of buf.msgs) {
          // ROWS BEFORE RATCHET, as on the live path (`handleKnownGroup`): owed from right before the
          // decrypt to the row's write, and settled before a system event, which may await a
          // checkpoint.
          const settleRow = await mlsService.oweRow();
          try {
            const dec = await mlsService.processIncomingMessage(joinedGroupId, msg.content, {
              userId: msg.sender,
              deviceId: msg.deliveryMeta?.senderDeviceId,
              path: 'welcome-replay',
            });
            const decBytes = dec?.plaintext ?? null;
            // THE BUFFER SPENDS A GENERATION LIKE EVERY OTHER PATH, and recorded nothing until
            // 2026-09-07. These are frames that arrived BEFORE the Welcome and were held; the shared
            // archive holds the same rows, so a replay walked them later, MLS refused the spent
            // generation and the client called a message it had already displayed a permanent loss.
            // After the await: a throw consumes nothing.
            noteFrameConsumed(
              userId,
              joinedGroupId,
              msg.content,
              'the buffer replayed after a Welcome'
            );
            // A buffered commit moves the tree AFTER the Welcome's own note above.
            noteGroupTreeChanged(joinedGroupId, 'a buffered commit replayed after a Welcome');
            if (decBytes) {
              const appMsg = decodeAppMessage(decBytes);
              // Kept only on mls-core's `verified`, like any live frame - see the live path below.
              const authorship = recordAuthorship(decBytes, joinedGroupId, dec?.author);
              if (
                appMsg &&
                !refusesAddressedNonAnswer(appMsg, msg.deliveryMeta, joinedGroupId, msg.sender)
              ) {
                const envelope = appMsgToEnvelope(appMsg);
                // Every row this replayed frame writes carries its queued id: a write that fails
                // withholds THIS frame's ack (`framedRowWriters`, second review of #3851).
                const writers = framedRowWriters(
                  { addMessageToChat, batchAddMessages },
                  msg.deliveryMeta?.queuedMessageId
                );
                if (envelope) {
                  if (writers.batchAddMessages) {
                    // ARRIVALS, not a restore: these frames reached this device over the wire and
                    // were held only because the Welcome had not landed yet. Nobody has been told
                    // about them, so the notification is owed.
                    await writers.batchAddMessages(
                      [
                        {
                          senderId: msg.sender,
                          content: envelope.content,
                          ...envelope.options,
                          ...(authorship ? { authorship } : {}),
                        },
                      ],
                      joinedGroupId,
                      'arrival'
                    );
                  } else {
                    await writers.addMessageToChat(msg.sender, envelope.content, joinedGroupId, {
                      ...envelope.options,
                      ...(authorship ? { authorship } : {}),
                    });
                  }
                  settleRow();
                } else if (appMsg.system) {
                  if (!keepsRowOwed(appMsg)) settleRow();
                  // FIX 2 - Replay the system messages buffered before the Welcome
                  const event = appMsg.system.event ?? '';
                  let data: any = {};
                  try {
                    data = appMsg.system.data ? JSON.parse(appMsg.system.data) : {};
                  } catch (e) {
                    // The live path's verdict and line: a buffered event whose payload does not
                    // parse is handled with NO data, which every branch reads as "not for me", so
                    // it is said instead of passing for an event nobody wanted.
                    log(
                      `[MLS] buffered system event '${event}' for ${joinedGroupId.slice(0, 8)}... carries unparseable data - replayed with none: ${String(e).slice(0, 120)}`
                    );
                  }
                  const convo = deps.conversations.get(joinedGroupId);
                  if (convo) {
                    await handleSystemEvent(event, data, {
                      ...deps,
                      ...writers,
                      convo,
                      convoKey: joinedGroupId,
                      senderNorm: msg.sender,
                      messageId: normalizeMessageId(appMsg.messageId),
                      sentAt: appMessageSentAtMs(appMsg.sentAt),
                      deliveryMeta: msg.deliveryMeta,
                      ...(authorship ? { authorship } : {}),
                    });
                  }
                  settleRow();
                }
              }
            }
          } catch (e) {
            // A frame refused for its sender WAS decrypted: its generation is spent, so it is recorded
            // like one that opened, or the archive replay would later call it a loss.
            if (e instanceof SenderMismatchError) {
              noteFrameConsumed(
                userId,
                joinedGroupId,
                msg.content,
                'the buffer replayed after a Welcome'
              );
            } else {
              log(
                `[MLS] buffered frame for ${joinedGroupId.slice(0, 8)}... not replayed after the Welcome: ${String(e).slice(0, 120)}`
              );
            }
          } finally {
            // Every way out that kept no row: no payload, refused, threw.
            settleRow();
          }
        }
        statePersister.persistNow();
      }

      // THE INSTALLED GROUP IS THE PROOF THE NOTICE IS FALSE, so it is withdrawn here and nowhere
      // else. It hung off `readmittedAfterEviction` until 2026-09-22, which is
      // `holdsGroupState && !isGroupActive` - and the ONE evidence that always posts the notice is
      // the one that makes the first half false. `memberRemoved` naming this device calls
      // `dropGroupState` and then `recordEviction` (systemMessageHandler), so a removal the remover
      // undoes a moment later left a permanent, undismissable "you were removed from this group"
      // above a conversation that works perfectly. Reported from a real client that day.
      //
      // HERE, RATHER THAN BEFORE `processWelcome`, because the frame is not the proof - the install
      // is. A Welcome that fails (NoMatchingKeyPackage, and the recovery deferred past the lock)
      // leaves this device evicted, and withdrawing the notice on the frame alone retracted a true
      // sentence and left the eviction silent. Keyed on `joinedGroupId`, the group that actually
      // came back, which is the key the conversation row carries.
      //
      // Best-effort and idempotent: an ordinary first join has no notice and this returns 0.
      await retractEvictionNotice({
        conversations: deps.conversations,
        groupId: joinedGroupId,
        storage: deps.storage,
        log,
      });

      // History: delegated to onWelcomeProcessed (after reinject) to avoid blocking
      // the queue under the MLS lock (createDecryptSession re-acquires the same mutex).
      onGroupReady(joinedGroupId);
      log(`[WELCOME] Group ${joinedGroupId.slice(0, 8)}… ready`);
      return null;
    } catch (e) {
      // Classify only - recovery is deferred to AFTER the lock (see note above the lock).
      const err = String(e);
      const target = terminalId || (groupId ?? '');
      if (err.includes('GroupAlreadyExists')) {
        // process_welcome threw BEFORE the insert: the OpenMLS group state exists in the
        // storage provider but NOT in memory (otherwise the "already held" guard would
        // have caught it). Marking it "ready" would be wrong - the group is not truly
        // joined and would stay stuck. Purge storage now (forgetGroup clears both memory and
        // storage - a WASM op, safe under the lock); the clean rejoin is deferred below.
        noMatchKpFailures.delete(target);
        if (!target) return null;
        log(`[WELCOME] GroupAlreadyExists pour ${target.slice(0, 8)}… - forget storage + re-join`);
        // Deferred: under the MLS mutex. The clean re-join is deferred past the lock as well.
        await dropGroupState(mlsService, target, {
          reason: 'GroupAlreadyExists - storage held a group memory did not',
          checkpoint: 'deferred',
          log,
        });
        return { kind: 'readd', target };
      }
      if (err.includes('NoMatchingKeyPackage')) {
        // Our published KeyPackage is orphaned from its local private key: the inviter re-added us
        // with a KeyPackage we cannot honour. Recovery (deferred below) prefers externalJoin - a
        // peer-independent self-rejoin against the server-stored GroupInfo - over looping on peer
        // re-adds that keep hitting this same failure and eventually get suspended peer-side.
        const failures = (noMatchKpFailures.get(target) ?? 0) + 1;
        noMatchKpFailures.set(target, failures);
        return target ? { kind: 'nomatch', target, failures } : null;
      }
      if (err.includes('CannotDecryptOwnMessage')) {
        // Welcome addressed to another device - ignore.
        log(`[WELCOME] CannotDecryptOwnMessage pour ${groupId?.slice(0, 8)}… - ACK silencieux`);
        return null;
      }
      if (isKindRewriteError(err)) {
        // THE HELD KIND REFUSED THE WELCOME'S CONTEXT (`MlsError::ConversationKindRewrite`, a token
        // this repository defines): terminal for this group, like the refused external join - no
        // recovery is started (nothing could be asked that the device would not refuse), the
        // Welcome is ACKed (a refused one cannot be reprocessed), the row says so calmly.
        if (target) {
          endOnKindRewrite(target, { userId: deps.userId, log });
        } else {
          log(
            `[WELCOME] the held conversation kind refused a Welcome that names no group (${groupId?.slice(0, 8) ?? 'no id'}...) - ACKed, nothing to end`
          );
        }
        return null;
      }
      log(`[WELCOME] Erreur traitement ${groupId?.slice(0, 8)}…: ${err.slice(0, 150)}`);
      return null;
    }
  });
  if (deferredRecovery === OWN_JOIN_TOOK_THE_LOCK) {
    log(
      `[WELCOME] ${terminalId.slice(0, 8)}… this device's own external commit took the MLS lock before the install - read again after its answer`
    );
    return handleWelcome(args);
  }

  // ── Recovery, OUTSIDE the MLS lock ──────────────────────────────────────────────────────────
  // requestReAdd prefers externalJoin (self-service rejoin via the server-stored GroupInfo: no
  // peer, no fresh KeyPackage exchange) and only falls back to welcome_request when no GroupInfo
  // exists. Driving it here - immediately, on the first failure - lets a device self-heal without
  // waiting for the SYNC_WATCHDOG cadence or for a peer whose anti-livelock guard may have already
  // suspended re-adds (cf. handleWelcomeRequest MAX_READD_ATTEMPTS). [[recovery-outside-lock]]
  if (deferredRecovery) {
    const rec = deferredRecovery;
    if (rec.kind === 'nomatch') {
      // First detection: republish fresh key material so whichever door `requestReAdd` picks - a
      // member's re-add or this device's external commit - meets a package it can honour
      // (republishKeyMaterial debounces internally); subsequent failures skip it.
      if (rec.failures === 1) {
        log(
          `[WELCOME] NoMatchingKeyPackage for ${rec.target.slice(0, 8)}… - republish, then requestReAdd (the membership row picks the door)`
        );
        // Network I/O awaited in the drain, but under NO mutex (this recovery runs after the frame's
        // lock section): mls-desync-prevention section 10. Best-effort, and said when it fails:
        // `requestReAdd` below still runs, against whatever package the server already holds.
        await mlsService.republishKeyMaterial(deps.deviceKey()).catch((e: unknown) => {
          log(
            `[WARN] [WELCOME] republishing key material for ${rec.target.slice(0, 8)}… failed (${e instanceof Error ? e.name : typeof e}) - requestReAdd proceeds on the package the server holds: ${String(e)}`
          );
        });
      } else {
        log(
          `[WELCOME] NoMatchingKeyPackage #${rec.failures} for ${rec.target.slice(0, 8)}… - requestReAdd (the membership row picks the door)`
        );
      }
      // Reset the counter past the budget so a later desync can republish afresh.
      if (rec.failures > MAX_NOMATCH_KP_RETRIES) noMatchKpFailures.delete(rec.target);
    }
    // Not awaited: this also runs inside the inbound drain (see `startRecovery`).
    //
    // `welcomeHandled`, AND IT IS NOT OPTIONAL. This recovery starts BEFORE the handler returns
    // `true` below, so before the drain ACKs the Welcome it just failed on: the server may still list
    // it as queued, and the membership row would read `welcome-queued` - a wait for the very Welcome
    // this device has spent, a whole watchdog cadence instead of the repair at once (review of
    // #2466). The fact is known here, so it is carried to where the reading is made.
    startRecovery(rec.target, {
      welcomeHandled: true,
      ...(queuedMessageId ? { spentWelcomeId: queuedMessageId } : {}),
    });
  }

  // A storage walk of the old 1:1's whole history, which needs no MLS state: every group would wait
  // behind it under the lock.
  await runPendingRekey(pendingRekey, deps);

  // The join's report is ANSWERED before the ACK, or the Welcome is held (`reportJoined`).
  if (reportJoined) return await reportJoined;

  return true; // ACKed: a Welcome that failed cannot be reprocessed (its KeyPackage is consumed)
}

interface UnknownGroupArgs {
  sender: string;
  content: Uint8Array;
  groupId: string;
  deps: MessageHandlerDeps;
  pendingBuffer: Map<string, { msgs: PendingMsg[] }>;
  /** Starts a recovery and returns immediately - never awaited, see `startRecovery`. */
  startRecovery: (groupId: string) => void;
  /** The frame's delivery, buffered with it for the replay (see `PendingMsg`). */
  deliveryMeta: IncomingDeliveryMeta | undefined;
}

/**
 * Buffers a commit received for an unknown group (Welcome not yet received).
 *
 * On the FIRST frame for the group, fires one immediate recovery attempt through the single seam
 * `requestReAdd` (external join / welcome_request + marks the group not-ready in the persistent
 * registry). No private timer: the SYNC_WATCHDOG owns the re-add cadence from there.
 * Returns `false` to keep the message in the server queue (replay possible).
 */
async function handleUnknownGroup({
  sender,
  content,
  groupId,
  deps,
  pendingBuffer,
  startRecovery,
  deliveryMeta,
}: UnknownGroupArgs): Promise<boolean> {
  const { log } = deps;

  // A FRAME FOR A GROUP THIS DEVICE KNOWS IS GONE IS ANSWERED, NOT RECOVERED.
  //
  // `requestReAdd` already declines this exact case - its step 1 returns immediately for a
  // conversation at `lifecycle: 'removed'` - but it declines it ONE LAYER TOO LATE. `startRecovery`
  // is `void`-ed on purpose (an await here stalls the whole inbound drain), so by the time that
  // seam has even looked at the map, this function has already buffered the frame, logged that a
  // welcome_request was SENT - it was not - and returned `false`, which keeps the frame in the
  // SERVER queue. Nothing takes it out again: the group is deleted, no Welcome is ever coming, and
  // the row is re-delivered on every reconnect for as long as the account exists.
  //
  // Measured on DEL-6, 2026-09-05, on the peer: `forget_group` for the deleted group, then
  // `Out-of-sync ... requestReAdd` and `welcome_request sent for unknown group` inside the same
  // second, seconds after that peer was told the group was deleted. The campaign's own classifier
  // holds this line as a REGRESSION SENTINEL for GRP-3/GRP-8 - a device asking to rejoin something
  // it is legitimately no longer in - which is how it was found.
  //
  // The discriminator is local, durable, and already in the map, which is exactly where the
  // decision belongs rather than a round trip that can only be refused. `true` ACKs: the frame
  // belongs to a conversation that ENDED, this device forgot the group state that could open it,
  // and what it holds is recovered by history reconciliation if the group ever comes back.
  const retiredKey = findConversationKeyByGroupId(deps.conversations, groupId);
  if (retiredKey && membershipIsDurablyLost(deps.conversations.get(retiredKey))) {
    log(`[BUFFER] ${groupId.slice(0, 8)}… is retired - frame acknowledged, no welcome_request`);
    return true;
  }

  let buf = pendingBuffer.get(groupId);
  if (!buf) {
    // Unknown group: one immediate recovery attempt through the seam, then buffer. The
    // watchdog takes over the cadence (the group is now in the not-ready registry). NOT awaited -
    // this runs inside the inbound drain, and an attempt that never settles would stop every later
    // message (see `startRecovery`).
    startRecovery(groupId);
    buf = { msgs: [] };
    pendingBuffer.set(groupId, buf);
    // Says only what is true here: a recovery was STARTED. Whether a `welcome_request` goes out is
    // `requestReAdd`'s decision (throttle, held group, tombstone, pending) and it logs its own `[READD]` line.
    log(`[BUFFER] recovery started for unknown group ${groupId.slice(0, 8)}…`);
  }

  if (buf.msgs.length < 20) buf.msgs.push({ sender, content, deliveryMeta });

  noteUnackedFrame(groupId, 'unknown-group');
  return false; // Keep in queue for replay when the Welcome arrives
}

interface KnownGroupArgs {
  sender: string;
  content: Uint8Array;
  groupId: string;
  isCommit: boolean | undefined;
  deliveryMeta: IncomingDeliveryMeta | undefined;
  deps: MessageHandlerDeps;
  statePersister: ReturnType<typeof createMlsStatePersister>;
  /** Starts a recovery and returns immediately - never awaited, see `startRecovery`. */
  startRecovery: (groupId: string) => void;
}

/**
 * A throw from the DISPATCH of a frame that decrypted (`handleKnownGroup`): classified at the throw,
 * by where it happened, so the handler's `catch` - written for decrypt failures - never reads it as
 * one (review of #3851: it re-added a healthy group and acknowledged the frame, so the message was
 * lost). The original error is its `cause`.
 */
class InboundDispatchError extends Error {
  constructor(cause: unknown) {
    super(`the dispatch of a decrypted frame threw: ${String(cause)}`, { cause });
    this.name = 'InboundDispatchError';
  }
}

/**
 * THE ROW WRITERS OF ONE DECRYPTED FRAME, each row stamped with the frame's queued id unless the
 * caller named one (rows before ratchet, second review of #3851): every row that frame's dispatch
 * writes - a message, a notice a system event draws, a history bundle's restored messages - then
 * withholds THAT frame's ack while it stands shown and not stored (`framesLeftUnstored`). Wrapping the
 * writers once, where the frame is known, reaches every branch of every dispatch without each one
 * having to carry the id; a frame with no queue id is handed the writers as they are.
 */
function framedRowWriters(
  deps: Pick<MessageHandlerDeps, 'addMessageToChat' | 'batchAddMessages'>,
  frameId: string | undefined
): Pick<MessageHandlerDeps, 'addMessageToChat' | 'batchAddMessages'> {
  if (!frameId) {
    return { addMessageToChat: deps.addMessageToChat, batchAddMessages: deps.batchAddMessages };
  }
  const batch = deps.batchAddMessages;
  return {
    addMessageToChat: (senderId, content, contactName, options) =>
      deps.addMessageToChat(senderId, content, contactName, { frameId, ...options }),
    ...(batch
      ? {
          batchAddMessages: (messages, contactName, origin) =>
            batch(
              messages.map((message) => ({ frameId, ...message })),
              contactName,
              origin
            ),
        }
      : {}),
  };
}

/** Whether the decoded frame carries something that keeps its row owed until it is written. */
function keepsRowOwed(msg: IAppMessage): boolean {
  if (msg.text || msg.reply || msg.media || msg.reaction) return true;
  return msg.system ? SYSTEM_EVENTS_OWING_THEIR_ROW.has(msg.system.event ?? '') : false;
}

/**
 * Decrypts and dispatches a message for a known group.
 *
 * Always ACKed: if decryption fails, we request a re-add
 * rather than keeping the message in the queue indefinitely. EXCEPT a frame that decrypted and whose
 * DISPATCH threw ({@link InboundDispatchError}): not a decrypt failure, so neither a re-add nor an
 * ack - the server keeps the frame.
 */
async function handleKnownGroup({
  sender,
  content,
  groupId,
  isCommit,
  deliveryMeta,
  deps,
  statePersister,
  startRecovery,
}: KnownGroupArgs): Promise<boolean> {
  const {
    mlsService,
    conversations,
    messageReactions,
    storage,
    deviceKey,
    userId,
    addMessageToChat,
    onCallSignal,
    saveConversation,
    log,
  } = deps;

  const convoKey = groupId;
  const convo = conversations.get(convoKey);
  if (!convo) {
    log(`[MLS] Message for absent conversation ${convoKey.slice(0, 8)}… - retry after restore`);
    noteUnackedFrame(groupId, 'absent-conversation');
    return false;
  }

  const fingerprint = frameFingerprint(content);

  /**
   * WHICH PATH ALREADY READ THIS FRAME, or null when none did: both ledgers, the in-memory ring
   * (this session's live frames) and the durable set (the replay, any earlier session). A frame
   * already read is a duplicate WHATEVER the withheld windows say, so a past-epoch frame asks this
   * BEFORE any request is made. The answer names the path that WROTE the mark
   * (`whoMarkedFrame`): live delivery writes the durable set too, so naming "the archive replay"
   * for every hit of it sent the reader to the wrong path.
   */
  const frameAlreadyReadBy = (): string | null => {
    const seenLive = hasFrameBeenProcessed(groupId, fingerprint);
    if (!seenLive && !hasHistoryFrameBeenConsumed(userId, groupId, fingerprint)) return null;
    return whoMarkedFrame(userId, groupId, fingerprint);
  };
  /**
   * A duplicate is normal and a defect in no path, so it is COUNTED: inside a drain the total per
   * group is said once when the window closes (`drainTally.ts`), outside one each is its own line.
   */
  const sayDuplicate = (reason: string, readBy: string): void => {
    if (absorbDuringDrain('duplicate-delivery', groupId, readBy, fingerprint)) return;
    log(
      `[MLS] Duplicate delivery for ${convoKey.slice(0, 8)}… - silent ACK (${reason}, already read by ${readBy}, frame ${fingerprint})`
    );
  };
  /**
   * A frame QUEUED INSIDE ONE OF THIS DEVICE'S OWN WITHHELD WINDOWS can never be read here and is no
   * loss: marked, so the archive replay does not walk it again, fail on it and report it. ONLY this
   * arm is marked: a genuine loss owes a reconcile that exists in memory alone, and its durable mark
   * would stop the replay - the one thing that re-raises it in a later session - from ever seeing it.
   */
  const markNeverReadable = (): void => {
    markHistoryFrameConsumed(userId, groupId, fingerprint, 'a frame excused by a withheld window');
  };

  /**
   * A frame MLS will never decrypt here, whatever we do locally - and the two situations that
   * produce one are opposites: the same frame delivered twice (benign, drop it), or a frame this
   * device has never read (a real message, lost). The frame's own bytes tell them apart, and
   * nothing else can: neither cause is visible in the error.
   *
   * Two errors arrive here and they are unreadable at opposite ends. `SecretReuseError` is a
   * generation already spent, so the sender's ratchet went backwards (WP-LOSS-1, WP-MULTITAB-1).
   * A past-epoch application frame is an epoch whose secrets are gone, which is what a re-joined
   * group has for everything sent before the join. The DIAGNOSIS differs, the policy does not.
   *
   * TWO LEDGERS ARE CONSULTED BECAUSE THIS DEVICE CONSUMES GENERATIONS FROM TWO PLACES, and asking
   * only one of them is what WP-FALSELOSS-2 was. The in-memory ring answers for frames delivered
   * live in THIS session; the durable set answers for everything else - the archive replay, which
   * decrypts the same rows and used to leave no trace live delivery could read, and any earlier
   * session. Neither subsumes the other: the ring holds 200 frames per group and dies with the page,
   * the durable set is capped at 5 000 and survives it.
   */
  const handleUnreadableFrame = (reason: string, diagnosis: string): void => {
    // A COPY OF A FRAME WHOSE DISPATCH THREW is not a duplicate: its generation is spent, its effect
    // never landed (`retractFrameConsumed`). Asked first, and read once - one failure, one repair.
    if (takeFrameDispatchFailed(groupId, fingerprint)) {
      log(
        `[MLS] LOST frame for ${convoKey.slice(0, 8)}… from ${sender}: it decrypted earlier in this session and its dispatch threw - its effect never landed (${reason}, frame ${fingerprint})`
      );
      void raiseReconcile(mlsService, groupId, log);
      return;
    }
    const readBy = frameAlreadyReadBy();
    if (readBy !== null) {
      sayDuplicate(reason, readBy);
      return;
    }
    // Deliberately NOT onOutOfSync: the plaintext is unrecoverable here whatever we do locally, and
    // a re-add would destroy a valid membership to fix nothing. The sender is the only party that
    // can still produce this message at a generation we have not consumed.
    /**
     * THE FINGERPRINT IS PART OF THE REPORT, not a debugging extra.
     *
     * This line names a spent generation, and it cannot on its own distinguish the two things that
     * produce one: a frame whose bytes some path here consumed without recording it (a ledger gap,
     * ours to fix), or two DIFFERENT ciphertexts genuinely sent at the same generation (the sender's
     * ratchet rewound, theirs). The generation number appears in the WASM line above and is the same
     * in both, so the only discriminator is whether the bytes match a frame already seen - and until
     * this fingerprint was printed, answering that needed a live console tail on the right browser at
     * the right second. It cost exactly that on 2026-08-14, at generation 559, and the tail is not a
     * thing a user or a later reader can go back and take.
     *
     * Paired with the same fingerprint on the duplicate line above, a plain log read now settles it:
     * the same value on both means a ledger gap, two different values at one generation means reuse.
     */
    log(
      `[MLS] LOST frame for ${convoKey.slice(0, 8)}… from ${sender}: ${diagnosis} (${reason}, frame ${fingerprint})`
    );
    // ONE repair, and it is the id-addressed one. There used to be a narrow rung first - ask the
    // sender to re-send the last two minutes - and it was deleted rather than tuned: it could not
    // name what it wanted (the frame never decrypted, so its id was never seen), so it asked for a
    // time WINDOW, which is a broadcast; and its only mode of success was the sender burning past
    // our high-water mark while answering, i.e. recovery by exhaustion. The diff dominates it
    // strictly: we send what we HOLD, the peer computes what we lack and names it from its durable
    // store, and re-encrypts it at the current generation. See `historyManifest.ts`.
    //
    // Nothing here is rate-limited by a clock, and nothing here records anything durable either.
    // A marker used to be written at this point, and it was the wrong witness for the question it
    // was asked: it recorded "this group is missing history" and was read as "have I already
    // asked", so the first lost frame in a group that had ever been broken found it already set and
    // this path never solicited again (measured on prod 2026-08-10: twelve `LOST frame` lines,
    // zero solicitations). `reconcileGroup` coalesces a burst instead, which is the only thing that
    // was ever needed here - a replay giving up on forty frames of one conversation asks once.
    // A burst of unreadable frames of one group (a cold-start replay) is ONE trigger: only the first
    // announces and asks, the rest are counted by `raiseReconcile` and said once when it settles.
    // Each frame is still named by its own `LOST frame` line above.
    if (!isReconcileRaised(groupId)) {
      log(
        `[MLS] Frames are being lost in ${convoKey.slice(0, 8)}… - reconciling this conversation`
      );
    }
    void raiseReconcile(mlsService, groupId, log);
    // NOT MARKED DURABLY: the reconcile request lives in memory only (`unrepaired`, `deferred`), so
    // the archive replay re-walking this frame in a later session is what raises it again if this
    // session's request died (nobody elected, the app closed). A durable mark here would destroy the
    // request and its evidence together.
  };

  /**
   * This device has spent the frame's ratchet generation: record it in BOTH ledgers.
   *
   * They answer different questions over different lifetimes, and using either one for the other's
   * question is how this seam broke. `noteFrameProcessed` is the in-memory ring that tells a double
   * delivery from a real loss within seconds, and it dies with the page. The durable mark is what
   * stops the archive replay - minutes or days later, across reloads - from walking this same frame,
   * failing on a generation we just consumed, and calling a message we are displaying a loss.
   *
   * Both call sites below reach here, including the one with no application payload: a commit
   * consumes its generation exactly like a message does, and the replay would trip on it the same
   * way.
   */
  let consumedNoted = false;
  /**
   * Whether a throw from this frame's dispatch leaves its effect KEPT for a later write: a message
   * (text, reply, media) whose add threw is kept by `useMessaging.addMessageToChat` with its
   * `frameId`, so its marks stay. Anything else - a reaction, a system event, a call signal - has
   * nobody keeping it, so its consumption is taken back ({@link retractFrameConsumed}).
   */
  let dispatchKeepsItsEffect = false;
  const noteConsumed = (): void => {
    if (consumedNoted) return;
    consumedNoted = true;
    noteFrameProcessed(groupId, fingerprint);
    markHistoryFrameConsumed(userId, groupId, fingerprint, 'live delivery');
  };

  // ROWS BEFORE RATCHET, THE DECRYPT HALF: an application frame's row is OWED from right before its
  // decrypt to its write, and a checkpoint exports only once every owed row settled
  // (`RowsOwedLedger`). Settled where the row is stored or buffered (`addMessageToChat`), where a
  // reaction is stored, and AT ONCE on every other way out - before any work that may await a
  // checkpoint (a system event, an eviction), which would otherwise wait for this very mark. A
  // commit takes none: it carries no row, and its handler awaits checkpoints of its own.
  const settleRow: RowOwed = isCommit ? () => {} : await mlsService.oweRow();
  try {
    // NOTHING AWAITED BETWEEN THE MARK AND THE DECRYPT'S CALL (`RowsOwedLedger.owe`).
    const opened = await mlsService.processIncomingMessage(groupId, content, {
      userId: sender,
      deviceId: deliveryMeta?.senderDeviceId,
      path: 'live',
    });
    const decrypted = opened?.plaintext ?? null;

    // Persist: immediate for commits (epoch advanced), deferred for application messages.
    if (isCommit) {
      // Only a commit truly advances the epoch and resolves a gap → cancel escalation.
      // An application message that decrypts (typically a peer on the SAME stale branch
      // as a forked device) does NOT catch up the divergent branch: resetting the timer
      // here would permanently prevent the forget+re-welcome escalation that fixes the fork (H7).
      clearEpochGap(groupId);
      // THE MARK BEFORE THE CHECKPOINT: `persistNow` exports the ratchet AFTER a yield, and a mark
      // added later than that export finds the state clean, so nothing raises the flag again and the
      // commit epoch becomes durable WITHOUT its mark (a cold replay then fails `wrong-epoch`).
      // The commit consumed its generation the moment it merged; say so first.
      noteConsumed();
      statePersister.persistNow();
      // The commit may have moved who the tree holds: an unnamed group's label is re-read from it.
      noteGroupTreeChanged(groupId, 'an inbound commit');
      // THE COMMIT NAMED US, SO THIS IS WHERE THE EVICTION IS LEARNT. A Remove commit carrying our
      // own leaf leaves the group inactive the instant it merges, and asking is one cheap call on a
      // path that only runs for commits. Before this, the fact was discarded and the client found
      // out by SENDING: the outbox saw a healthy group, encrypted, was refused, read the refusal as
      // transient and retried it up the whole backoff ladder - learning by failing what the frame
      // it had just applied already stated.
      await retireIfEvicted({
        mlsService,
        conversations,
        groupId,
        evidence: 'remove-commit',
        // The server's acceptance of THIS Remove commit: the instant the removal happened, and the
        // date of the notice - never when this device merged it.
        removedAt: deliveryMeta?.queuedCreatedAt,
        // A Remove commit reached through the replay carries no delivery time: the server's record.
        askRemovedAt: () => mlsService.ownRemovalAt(groupId),
        ownerId: userId,
        reAddInFlight: reAddIsInFlight(groupId),
        saveConversation,
        addMessageToChat,
        log,
      });
    } else {
      statePersister.scheduleDeferred();
    }

    if (decrypted === null) {
      // `null` means "no application payload", and `mls-core` is the only thing entitled to say it:
      // a structural commit, a stale commit another device already applied, or a frame whose
      // generation is older than the kept ratchet window. None of the three has a plaintext.
      //
      // A consumed generation is NOT in that list any more, and that is what deleted `wasmLogShim`
      // (2026-08-10). The shim monkey-patched `window.wasm_bindings_log` and set a flag when a WASM
      // line CONTAINED `SecretReuseError`, because `mls-core` used to answer `Ok(None)` there and
      // the diagnosis reached no caller otherwise. `mls-core` now surfaces that error (see
      // `same_epoch_ratchet.rs`), so this branch is reached through the `catch` below instead - and
      // branching on the TEXT of a log line was never a contract, it was a leak. Measured on the
      // HEAL run of 2026-08-10: eleven arrivals through the thrown error, ZERO through the flag.
      // NAME WHICH OF THE TWO IT WAS. `isCommit` is already in scope and settles the question the
      // old wording asked and refused to answer: "commit or dropped frame" put a structural commit
      // - the ordinary, correct case, produced by every add and every removal - and a frame nobody
      // could decrypt behind one string, so a reader could not tell a healthy group from a lossy
      // one without going to the ratchet. A report must carry the evidence separating the causes it
      // cannot itself distinguish; this one HELD that evidence and dropped it.
      log(
        isCommit
          ? `[MLS] No application payload for ${convoKey.slice(0, 8)}… - commit applied, none expected`
          : `[MLS] No application payload for ${convoKey.slice(0, 8)}… - not a commit: stale commit already applied, or a frame older than the kept ratchet window`
      );
      noteConsumed();
      return true;
    }

    noteConsumed();
    const msg = decodeAppMessage(decrypted);
    if (!msg) {
      log(`[MLS] Undecodable payload for ${convoKey.slice(0, 8)}… - ACK`);
      return true;
    }

    if (refusesAddressedNonAnswer(msg, deliveryMeta, convoKey, sender)) return true;

    // A LIVE frame from a device we owe a retry is the proof it is online NOW, and its device is the
    // one `verifiedSender` just checked against the credential. A pulled copy proves nothing about
    // now, and the author's own digest supersedes the entry rather than spending it (see
    // `historyOverheardPull`). Silent when nothing is owed - which is nearly every frame.
    const liveAuthor = liveProofOfAuthor(sender, deliveryMeta, msg.system?.event);
    if (liveAuthor) {
      retryPullsOwedTo(liveAuthor, deps);
      // The same proof wakes a history reconciliation waiting on this device when it is one of OUR
      // OWN other devices, which presence cannot report (`noteOwnDeviceLive`).
      noteOwnDeviceLive(liveAuthor);
    }

    // THE AUTHOR'S SIGNATURE, KEPT WITH WHAT IT PROVES - and only on mls-core's `verified`, which
    // checked it against this frame's MLS sender. A history bundle this device writes later can then
    // prove the message, edit, deletion or reaction to a reader that never saw the frame.
    const authorship = recordAuthorship(decrypted, groupId, opened?.author);

    // THE DISPATCH HAS ITS OWN CATCH (review of #3851): a throw from here on is NOT a decrypt
    // failure - the frame decrypted and its generation is spent - so the arms below that read one
    // (a re-add, an ack) must never see it. Classified HERE, by position, as a type.
    dispatchKeepsItsEffect = Boolean(msg.text || msg.reply || msg.media);
    try {
      // NO ROW, OR A DISPATCH THAT MAY AWAIT A CHECKPOINT: settled BEFORE it ({@link keepsRowOwed}).
      if (!keepsRowOwed(msg)) settleRow();

      if (msg.text || msg.reply || msg.media) {
        const envelope = appMsgToEnvelope(msg, deliveryMeta?.queuedCreatedAt);
        if (envelope) {
          const stableId =
            normalizeMessageId(msg.messageId) ?? normalizeMessageId(deliveryMeta?.queuedMessageId);
          if (stableId) envelope.options.messageId = stableId;
          log(`[MLS] Message decrypted for ${convoKey.slice(0, 8)}… → addMessageToChat`);
          try {
            await addMessageToChat(sender, envelope.content, convoKey, {
              ...envelope.options,
              serverTimestamp: deliveryMeta?.queuedCreatedAt,
              ...(authorship ? { authorship } : {}),
              // HOW THE FRAME ARRIVED, said here where it is known: a frame that was not live is a
              // catch-up's, and raises no per-message tone or notification downstream.
              ...(deliveryMeta !== undefined && !isLiveDelivery(deliveryMeta)
                ? { catchUp: true }
                : {}),
              // The frame whose ack waits while this row is shown and not stored.
              ...(deliveryMeta?.queuedMessageId ? { frameId: deliveryMeta.queuedMessageId } : {}),
            });
          } finally {
            // Stored, buffered for the window's close (which the checkpoint's hold stores next), or
            // kept as a failed write the hold retries: either way no longer between decrypt and row.
            settleRow();
          }
        } else {
          log(`[MLS] Empty envelope for ${convoKey.slice(0, 8)}… - nothing to display`);
        }
      } else if (msg.reaction) {
        let outcome: Awaited<ReturnType<typeof applyReactionFrame>>;
        try {
          outcome = await applyReactionFrame(
            {
              storage,
              deviceKey,
              conversations,
              messageReactions,
              log,
              catchupWrites: deps.catchupWrites,
            },
            convoKey,
            sender,
            msg.reaction,
            authorship,
            deliveryMeta?.queuedCreatedAt,
            deliveryMeta?.queuedMessageId
          );
        } finally {
          // A reaction is what this frame owes the disk: stored, kept pending, or - inside a catch-up
          // window - held by the catch-up ledger, which every checkpoint's hold writes first (and
          // refuses the checkpoint when it cannot), so the row is covered either way.
          settleRow();
        }
        // The frame trigger of a reaction notification: the decision is the caller's
        // (`reactionNotification.ts`), this only says what the frame was and how it arrived.
        deps.onInboundReaction?.({
          conversationKey: convoKey,
          messageId: msg.reaction.messageId ?? '',
          reactorId: sender,
          emoji: msg.reaction.emoji ?? '',
          at: Number(msg.reaction.at ?? 0),
          removed: msg.reaction.removed === true,
          changed: outcome.changed,
          parked: outcome.parked,
          // The row this device holds, else the author the frame states (`target_author_id`).
          messageAuthorId: outcome.messageAuthorId ?? (msg.reaction.targetAuthorId || null),
          authorLookupFailed: outcome.storeFailed,
          live: isLiveDelivery(deliveryMeta),
        });
      } else if (msg.call || msg.groupCall) {
        // A GROUP call's signal travels under its own kind (`group_call`, WP-GC2), which a build
        // older than group calls drops as a kind it does not know; this build hands both to the call
        // service, saying which one it is.
        // The call service logs the arrival (`[Call] signal from ...`), naming the kind.
        const group = !msg.call;
        onCallSignal?.(
          sender,
          groupId,
          msg.call ?? msg.groupCall,
          receivedNoticeTime(appMessageSentAtMs(msg.sentAt), deliveryMeta?.queuedCreatedAt),
          group
        );
      } else if (msg.system) {
        const event = msg.system.event ?? '';
        let data: any = {};
        try {
          data = msg.system.data ? JSON.parse(msg.system.data) : {};
        } catch (e) {
          // NEVER SILENT. This used to be `catch { /* noop */ }`, so a system event whose payload did
          // not parse was handled as an event with NO data - which every branch below reads as "not
          // for me" and answers by returning true. An unparseable payload and an event nobody wanted
          // are opposite findings and were indistinguishable.
          log(
            `[MLS] System event '${event}' from ${sender.slice(0, 8)} in ${convoKey.slice(0, 8)}… carries unparseable data - handling it with none: ${String(e).slice(0, 120)}`
          );
        }
        // EVERY OTHER MESSAGE KIND LOGS ITS ARRIVAL AND THIS ONE DID NOT, which is how a delivered
        // frame came to leave no trace at all: COMM-4 watched an invitation reach the invitee's
        // device, decrypt, and produce nothing, and no log on any machine could say whether the event
        // had been dispatched, refused, or addressed to somebody else. A branch reached through this
        // dispatch may still decline the event - most of them are addressed - but the dispatch itself
        // is a fact, and a fact nobody records is one the next reader has to reproduce.
        log(`[MLS] System event '${event}' from ${sender.slice(0, 8)} in ${convoKey.slice(0, 8)}…`);
        // A MEMBER NOTICE IS GROUP EVIDENCE: a row created as a placeholder stops being a promotion
        // candidate the moment one lands (the name statements clear it where they date the name).
        if (MEMBER_NOTICE_EVENTS.has(event)) {
          const marked = conversations.get(convoKey);
          if (marked?.neutralPlaceholder) {
            conversations.set(convoKey, withoutPlaceholderMark(marked));
            log(
              `[MLS] ${convoKey.slice(0, 8)}… placeholder marker cleared by the member notice '${event}'`
            );
          }
        }
        try {
          await handleSystemEvent(event, data, {
            ...deps,
            // Every row the event writes - a notice, a history bundle's restored messages - carries
            // this frame's queued id, so a failed write withholds this frame's ack.
            ...framedRowWriters(deps, deliveryMeta?.queuedMessageId),
            convo: conversations.get(convoKey) ?? convo,
            convoKey,
            senderNorm: sender,
            messageId: normalizeMessageId(msg.messageId),
            sentAt: appMessageSentAtMs(msg.sentAt),
            deliveryMeta,
            ...(authorship ? { authorship } : {}),
          });
        } finally {
          // An event that writes rows ({@link SYSTEM_EVENTS_OWING_THEIR_ROW}) wrote them by now; any
          // other was settled before its dispatch.
          settleRow();
        }
      }
    } catch (cause) {
      throw new InboundDispatchError(cause);
    }

    return true;
  } catch (e) {
    // FIRST: no row comes out of a frame that threw, and the arms below may await a checkpoint (an
    // eviction drops the group's state), which would wait for this very mark.
    settleRow();
    // THE FRAME DECRYPTED, ITS DISPATCH THREW (`addMessageToChat`, a reaction, a system event): not a
    // decrypt failure, so no re-add - the group is healthy - and NO ACK. The frame's generation is
    // spent, so the server's copy cannot be decrypted again once a checkpoint lands: a MESSAGE whose
    // add threw is therefore KEPT by the messaging layer itself (`useMessaging.addMessageToChat`,
    // with its `frameId`) - the next checkpoint's hold writes it or is refused while it cannot.
    // Said at ERROR: nothing on this path should throw, and what did is named.
    if (e instanceof InboundDispatchError) {
      console.error(
        `[MLS] Frame ${deliveryMeta?.queuedMessageId ?? 'without a queue id'} of ${convoKey.slice(0, 8)}… decrypted, and its dispatch THREW - not a decrypt failure, so no re-add; NOT acknowledged:`,
        e.cause
      );
      noteUnackedFrame(groupId, 'dispatch-failed');
      // ITS REDELIVERY MUST READ AS A LOSS, NOT A DUPLICATE (review of #3851): nothing keeps the
      // effect of a frame that carried no message, so the marks that would call its next copy
      // "already read" are taken back - that copy raises the reconcile instead of a silent ack.
      if (consumedNoted && !dispatchKeepsItsEffect) {
        retractFrameConsumed(userId, groupId, fingerprint);
        // AND A CHECKPOINT AFTER IT (review of #4382): one taken during the dispatch's awaits may have
        // made the mark durable already, and the retraction is only in memory until the next one - a
        // kill before it, and the reload reads the mark back and acks the copy as a duplicate.
        statePersister.persistNow('retraction');
        log(
          `[MLS] Frame ${fingerprint} of ${convoKey.slice(0, 8)}… carried no message and its dispatch threw - its consumption is taken back, so its redelivery is judged a loss and reconciled`
        );
      }
      return false;
    }
    const err = String(e);
    const kind = classifyIncomingDecryptError(e);

    if (kind === 'own-message') return true;
    // REFUSED FOR ITS SENDER (WP-G2-1b): decrypted, so its generation is spent and it is recorded
    // as consumed - but its envelope names someone MLS did not verify, so nothing of it is shown.
    // `assertVerifiedSender` already said so at ERROR and reported it; nothing here is a heal.
    if (kind === 'sender-mismatch') {
      noteConsumed();
      statePersister.noteReceivedFrame(false);
      return true;
    }
    // EVICTED - and this arm is the whole reason the kind exists. The frame is for a group whose
    // Remove commit retired our leaf: it was in flight, or the server registry the removal cleans
    // best-effort had not caught up. There is no plaintext and there is nothing broken, so it is
    // ACKed and dropped like the other unreadable-for-good kinds.
    //
    // What it must NOT do is fall through to the out-of-sync arm at the bottom, which is where it
    // used to land: that runs `requestReAdd`, asking the server to undo a moderation action, and
    // the commit request behind it then returns a 403 the client reads as news. `retireIfEvicted`
    // is called rather than assumed - the commit may never have reached this device, which is
    // exactly the case that produced the frame - and it is idempotent when the commit did.
    if (kind === 'evicted') {
      log(
        `[MLS] Frame for ${convoKey.slice(0, 8)}… arrived after eviction - ACKed, no repair owed`
      );
      await retireIfEvicted({
        mlsService,
        conversations,
        groupId,
        evidence: 'inbound-frame',
        askRemovedAt: () => mlsService.ownRemovalAt(groupId),
        ownerId: userId,
        reAddInFlight: reAddIsInFlight(groupId),
        saveConversation,
        addMessageToChat,
        log,
      });
      return true;
    }
    if (kind === 'oom') {
      deps.onMlsFatalError?.('oom');
      return true;
    }
    if (kind === 'epoch-gap') {
      // Tauri: message buffered in SQLite (`GAP_QUEUED`). Web WASM: direct error
      // `epoch gap [msg_epoch=…, group_epoch=…]`: our local epoch is behind the sender's.
      const now = Date.now();
      const since = markEpochGap(groupId);

      // THE MISSING EPOCHS MAY ALREADY BE ON THEIR WAY, AND THEN A REPLAY IS WHAT LOSES THEM. When
      // this group's earlier frames were refused for lack of a conversation row, they are still in
      // the server queue, in order - commits AND the application frames between them. Rung 1 would
      // re-apply the commits alone from the archive, and every application frame of the jumped
      // epochs then arrives `past epoch application frame`: 47 of 150 lost on a Pixel 6a, prod
      // 1.2.7, 2026-10-14. So a LIVE frame waits behind that backlog: left in the queue (it carries
      // a queue id, so it comes back), and the pull that re-fetches the backlog hands it over after
      // them. Terminates on that pull: it delivers this very frame as `pull`, which this hold never
      // applies to, so the ladder below runs on it if the gap is still real; and the pull listing
      // the whole mailbox discharges the mark (`noteMailboxListed`).
      if (
        deliveryMeta?.channel === 'live' &&
        deliveryMeta.queuedMessageId &&
        refusedBacklogIsQueued(groupId)
      ) {
        log(
          `[GAP] ${groupId.slice(0, 8)}... live frame ahead of the group epoch while frames refused for lack of a row are still queued - held behind them, no commit replay`
        );
        noteUnackedFrame(groupId, 'behind-refused-backlog');
        mlsService.notifyConversationAvailable(groupId);
        return false;
      }

      // Rung 1 (non-destructive): fetch the ordered commits we missed from the server commit-log
      // and re-apply them so our epoch catches up - no state loss, no re-Welcome. This is the
      // common case (we simply missed a commit while offline / between frames).
      // A TERMINATING answer from rung 1, as opposed to a failed attempt at it: the commits are
      // pruned below the retained floor, or the log is HOLED at an epoch nothing may ever refill.
      // Either way no later attempt can succeed, so the wait below is pure delay.
      let rungOneIsExhausted = false;
      try {
        // Persisted on any applied commit, un-marked on a heal (`replayAndRecord`); the refused
        // backlog was judged above, more narrowly than the helper would.
        const replay = await replayAndRecord(mlsService, groupId, userId, log, {
          persist: () => statePersister.persistNow(),
          refusedBacklog: 'judged-by-caller',
        });
        if (replay.healed) return true;
        rungOneIsExhausted = replay.belowFloor || replay.gapAt !== undefined;
      } catch (e) {
        log(`[GAP] replay error for ${groupId.slice(0, 8)}…: ${String(e).slice(0, 80)}`);
        // A refusal as a non-member is a QUESTION for the server, never a verdict: its own removal
        // record decides, and the gap behaviour below is kept for every other answer.
        if (isNotAGroupMember(e)) {
          // Retired: no rung 2, a re-Welcome is not owed to a seat the server says is gone, and the
          // gap clock is cleared so the watchdog never escalates on a conversation that is gone.
          if (
            await retireIfServerRecordsRemoval({
              conversations,
              groupId,
              askRemovedAt: () => mlsService.ownRemovalAt(groupId),
              ownerId: userId,
              reAddInFlight: () => reAddIsInFlight(groupId),
              saveConversation,
              addMessageToChat,
              log,
            })
          ) {
            clearEpochGap(groupId);
            return true;
          }
        }
      }

      // Rung 2 (destructive, fallback). Two ways in, and they are not the same claim:
      //
      //   - THE SERVER SAID NEVER. Rung 1 came back with a floor or a hole, which is a PROOF that no
      //     amount of waiting produces the missing commits. Escalating on the clock instead spends
      //     30 s with a frozen outbox, one wasted round trip per arriving frame, and every one of
      //     those frames ACKed and dropped in the meantime - which is how twelve messages were lost
      //     on prod on 2026-09-02 (group `7da231f8`, epoch 121 absent from the commit log).
      //   - THE ATTEMPT MERELY FAILED. A commit would not apply, the request errored: the next frame
      //     may well succeed, so this keeps the clock it always had rather than destroying local
      //     state on one bad answer.
      //
      // Forget the frozen state and request a new Welcome: since the group is no longer local, the
      // re-Welcome is honoured (not ignored as idempotent) and we rejoin at the current epoch;
      // message history is backfilled by the history bundle.
      if (rungOneIsExhausted || now - since > EPOCH_GAP_ESCALATION_MS) {
        log(
          rungOneIsExhausted
            ? `[GAP] ${groupId.slice(0, 8)}… rung-1 is exhausted (the server cannot supply the commits) - forget + welcome_request now, not in ${EPOCH_GAP_ESCALATION_MS / 1000}s`
            : `[GAP] ${groupId.slice(0, 8)}… frozen behind >${EPOCH_GAP_ESCALATION_MS / 1000}s and rung-1 replay failed - forget + welcome_request`
        );
        await dropGroupState(mlsService, groupId, {
          reason: 'frozen behind the group epoch - forget + welcome_request',
          checkpoint: 'deferred',
          log,
        });
        startRecovery(groupId); // forget done → re-Welcome honoured (group no longer local)
      }
      return true;
    }

    // The frame's generation is further ahead in the sender's ratchet than OpenMLS will derive
    // forward, i.e. this device missed a long run of that sender's frames - which is what an
    // undrainable pending queue produces (WP-PENDING-1). Nothing local recovers the plaintext, and
    // nothing local recovers the STREAM either: every later frame this sender emits in this epoch
    // fails identically, so unlike `secret-reuse` the group is genuinely broken for us and a
    // re-Welcome is the cure rather than collateral damage. Forget first, or the Welcome is ignored
    // as idempotent (the group is still local); the history bundle backfills what was missed.
    if (kind === 'generation-gap') {
      log(
        `[MLS] LOST frame for ${convoKey.slice(0, 8)}… from ${sender}: generation too far ahead of our sender ratchet - we missed too many of their frames to catch up (${err.slice(0, 100)})`
      );
      await dropGroupState(mlsService, groupId, {
        reason: 'sender generation too far ahead to catch up',
        checkpoint: 'deferred',
        log,
      });
      startRecovery(groupId);
      return true;
    }

    // The generation is consumed. Either a double delivery (real-time publish + queue/FCM), which
    // is benign and ACKed, or a message lost to a rewound sender - which is not, and is signalled.
    // Never onOutOfSync either way: the group is healthy and a re-add would destroy a valid
    // membership for a message no local recovery can bring back.
    if (kind === 'secret-reuse') {
      handleUnreadableFrame(
        'SecretReuseError',
        "generation consumed but this frame was never processed - the sender's ratchet rewound"
      );
      return true;
    }

    // An application frame from an epoch we are already PAST, whose secrets we no longer hold -
    // which is what a group re-joined since carries for everything sent before the join. Same
    // policy as a consumed generation and for the same reason: no local recovery brings the
    // plaintext back, the group itself is healthy so a re-add would destroy a valid membership for
    // nothing, and the peer's durable store is the only place the message still exists.
    //
    // This used to be invisible. `mls-core` answered `Ok(None)` for it, i.e. "no application
    // payload", which is also what a commit echo answers - so a lost message and a routine
    // handshake printed the same line and this whole ladder was unreachable from a value saying
    // nothing had failed (measured on prod 2026-08-11, HEAL-W2).
    if (kind === 'past-epoch-application') {
      // A FRAME ALREADY READ IS A DUPLICATE WHATEVER THE WINDOWS SAY, and the two local ledgers
      // answer without a request: asked first, so a catch-up of thousands of such frames makes no
      // withheld-windows read for any frame it has read (measured 2026-12-30: that read was ~80% of
      // a 378 s drain).
      const readBy = frameAlreadyReadBy();
      if (readBy !== null) {
        sayDuplicate('past epoch application frame', readBy);
        return true;
      }
      // QUEUED INSIDE ONE OF THIS DEVICE'S OWN WITHHELD WINDOWS (the span before it arrived, or a
      // gap while it was out): not a loss, the device was not a member then. A frame from a span it
      // WAS entitled to still reconciles - the windows are the server's own intervals, never a
      // single instant over the whole prefix. Windows that cannot be read decide nothing here.
      const queuedAt = deliveryMeta?.queuedCreatedAt;
      if (typeof queuedAt === 'number' && Number.isFinite(queuedAt)) {
        const windows = await readOwnWindowsOnce(groupId, userId, mlsService, log);
        if (windows !== null && isInsideExclusion(queuedAt, windows)) {
          log(
            `[MLS] Frame ${deliveryMeta?.queuedMessageId ?? 'without a queue id'} of ${convoKey.slice(0, 8)}… was queued at ${queuedAt}, inside this device's own withheld window - past epoch, not a loss, no reconciliation`
          );
          markNeverReadable();
          return true;
        }
      }
      handleUnreadableFrame(
        'past epoch application frame',
        'sent in an epoch whose secrets this device no longer holds - most likely before it re-joined'
      );
      return true;
    }

    // Any other failure (`wrong-epoch`, `same-epoch-refusal`, `unknown`) -> out-of-sync ->
    // requestReAdd + ACK.
    //
    // `same-epoch-refusal` REACHES HERE DELIBERATELY, and it is the one kind on this list that is
    // known to be permanent without that changing the policy. The two permanent arms above leave a
    // HEALTHY group - a spent generation, an epoch we have moved past - so a re-add there would
    // destroy a valid membership for a frame nothing local recovers. This one is the opposite
    // finding: the frame was compared against our own copy of its epoch and refused, so it is our
    // copy that disagrees with the sender's, and a re-Welcome is the cure rather than collateral
    // damage. What the classification buys on this path is the LINE - "unknown" said the frame was
    // unrecognised when it had in fact been recognised and named.
    log(
      `[MLS] Decryption error for ${convoKey.slice(0, 8)}… (${kind}): ${err.slice(0, 100)} → re-add`
    );
    // What a FORK looks like from here: mls-core judged the frame's signed epoch fingerprint on
    // the refusal arm, and the verdict is taken now, before the re-add replaces our copy.
    if (kind === 'same-epoch-refusal') await drainForkFindings(mlsService, log);
    startRecovery(groupId);
    return true;
  } finally {
    // Every return above that kept no row (no payload, undecodable, refused for its address).
    settleRow();
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Moves a re-keyed DM's stored history from `oldId` onto the group just joined - awaited by the
 * Welcome AFTER the MLS lock is released (a storage walk every group would otherwise wait behind),
 * under the joined group's own exclusivity, and logged with its counts whichever way it ends.
 *
 * EVERY STORED ROW MOVES, NOT ONLY THE ONES ON SCREEN. The move used to be built from the messages in
 * memory, and a conversation restored as a stub (its page not read yet) carries none: nothing moved,
 * nothing said so, and the rows stayed under a group the peer had already merged away - every scoped
 * read of the joined group, its history bundle first, then met them as rows of ANOTHER conversation
 * until the next boot (2026-11-12, dev web). The stored rows move as stored
 * ({@link moveDirectConversationRows}, the boot merge's own move); a message only memory holds is
 * written after, and only where no row stands, so a stored edit or tombstone is never written over.
 *
 * `oldId`'s conversation row is KEPT, as before this move existed: which of a peer's two 1:1 groups
 * survives is the boot merge's decision (`mergeDirectConversationDuplicates`), not this Welcome's.
 */
async function rekeyStoredDirectRows(
  { oldId, newId, onScreen }: PendingRekey,
  storage: IStorage,
  deps: MessageHandlerDeps
): Promise<void> {
  const key = deps.deviceKey();
  const log = deps.log;
  const from = oldId.slice(0, 8);
  const to = newId.slice(0, 8);
  try {
    const { moved, left, carried, outbox } = await moveDirectConversationRows(
      oldId,
      newId,
      storage,
      key
    );
    // `moveDirectConversationRows` already said, by cause, what happened to the queued entries
    // (`followed`, handed to the leader tab, a refused storage move, a follow that failed after the
    // move): the one line here is only the Welcome's own consequence, the entries are owed, not lost.
    if (outbox !== 'followed') {
      log(
        `[WARN] [WELCOME] the queued messages of ${from}... are not all under ${to}... yet (${outbox}) - owed, and the leader's next flush moves them from the durable re-key record`
      );
    }
    const movedIds = new Set(moved);
    const fresh: StoredMessage[] = onScreen
      .filter((m) => m.id && m.status !== 'sending' && !movedIds.has(m.id))
      .map((m) => ({
        id: m.id,
        conversationId: newId,
        senderId: m.senderId,
        content: m.content,
        timestamp: m.timestamp instanceof Date ? m.timestamp.getTime() : Number(m.timestamp),
        reactions: m.reactions,
        isDeleted: m.isDeleted,
        isEdited: m.isEdited,
        serverTimestamp: m.serverTimestamp,
      }));
    // A poison row costs itself, never the rest of the thread (`saveMessagesIfAbsentIsolated`).
    const written: Set<string> =
      fresh.length > 0
        ? await saveMessagesIfAbsentIsolated(storage, fresh, key, 'the re-key of a direct thread')
        : new Set();
    // WHAT WAITED FOR THESE ROWS UNDER THE JOINED GROUP IS SETTLED NOW (review of #3406). The
    // group's buffered frames replay before the move, so a deletion, edit or reaction of an old
    // message found no row under the joined group and was kept as a pending mutation there; the
    // user's own act during the move is kept the same way (`persistLocalMutation`). The rows just
    // written under the joined group are what those entries waited for; the entries the move
    // carried over from the old group look for theirs too.
    await settlePendingFor(deps, newId, [...new Set([...moved, ...written, ...carried])]);
    log(
      `[WELCOME] ${from}… re-keyed onto ${to}…: ${moved.length} stored row(s) moved, ${written.size} row(s) only memory held written, ${carried.length} waiting mutation target(s) carried` +
        (left > 0 ? `, ${left} row(s) did not open and stay under ${from}…` : '')
    );
  } catch (e) {
    log(
      `[WELCOME] FAILED to re-key the rows of ${from}… onto ${to}…: ${String(e)} - what did not move stays under ${from}… for the next boot's merge`
    );
  }
}

/**
 * Whether `row` is KNOWN to hold no message: none in memory and a durable fact that says so. A legacy
 * row whose `hasRealMessage` is undefined is UNKNOWN, not empty: the stored page is counted (a count
 * that fails is "not known empty"). With no storage at all there is nothing durable to hold rows.
 */
async function rowIsKnownEmpty(row: Conversation, deps: MessageHandlerDeps): Promise<boolean> {
  if ((row.messages?.length ?? 0) > 0 || row.hasRealMessage === true) return false;
  if (row.hasRealMessage === false) return true;
  const storage = deps.storage;
  if (!storage) return true;
  try {
    return (await storage.countMessages(row.id)) === 0;
  } catch (e) {
    deps.log(
      `[WELCOME] ${row.id.slice(0, 8)}... stored message count unreadable - the row is not known empty: ${String(e)}`
    );
    return false;
  }
}

/** A re-key `upsertConversation` decided and the Welcome runs once the MLS lock is released. */
interface PendingRekey {
  oldId: string;
  newId: string;
  onScreen: readonly ChatMessage[];
}

/** Runs a pending re-key's storage move under the joined group's exclusivity (see `rekeyStoredDirectRows`). */
async function runPendingRekey(
  rekey: PendingRekey | null,
  deps: MessageHandlerDeps
): Promise<void> {
  const storage = deps.storage;
  if (!rekey || !storage) return;
  await runExclusiveForGroup(rekey.newId, () => rekeyStoredDirectRows(rekey, storage, deps));
}

/**
 * Creates or updates the local conversation after a Welcome.
 * Determines whether it is a DM (isGroup=false or name "alice::bob") or a group.
 */
async function upsertConversation(
  joinedGroupId: string,
  gData: { name?: string; isGroup?: boolean; kind?: string } | null,
  senderNorm: string,
  userId: string,
  deps: MessageHandlerDeps,
  seed: number | undefined,
  /** The stored row of the joined group could not be read: nothing is promoted and nothing is saved. */
  storeUnreadable = false
): Promise<PendingRekey | null> {
  const { conversations, saveConversation } = deps;
  let pendingRekey: PendingRekey | null = null;
  if (storeUnreadable) {
    // A FAILED READ IS NOT "NO STORED ROW" (as `writeRowForHeldGroup`): `saveConversation` is an
    // INSERT OR REPLACE, so resolving the row now could wipe a stored named group's name, dates,
    // watermarks and floor. The restore owns the row; the in-memory placeholder stays unsaved.
    deps.log(
      `[WELCOME] ${joinedGroupId.slice(0, 8)}... stored row unreadable - the row is neither resolved nor saved, the restore owns it`
    );
    return null;
  }

  // "MES NOTES": another device of this account added this one. No peer to find - the server's
  // `kind` says so, and the name/roster resolution below would read it as a 1:1 with an unresolved
  // peer. The row is revived in place (a re-Welcome) or written fresh.
  // The label is the server's; the group's own members decide (`selfTreeState`).
  const labelledSelf = gData?.kind === 'self';
  const selfState = labelledSelf
    ? await selfTreeState(deps.mlsService, joinedGroupId, userId)
    : null;
  const selfConfirmed = selfState === 'mine';
  if (selfState === 'foreign') {
    // THE LABEL IS THE SERVER'S, THE TREE IS THE GROUP'S: a row typed self (drawn from the label by
    // discovery, or by an earlier join) whose installed tree holds anyone else's leaf is NOT "Mes
    // notes" - an Add by a stranger must not leave it drawn as the account's own. ONLY `foreign`
    // demotes, as `confirmSelfRow` and discovery do: an unreadable tree is transient.
    const drawn = conversations.get(joinedGroupId);
    if (drawn?.conversationType === 'self') {
      conversations.set(joinedGroupId, retypedAsGroup(drawn));
      deps.log(
        `[WELCOME] ${joinedGroupId.slice(0, 8)}… is labelled self but its tree is not this account's alone - its row is re-typed as a group`
      );
    }
  } else if (
    selfState === 'unreadable' &&
    conversations.get(joinedGroupId)?.conversationType === 'self'
  ) {
    deps.log(
      `[WELCOME] ${joinedGroupId.slice(0, 8)}… is labelled self and its tree cannot be read now - its row is left as it is`
    );
    return null;
  }
  if (selfConfirmed) {
    const existing = conversations.get(joinedGroupId);
    const lastMessageAt = existing?.lastMessageAt || seed;
    conversations.set(
      joinedGroupId,
      buildConversationRow({
        id: joinedGroupId,
        lifecycle: 'active',
        identity: selfConversationIdentity(),
        imageMediaId: null,
        ...(existing ? { existing } : {}),
        ...(lastMessageAt !== undefined ? { lastMessageAt } : {}),
      })
    );
    deps.log(
      `[WELCOME] ${joinedGroupId.slice(0, 8)}… is this account's self conversation - joined from another own device (${existing ? 'revived' : 'new row'})`
    );
    await saveConversation(joinedGroupId).catch((e: unknown) => {
      deps.log(
        `[WELCOME] self conversation ${joinedGroupId} not persisted after the join: ${String(e)}`
      );
    });
    return null;
  }

  // The server's `name` is a DM's canonical `self::peer` key and nothing else: it names no group
  // (sealed names, slice C). It is read only to find a DM's peer.
  const directKey = gData?.name ?? senderNorm;
  const isGroupFromApi: boolean | null = typeof gData?.isGroup === 'boolean' ? gData.isGroup : null;

  const peerFromName = parseDirectPeerFromName(directKey, userId);

  let isDirect = false;
  let directPeerId = '';

  if (isGroupFromApi === false) {
    isDirect = true;
    const candidate = peerFromName ?? (senderNorm !== userId ? senderNorm : '');
    directPeerId = candidate;
  } else if (isGroupFromApi === null && peerFromName) {
    isDirect = true;
    directPeerId = peerFromName;
  }

  // THE TREE DECIDES, NEVER THE NAME (review of #5283). What the server supplied - the `isGroup`
  // flag and the `self::peer` name - only says a DM is a candidate. It becomes a DM, and the row of
  // the real conversation with that peer may be adopted, only when the joined group's own MLS tree
  // is this account plus exactly one peer; the peer is that tree's, not the name's. A forged
  // `me::alice` onto a tree with no leaf of Alice is a group: no existing row is re-keyed.
  let adoptOtherRows = true;
  // THE ROW ALREADY UNDER THE JOINED GROUP SPEAKS BEFORE THE SERVER'S NAME (round 9): a DM row keeps
  // its own peer unless the tree confirms another (the name never re-peers it), and a row that is a
  // real group (named, dated, or active) is never promoted to a DM - a two-member group has the same
  // tree as a 1:1. Only the early placeholder (`FIX 1`) is a DM candidate.
  const joinedRow = conversations.get(joinedGroupId);
  if (isDirect && joinedRow && joinedRow.conversationType !== 'direct') {
    const placeholder = lacksEvidenceOfGroup(joinedRow) && joinedRow.lifecycle === 'pending';
    if (!placeholder) {
      deps.log(
        `[WELCOME] ${joinedGroupId.slice(0, 8)}... offered as a DM but its row is a real ${joinedRow.conversationType} - a tree never promotes a group to a DM, the row stays`
      );
      isDirect = false;
      directPeerId = '';
    }
  }
  if (isDirect) {
    const verdict = await directTreeVerdict(deps.mlsService, joinedGroupId, userId);
    if (joinedRow?.conversationType === 'direct' && joinedRow.directPeerId) {
      if (verdict.state !== 'confirmed' && directPeerId !== joinedRow.directPeerId) {
        deps.log(
          `[WELCOME] ${joinedGroupId.slice(0, 8)}... the server named peer ${directPeerId.slice(0, 8)}... but the row's peer is ${joinedRow.directPeerId.slice(0, 8)}... and the tree does not confirm another (${verdict.state}): the row's peer is kept`
        );
      }
      directPeerId = joinedRow.directPeerId;
    }
    // THE SAME DECISION AS DISCOVERY (`decideDirectCandidate`): confirmed is a DM with the tree's
    // peer, third-party is a group, an incomplete or unreadable tree proves nothing against the 1:1
    // (a device welcomed into a DM whose peer holds no leaf yet) so the candidate stays a DM with
    // the name's peer and adopts no other row.
    const decision = decideDirectCandidate(verdict, directPeerId);
    if (decision.direct) {
      if (
        verdict.state === 'confirmed' &&
        directPeerId &&
        directPeerId.toLowerCase() !== decision.peer
      ) {
        deps.log(
          `[WELCOME] ${joinedGroupId.slice(0, 8)}... the server named peer ${directPeerId.slice(0, 8)}... but the tree holds ${decision.peer.slice(0, 8)}...: the tree's peer is used`
        );
      } else if (verdict.state !== 'confirmed') {
        deps.log(
          `[WELCOME] ${joinedGroupId.slice(0, 8)}... offered as a DM, its tree does not confirm it (${verdict.state}) but proves nothing against it: a DM with the named peer, no other row is adopted`
        );
      }
      directPeerId = decision.peer;
      adoptOtherRows = decision.adoptOtherRows;
    } else {
      deps.log(
        `[WELCOME] ${joinedGroupId.slice(0, 8)}... offered as a DM but its tree holds two other users (${verdict.state}): treated as a group, no existing row is adopted`
      );
      isDirect = false;
      directPeerId = '';
    }
  }
  // A stored DM row of the joined group is put right by the one direct-row invariant
  // (`reconfirmDirectRowFromTree`) WHATEVER the Welcome's flag says (`isGroup: true` included): only
  // a third-party tree re-types it as a group, as does an incomplete one naming ONE other user than
  // its peer; any other incomplete or unreadable tree leaves it.
  if (!isDirect) {
    await reconfirmDirectRowFromTree(
      deps.mlsService,
      conversations,
      joinedGroupId,
      userId,
      deps.log,
      saveConversation
    );
  }

  // Find an existing conversation matching this DM.
  let newConvoKey = joinedGroupId;
  let matchedExisting = false;

  if (isDirect) {
    // THE JOINED GROUP'S OWN DM ROW FIRST, whatever its lifecycle: a re-Welcome into the SAME group
    // is a re-add, and a re-add revives that conversation (rule: re-add => same conversation,
    // active). The FIX 1 placeholder written above is not a DM row, so a first join falls through.
    // Only ANOTHER group's row is adopted by peer, and only a live one - a DM the peer deleted is
    // never carried into the new one (owner, 2026-11-10; `findDirectConversationByPeer`).
    const peer = directPeerId.toLowerCase();
    const ownKey = findConversationKeyByGroupId(conversations, joinedGroupId);
    const ownRow = ownKey ? conversations.get(ownKey) : undefined;
    const ownDm = ownKey && ownRow && isDirectConversationWith(ownRow, peer) ? ownKey : undefined;
    let existingDirect = ownDm
      ? ([ownDm, ownRow!] as const)
      : adoptOtherRows
        ? findDirectConversationByPeer(conversations, directPeerId)
        : undefined;
    // ANOTHER GROUP'S ROW IS RE-KEYED ONLY IF ITS OWN TREE CONFIRMS THE SAME PEER (review of #5363),
    // or it holds no group here: a row drawn from a server name for a foreign group would otherwise
    // be adopted and its messages grafted into the real thread. Otherwise it is logged and left.
    if (existingDirect && !ownDm) {
      const candidateKey = existingDirect[0];
      const candidateRow = existingDirect[1];
      let refusal: string | null = null;
      if (holdsGroupState(deps.mlsService, candidateRow.id)) {
        const rowVerdict = await directTreeVerdict(deps.mlsService, candidateRow.id, userId);
        if (rowVerdict.state !== 'confirmed' || rowVerdict.peer !== peer) {
          refusal = `its own tree does not confirm the same peer (${rowVerdict.state})`;
        }
      } else if (!(await rowIsKnownEmpty(candidateRow, deps))) {
        // No group to read, and a row that holds - or may hold - messages is not adopted on a name
        // alone: its messages would be grafted into the new thread.
        refusal = 'no held group to confirm it and it holds, or may hold, messages';
      }
      // THE ROW IS RE-READ AFTER THE AWAIT: it may have been deleted, or re-typed as a group.
      const stillThere = conversations.get(candidateKey);
      if (refusal === null && (!stillThere || stillThere.conversationType !== 'direct')) {
        refusal = 'it was deleted or re-typed while its tree was read';
      }
      if (refusal !== null) {
        deps.log(
          `[WELCOME] DM ${joinedGroupId.slice(0, 8)}… does NOT adopt the row ${candidateRow.id.slice(0, 8)}…: ${refusal} - left as it is`
        );
        existingDirect = undefined;
      }
    }
    if (existingDirect) {
      newConvoKey = existingDirect[0];
      matchedExisting = true;
      if (!ownDm) {
        deps.log(
          `[WELCOME] DM ${joinedGroupId.slice(0, 8)}… adopts the live row ${existingDirect[1].id.slice(0, 8)}… of the same peer (duplicate group)`
        );
      }
    } else {
      const retired = [...conversations.values()].filter(
        (c) => !canRepresentThePeer(c) && isDirectConversationWith(c, peer)
      );
      if (retired.length > 0) {
        deps.log(
          `[WELCOME] DM ${joinedGroupId.slice(0, 8)}… starts empty: ${retired.length} retired DM(s) with the same peer (${retired.map((c) => c.id.slice(0, 8)).join(', ')}) keep their own entry and their rows`
        );
      }
    }
  } else if (conversations.has(joinedGroupId)) {
    matchedExisting = true;
  }

  // A GROUP IS NEVER LABELLED BY THE SERVER OR THE SENDER: a row it already has keeps its name (a
  // dated one is the members' word), and a new row is labelled by its id - the placeholder the list
  // draws by the members' first names until the join push, the register answer or a frame names it.
  // A sender's id written here sat in the list as that person's DM (the 2026-09-08 defect).
  const groupLabel = conversations.get(newConvoKey)?.name ?? joinedGroupId;
  if (!isDirect) {
    deps.log(
      `[WELCOME] group ${joinedGroupId.slice(0, 8)}… ${matchedExisting ? 'keeps its row name' : 'labelled by its id until a member names it'}`
    );
  }
  const displayName = isDirect ? directPeerId : groupLabel;

  if (matchedExisting) {
    const existing = conversations.get(newConvoKey)!;
    // Re-join via Welcome: we are again a real member, so clear any `deletedRemotely`
    // mark set by discovery (group deleted/excluded OR false positive from a snapshot race).
    // Without this the conversation would stay locked with its "deleted" banner
    // even though we just got re-added (rule: re-add => same conversation, active).
    // A row with a seed of its own keeps it: a re-Welcome (a re-add, a repair) is no reason to move
    // a conversation in the list. Only a row with none - the placeholder above - takes the admission.
    // 0 is no seed either: a row with no message, seed or start is persisted as recency 0 and read
    // back as `lastMessageAt: 0`.
    const lastMessageAt = existing.lastMessageAt || seed;
    // `admittedAt` is write-once for a row that stayed a member (a repair re-Welcome never moves it),
    // but a rejoin after a removal is a NEW admission: a row that was not `active` (removed or
    // kicked, i.e. `deletedRemotely`, or still pending) takes the seed so it rises again. The
    // decision reads durable lifecycle state, never a clock.
    const rejoin = existing.lifecycle !== 'active';
    const admittedAt = rejoin ? (seed ?? existing.admittedAt) : (existing.admittedAt ?? seed);
    deps.log(
      `[WELCOME] group ${joinedGroupId.slice(0, 8)}... admittedAt ${rejoin ? 'rejoin takes the seed' : 'kept write-once'}`
    );
    const joinedFrom = (base: Conversation): Conversation => ({
      ...withoutPlaceholderMark(base),
      id: joinedGroupId,
      name: displayName,
      lifecycle: 'active' as const,
      ...(lastMessageAt !== undefined ? { lastMessageAt } : {}),
      ...(admittedAt !== undefined ? { admittedAt } : {}),
    });
    let updated = joinedFrom(existing);
    if (newConvoKey !== joinedGroupId) {
      // Same DM peer under a different groupId (an independent duplicate group): re-key the
      // conversation onto the group we just joined - shown and saved FIRST, so the thread never
      // leaves the screen while its history moves, and a crash mid-move leaves the joined group's
      // row on disk for the next boot's merge to fold the rest into.
      const oldId = existing.id;
      // And the rows still held under the old KEY (a catch-up's buffer, a framed orphan, a kept
      // batch) are routed to the new one by this fact, never dropped as removed (review of #4054).
      // An EMPTY row whose group is not held here has nothing to route: no move is recorded, so a
      // lookup by the old key never lands on the new thread.
      let needsMove =
        holdsGroupState(deps.mlsService, oldId) || !(await rowIsKnownEmpty(existing, deps));
      // THE ROW IS RE-READ AFTER THE AWAIT (round 6): a live delivery may have written to it, or
      // replaced it, while the stored count was read. What is carried over is what is there NOW.
      const live = conversations.get(newConvoKey);
      if (!live || live.conversationType !== 'direct') {
        // Deleted or re-typed while the count was read: nothing is re-keyed onto the joined group.
        deps.log(
          `[WELCOME] ${oldId.slice(0, 8)}... was deleted or re-typed while its stored message count was read - not re-keyed`
        );
        // A row already drawn under the joined group (a placeholder) keeps its messages and watermarks.
        const priorRow = conversations.get(joinedGroupId);
        const prior =
          priorRow && priorRow.conversationType !== 'direct'
            ? withoutGroupOnlyFields(priorRow)
            : priorRow;
        conversations.set(
          joinedGroupId,
          buildConversationRow({
            id: joinedGroupId,
            lifecycle: 'active',
            neutralPlaceholder: false,
            ...(prior ? { existing: prior } : {}),
            identity: {
              conversationType: 'direct',
              contactName: displayName,
              displayName,
              directPeerId,
            },
            ...((prior?.lastMessageAt || seed) !== undefined
              ? { lastMessageAt: prior?.lastMessageAt || seed }
              : {}),
            ...((prior?.admittedAt ?? seed) !== undefined
              ? { admittedAt: prior?.admittedAt ?? seed }
              : {}),
          })
        );
        await saveConversation(joinedGroupId).catch((e: unknown) => {
          deps.log(`[WELCOME] conversation ${joinedGroupId} not persisted: ${String(e)}`);
        });
        undismissAfterJoin(joinedGroupId, deps);
        return pendingRekey;
      }
      // The old id vanishes but the thread continues: say so, so its banners are not ended.
      recordRekey(oldId);
      if (live !== existing) {
        deps.log(
          `[WELCOME] ${oldId.slice(0, 8)}... changed while its stored message count was read - the row as it stands now is carried over`
        );
        updated = joinedFrom(live);
        if ((live.messages?.length ?? 0) > 0 || live.hasRealMessage === true) needsMove = true;
      }
      if (needsMove) {
        recordConversationMove(newConvoKey, joinedGroupId);
      } else {
        deps.log(
          `[WELCOME] ${oldId.slice(0, 8)}... is an empty row with no held group - no conversation move recorded`
        );
      }
      conversations.delete(newConvoKey);
      // The reactions drawn for its messages are keyed by conversation as their rows are: they
      // follow the thread onto the joined group, or the screen would draw it bare.
      const carried = deps.messageReactions.move(
        newConvoKey,
        joinedGroupId,
        (updated.messages ?? []).map((m) => m.id)
      );
      deps.log(
        `[WELCOME] ${oldId.slice(0, 8)}… re-keyed in memory onto ${joinedGroupId.slice(0, 8)}…, ${carried} message(s)' reactions carried`
      );
      newConvoKey = joinedGroupId;
      conversations.set(newConvoKey, updated);
      // The rows move only once the joined group's row is on disk: moved under a conversation the
      // store does not hold, they would answer to no row at the next boot.
      const saved = await saveConversation(newConvoKey)
        .then(() => true)
        .catch((e: unknown) => {
          deps.log(
            `[WELCOME] conversation ${newConvoKey} not persisted before its re-key: ${String(e)} - the rows of ${oldId.slice(0, 8)}… are NOT moved, the next boot's merge owns them`
          );
          return false;
        });
      if (saved) pendingRekey = { oldId, newId: joinedGroupId, onScreen: updated.messages ?? [] };
    } else {
      conversations.set(newConvoKey, updated);
    }
  } else {
    // A row already held under this group (drawn as a DM with another peer than the tree's) keeps
    // its watermarks, floor and sort key: the identity changes, the row is not rebuilt from nothing.
    const priorRow = conversations.get(joinedGroupId);
    // A re-type from a group-typed placeholder to a DM keeps what a DM has (messages, watermarks, sort
    // key, admission) and drops what only a group has: its avatar and its admission wait (the floor stays).
    const prior =
      priorRow && isDirect && priorRow.conversationType !== 'direct'
        ? withoutGroupOnlyFields(priorRow)
        : priorRow;
    conversations.set(
      newConvoKey,
      buildConversationRow({
        id: joinedGroupId,
        lifecycle: 'active',
        // THE WELCOME RESOLVED THE ROW: the placeholder marker is spent, whatever it became.
        neutralPlaceholder: false,
        ...(prior ? { existing: prior } : {}),
        identity: {
          conversationType: isDirect ? 'direct' : 'group',
          contactName: displayName,
          displayName,
          ...(isDirect ? { directPeerId } : {}),
        },
        ...((prior?.lastMessageAt || seed) !== undefined
          ? { lastMessageAt: prior?.lastMessageAt || seed }
          : {}),
        ...((prior?.admittedAt ?? seed) !== undefined
          ? { admittedAt: prior?.admittedAt ?? seed }
          : {}),
      })
    );
  }

  await saveConversation(newConvoKey).catch((e: unknown) => {
    deps.log(`[WELCOME] conversation ${newConvoKey} not persisted after the join: ${String(e)}`);
  });

  undismissAfterJoin(joinedGroupId, deps);
  return pendingRekey;
}

/** The system events that are member notices: group evidence for a placeholder row. */
const MEMBER_NOTICE_EVENTS: ReadonlySet<string> = new Set([
  'memberAdded',
  'memberRemoved',
  'memberLeft',
]);

/** The row of a group re-typed as a DM: what only a group has (avatar, admission wait) is left behind. */
function withoutGroupOnlyFields(row: Conversation): Conversation {
  const { imageMediaId: _image, awaitingAdmission: _awaiting, ...kept } = row;
  return kept;
}

/** Effective re-add helper of {@link upsertConversation}. */
function undismissAfterJoin(groupId: string, deps: MessageHandlerDeps): void {
  // Effective re-add: lift any per-user server-side dismiss so the conversation also
  // reappears on the user's OTHER devices (re-add rule). Best-effort, and a failure is LOGGED:
  // it is the only trace of why another device of this account keeps purging the conversation.
  void deps.mlsService.undismissGroup(groupId).catch((e: unknown) => {
    deps.log(
      `[WELCOME] undismissGroup(${groupId}) failed - other devices keep purging it: ${String(e)}`
    );
  });
}

/**
 * Writes the conversation row for a group this device HOLDS and has no row for, then announces it.
 *
 * WHO REACHES THIS: the Android push service joins a group in the background (Welcome via FCM/JNI)
 * and writes no conversation row. At the next cold start the server redelivers that Welcome, the
 * group is already held, and the idempotent branch used to promote an EXISTING row and create none -
 * so every frame of the group was refused `absent-conversation` until some later sweep happened to
 * create the row. Measured on a Pixel 6a, prod 1.2.7, 2026-10-14: 150 frames refused twice, and 47 of
 * them lost once the gap healer had jumped the group past their epochs (backlog, "A group joined in
 * the background has no conversation row at cold start").
 *
 * THE SAME DERIVATION AS THE INSTALL PATH ({@link upsertConversation}) when the server's row is in
 * hand. When it is not, the row is labelled by its id - which `resolveConversationListPresentation`
 * renders as a group placeholder through Paraglide - rather than by the sender: a guess written now
 * would be the label for good (durable-rules, "A PLACEHOLDER MUST BE ABLE TO SAY THAT IT IS ONE").
 *
 * STORAGE IS ASKED FIRST, because "the map has no row" is also what a cold start looks like before
 * the restore has seeded it - and a Welcome redelivered in that window for a group this device DOES
 * have a stored row for would otherwise overwrite that row with a fresh one, losing its read
 * watermarks, history floor and sort key. A stored row is put on screen as the restore would build
 * it ({@link restoredConversationRow}), and written back only to promote its lifecycle.
 *
 * The announcement is the invariant `ensureConversationForServerGroup` keeps: a row appearing is the
 * event that makes a frame refused for lack of it readable, and nothing else collects that frame.
 */
async function writeRowForHeldGroup(
  groupId: string,
  groupMeta: GroupMeta | null,
  sender: string,
  deps: MessageHandlerDeps,
  seed: number | undefined
): Promise<void> {
  const { mlsService, userId, log } = deps;
  let stored: Awaited<
    ReturnType<NonNullable<MessageHandlerDeps['storage']>['getConversation']>
  > | null = null;
  if (deps.storage) {
    try {
      stored = await deps.storage.getConversation(groupId);
    } catch (e: unknown) {
      // A failed read is NOT "no stored row": writing a fresh one would overwrite the stored row's
      // watermarks, floor and sort key. The restore seeds and announces the row, as it does when
      // membership cannot be read.
      console.warn(
        `[WELCOME] ${groupId.slice(0, 8)}... stored conversation row UNREADABLE - no row written, the restore owns it: ${String(e)}`
      );
      log(
        `[WELCOME] ${groupId.slice(0, 8)}... stored conversation row UNREADABLE - no row written, the restore owns it: ${String(e)}`
      );
      return;
    }
  }
  if (findConversationKeyByGroupId(deps.conversations, groupId)) {
    // The restore seeded it while storage was being read: its writer owns it, and announces it.
    log(
      `[WELCOME] ${groupId.slice(0, 8)}... conversation row appeared meanwhile - left as written`
    );
    return;
  }
  if (stored) {
    deps.conversations.set(groupId, {
      ...restoredConversationRow(stored, userId),
      lifecycle: 'active',
    });
    // The restored row is a stored reading: a held DM row is confirmed by the group's own tree.
    await reconfirmDirectRowFromTree(
      mlsService,
      deps.conversations,
      groupId,
      userId,
      log,
      deps.saveConversation
    );
    if (stored.lifecycle !== 'active') {
      await deps.saveConversation(groupId).catch((e: unknown) => {
        log(`[WELCOME] conversation ${groupId} not persisted after its promotion: ${String(e)}`);
      });
    }
    log(
      `[WELCOME] ${groupId.slice(0, 8)}... held, stored row not restored yet - put on screen from storage`
    );
    mlsService.notifyConversationAvailable(groupId);
    return;
  }
  if (groupMeta) {
    const rekey = await runExclusiveForGroup(groupId, () =>
      upsertConversation(groupId, groupMeta, sender, userId, deps, seed)
    );
    await runPendingRekey(rekey, deps);
  } else {
    deps.conversations.set(
      groupId,
      buildConversationRow({
        id: groupId,
        lifecycle: 'active',
        identity: { contactName: groupId, displayName: groupId },
        lastMessageAt: seed,
        admittedAt: seed,
      })
    );
    await deps.saveConversation(groupId).catch((e: unknown) => {
      log(`[WELCOME] conversation ${groupId} not persisted after the held-group row: ${String(e)}`);
    });
  }
  log(
    `[WELCOME] ${groupId.slice(0, 8)}... held with no conversation row (joined in the background) - row written ${groupMeta ? 'from the server row' : 'as an id placeholder, the server row was unreadable'}`
  );
  mlsService.notifyConversationAvailable(groupId);
}

/**
 * The device a decrypted frame PROVES online now, or `null`: only a LIVE copy says anything about
 * now (a pulled one is a queue row, possibly hours old), only one naming its device can be addressed,
 * and the author's own `history_digest` supersedes what it is owed instead of spending it.
 */
export function liveProofOfAuthor(
  sender: string,
  deliveryMeta: IncomingDeliveryMeta | undefined,
  systemEvent: string | null | undefined
): string | null {
  if (deliveryMeta?.channel !== 'live' || !deliveryMeta.senderDeviceId) return null;
  if (systemEvent === 'history_digest') return null;
  return digestIdentity(sender, deliveryMeta.senderDeviceId);
}

/**
 * Re-asks, once each, every pull an overheard digest left owed to `author`, now that it was seen
 * live. Each retry waits for that conversation's mailbox, like every other store read here.
 */
export function retryPullsOwedTo(author: string, deps: MessageHandlerDeps): void {
  const { mlsService, storage, deviceKey, userId, log } = deps;
  for (const owed of takeOwedPulls(author)) {
    log(
      `[HISTORY_DIGEST] ${owed.groupId.slice(0, 8)}… ${author} is live again - retrying the pull its digest left owed, once`
    );
    answerAfterMailboxDrained(mlsService, owed.groupId, () =>
      retryOverheardPull({
        owed,
        selfIdentity: digestIdentity(userId, mlsService.getDeviceId()),
        deps: { storage, deviceKeyB64: deviceKey(), mlsService, log },
      }).catch((e) =>
        log(
          `[HISTORY_DIGEST] Retry of the owed pull failed for ${owed.groupId.slice(0, 8)}…: ${String(e).slice(0, 120)}`
        )
      )
    );
  }
}
