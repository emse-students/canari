/**
 * Reactive composable owning all message-level operations:
 * - Incoming message append + unread tracking
 * - Text send, media upload, reactions, edit, delete
 * - Read receipts (debounced)
 * - Reply/cancel-reply state
 * - File selection + validation
 */
import { sendFrameFromThisTab } from '$lib/mls-client/frameFromAnyTab';
import { isAppActive, isAppInForeground, isAppInFront } from '$lib/utils/appForeground';
import { salonArrivalCounts } from '$lib/utils/chat/salonUnread';
import { confirmSelfRow } from '$lib/utils/chat/selfRowGuard';
import type { AnnouncedMessage } from '$lib/utils/chat/announcedMessages';
import { isMobileTauriRuntime } from '$lib/utils/appVersion';
import { movedKeyOf, forgetConversationMoves } from '$lib/utils/chat/conversationMoves';
import { forgetDirectReconfirmations } from '$lib/utils/chat/directTree';
import { SvelteMap, SvelteDate, SvelteSet } from 'svelte/reactivity';
import { getToken, signOutGeneration } from '$lib/stores/auth';
import { appendLog } from '$lib/utils/sessionLog';
import { systemNotificationsBlockedAnnounceOnce } from '$lib/utils/systemNotificationsBlocked';
import {
  sendChatMessage,
  retrySalonSend,
  discardSalonSend,
  takeBackSalonSend,
  resumeUnsentSalonSends,
  forgetSalonSendsOfEndedSession,
  deliverSalonAttachment,
  quoteReference,
  queueSalonPoll,
  runInSalonTurn,
  SalonLaneHeldError,
  SalonTurnAbandonedError,
  type SendMessageDeps,
  addReaction,
  removeReaction,
  editMessage,
  deleteMessage,
  setMessagePinned,
  setConversationNickname,
} from '$lib/utils/chat/messaging';
import { applySalonEchoChange } from '$lib/utils/chat/salonEcho';
import { mediaPlaceholder } from '$lib/utils/chat/mediaPlaceholder';
import {
  forgetSalonAttachments,
  SalonEchoNotDrawnError,
  abandonSalonTake,
  isSalonAttachmentPending,
  isSalonTakeKeptAtTap,
  keepSalonTakeAtTap,
  recordSalonTakeEntry,
  startSalonAttachment,
  type SalonAttachmentDeps,
} from '$lib/utils/chat/salonAttachmentSend';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { showToast } from '$lib/stores/toast.svelte';
import { clearUnsentSalonText, type UnsentSalonText } from '$lib/utils/chat/salonUnsent';
import { restoreSalonTakesFromBlobStore } from '$lib/utils/chat/salonTakeRestore';
import { readSalonAttachment } from '$lib/utils/chat/salonAttachmentBlob';
import { OutboxBlobCorruptError, OutboxBlobMissingError } from '$lib/db/outboxBlob';
import { resetOwedSalonWrites } from '$lib/utils/chat/salonOwed';
import { stopOwedWrites } from '$lib/utils/chat/owedWrites';
import { editSupersedes } from '$lib/utils/chat/editPrecedence';
import { applyPin, isMessagePinned, pinEntries } from '$lib/stores/pinStore.svelte';
import {
  indexMessagesById,
  isStaleInboundMessage,
  isSystemSender,
  mapStoredMessagesToChatMessages,
  normalizeMessageId,
  resolveMessageTimestamp,
} from '$lib/utils/chat/messageUtils';
import {
  advanceLastMessageAt,
  clockGapNote,
  insertMessageOrdered,
  largestClockGapNote,
  messageDate,
  mergeMessagesInInputOrder,
  tabSeed,
} from '$lib/utils/chat/messageOrder';
import { isOwnMessage } from '$lib/utils/chat/messageUtils';
import { bulkWindowHolds } from '$lib/utils/chat/bulkIngestAdmission';
import { countingReadPoint, isUnreadForUser } from '$lib/utils/chat/readState';
import {
  arrivalVerdictNow,
  canSeeArrivalNow,
  type ArrivalVerdict,
} from '$lib/utils/chat/arrivalRuntime';
import { beginConversationRowWrite } from '$lib/utils/chat/conversationRowWrites';
import { ATTENTION_WINDOW_MS, windowAttention } from '$lib/utils/windowAttention.svelte';
import {
  MAX_DISTINCT_MESSAGE_REACTIONS,
  activeReactions,
  applyReaction,
  canAddDistinctReactionEmoji,
  mergeReactions,
} from '$lib/utils/chat/messageReactions';
import {
  notificationGroupName,
  notificationIsGroup,
  reactionConversationKind,
  type NativeMessageNotification,
  type NativeReactionNotification,
} from '$lib/utils/nativeNotification';
import {
  inboundReactionVerdict,
  reactionTriggerRefusal,
  type InboundReaction,
} from '$lib/utils/chat/reactionNotification';
import { resolveNotificationSenderName } from '$lib/utils/users/displayName';
import { flushNameMirror } from '$lib/utils/users/nameMirror';
import { flushNicknameMirror } from '$lib/utils/users/nicknameMirror';
import { chat_system_message_deleted, m } from '$lib/paraglide/messages';
import { describeApiRefusal, refusalStatus } from '$lib/utils/apiRefusal';
import { readSalonSendGate, whenSalonSendable } from '$lib/utils/graine/salonSendGate';
import { salonGateRefusalMessage } from '$lib/utils/graine/sealUnavailableMessage';
import {
  looksLikeVideo,
  MediaService,
  refusedBeforePreparation,
  resumableEncodingFor,
} from '$lib/media';
import { releaseUploadDurably } from '$lib/utils/chat/uploadReleaseMarks';
import { isReelMessage } from '$lib/reels/chatReel';
import { chatReelPendingDeclaration, isChatReelTake } from '$lib/reels/chatReelWriter';
import { prepareSalonReel } from '$lib/reels/salonReelPrepare';
import { capturePosterOf } from '$lib/reels/capturePoster';
import { buildChatReelTake, type ChatReelTarget } from '$lib/reels/chatReelTake';
import {
  applyEditToBody,
  editFitsBody,
  envelopeBodyText,
  getPreviewText,
  mkMediaEnvelope,
  parseEnvelope,
  serializeEnvelope,
} from '$lib/envelope';
import { assignMediaBatch } from '$lib/mediaBatch';
import {
  encodeAppMessage,
  forwardedMediaMsg,
  mediaKindFromEnvelope,
  mkMedia,
} from '$lib/proto/codec';
import type {
  AddMessageToChatOptions,
  ChatMessage,
  MessageBatchOrigin,
  Conversation,
} from '$lib/types';
import type { IMlsService } from '$lib/mlsService';
import type { BulkIngestObserver, BulkIngestPhase } from '$lib/mls-client';
import type { IStorage, OutboxEntry, StoredMessage } from '$lib/db';
import {
  applyOutboxPendingStatuses,
  awaitOutboxSettled,
  cancelOutboxMessage,
  enqueueOutboxMessage,
  enqueueOutboxTake,
  isEnqueueQuotaFailure,
  isEnqueueStorageClosedFailure,
  isEnqueueStorageLostFailure,
  outboxReelSendDeleted,
  outboxReelTakeReachOf,
  settlementHeld,
  type OutboxSettlement,
} from '$lib/utils/chat/outbox';
import { ownStoredMessage } from '$lib/utils/chat/ownStoredMessage';
import {
  ConversationGoneError,
  MessagePairWriteError,
  MessageWrittenError,
} from '$lib/utils/chat/messageWrittenError';
import { beginOutboxEnqueue } from '$lib/utils/chat/outboxActivity.svelte';
import { ownPickedFile, PickedFileUnreadableError } from '$lib/utils/chat/ownPickedFile';
import { pickCopy } from '$lib/utils/chat/pickCopyState.svelte';
import { unregisterDeviceNotices } from '$lib/utils/chat/deviceNoticeWiring';
import { resetJoinRequests } from '$lib/utils/chat/joinRequests.svelte';
import { resetAnswerDecisionsSaid } from '$lib/utils/graine/frameHandler';
import {
  clearControlRefusal,
  clearMessageControlRefusals,
  forgetControlRefusals,
  recordControlRefusal,
  type ControlAct,
  type ControlRefusal,
} from '$lib/utils/chat/controlRefusals.svelte';
import {
  markQuoteParentDeleted,
  resetDeletedQuoteParents,
} from '$lib/utils/chat/deletedQuoteParents.svelte';
import {
  isChannelConversationId,
  sendEncryptedChannelMessage,
  type ChannelPollDraft,
} from '$lib/utils/chat/channelCrypto';
import { forgetSalonRemovals, wasSalonRowRemoved } from '$lib/utils/chat/salonRemovals';
import {
  findDirectConversationByPeer,
  resolveConversationListPresentation,
  toConversationMeta,
} from '$lib/utils/chat/conversations';
import { yieldToMainThread } from '$lib/utils/scheduling/yieldToMainThread';
import { beginBulkUiFlushBench, finishBulkUiFlushBench } from '$lib/mls-client/catchupBenchmark';
import {
  shouldUpgradeMessage,
  mergeMessageUpgrade,
  previewUpgradeOnto,
} from '$lib/utils/chat/messageMerge';
import type { PendingMutation, StoredRowsById } from '$lib/db/types';
import { settleAgainstPending, type SettledFields } from '$lib/utils/chat/pendingMutations';
import { mergeStoredMessage } from '$lib/db/messagePayload';
import {
  classifyRowWriteFailure,
  RowRefusedError,
  writeRowsIsolatingRefused,
} from '$lib/db/rowWriteFailure';
import { logMlsMetric } from '$lib/mls-client/mlsRecoveryMetrics';
import { reportRowHealth } from '$lib/mls-client/rowHealthReport';
import {
  keepPendingMutation,
  keepPendingMutationForUnreadable,
  logDiscarded,
  pendingFor,
  settledChatMessage,
  settledStoredPatch,
  settlePendingFor,
  retryParkedMutations,
  type PendingMutationDeps,
} from '$lib/utils/chat/pendingMutationStore';
import { publishComposedMessage, publishTabMessageUpdate } from '$lib/mls-client/tabMessageSync';
import { canonicalUserId } from '$lib/mls-client/leafIdentity';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';
import { claimChannelReadSignal } from '$lib/utils/chat/channelReadSignal';
import { isVideoPrepareError, prepareVideoForUpload } from '$lib/video/prepareVideoForUpload';
import { preparedAtPick } from '$lib/video/preparedAtPick';
import { videoPrepareFailureMessage } from '$lib/video/videoPrepareMessages';
import { categoryOfConversation } from '$lib/notifications/categories';
import {
  conversationLevelRefusal,
  everyoneMentionOf,
  mentionsUser,
  type ConversationNotificationLevel,
} from '$lib/notifications/conversationLevel';
import { notificationPreferences } from '$lib/stores/notificationPreferences.svelte';
import { VideoPreparationState } from '$lib/video/videoPreparationState.svelte';
import { voiceNoteEntry } from '$lib/utils/chat/voiceNote';
import type { MediaLoudness } from '$lib/video/loudnessMeter';

/** Runtime dependencies injected into all messaging operations. */
/** A buffered batch that threw before it changed anything, kept to run again. */
interface KeptBatch {
  contactName: string;
  messages: Array<{ senderId: string; content: string } & AddMessageToChatOptions>;
  /**
   * Kept by a live add that threw (`addMessageToChat`), possibly AFTER its render: its rerun asks
   * the STORE whether each row stands, never memory - a message on screen proves nothing about
   * the disk (third review of #3851).
   */
  storeDecides?: true;
}

/**
 * A row a batch shows anew: decided against `from`, the snapshot the batch read before its loop, and
 * decided AGAIN by `reshow` when the row shown at apply time is no longer that snapshot - a live edit,
 * deletion or reaction landed on it during the loop's awaits.
 */
interface Reshown {
  from: ChatMessage;
  shown: ChatMessage;
  reshow: (now: ChatMessage) => ChatMessage;
}

/** The row `reshown` shows over `now`, the row shown when its batch applies. */
function reshowOnto(reshown: Reshown, now: ChatMessage): ChatMessage {
  return now === reshown.from ? reshown.shown : reshown.reshow(now);
}

/** One batch's rows to write, kept whole so a failed write can be retried as it was. */
interface BatchRowWrite {
  conversationId: string;
  upgradeRows: StoredMessage[];
  newRows: StoredMessage[];
  /** The pending mutations each written row consumed, removed once the row is on disk. */
  consumedById: Map<string, PendingMutation[]>;
  /**
   * The queued frame(s) each row was decrypted from (`AddMessageToChatOptions.frameId`): while the
   * write is kept, THESE frames' acks are withheld and no other (review of #3851). A row no queued
   * frame produced has no entry.
   */
  framesByRow: Map<string, string[]>;
}

/**
 * What one step of the store chain (`storeBufferedRows`) leaves: the rows still unstored (`left`:
 * kept writes and kept batches), the decrypted orphans that arrived after its last settle, and
 * whether the step THREW - a TYPE, so a throw is never read as an orphan or a failing store.
 */
interface StoreStepOutcome {
  stored: boolean;
  left: number;
  orphans: number;
  threw: boolean;
}

/**
 * What the composer says when the durable queue refused a media send: the cause the member can act on
 * (storage full, a storage connection the browser closed or lost) and the generic line otherwise.
 */
function enqueueRefusalMessage(error: unknown): string {
  if (isEnqueueQuotaFailure(error)) return m.chat_media_send_error_storage_full();
  if (isEnqueueStorageClosedFailure(error)) return m.chat_media_send_error_storage_closed();
  if (isEnqueueStorageLostFailure(error)) return m.chat_media_send_error_storage_lost();
  return m.chat_media_send_error_generic();
}

/**
 * Rows of frames already applied could not be stored before a checkpoint (rows before ratchet): the
 * checkpoint is refused while they stand, and the next one's hold retries them.
 */
export class BufferedRowsNotStoredError extends Error {
  constructor(readonly rows: number) {
    super(
      `${rows} row(s) of frames already applied are not stored - the checkpoint must wait for them`
    );
    this.name = 'BufferedRowsNotStoredError';
  }
}

export interface MessagingContext {
  /** Returns (or lazily creates) the active MLS service. */
  ensureMls: () => IMlsService;
  /** Reactive map of all open conversations (DMs + channels). */
  conversations: SvelteMap<string, Conversation>;
  userId: string;
  deviceKeyB64: string;
  /** The conversation on screen WHEN THE CONTEXT WAS BUILT - a snapshot, stale after any await. */
  selectedContact: string | null;
  /**
   * The conversation on screen NOW, read live. What a send says after an await - a refusal banner
   * - belongs to the conversation still on screen, and comparing against the snapshot above was
   * always true, so a banner went to whichever conversation the member had moved to.
   */
  selectedNow: () => string | null;
  getSendError: () => string;
  setSendError: (v: string) => void;
  storage: IStorage | null;
  log: (msg: string) => void;
  saveConversation: (contactName: string) => Promise<void>;
  playNotificationTone: () => void;
  playSendTone?: () => void;
  /** `mentionsMe` selects the mention trill over the message one. */
  playReceiveTone?: (mentionsMe?: boolean) => void;
  playReadTone?: () => void;
  sendSystemNotification: (
    title: string,
    body: string,
    conversationId?: string,
    mentionsMe?: boolean,
    native?: NativeMessageNotification,
    /**
     * The LIVE re-ask the poster runs as its last synchronous step before posting: true while the
     * reader still cannot see the arrival (`useNotifications.readerNowSees`).
     */
    stillOwed?: () => boolean
  ) => Promise<void>;
  /**
   * Raises a REACTION's notification (`useNotifications.sendReactionNotification`). Optional only so
   * a test context may leave it out; a context without it says so, because a reaction it would have
   * raised is then raised by nobody.
   */
  sendReactionNotification?: (
    reaction: NativeReactionNotification,
    stillOwed?: () => boolean
  ) => Promise<void>;
  /**
   * Tells this user's OTHER devices that a salon has been read, so any of them still showing its
   * notification drops it. Optional: only the layer holding a channel client can provide it, and
   * a context without one simply never signals rather than failing.
   */
  signalChannelRead?: (channelId: string, readAt: number) => void;
  /** See `SendMessageDeps.onChannelWriteRefused`. Optional: a context without it keeps the row. */
  onChannelWriteRefused?: SendMessageDeps['onChannelWriteRefused'];
}

/** What an arriving body does against the store - see `storedBodyVerdict` inside {@link useMessaging}. */
type StoredBodyVerdict =
  | { kind: 'new' }
  | { kind: 'unreadable'; id: string }
  | { kind: 'held'; id: string }
  | { kind: 'upgrade'; row: StoredMessage; content: string; serverTimestamp?: number };

/**
 * The title a notification gives a GROUP, drawn as the list draws it: an unnamed group is titled by
 * its members' first names on this device, never by its id or a blank (owner, 2026-11-17). `null`
 * for anything that is not a group, which keeps its own rule (`notificationGroupName`).
 */
function notificationGroupTitle(
  convo: Pick<Conversation, 'id' | 'name' | 'contactName' | 'conversationType' | 'nameAt'>,
  userId: string
): string | null {
  if ((convo.conversationType ?? 'group') !== 'group') return null;
  return resolveConversationListPresentation(
    {
      id: convo.id,
      name: convo.name,
      contactName: convo.contactName,
      conversationType: convo.conversationType,
      nameAt: convo.nameAt ?? null,
    },
    userId
  ).displayName;
}

/** Creates and returns the reactive messaging store covering send, receive, reactions, edit, delete, replies, and media uploads. */
/**
 * Whether a notification decision may read the account's notification settings NOW - the ONE rule
 * for every decision the client takes itself from a frame (a message, a reaction).
 *
 * - The server has answered this session: decide now.
 * - It has not: the decision is PARKED behind `notificationPreferences.answered()` (one shared read,
 *   or none at all when the session is offline or a failed read is latched) and `resume` re-enters it
 *   with the account it was parked under. A phone the server's SILENT push woke in the background
 *   (its answer to `none`) decrypts the frame before the sign-in read answers, and raised a group at
 *   "Aucune" under the default (iPhone 12, 1.8.3-alpha.1, 2026-11-27).
 * - On the re-entry: another account in memory, or none, means the account signed out meanwhile -
 *   the decision is DROPPED, never taken on someone else's set. The ACCOUNT is the token, not the
 *   session: the same account signed out and in again is still the frame's recipient, and the store
 *   answers it from the new session's read. Otherwise it is taken on what is in memory, and said: the
 *   device copy of the last answer, or - nothing else - the account default, at a level that accuses.
 *
 * @param what - The decision, as its lines name it.
 * @param parkedAccount - The account a re-entry was parked under; undefined on the first entry.
 * @param resume - Re-enters the decision with the account it was parked under.
 */
function settingsReadyFor(
  what: string,
  parkedAccount: string | undefined,
  resume: (account: string) => void
): boolean {
  if (parkedAccount !== undefined) {
    if (notificationPreferences.account !== parkedAccount) {
      appendLog(
        `[NOTIF] ${what} - its account signed out while its settings were read; nothing raised.`
      );
      return false;
    }
    if (notificationPreferences.source === 'persisted') {
      appendLog(
        `[NOTIF] ${what} - no settings answered this session; decided on the device copy of the last answer.`
      );
    } else if (notificationPreferences.source === 'default') {
      appendLog(
        `[NOTIF] WARN ${what} - no settings answered and no device copy; decided under the account default.`
      );
    }
    return true;
  }
  const account = notificationPreferences.account;
  if (account !== null && notificationPreferences.source === 'answered') return true;
  void notificationPreferences.answered().then((answer) => {
    if (answer.kind === 'superseded' || account === null) {
      appendLog(
        `[NOTIF] ${what} - its account signed out while its settings were read; nothing raised.`
      );
      return;
    }
    try {
      resume(account);
    } catch (e) {
      console.error(
        `[NOTIF] ${what} - the decision after the settings read threw; nothing raised:`,
        e
      );
    }
  });
  return false;
}

export function useMessaging() {
  const messageReactions = new ReactionsByConversation();
  /**
   * The reply armed in each conversation, keyed by conversation id. A reply belongs to ONE
   * conversation: the composer shows (and a send consumes) only the entry of the conversation
   * that is open, so opening another one never carries the quote along.
   */
  const replyByConversation = new SvelteMap<string, ChatMessage>();
  /**
   * The files STAGED in each conversation's composer, keyed by conversation id - the same rule as
   * {@link replyByConversation}. It was ONE queue for every conversation, so a photo staged in A
   * and not sent sat in B's composer after a switch, and B's next Send posted it there (PR #1859
   * review, 2026-10-15: the in-app camera made staging a photo and walking away an ordinary act).
   */
  const pendingByConversation = new SvelteMap<string, import('$lib/media').PendingMediaFile[]>();
  /**
   * Conversations whose staged photos are sent in the large format (the composer HD toggle,
   * owner, 2026-11-29). Off by default and scoped to the staging: forgotten when the staging
   * empties, so the next send starts at the default size again.
   */
  const photoHdByConversation = new SvelteMap<string, boolean>();
  /**
   * The TEXT typed in each conversation's composer, keyed by conversation id - the same rule as
   * {@link pendingByConversation}. It was one field for every conversation, so a draft left in A
   * (or a share staged there) sat in B's composer after a switch, and B's Send posted it there
   * (Mi 9T, 2026-10-27).
   */
  const draftByConversation = new SvelteMap<string, string>();

  /** The text typed in `conversationKey`'s composer ('' when none or no conversation). */
  function draftFor(conversationKey: string | null | undefined): string {
    return conversationKey ? (draftByConversation.get(conversationKey) ?? '') : '';
  }

  /** Replaces the text of `conversationKey`'s composer; an empty text leaves no entry. */
  function setDraft(conversationKey: string | null | undefined, text: string): void {
    if (!conversationKey) {
      if (text)
        console.warn(`[DRAFT] ${text.length} char(s) typed with no conversation open - dropped`);
      return;
    }
    if (text) draftByConversation.set(conversationKey, text);
    else draftByConversation.delete(conversationKey);
  }

  /**
   * THE DRAFTS OF CONVERSATIONS THAT LEFT THE LIST are dropped: a conversation left, deleted or
   * removed from this member kept its entry until sign-out, and one re-joined later showed the old
   * text. `before` and `now` are the keys the list held at two moments - only a key that WAS there
   * and no longer is counts, so a draft typed in a conversation the list has not drawn yet is never
   * touched. Returns how many were dropped.
   */
  function forgetDraftsOfLeft(before: ReadonlySet<string>, now: ReadonlySet<string>): number {
    let dropped = 0;
    for (const key of before) {
      if (now.has(key) || !draftByConversation.has(key)) continue;
      draftByConversation.delete(key);
      dropped += 1;
      console.info(`[DRAFT] ${key.slice(0, 16)} left the list - its draft dropped`);
    }
    return dropped;
  }

  /**
   * A writer of `conversationKey`'s draft for text that comes back LATER - an edit's saved draft, a
   * refused send, a salon text resumed after an await. It is bound to the account signed in NOW: a
   * sign-out in between (`signOutGeneration`) makes it drop the text, because {@link forgetAccount}
   * has cleared the drafts and a write after it would hand the leaving account's text to the next
   * one opening the same conversation (review of #2614, 2026-10-27).
   */
  function lateDraftWriter(
    conversationKey: string | null | undefined,
    origin: string
  ): (text: string) => void {
    const generation = signOutGeneration();
    return (text) => {
      if (signOutGeneration() !== generation) {
        if (text)
          console.info(`[DRAFT] ${origin}: ${text.length} char(s) dropped - signed out since`);
        return;
      }
      setDraft(conversationKey, text);
    };
  }

  /** Whether `conversationKey`'s staged photos are set to the large format. */
  function photoHdFor(conversationKey: string | null | undefined): boolean {
    return conversationKey ? (photoHdByConversation.get(conversationKey) ?? false) : false;
  }

  /**
   * The re-encodes of each conversation's staged photos, ONE AT A TIME: a second toggle (or a pick
   * that finished while the switch moved) queues behind the first, and each pass reads the switch
   * as it stands WHEN IT RUNS, so the last requested state always wins and the staged bytes end up
   * matching it. A pass encodes only what is out of line (`entry.hd` against the switch), so a
   * pass with nothing to do costs nothing.
   */
  const photoSyncByConversation = new SvelteMap<string, Promise<void>>();

  /** Re-encodes `conversationKey`'s staged photos whose preset differs from the switch. */
  async function syncStagedPhotos(
    conversationKey: string,
    ctx: Pick<MessagingContext, 'log'>
  ): Promise<{ reencoded: number; skipped: number }> {
    const hd = photoHdFor(conversationKey);
    const { compressImage, chatPhotoPreset } = await import('$lib/media');
    const { maxWidth, maxHeight, quality } = chatPhotoPreset(hd);
    type Staged = import('$lib/media').PendingMediaFile;
    const redo = new WeakMap<Staged, Staged>();
    let reencoded = 0;
    let skipped = 0;
    for (const entry of pendingMediaFilesFor(conversationKey)) {
      if (!entry.source || Boolean(entry.hd) === hd) {
        skipped += 1;
        continue;
      }
      try {
        const out = await compressImage(entry.source, maxWidth, maxHeight, quality);
        if (out.file === entry.source) {
          ctx.log(
            `[MEDIA] re-encode for hd=${hd} handed the original back (${entry.source.size} bytes): it is not smaller or cannot be decoded`
          );
        }
        redo.set(entry, {
          ...entry,
          file: out.file,
          hd,
          width: out.width > 0 ? out.width : undefined,
          height: out.height > 0 ? out.height : undefined,
        });
        reencoded += 1;
      } catch (e) {
        skipped += 1;
        ctx.log(`[MEDIA] re-encode for hd=${hd} failed, the staged copy is kept: ${String(e)}`);
      }
    }
    // Re-read the staging: it may have changed during the awaits; only entries still there swap.
    const current = pendingMediaFilesFor(conversationKey);
    if (current.length > 0) {
      setPendingMediaFiles(
        conversationKey,
        current.map((entry) => {
          const next = redo.get(entry);
          if (!next) return entry;
          const rank = stagingRank.get(entry);
          if (rank !== undefined) stagingRank.set(next, rank);
          return next;
        })
      );
    }
    return { reencoded, skipped };
  }

  /** Queues a {@link syncStagedPhotos} pass behind the ones already running for the conversation. */
  function queuePhotoSync(
    conversationKey: string,
    ctx: Pick<MessagingContext, 'log'>
  ): Promise<void> {
    const run = (photoSyncByConversation.get(conversationKey) ?? Promise.resolve())
      .then(() => syncStagedPhotos(conversationKey, ctx))
      .then(
        ({ reencoded, skipped }) =>
          ctx.log(
            `[MEDIA] photo sync ${conversationKey.slice(0, 8)} hd=${photoHdFor(conversationKey)}: ${reencoded} re-encoded, ${skipped} skipped`
          ),
        (e) => ctx.log(`[MEDIA] photo sync failed: ${String(e)}`)
      );
    photoSyncByConversation.set(conversationKey, run);
    return run;
  }

  /**
   * Sets the HD toggle of `conversationKey` and re-encodes its staged photos from their kept
   * originals at the matching preset, so the tile and the sent bytes agree. With nothing staged
   * there is nothing to switch, and no flag is kept (it would outlive the send it belongs to).
   */
  async function setPhotoHd(
    conversationKey: string,
    hd: boolean,
    ctx: Pick<MessagingContext, 'log'>
  ): Promise<void> {
    const staged = pendingMediaFilesFor(conversationKey).length;
    ctx.log(`[MEDIA] setPhotoHd ${conversationKey.slice(0, 8)} hd=${hd} staged=${staged}`);
    if (staged === 0) return;
    photoHdByConversation.set(conversationKey, hd);
    await queuePhotoSync(conversationKey, ctx);
  }

  /** The staged files of `conversationKey`, oldest first ([] when none or no conversation). */
  function pendingMediaFilesFor(
    conversationKey: string | null | undefined
  ): import('$lib/media').PendingMediaFile[] {
    return conversationKey ? (pendingByConversation.get(conversationKey) ?? []) : [];
  }

  /**
   * THE ACCOUNT SIGNED OUT: its staged files, armed replies and drafts leave the memory. This composable is
   * a singleton that outlives a sign-out without a page reload, and the maps are keyed by
   * conversation ids the NEXT account may open too - a DM between the two accounts, a salon of a
   * shared community - whose composer would then show, and send, what the previous one staged.
   */
  function forgetAccount(log: (msg: string) => void): void {
    const staged = pendingByConversation.size;
    const replies = replyByConversation.size;
    const drafts = draftByConversation.size;
    // A drain's owed trill belongs to the account that drained: never the next one's.
    catchUpHeardWhereSeen = false;
    pendingByConversation.clear();
    photoHdByConversation.clear();
    photoSyncByConversation.clear();
    replyByConversation.clear();
    draftByConversation.clear();
    log(
      `[COMPOSER] signed out: staging of ${staged}, replies of ${replies} and drafts of ${drafts} conversation(s) forgotten`
    );
    // Salon writes owed to a reconnect were the leaving account's: none may go out under the next.
    resetOwedSalonWrites();
    // And the salon rows removed live this session: the next account reads its own salons.
    forgetSalonRemovals();
    // The durable ones stay on the device for the account's next session, never sent under another.
    stopOwedWrites();
    forgetSalonSendsOfEndedSession();
    // And its salon attachments still uploading: aborted, their rows withdrawn, nothing sent.
    forgetSalonAttachments();
    // The refused control actions shown are the leaving account's; its persisted list stays its own.
    forgetControlRefusals();
    // And the deleted-parent ids that quotes read: the next account's quotes start from its own.
    resetDeletedQuoteParents();
    // So are the new-device alerts on screen; its unseen ones stay persisted for its next session.
    unregisterDeviceNotices();
    // And the join asks on screen: a member of the NEXT account must not answer them.
    resetJoinRequests();
    // And what this device said about the history it withheld: the next account's asks are new.
    resetAnswerDecisionsSaid();
    // And the messages held for a conversation not loaded yet: replayed under the next account,
    // they would be written into ITS store (review of #2874).
    const orphans = orphanBuffer.size;
    orphanBuffer.clear();
    if (orphans > 0)
      log(`[COMPOSER] signed out: orphan messages of ${orphans} conversation(s) forgotten`);
    // And every row held for a store - the catch-up buffer, the kept batches and writes - with the
    // re-keys that route them (review of #4054): the leaving account's, never written under the next.
    const buffered = bulkIngestBuffer.size;
    const batches = unstoredBatches.length;
    const writes = unstoredRowWrites.length;
    bulkIngestBuffer.clear();
    unstoredBatches.length = 0;
    unstoredRowWrites.length = 0;
    forgetDirectReconfirmations();
    const moves = forgetConversationMoves();
    if (buffered + batches + writes + moves > 0)
      log(
        `[COMPOSER] signed out: buffered rows of ${buffered} conversation(s), ${batches} kept batch(es), ${writes} kept write(s) and ${moves} re-key(s) forgotten`
      );
  }

  /**
   * The rank at which each staged file first joined a staging, so a file a send took and gives
   * back returns to its place: the staging is oldest first, and a file staged while the send was
   * held, or given back by an overlapping send, must not be reordered by the return.
   */
  const stagingRank = new WeakMap<import('$lib/media').PendingMediaFile, number>();
  let nextStagingRank = 0;

  /** Replaces the staged files of `conversationKey`; an empty list removes its entry. */
  function setPendingMediaFiles(
    conversationKey: string,
    files: import('$lib/media').PendingMediaFile[]
  ) {
    for (const file of files) {
      if (!stagingRank.has(file)) stagingRank.set(file, nextStagingRank++);
    }
    if (files.length === 0) {
      pendingByConversation.delete(conversationKey);
      photoHdByConversation.delete(conversationKey);
    } else pendingByConversation.set(conversationKey, files);
  }

  /**
   * Gives files a send took back to `conversationKey`'s staging, each at the place it was staged:
   * merged with what is staged now and ordered by {@link stagingRank}. Prepending them would be
   * right for ONE refused send (what it took was the whole staging at its tap, so everything staged
   * since is younger), and wrong as soon as two sends are refused: the first one's files are back
   * when the second one's return, and those are YOUNGER than them.
   */
  function restageInOrder(
    conversationKey: string,
    files: import('$lib/media').PendingMediaFile[]
  ): void {
    const rank = (file: import('$lib/media').PendingMediaFile) =>
      stagingRank.get(file) ?? Number.MAX_SAFE_INTEGER;
    setPendingMediaFiles(
      conversationKey,
      [...pendingMediaFilesFor(conversationKey), ...files].sort((a, b) => rank(a) - rank(b))
    );
  }
  /** A picked video being re-encoded on the device before it joins the queue (decision C3). */
  const videoPreparation = new VideoPreparationState();
  /** The video preparations queued behind each other - see `prepareChatVideo`. */
  let videoPreparationChain: Promise<unknown> = Promise.resolve();

  /**
   * Whether a catch-up brought, since the last quiet signal, an inbound message into a place the
   * reader could SEE it land (`arrival.seen`). A fact of the drain, set by its flushes and spent by
   * the close of the last window: the drain's ONE audible signal (decision of 2026-12-07, charter
   * principle 3), never one per message and never a notification.
   */
  let catchUpHeardWhereSeen = false;

  /** Depth of nested MLS queue catch-up sessions (overlay stays until zero). */
  let messageCatchupDepth = 0;
  let isMessageCatchupActive = $state(false);

  /**
   * How many real messages a drain must actually produce before it is ANNOUNCED to the user.
   *
   * Below this the insertion is fast enough that a banner would say less than it costs: it would
   * appear and vanish, and the user would have learnt nothing they could not see.
   */
  const OVERLAY_MIN_MESSAGES = 5;

  /**
   * Whether the "synchronisation" banner is up - a DIFFERENT question from
   * {@link isMessageCatchupActive}, and separating the two is the whole point.
   *
   * `isMessageCatchupActive` answers "is a multi-frame drain running", which is what the three
   * concurrency guards that read it actually need (the FCM cache flush, its on-screen take, and the media
   * send). This one answers "is there something worth telling the user about", and only that.
   *
   * They were one flag, decided at drain START from `pendingCount` - a count of CIPHERTEXTS. Nothing
   * downstream can classify a frame before decrypting it: `MlsQueuedMessage` carries no delivery
   * class and the server's envelope carries neither `silent` nor `durable`. So the banner was
   * counting frames it could not read, and a reconnect whose nine frames were all history probes
   * announced a synchronisation of exactly zero messages - for four seconds, every time the app came
   * back to the foreground. It is raised from the BUFFER instead, which holds decrypted messages and
   * therefore knows what it has.
   *
   * **AND FROM ANY OPEN UI WINDOW, NOT ONLY ONE THAT STARTED WITH SEVERAL FRAMES** (2026-11-24). The
   * overlay depth is still decided at drain start from `pendingCount`, and a resume's drain starts on
   * the FIRST frame of the pull's page (`Drain start ... messages=1`) while the other 147 are queued
   * behind it: the depth stayed 0 and a ten-second catch-up said nothing. The buffer's own count is
   * the honest measure whatever the start saw, and the window's close lowers what it raised
   * ({@link endBulkMessageIngest}) - the drain's own completion, never a clock.
   */
  let isCatchupOverlayVisible = $state(false);
  /**
   * How many buffering windows are open: while any is, incoming messages are buffered and flushed in
   * one UI update (MLS queue catch-up). A COUNT, so a close ends ITS window only (review of #4054):
   * windows nest and overlap, each open paired with exactly one close (`BulkIngestObserver`), and a
   * flag lowered by the first close let a window still open stop buffering under its drain.
   */
  let openBufferingWindows = 0;
  /** Whether an inbound message is buffered now rather than shown (see {@link openBufferingWindows}). */
  const bulkIngestActive = () => openBufferingWindows > 0;
  /** Global MLS catch-up sequence (reset when bulk buffer starts). */
  let bulkIngestSeq = 0;
  const bulkIngestBuffer = new SvelteMap<
    string,
    Array<{ senderId: string; content: string } & AddMessageToChatOptions>
  >();

  /**
   * Buffer of orphan messages: added while their conversation was not in the map. Capped per
   * conversation to avoid memory leaks.
   *
   * TWO KINDS, AND ONLY ONE IS A RATCHET'S (rows before ratchet, the orphan window, 2026-11-20). A
   * message with no `frameId` (an own send, an own notice, a salon event) has no MLS advance behind
   * it and waits here for `drainOrphanMessages`. A message WITH one was decrypted from a queued
   * frame, so its generation is spent: it is FRAMED, counted by every checkpoint's hold and settled
   * by the next store of either kind ({@link settleFramedOrphans}), never left for a Welcome that
   * may not come - stored when its conversation is back in the map, dropped and said when it is not
   * (deleted or purged). Its frame's ack is withheld while it stands ({@link framesLeftUnstored}).
   */
  const MAX_ORPHAN_MESSAGES_PER_CONVERSATION = 50;
  const orphanBuffer = new SvelteMap<
    string,
    Array<{
      senderId: string;
      content: string;
      contactName: string;
      options: AddMessageToChatOptions & { skipDbSave?: boolean };
      /** An own send, buffered without its entry: its status is the queue's to say at the replay. */
      ownSend?: boolean;
    }>
  >();

  const mediaService = new MediaService();

  // ── Incoming message ──────────────────────────────────────────────────────

  /**
   * Opens a UI catch-up window for a bulk-ingest phase: buffers incoming messages for one grouped
   * flush per conversation (`bufferUi`) and/or shows the blocking sync overlay (`showOverlay`).
   */
  function beginBulkMessageIngest(phase: BulkIngestPhase) {
    const { bufferUi, showOverlay } = phase;
    if (!bufferUi && !showOverlay) return;

    if (showOverlay) {
      messageCatchupDepth += 1;
      isMessageCatchupActive = true;
    }
    if (bufferUi) {
      openBufferingWindows += 1;
      // WHAT AN EARLIER WINDOW LEFT IS KEPT, never cleared: it is stored by THIS window's close (or
      // by a checkpoint's hold before it), and its frames' acks wait for it (`framesLeftUnstored`).
      // Said only when no other window is open: an open one's rows are its own close's to store.
      if (bulkIngestBuffer.size === 0) bulkIngestSeq = 0;
      else if (openBufferingWindows === 1) noteBufferedRowsCarried('a new window opened');
    }
  }

  /**
   * **A BUFFERED MESSAGE LEAVES THE BUFFER ONLY FOR A STORE** (reviews of #4054). A buffered row was
   * decrypted from a frame whose generation is spent: dropped unstored, and acknowledged, it was lost
   * for good. Three sites used to `clear()` the buffer - a window opening, a window's close after its
   * store, and `resetMessageCatchupState` (run from group creation while a drain's window was open,
   * so its close found nothing to store) - and a conversation re-keyed by a Welcome during the window
   * made its close drop the rows as "vanished". Now only a store takes rows out
   * (`storeBufferedRows`), each conversation's at its own turn, and writes them where the thread
   * lives NOW ({@link homeOfRows}); with no home they become framed orphans, dropped - said, with
   * their frames - only when the conversation was really removed ({@link ORPHAN_REMOVERS}). The
   * buffer's frames are in the unstored ledger until then. The one other exit is a sign-out
   * (`forgetAccount`), which forgets the leaving account's rows. What a window leaves behind is
   * carried to the next store - said here, at WARN, because it means a store did not take
   * everything it should have.
   */
  function noteBufferedRowsCarried(where: string) {
    const count = [...bulkIngestBuffer.values()].reduce((sum, msgs) => sum + msgs.length, 0);
    console.warn(
      `[ADD_MSG] ${where} with ${count} buffered message(s) across ${bulkIngestBuffer.size} conversation(s) still unstored - kept for the next store, their frames' acks withheld until it`
    );
  }

  /**
   * Raises the banner once the buffer holds enough real messages to be worth announcing.
   *
   * Called on every buffered message, and deliberately cheap: it stops scanning for good once the
   * banner is up, and the scan itself is over CONVERSATIONS rather than messages.
   */
  function raiseOverlayIfWorthAnnouncing() {
    if (isCatchupOverlayVisible || (messageCatchupDepth === 0 && !bulkIngestActive())) return;
    let buffered = 0;
    for (const msgs of bulkIngestBuffer.values()) {
      buffered += msgs.length;
      if (buffered >= OVERLAY_MIN_MESSAGES) {
        isCatchupOverlayVisible = true;
        return;
      }
    }
  }

  /**
   * Clears the catch-up UI flags (safety net if the overlay's begin/end ever desync). THE FLAGS ONLY:
   * the buffering window and the rows it holds belong to the drain that opened it, whose close stores
   * them (review of #4054 - group creation called this mid-drain and the close found nothing to store).
   */
  function resetMessageCatchupState() {
    messageCatchupDepth = 0;
    isMessageCatchupActive = false;
    isCatchupOverlayVisible = false;
    // The drain it ended owes no trill any more.
    catchUpHeardWhereSeen = false;
  }

  /**
   * Checkpoints waiting to export while rows they would claim are held here. While one is, an
   * inbound message takes the live path - stored by its own handler - instead of the buffer, so the
   * buffer cannot refill behind the store the checkpoint is waiting for (see {@link holdRowsForCheckpoint}).
   */
  let checkpointsHoldingRows = 0;

  /**
   * The ONE chain every store of the buffer goes through - the window's close and a checkpoint's
   * hold - so neither overtakes the other, and awaiting it awaits every row taken before. Never
   * rejects: each step catches and logs its own failure, and reports it as its value.
   */
  let bufferedRowsStored: Promise<unknown> = Promise.resolve();

  /**
   * The rows a batch rendered and could not WRITE (`batchAddMessages`): memory holds them, the disk
   * does not. Retried by the next checkpoint's hold, which refuses to let the export through while
   * any stands - their frames' ratchet advance must not become durable before them. Retried there
   * and nowhere else: a hold is the one moment it matters, and each trigger tries once (no timer).
   */
  const unstoredRowWrites: BatchRowWrite[] = [];

  /**
   * The batches that THREW before they changed anything (`batchAddMessages` reads, then renders, then
   * writes, and nothing after the render may throw - its announcement and its settle are guarded):
   * neither shown nor stored. Kept whatever the path that took them - a hold or a window's close,
   * each conversation of the buffer taken at its own turn - and run again, each ON ITS OWN, by the
   * next store of either kind: a later message of the same conversation is never folded into a
   * batch that keeps failing.
   */
  const unstoredBatches: KeptBatch[] = [];

  /**
   * THE FRAMES WHOSE ROWS A STORE HAS TAKEN AND NOT LANDED YET - a retried write, a kept batch's
   * rerun, a framed orphan being settled, the bulk buffer being flushed - counted per frame (a frame
   * may have several rows in flight). Each of those stores takes its rows out of the ledger it
   * reads BEFORE it writes, so without this the frame was in no ledger for the length of the write:
   * a re-ack read in that gap (it does not wait for a store) acknowledged a frame whose row then
   * failed again (review of #3887). A row is counted until its write has landed or it is kept again.
   */
  const framesBeingStored = new SvelteMap<string, number>();

  /**
   * Counts `frameIds` as being stored until the returned release - which the caller runs only once
   * each row is on disk, kept again, or deliberately dropped. Idempotent.
   */
  function storingFrames(frameIds: Iterable<string | undefined>): () => void {
    const taken: string[] = [];
    for (const id of frameIds) {
      if (!id) continue;
      framesBeingStored.set(id, (framesBeingStored.get(id) ?? 0) + 1);
      taken.push(id);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const id of taken) {
        const left = (framesBeingStored.get(id) ?? 1) - 1;
        if (left > 0) framesBeingStored.set(id, left);
        else framesBeingStored.delete(id);
      }
    };
  }

  /** The frames a kept write's rows were decrypted from. */
  function framesOfWrite(write: BatchRowWrite): string[] {
    return [...write.framesByRow.values()].flat();
  }

  /**
   * WHERE ROWS HELD UNDER `key` LIVE NOW - the ONE answer for every store that holds rows under a
   * key: the bulk buffer, the framed orphans, the kept batches and the kept writes. Its own key
   * while it is in the map; else the key its thread MOVED to, a fact written by the two writers that
   * re-key a thread (the Welcome's fold and the boot merge, {@link movedKeyOf}); else nowhere -
   * deleted or purged ({@link ORPHAN_REMOVERS}).
   *
   * **NEVER BY A MESSAGE ID** (third review of #4054, principle 1). It also answered "the
   * conversation that shows one of these ids", and a message id is chosen by its SENDER: a member
   * of X and Y sending into X an id Y shows, with X removed mid-window, sent every row X held - a
   * third member's included - into Y, shown, stored, acked, and passed on in Y's history. A row's
   * conversation is decided by a fact this device wrote, never by what the row says of itself.
   */
  function homeOfRows(ctx: MessagingContext, key: string): string | null {
    if (ctx.conversations.has(key)) return key;
    const normalized = key.toLowerCase();
    if (ctx.conversations.has(normalized)) return normalized;
    const moved = movedKeyOf(normalized);
    if (moved !== null && ctx.conversations.has(moved)) return moved;
    return null;
  }

  /** Keeps a batch that threw, and says it ONCE per batch. */
  function keepThrownBatch(
    ctx: MessagingContext,
    contactName: string,
    messages: KeptBatch['messages'],
    origin: 'hold' | 'close' | 'drain' | 'dispatch',
    e: unknown,
    already?: KeptBatch
  ): void {
    if (already) {
      unstoredBatches.push({ ...already, contactName });
      return;
    }
    console.error(
      `[ADD_MSG] storing ${messages.length} buffered message(s) of "${contactName}" threw (${origin}) - kept, and run again by the next store (said once for this batch):`,
      e
    );
    unstoredBatches.push({
      contactName,
      messages,
      ...(origin === 'dispatch' ? { storeDecides: true as const } : {}),
    });
  }

  /** How many messages {@link unstoredBatches} holds. */
  function keptMessageCount(): number {
    return unstoredBatches.reduce((sum, kept) => sum + kept.messages.length, 0);
  }

  /** How many rows {@link unstoredRowWrites} holds. */
  function unstoredRowCount(): number {
    return unstoredRowWrites.reduce((sum, w) => sum + w.upgradeRows.length + w.newRows.length, 0);
  }

  /**
   * THE FRAMES WHOSE ROWS ARE NOT STORED - the kept writes' and the kept batches' (shown, not
   * stored), the framed orphans' (held in memory, shown nowhere) and those of every row a store has
   * taken and not landed yet ({@link framesBeingStored}). What an application frame's ack must not
   * run ahead of, PER FRAME (review of #3851): counted across the page, one row that could not be
   * written withheld every ack of every conversation.
   */
  function framesLeftUnstored(): ReadonlySet<string> {
    const frames = new SvelteSet<string>();
    for (const write of unstoredRowWrites) {
      for (const ids of write.framesByRow.values()) for (const id of ids) frames.add(id);
    }
    for (const kept of unstoredBatches) {
      for (const message of kept.messages) if (message.frameId) frames.add(message.frameId);
    }
    // A framed orphan is held in memory only: its frame stays on the server until a store settles it.
    for (const entries of orphanBuffer.values()) {
      for (const entry of entries) if (entry.options.frameId) frames.add(entry.options.frameId);
    }
    for (const id of framesBeingStored.keys()) frames.add(id);
    // A buffered row is shown nowhere and stored nowhere until a store takes it.
    for (const entries of bulkIngestBuffer.values()) {
      for (const entry of entries) if (entry.frameId) frames.add(entry.frameId);
    }
    return frames;
  }

  /**
   * WHAT TAKES A CONVERSATION OUT OF THE MAP WHILE THE PIPELINE RUNS - the only causes of a framed
   * orphan, named in its drop line: the reader's local deletion and a group deleted by its admin
   * (`purgeConversation`), a removal or a leave the server states (`purgeLocalConversationRecord`),
   * a creation rolled back (`groupCreation`), and a restore pruning a row the store no longer holds.
   * A backup import no longer clears the map (`importUserBackup`, review of #3887).
   */
  const ORPHAN_REMOVERS =
    'deleted locally or by its admin, purged after a removal or a leave, a failed creation rolled back, or pruned by a restore that no longer finds its row';

  /** How many framed orphans {@link orphanBuffer} holds - what a checkpoint's hold must settle. */
  function framedOrphanCount(): number {
    let count = 0;
    for (const entries of orphanBuffer.values()) {
      for (const entry of entries) if (entry.options.frameId) count += 1;
    }
    return count;
  }

  /**
   * ROWS BEFORE RATCHET, THE ORPHAN WINDOW: settles every FRAMED orphan the buffer holds, so no
   * checkpoint exports a ratchet advance whose row only memory holds. One pass, no wait - a Welcome
   * that would drain it may never come, and this is not a reason to hold an export:
   *
   * - its conversation is in the map again: stored now, through the batch path - a failed write is
   *   kept ({@link unstoredRowWrites}), a throw kept as a batch, and either refuses the hold;
   * - it is not: the conversation LEFT the map while the frame's handler ran (`handleKnownGroup`
   *   refuses an absent conversation before it decrypts, and the Welcome's re-key runs under the MLS
   *   lock the handler holds). What removes one is {@link ORPHAN_REMOVERS}. Dropped, said with its
   *   frames, and never blocking: writing it would resurrect what was removed.
   *
   * Its frames are counted as being stored ({@link storingFrames}) from the moment it leaves the
   * buffer until its write landed or was kept. An unframed orphan has no advance behind it and stays
   * for `drainOrphanMessages`. Never throws past its own line: called inside {@link storeBufferedRows}.
   */
  async function settleFramedOrphans(
    ctx: MessagingContext,
    origin: 'hold' | 'close' | 'drain'
  ): Promise<void> {
    if (framedOrphanCount() === 0) return;
    const droppedFrames: string[] = [];
    let dropped = 0;
    for (const [key, entries] of Array.from(orphanBuffer.entries())) {
      const framed = entries.filter((entry) => entry.options.frameId);
      if (framed.length === 0) continue;
      // Read BEFORE the buffer changes: a throw here leaves every entry where it was. A thread that
      // MOVED (the Welcome's re-key) is followed to its new key, never dropped as removed.
      const home = homeOfRows(ctx, key);
      const unframed = entries.filter((entry) => !entry.options.frameId);
      if (unframed.length > 0) orphanBuffer.set(key, unframed);
      else orphanBuffer.delete(key);
      if (home === null) {
        dropped += framed.length;
        for (const entry of framed) droppedFrames.push(entry.options.frameId as string);
        continue;
      }
      const messages = framed.map((entry) => ({
        senderId: entry.senderId,
        content: entry.content,
        ...entry.options,
      }));
      console.log(
        `[ORPHAN] storing ${messages.length} decrypted orphan message(s) of "${key}"${home === key ? '' : ` under "${home}", where its thread moved`} (${origin}): their conversation is in the map again`
      );
      const release = storingFrames(messages.map((message) => message.frameId));
      try {
        await batchAddMessages(messages, home, ctx, 'arrival');
      } catch (e) {
        keepThrownBatch(ctx, home, messages, origin, e);
      } finally {
        release();
      }
    }
    if (dropped > 0) {
      console.warn(
        `[ORPHAN] ${dropped} decrypted orphan message(s) dropped (${origin}): their conversation left the map before their row was written (${ORPHAN_REMOVERS}) - nothing written back, frame(s) ${droppedFrames.join(',')}`
      );
    }
  }

  /** The frames each row of `messages` was decrypted from, keyed by the row id they are written as. */
  function framesByRowOf(
    messages: ReadonlyArray<Pick<AddMessageToChatOptions, 'messageId' | 'frameId'>>
  ): Map<string, string[]> {
    const byRow = new SvelteMap<string, string[]>();
    for (const message of messages) {
      const id = normalizeMessageId(message.messageId);
      if (!id || !message.frameId) continue;
      byRow.set(id, [...(byRow.get(id) ?? []), message.frameId]);
    }
    return byRow;
  }

  /** Of `framesByRow`, the entries of the rows a write holds - the frames its failure withholds. */
  function framesOfWrittenRows(
    framesByRow: ReadonlyMap<string, string[]>,
    ...rowSets: ReadonlyArray<readonly StoredMessage[]>
  ): Map<string, string[]> {
    const written = new SvelteMap<string, string[]>();
    for (const rows of rowSets) {
      for (const row of rows) {
        const frames = framesByRow.get(row.id);
        if (frames) written.set(row.id, frames);
      }
    }
    return written;
  }

  /** How many poison rows this page dropped (`classifyRowWriteFailure`) - said with each one. */
  let poisonRowsDropped = 0;

  /**
   * A row the store refused for what it IS: dropped, never kept. Said at ERROR with its frame, and
   * counted - a row only memory holds, lost from this device at the next reload. Returns the
   * refusal's name, which the batch reports to the server once ({@link reportPoisonRows}).
   */
  function dropPoisonRow(write: BatchRowWrite, row: StoredMessage, cause: unknown): string {
    poisonRowsDropped += 1;
    const errorName = cause instanceof RowRefusedError ? cause.domName : 'unknown';
    console.error(
      `[DB] POISON ROW ${row.id.slice(0, 8)} of "${write.conversationId}" (frame ${write.framesByRow.get(row.id)?.join(',') ?? 'none'}): the store refused it for what it is (${errorName}) and will at every retry - DROPPED from the rows kept, so it stops refusing checkpoints and withholding its frame's ack. Shown, and lost from this device at the next reload (#${poisonRowsDropped} this page):`,
      cause
    );
    logMlsMetric({ kind: 'row_write_poison', errorName, total: poisonRowsDropped });
    return errorName;
  }

  /**
   * ONE REPORT PER BATCH AND REFUSAL NAME, never one per row (review of #4382): a batch of fifty rows
   * the store refuses is one `[ROW_HEALTH]` line counting fifty, not fifty requests the throttle then
   * refuses. The rate against the population is read on the server, not in this console.
   */
  function reportPoisonRows(errorNames: readonly string[]): void {
    // A PLAIN RECORD, not a Map: a tally read once and dropped needs no reactivity, and a bare `Map`
    // in a `.svelte.ts` module is what `svelte/prefer-svelte-reactivity` flags (a `SvelteMap` here
    // would pay for signals nothing reads).
    const byName: Record<string, number> = Object.create(null) as Record<string, number>;
    for (const name of errorNames) byName[name] = (byName[name] ?? 0) + 1;
    for (const [errorName, count] of Object.entries(byName)) {
      reportRowHealth({ kind: 'poison-row', count, errorName });
    }
  }

  /**
   * Writes `write` and, when it fails, decides by the failure's TYPE what it owes
   * (`classifyRowWriteFailure`): a TRANSIENT failure keeps the write whole for the next checkpoint's
   * hold ({@link unstoredRowWrites}); a POISON one is isolated - each row written on its own, once, so
   * the rows the store does take are stored, the poison ones dropped ({@link dropPoisonRow}) and any
   * that now fails transiently kept. One pass over the rows, no retry loop: it terminates.
   *
   * Resolves `null` when nothing is left kept, else the failure - for the caller's own line.
   */
  async function writeOrKeep(ctx: MessagingContext, write: BatchRowWrite): Promise<unknown> {
    const failure = await writeBatchRows(ctx, write);
    if (failure === null) return null;
    if (classifyRowWriteFailure(failure) === 'transient') {
      unstoredRowWrites.push(write);
      return failure;
    }
    const rows = [
      ...write.upgradeRows.map((row) => ({ row, upgrade: true })),
      ...write.newRows.map((row) => ({ row, upgrade: false })),
    ];
    if (rows.length === 1) {
      reportPoisonRows([dropPoisonRow(write, rows[0].row, failure)]);
      return null;
    }
    console.warn(
      `[DB] a write of ${rows.length} row(s) of "${write.conversationId}" was refused for a row it holds - writing them one by one to find it`
    );
    const singles = rows.map(({ row, upgrade }): BatchRowWrite => {
      const frames = write.framesByRow.get(row.id);
      return {
        conversationId: write.conversationId,
        upgradeRows: upgrade ? [row] : [],
        newRows: upgrade ? [] : [row],
        consumedById: new SvelteMap([[row.id, write.consumedById.get(row.id) ?? []]]),
        framesByRow: new SvelteMap(frames ? [[row.id, frames]] : []),
      };
    });
    const { poison, transient } = await writeRowsIsolatingRefused(singles, async (single) => {
      const alone = await writeBatchRows(ctx, single);
      if (alone !== null) throw alone;
    });
    reportPoisonRows(
      poison.map(({ row: single, cause }) =>
        dropPoisonRow(single, [...single.upgradeRows, ...single.newRows][0], cause)
      )
    );
    for (const { row: single } of transient) unstoredRowWrites.push(single);
    return transient[0]?.cause ?? null;
  }

  /**
   * Retries every write {@link unstoredRowWrites} holds; returns how many rows still stand unstored.
   *
   * A WRITE WHOSE CONVERSATION IS GONE IS DROPPED, not retried: the conversation was deleted or
   * purged since, and writing its rows back would resurrect what the reader removed. One that MOVED
   * (a re-key, recorded as a fact) is written under its new key ({@link homeOfRows}).
   *
   * A WRITE THAT LANDS SETTLES WHAT ARRIVED MEANWHILE: an edit, a deletion or a reaction that met
   * the row shown and not stored was kept "for its write" (`settlePendingFor`), and this IS its
   * write - the snapshot stored is the one taken before it, so it is settled now, as
   * `batchAddMessages` settles after its own write.
   *
   * ONE LINE PER RETRY, whatever the number of writes: each write's own failure was said once, by
   * the batch that made it, and a store that keeps failing refuses checkpoints at their own rate.
   * A THROW KEEPS THE WRITE: nothing taken from the ledger is lost to an exception.
   */
  async function retryUnstoredRowWrites(ctx: MessagingContext): Promise<number> {
    if (unstoredRowWrites.length === 0) return 0;
    const pending = unstoredRowWrites.splice(0);
    // Taken out of the ledger, and COUNTED AS BEING STORED in the same turn, each until its own
    // outcome: a re-ack read during the write must still find its frames (review of #3887).
    const releases = pending.map((kept) => storingFrames(framesOfWrite(kept)));
    let firstCause: unknown = null;
    let stored = 0;
    let dropped = 0;
    for (const [index, kept] of pending.entries()) {
      let write = kept;
      try {
        const home = homeOfRows(ctx, kept.conversationId);
        if (home === null) {
          dropped += 1;
          continue;
        }
        if (home !== kept.conversationId) {
          const moved = (row: StoredMessage) => ({ ...row, conversationId: home });
          write = {
            conversationId: home,
            upgradeRows: kept.upgradeRows.map(moved),
            newRows: kept.newRows.map(moved),
            consumedById: kept.consumedById,
            framesByRow: kept.framesByRow,
          };
        }
        // Kept again when it fails transiently; a poison row met now is dropped (`writeOrKeep`).
        const failure = await writeOrKeep(ctx, write);
        if (failure !== null) {
          firstCause ??= failure;
          continue;
        }
        stored += 1;
      } catch (e) {
        firstCause ??= e;
        unstoredRowWrites.push(write);
        continue;
      } finally {
        // Landed, kept again or dropped by now: its frames leave the in-flight count.
        releases[index]();
      }
      const ids = [...write.upgradeRows, ...write.newRows].map((row) => row.id);
      try {
        await settlePendingFor(pendingDeps(ctx), write.conversationId, ids);
      } catch (e) {
        // The rows are on disk; what is not settled stays kept and settles at the next look.
        console.error(
          `[PENDING] the mutations kept for ${ids.length} retried row(s) of "${write.conversationId}" were not settled:`,
          e
        );
      }
    }
    if (dropped > 0) {
      console.warn(
        `[ADD_MSG] ${dropped} failed batch write(s) dropped: no conversation shows their rows any more (deleted or purged) - nothing of it is written back`
      );
    }
    const left = unstoredRowCount();
    if (left > 0) {
      console.error(
        `[DB] Retry of ${pending.length - dropped} batch write(s) failed - ${left} row(s) still shown and NOT stored, the checkpoint is refused; first cause:`,
        firstCause
      );
    } else if (stored > 0) {
      console.log(`[ADD_MSG] ${stored} batch write(s) that had failed are stored now`);
    }
    return left;
  }

  /** Whether the once-per-page line naming a failing row store as the cause of refusals was said. */
  let rowStoreBlockingSaid = false;

  /**
   * Takes ONE conversation's rows out of the bulk buffer and stores and renders them - the unit both
   * a window's close ({@link storeBufferedRows}) and a leading group's drained edge
   * ({@link storeGroupRows}) are made of. Only ever run inside {@link bufferedRowsStored}'s chain.
   */
  async function storeOneConversationRows(
    ctx: MessagingContext,
    contactName: string,
    origin: 'hold' | 'close'
  ): Promise<void> {
    const messages = bulkIngestBuffer.get(contactName) ?? [];
    if (messages.length === 0) return;
    // Out of the buffer and counted as being stored IN THE SAME TURN, until this
    // conversation's outcome: a re-ack does not wait for this store (review of #3887).
    bulkIngestBuffer.delete(contactName);
    const release = storingFrames(messages.map((m) => m.frameId));
    let home: string | null = null;
    try {
      // WHERE ITS THREAD IS NOW: a Welcome's re-key during the window moved it under the
      // joined group's key (review of #4054).
      home = homeOfRows(ctx, contactName);
      if (home === null) {
        // No conversation holds it any more: held as orphans, settled below - stored if
        // it comes back, dropped and said if it was removed. Never dropped HERE.
        orphanHeldMessages(contactName, contactName, messages, 'left the map during the window');
        return;
      }
      // ARRIVALS. The bulk buffer holds messages that came over the wire while a drain was
      // running - they are new to the reader, and until 2026-09-05 this path told nobody
      // (TAB-1). The restore case is the OTHER caller, in `systemMessageHandler`.
      // A failed write is kept in `unstoredRowWrites`, answered by the retry below.
      await batchAddMessages(messages, home, ctx, 'arrival');
    } catch (e) {
      keepThrownBatch(ctx, home ?? contactName, messages, origin, e);
    } finally {
      release();
    }
  }

  /**
   * Stores (and renders) every message the bulk buffer holds now, in the order they arrived, behind
   * any store already running. The buffer is taken when this step's turn comes, not when it is asked.
   *
   * Resolves `true` when nothing taken is left off the disk. A batch that THREW is kept
   * ({@link unstoredBatches}) whichever path took it; on a checkpoint's hold (`hold`) the kept
   * batches run again first, and every write that failed - here or at an earlier close - is retried
   * once ({@link unstoredRowWrites}). At a window's close it only logs - the close is not a
   * checkpoint, and the next hold answers for what it left behind.
   *
   * THE CHAIN NEVER REJECTS: a step that throws all the same resolves `false` with one line, so an
   * exception costs one store, never every later checkpoint and close of the page.
   */
  function storeBufferedRows(
    ctx: MessagingContext,
    origin: 'hold' | 'close'
  ): Promise<StoreStepOutcome> {
    const step = bufferedRowsStored
      .then(async () => {
        // FIRST, the framed orphans: decrypted, held in memory only, and settled in one pass - a
        // batch one of them throws is kept below like any other, and counted.
        await settleFramedOrphans(ctx, origin);
        // The batches an earlier store kept run first, each on its own, under the key that shows
        // their thread now - at a close too, so their messages show without waiting for a hold.
        const kept = unstoredBatches.splice(0);
        // Counted as being stored from the splice to each batch's outcome (review of #3887).
        const releases = kept.map((batch) => storingFrames(batch.messages.map((m) => m.frameId)));
        let dropped = 0;
        for (const [index, batch] of kept.entries()) {
          let home: string | null = null;
          try {
            home = homeOfRows(ctx, batch.contactName);
            if (home === null) {
              dropped += batch.messages.length;
              continue;
            }
            await batchAddMessages(batch.messages, home, ctx, 'arrival', {
              storeDecides: batch.storeDecides === true,
            });
          } catch (e) {
            keepThrownBatch(ctx, home ?? batch.contactName, batch.messages, origin, e, batch);
          } finally {
            releases[index]();
          }
        }
        if (dropped > 0) {
          console.warn(
            `[ADD_MSG] ${dropped} kept message(s) dropped: no conversation shows their thread any more (deleted or purged)`
          );
        }
        if (bulkIngestBuffer.size > 0) {
          // THE ORDER is read once; each conversation's rows stay IN THE BUFFER until their turn
          // (review of #4054), so its frames are in the unstored ledger until then, and a step that
          // throws between two conversations leaves the ones it had not reached for the next store.
          const order = [...bulkIngestBuffer.entries()]
            .sort(([, a], [, b]) => {
              const seqA = a[0]?.ingestSequence ?? Number.MAX_SAFE_INTEGER;
              const seqB = b[0]?.ingestSequence ?? Number.MAX_SAFE_INTEGER;
              return seqA - seqB;
            })
            .map(([key]) => key);
          const benchMessageCount = [...bulkIngestBuffer.values()].reduce(
            (sum, msgs) => sum + msgs.length,
            0
          );
          beginBulkUiFlushBench(order.length, benchMessageCount);
          try {
            for (const contactName of order) {
              await storeOneConversationRows(ctx, contactName, origin);
              await yieldToMainThread().catch((e: unknown) => {
                console.error('[ADD_MSG] yielding between buffered batches failed:', e);
              });
            }
          } finally {
            finishBulkUiFlushBench();
          }
        }
        // On a hold, ONE retry of every write that failed - this step's and any earlier close's.
        const writesLeft =
          origin === 'hold' ? await retryUnstoredRowWrites(ctx) : unstoredRowCount();
        // And of every mutation parked this session against a row that STANDS: nothing else in this
        // session writes it onto its row (`retryParkedMutations`). NOT counted below: the entry is
        // durable in the pending store before it is noted, so a refusal would protect no copy.
        if (origin === 'hold') await retryParkedMutations(pendingDeps(ctx));
        // A FRAMED ORPHAN ADDED WHILE THIS STEP RAN (a history bundle's row, whose mark settles
        // before its dispatch) is settled AGAIN here, before counting (review of #3887): left for the
        // next store, it refused this hold - a commit's or a send's - for what the next settle simply
        // drops or stores. What one more arrival leaves after this is counted apart (`orphans`).
        await settleFramedOrphans(ctx, origin);
        // The count is THIS step's, read before a store queued behind it can take the kept batches.
        const left = writesLeft + keptMessageCount();
        const orphans = framedOrphanCount();
        return { stored: left === 0 && orphans === 0, left, orphans, threw: false };
      })
      .catch((e: unknown) => {
        console.error(`[ADD_MSG] a store of the buffered messages threw (${origin}):`, e);
        return {
          stored: false,
          left: unstoredRowCount() + keptMessageCount(),
          orphans: framedOrphanCount(),
          threw: true,
        };
      });
    bufferedRowsStored = step;
    return step;
  }

  /**
   * Stores and renders the buffered rows of ONE group NOW, the window staying open - the leading
   * conversation's drained edge ({@link BulkIngestObserver.onGroupDrained}). The scheduler proved the
   * group's queue empty, so nothing of it is mid-application; what it applied is buffered here, and
   * the reader who opened it sees those rows (their own sends from another device included) in the
   * time the group's own frames took, not the whole mailbox's.
   *
   * ONLY THAT GROUP'S ROWS, through the same chain and the same per-conversation step as a close: the
   * framed orphans and the kept batches of other conversations are NOT settled here, because a
   * Welcome mid-drain may still bring their conversation into the map (settling now would drop them
   * as removed). Every other group keeps the batched close, so the list is not re-rendered per
   * conversation. A frame of the group arriving later is buffered again (the window is open) and
   * stored by the next edge or the close; the frames' acks still wait for the window's close.
   */
  function storeGroupRows(ctx: MessagingContext, groupId: string): Promise<void> {
    const step = bufferedRowsStored
      .then(async () => {
        const keys = [...bulkIngestBuffer.keys()].filter(
          (key) =>
            key === groupId || ctx.conversations.get(homeOfRows(ctx, key) ?? '')?.id === groupId
        );
        if (keys.length === 0) return;
        const rows = keys.reduce((sum, key) => sum + (bulkIngestBuffer.get(key)?.length ?? 0), 0);
        console.log(
          `[CATCHUP] the group ${groupId.slice(0, 8)} led the drain and is drained: ${rows} buffered row(s) shown now, the window stays open`
        );
        for (const key of keys) await storeOneConversationRows(ctx, key, 'close');
      })
      .catch((e: unknown) => {
        console.error(
          `[CATCHUP] storing the drained group ${groupId.slice(0, 8)}'s rows threw:`,
          e
        );
      });
    bufferedRowsStored = step;
    return step;
  }

  /**
   * ROWS BEFORE RATCHET: called by a checkpoint BEFORE it exports the MLS state, which already holds
   * the ratchet advance and the seen mark of every message this buffer holds. Exported first, a kill
   * before the window's close lost those messages from the device - the generation is spent on disk
   * and the frame is marked seen. So the export waits for them to be STORED, and until the returned
   * release is called no new message enters the buffer: it takes the live path, whose handler stores
   * it. That is what makes the wait end - one store of what is held, never a race with a drain
   * refilling it. A row that could not be stored REJECTS the hold ({@link BufferedRowsNotStoredError})
   * and the checkpoint is refused while it stands; the next checkpoint's hold retries it.
   * See [chat](docs/wiki/frontend/modules/chat-rows-before-ratchet.md).
   */
  async function holdRowsForCheckpoint(ctx: MessagingContext): Promise<() => void> {
    checkpointsHoldingRows += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      checkpointsHoldingRows -= 1;
    };
    if (bulkIngestBuffer.size > 0) {
      // Said only when there is something to store: it is the line that explains a batch landing
      // while its window is still open.
      const count = [...bulkIngestBuffer.values()].reduce((sum, msgs) => sum + msgs.length, 0);
      console.log(
        `[ADD_MSG] A checkpoint is about to export: storing the ${count} buffered message(s) first, the window stays open`
      );
    }
    const orphans = framedOrphanCount();
    if (orphans > 0) {
      console.log(
        `[ORPHAN] A checkpoint is about to export: settling the ${orphans} decrypted orphan message(s) first`
      );
    }
    let allStored = false;
    let left = 0;
    let orphansLeft = 0;
    let threw = false;
    try {
      const outcome = await storeBufferedRows(ctx, 'hold');
      allStored = outcome.stored;
      left = outcome.left;
      orphansLeft = outcome.orphans;
      threw = outcome.threw;
    } finally {
      // HANDED OVER ONLY ON SUCCESS: on any other way out the hold is given back here, so buffering
      // can never stay off for the rest of the page.
      if (!allStored) release();
    }
    if (threw) {
      // THE STEP THREW, named as a throw (review of #3887): its cause is already said at ERROR by the
      // step's own catch. Neither an orphan nor a failing store, so neither line below is spent on it.
      console.error(
        `[ADD_MSG] A checkpoint is refused: its store of the buffered rows THREW (${left} row(s) and ${orphansLeft} decrypted orphan(s) left) - the next hold stores them again`
      );
      throw new BufferedRowsNotStoredError(left + orphansLeft);
    }
    if (!allStored && left === 0) {
      // ONLY ORPHANS ARRIVED DURING THE STEP'S LAST SETTLE: refused, since their advance may be in
      // the export, but said on their own line - never as the failing store below, whose
      // once-per-page line must stay for a real failure (review of #3887). The next store settles them.
      console.warn(
        `[ORPHAN] A checkpoint is refused: ${orphansLeft} decrypted orphan message(s) arrived while its store ran - the next store settles them`
      );
      throw new BufferedRowsNotStoredError(orphansLeft);
    }
    if (!allStored) {
      if (!rowStoreBlockingSaid) {
        rowStoreBlockingSaid = true;
        // THE CAUSE, ONCE: while the store refuses these rows, every checkpoint is refused - commits
        // and joins included - until a write lands. A reload does NOT end it by itself (the frames
        // are withheld, so they are decrypted again and their rows written again): only a failure a
        // retry can pass is kept here - a row the store refuses for what it is was dropped
        // (`writeOrKeep`).
        console.error(
          '[ADD_MSG] Rows of applied frames cannot be stored (a transient failure) - every checkpoint is refused until they are (a commit, a join, a send). Said once per page.'
        );
      }
      throw new BufferedRowsNotStoredError(left + orphansLeft);
    }
    return release;
  }

  /**
   * The UI render buffer's observer of the bulk-ingest windows - ONE object with every hook, so a
   * page registers the window's open, its close and the checkpoint's hold together or not at all.
   */
  function bulkIngestObserver(getCtx: () => MessagingContext): Required<BulkIngestObserver> {
    return {
      onBulkIngestStart: (phase) => beginBulkMessageIngest(phase),
      onBulkIngestEnd: (phase) => endBulkMessageIngest(getCtx(), phase),
      holdRowsForCheckpoint: () => holdRowsForCheckpoint(getCtx()),
      framesLeftUnstored: () => framesLeftUnstored(),
      onGroupDrained: (groupId) => storeGroupRows(getCtx(), groupId),
    };
  }

  /**
   * The ONE signal a catch-up may give: a single plain trill when it brought messages from others
   * into a place the reader could see land, nothing otherwise (reversible: delete the call to make a
   * drain fully silent). Unread badges are already updated by the flush.
   */
  function quietSignalAfterCatchUp(ctx: MessagingContext) {
    if (!catchUpHeardWhereSeen) return;
    catchUpHeardWhereSeen = false;
    console.log(
      '[NOTIF] Catch-up ended with news the reader can see - one trill, no notification.'
    );
    try {
      if (ctx.playReceiveTone) ctx.playReceiveTone(false);
      else ctx.playNotificationTone();
    } catch (e) {
      console.error('[NOTIF] the end-of-catch-up trill threw:', e);
    }
  }

  /** Ends catch-up: flushes bulk buffer when used, then hides the loading overlay. */
  async function endBulkMessageIngest(ctx: MessagingContext, phase: BulkIngestPhase) {
    const { bufferUi, showOverlay } = phase;
    if (!bufferUi && !showOverlay) return;

    // THIS window ends, and only it: counted down BEFORE the await, so a message arriving during the
    // flush takes the live path once no window is open (e.g. a channel event calling
    // addMessageToChat outside the drain queue) - and is still buffered while another one is.
    let ended = false;
    if (bufferUi) {
      if (openBufferingWindows > 0) {
        openBufferingWindows -= 1;
        ended = true;
      } else {
        console.warn('[CATCHUP] a buffering window closed that was not open - ignored');
      }
    }
    try {
      if (ended) {
        await storeBufferedRows(ctx, 'close');
        // AND THE DRAIN DOES NOT MOVE IT EITHER. This ended with the same blind jump, at the
        // worst possible moment: a catch-up finishing is exactly when a bad connection has just
        // recovered, so the reader who spent the outage scrolled up reading history was teleported
        // to the bottom by the recovery itself. `ChatArea` sees the list grow and decides.
      }
    } catch (e) {
      console.error('[CATCHUP] endBulkMessageIngest failed:', e);
    } finally {
      if (ended && openBufferingWindows === 0) {
        // Never cleared here: a store that did not take everything leaves it for the next one.
        // (While another window is open, what it buffers is its own close's to store.)
        if (bulkIngestBuffer.size > 0) noteBufferedRowsCarried('the last window closed');
        // A banner this window raised with no overlay depth behind it ends with the window: its
        // rows are on screen now (see `isCatchupOverlayVisible`).
        if (messageCatchupDepth === 0) isCatchupOverlayVisible = false;
      }
      if (showOverlay) {
        messageCatchupDepth = Math.max(0, messageCatchupDepth - 1);
        if (messageCatchupDepth === 0) {
          isMessageCatchupActive = false;
          isCatchupOverlayVisible = false;
        }
      }
      // THE DRAIN IS OVER when no window and no overlay depth remain: its one signal is spent now,
      // whichever of the two ended last (state, no clock).
      if (openBufferingWindows === 0 && messageCatchupDepth === 0) quietSignalAfterCatchUp(ctx);
    }
  }

  /**
   * Appends a single message to the conversation, updates `lastMessageAt`, persists to
   * IndexedDB, and scrolls to bottom. Deduplicates by id. No-op if the conversation is
   * not in the map.
   */
  /**
   * The OS notification for ONE inbound message, and the only place that decides to raise it.
   *
   * IT LIVED INSIDE `addMessageToChat` AND THEREFORE COVERED ONE OF THE TWO INBOUND PATHS. The
   * other is the bulk buffer: while a catch-up is draining, `addMessageToChat` files an inbound
   * message into `bulkIngestBuffer` and RETURNS - above this decision - and the flush hands it to
   * `batchAddMessages`, which never had one. So a message that arrived inside a drain window
   * notified nobody, and a backgrounded tab is exactly the state that produces a drain: TAB-1
   * recorded permission `granted`, the tab hidden, the message arrived, and zero notifications
   * constructed (2026-09-05). The probe's evidence was one line - `[ADD_MSG] Batch into "...":
   * 1 added` - which named the path that had no branch.
   *
   * Per-conversation throttling belongs to `sendSystemNotification` (800 ms) and is not repeated
   * here, so a batch that ends in several messages for one conversation still raises one.
   */
  /**
   * WHETHER THE READER IS LOOKING AT THE PLACE THIS MESSAGE JUST APPEARED.
   *
   * Gathers the four runtime facts `readerCanSeeArrival` reasons over and nothing else - the rule
   * itself is pure and lives in `arrivalVisibility.ts`, with the whole matrix asserted beside it.
   *
   * TWO CONSUMERS, AND THEY ARE MUTUALLY EXCLUSIVE: the tone fires when this is true, the OS
   * notification when it is false. They used to be decided separately - the tone always, the
   * notification on app-foreground alone - and the gap between them was audible on a phone sitting
   * inside conversation A while B wrote: a sound, and an unread badge in a list the narrow layout
   * does not render.
   *
   * `isAppInForeground` rather than the document, for the reason spelt out in `notifyInbound`: a
   * backgrounded Tauri app reports `visible`/`hasFocus` exactly as a foregrounded one does.
   */
  function canSeeArrival(ctx: MessagingContext, conversationKey: string): boolean {
    // THE LIVE SELECTION, NEVER THE SNAPSHOT (final review of #3985): every inbound caller asks this
    // AFTER its storage awaits - the reaction trigger here, the message paths through ONE verdict
    // (`arrivalVerdictNow`, the same predicate) handed to their read, tone and notification - and
    // `ctx.selectedContact` is the selection from before them. A burst landing in A while the reader
    // moved to C was judged "A open": a tone, no notification, read on arrival - and ACKed, so no
    // push: announced zero times, marked read unseen.
    return canSeeArrivalNow(conversationKey, ctx.selectedNow());
  }

  /**
   * Runs ONE side effect of a message whose row is already written or kept - an announcement, a read
   * signal, a tone, a notification - on its own: a throw is said at ERROR and goes no further. The
   * message must never be what a failed effect costs (rows before ratchet, third review of #3851).
   */
  function afterTheRow(what: string, messageId: string, effect: () => void): void {
    try {
      effect();
    } catch (e) {
      console.error(
        `[ADD_MSG] ${what} threw for ${messageId.slice(0, 8)} - the message is stored or kept all the same:`,
        e
      );
    }
  }

  /**
   * The level's refusal as far as the CACHE knows it, or null: for the catch-up's one trill, which
   * must not be owed for a conversation whose level already refuses it. A salon never read yet has
   * no level and is not refused (the live frames read it; a drain does not wait for it).
   */
  function cachedLevelRefusal(
    conversationKey: string,
    convo: Conversation,
    mentionsMe: boolean
  ): string | null {
    const level =
      categoryOfConversation(conversationKey) === 'messages'
        ? notificationPreferences.groupLevel(convo.id)
        : notificationPreferences.channelLevel(conversationKey);
    return level === undefined ? null : conversationLevelRefusal(level, mentionsMe);
  }

  /**
   * The arrival tone of an inbound message, under the conversation's own level (all / mentions /
   * none) - the SAME decision as the banner (`conversationLevelRefusal`), which the tone used to skip:
   * a salon at `mentions` still chimed for every message (owner, 2026-12-08), because only the
   * banner asked the level. A salon's level is read once (shared with the banner's read); the tone
   * of the first frame waits for it and re-enters with `salonLevelRead`. A failed read plays as
   * `all`; the read warns once per failure episode, not once per frame.
   */
  function playArrivalTone(
    ctx: MessagingContext,
    conversationKey: string,
    convo: Conversation,
    mentionsMe: boolean,
    salonLevelRead = false
  ): void {
    let level: ConversationNotificationLevel | undefined;
    if (categoryOfConversation(conversationKey) === 'messages') {
      level = notificationPreferences.groupLevel(convo.id);
    } else {
      level = notificationPreferences.channelLevel(conversationKey);
      if (level === undefined && !salonLevelRead) {
        console.log(`[NOTIF] Tone in ${conversationKey} waits for the salon's level.`);
        void notificationPreferences.loadChannelLevel(conversationKey).then((outcome) => {
          if (outcome === 'superseded') return;
          try {
            playArrivalTone(ctx, conversationKey, convo, mentionsMe, true);
          } catch (e) {
            console.error(`[NOTIF] the tone after the level read threw in ${conversationKey}:`, e);
          }
        });
        return;
      }
      if (level === undefined) {
        // The failure itself was warned ONCE per episode by `loadChannelLevel` (which now remembers it
        // until the next counts answer), so this per-frame line is the decision, not a new alarm.
        console.log(
          `[NOTIF] Tone in ${conversationKey} - the salon's level is unreadable (warned once); played as "all".`
        );
      }
    }
    const refusal = level === undefined ? null : conversationLevelRefusal(level, mentionsMe);
    if (refusal) {
      console.log(`[NOTIF] Tone in ${conversationKey} - ${refusal}; no sound.`);
      return;
    }
    if (ctx.playReceiveTone) ctx.playReceiveTone(mentionsMe);
    else ctx.playNotificationTone();
  }

  function notifyInbound(
    ctx: MessagingContext,
    conversationKey: string,
    /**
     * The conversation ROW, not just its name.
     *
     * The native builder needs to know whether this is a group and what it is called, and the row
     * is where both already are - deriving it from the name would be `deriveConversationIdentity`
     * run a second time, in a second place, against a string that is a `me::peer` key for a DM.
     */
    convo: Pick<
      Conversation,
      | 'id'
      | 'name'
      | 'contactName'
      | 'conversationType'
      | 'messages'
      | 'readWatermarks'
      | 'serverReadWatermarks'
      | 'localReadSeed'
    >,
    senderId: string,
    content: string,
    /**
     * Whether what this ONE banner stands for names the reader - the message itself on the live path,
     * ANY inbound message of the flush on the batch path. A catch-up bringing "@me look", "ok", "lol"
     * is a mention even though its banner shows "lol": computed by the caller, which holds them all.
     */
    mentionsMe: boolean,
    isSystem: boolean,
    isOwn: boolean,
    /** The SENDER's instant in ms - what lets the native builder recognise one message. */
    sentAt: number,
    /**
     * The SERVER's acceptance of that message, when the frame carried it: with `sentAt`, what the
     * "already read here" question compares against (readState.ts, both clocks).
     */
    serverAt: number | undefined,
    /** How many inbound messages the ONE banner stands for - see `NativeMessageNotification.covers`. */
    covers: number,
    /** The sender and instant of each of them - see `NativeMessageNotification.announced`. */
    announced: readonly AnnouncedMessage[],
    /** Whether the open proved the banner's author - see `NativeMessageNotification.authorProven`. */
    authorProven: boolean,
    /**
     * Whether the reader can see this arrival land - the caller's ONE verdict (`arrivalVerdictNow`),
     * the same answer its read on arrival and its tone took. Never re-asked here: a reader who backed
     * out between the caller's verdict and this decision would otherwise get a message counted read on
     * arrival AND a banner for it. The poster's own last-step re-ask (`stillOwed`) still guards the
     * awaits between this decision and the post.
     */
    arrivalSeen: boolean,
    /** True on the re-entry that follows the read of a salon's level - see the salon branch below. */
    salonLevelRead = false,
    /**
     * On a re-entry, the account (`notificationPreferences.account`) the decision was parked under -
     * see {@link settingsReadyFor}. Undefined on the first entry.
     */
    parkedAccount?: string
  ): void {
    if (isOwn || isSystem) return;
    if (typeof document === 'undefined') return;
    /**
     * Decides again once a read this decision needs has answered, with what it learnt. Caught here:
     * the re-entry runs outside the caller's `afterTheRow`, and a throw must still cost the message
     * nothing and be said.
     */
    const decideAgain = (salon: boolean, account: string) => {
      try {
        notifyInbound(
          ctx,
          conversationKey,
          convo,
          senderId,
          content,
          mentionsMe,
          isSystem,
          isOwn,
          sentAt,
          serverAt,
          covers,
          announced,
          authorProven,
          arrivalSeen,
          salon,
          account
        );
      } catch (e) {
        console.error(
          `[NOTIF] Inbound in ${conversationKey} - the decision after a read threw; nothing raised:`,
          e
        );
      }
    };
    const mine = countingReadPoint(convo, ctx.userId.toLowerCase());
    // A MESSAGE THIS ACCOUNT HAS ALREADY READ IS NOT NEWS, asked with the predicate the unread badge
    // uses. It is reachable: a reply or "mark as read" from the shade answers a message whose row is
    // still queued for this device, the next connection delivers it, and it used to be announced
    // again - the reply's banner came back 2.5 s later without the reply line (Mi 9T, 2026-10-01).
    if (
      !isUnreadForUser(
        { isOwn, isSystem, senderId, timestamp: new SvelteDate(sentAt), serverTimestamp: serverAt },
        mine.stamped,
        mine.server
      )
    ) {
      console.log(
        `[NOTIF] Inbound in ${conversationKey} at ${sentAt} is already read here - nothing raised.`
      );
      return;
    }

    // NOTHING BELOW IS DECIDED ON A SET THAT IS NOT THIS ACCOUNT'S BEST - see `settingsReadyFor`.
    if (
      !settingsReadyFor(`Inbound in ${conversationKey}`, parkedAccount, (account) =>
        decideAgain(salonLevelRead, account)
      )
    ) {
      return;
    }

    // THE ACCOUNT'S OWN SWITCH for this kind of notification. The server already refuses to PUSH a muted
    // category; this is the half it cannot reach - a frame received over the socket raises its
    // notification here, with no push involved, and it must obey the same set.
    const category = categoryOfConversation(conversationKey);
    if (!notificationPreferences.pushAllowed(category)) {
      console.log(
        `[NOTIF] Inbound in ${conversationKey} - category "${category}" is switched off for this account; nothing raised.`
      );
      return;
    }

    // THE CONVERSATION'S OWN LEVEL (all / mentions / none), the salon's three for a private
    // conversation. The server applies `none` to every push and hands `mentions` to the device; a
    // frame received here involves no push, so this is the client's half - the ONE place it decides,
    // with the plaintext already in hand. A salon is read from its own cache - see below.
    //
    // `mentionsMe` (see `mentionsUser`) decides the level here and picks the notification channel,
    // which is the reader's own mute, sound and DND switch. `CanariFirebaseMessagingService` makes the
    // same decision from the same token for messages that arrive as a push; this is the WebSocket
    // half of one rule (NOTIF-16).
    //
    // LOOKED UP BY THE GROUP ID (`convo.id`), NEVER THE CONVERSATION KEY: a DM may be keyed
    // `me::peer`, and the server's levels are keyed by the MLS group.
    //
    // A SALON'S LEVEL IS THE SAME THREE VALUES AND THE SAME DECISION (`conversationLevelRefusal`), read
    // from the social service rather than the sign-in list, so it is cached per channel: read ONCE
    // when the first frame of a salon arrives (one shared request, no read per message), refreshed
    // whenever its settings panel opens. The frame that triggers the read waits for the answer and
    // re-enters with `salonLevelRead`; if the read FAILED it is raised as `all`, the account default,
    // and the failure is said by the store - the same rule as the groups' store.
    let level: ConversationNotificationLevel | undefined;
    if (category === 'messages') {
      level = notificationPreferences.groupLevel(convo.id);
    } else {
      level = notificationPreferences.channelLevel(conversationKey);
      if (level === undefined && !salonLevelRead) {
        // The account is captured BEFORE the read: read after it, it would be whoever signed in
        // meanwhile, and A's frame would be decided on B's set. `settingsReadyFor` passed above, so
        // an account is bound here.
        const account = parkedAccount ?? notificationPreferences.account;
        if (account === null) return;
        // A read SUPERSEDED by a sign-in or sign-out cached nothing: the frame re-enters as it first
        // came - dropped by `settingsReadyFor` under another account, and read again under the new
        // session for the same one - never raised as "all" for want of a level it never asked for.
        void notificationPreferences
          .loadChannelLevel(conversationKey)
          .then((outcome) => decideAgain(outcome !== 'superseded', account));
        return;
      }
      if (level === undefined) {
        console.warn(
          `[NOTIF] Inbound in ${conversationKey} - the salon's level read failed; raised as "all".`
        );
      }
    }
    if (level !== undefined) {
      const refusal = conversationLevelRefusal(level, mentionsMe);
      if (refusal) {
        console.log(`[NOTIF] Inbound in ${conversationKey} - ${refusal}; nothing raised.`);
        return;
      }
    }

    // NATIVE MOBILE USED TO RETURN HERE, AND THAT IS WHY A PHONE IN A POCKET NEVER NOTIFIED.
    //
    // The premise was "the background push handler posts its own, so the user would get two". It
    // holds only when there IS a push, and for the ordinary backgrounded case there is none. The
    // server pushes a message only when the device has not ACKNOWLEDGED it after 10 s
    // (`scheduleDeferredPush`); a backgrounded Android app keeps its WebSocket, receives the frame
    // and ACKs it - so no push is ever sent, the push handler never runs, and this early return
    // meant nobody notified at all. Measured on device 2026-09-05, all three sources correlated on
    // one message: `[SEND] PUBLISHED recipient=...:tauri-...` with NO `[PUSH_DEFERRED]` after it,
    // an empty shade, and the app holding the message the whole time.
    //
    // That also explains the pair the campaign had backwards: LIFE-8 (`am kill` - the user killing
    // it) measured a decrypted push in 4.7 s, because a killed app cannot ACK, so the push does fire
    // and the handler notifies. The phone in a pocket was the failing case and the phone the user
    // had killed the passing one. (NOT LIFE-3, which force-stops: a force-stopped package sits in
    // Android's STOPPED state and the framework cancels every FCM broadcast to it, so that row
    // expects no notification at all and says nothing about this.)
    //
    // AND THE MOBILE CONDITION IS NOT THE DOCUMENT'S, BECAUSE THE DOCUMENT LIES THERE. Measured on
    // device: a backgrounded Tauri app reports `visibilityState: "visible"`, `hidden: false` and
    // `hasFocus: true` - byte for byte its foreground answer - so BOTH halves of the check below
    // would return early and this fix would have been inert. `isAppInForeground` reads the fact the
    // Android activity states for itself; see `appForeground.ts` for the measurement.
    // ONE PREDICATE FOR BOTH SIGNALS - `canSeeArrival`'s, taken ONCE by the caller (`arrivalSeen`)
    // with its read on arrival and its tone. This used to ask only whether the app
    // was in front of the reader, which answered the wrong question: on a narrow screen an app in
    // the foreground still shows exactly one conversation, so a message for any OTHER conversation
    // was visible nowhere and notified nobody.
    if (arrivalSeen) return;
    // A NOTIFICATION IS ONLY "EXPECTED" IF ONE CAN BE RAISED AT ALL. The line below exists to make
    // "no notification" distinguishable from "never asked for one", and on a session the browser has
    // permanently refused it did the opposite: it announced an ask, per message, for something that
    // could never happen - 12 messages, 33 `[NOTIF]` lines, measured on HEAL-REVOKE-9. The refusal is
    // said ONCE by `sendSystemNotification`, so silence here is now attributable to that one line
    // rather than to nothing. `default` is not blocked and still narrates: asking is real there.
    if (systemNotificationsBlockedAnnounceOnce()) return;
    // THE DECISION LINE, and it fires only when a notification is actually expected - the reader
    // cannot see this message land. Everything downstream of here already speaks (`[NOTIF] Raised`,
    // `Throttled`, `permission is ...`), and everything upstream is the ordinary case of a message
    // arriving in plain sight. Without it "no notification" and "never asked for one" are the same
    // silence, which is what left TAB-1 unattributable across three probes.
    //
    // AND IT NAMES WHICH OF THE THREE REASONS APPLIES, because they are no longer one. Until
    // 2026-09-07 this branch meant "the app is backgrounded" and said so; it now also covers a
    // foregrounded app whose narrow layout is showing a DIFFERENT conversation, and one sitting on
    // another route entirely. A line that asserts the old reason would misattribute the new ones.
    const away = isMobileTauriRuntime()
      ? !isAppInForeground()
        ? 'the app is backgrounded (no push is sent for a frame this client ACKed)'
        : !isAppActive()
          ? 'the app is no longer active - the reader left it, its socket still open (no push is sent for a frame this client ACKed)'
          : `the app is open on ${window.location.pathname} showing ${ctx.selectedNow() || 'the list'}`
      : document.visibilityState !== 'visible' || !document.hasFocus()
        ? `the tab is ${document.visibilityState}${document.hasFocus() ? '' : ' and unfocused'}`
        : // In front, but nobody has touched it for the attention window (`windowAttention`).
          !windowAttention.attentive
          ? `the window is in front but idle (no gesture for ${ATTENTION_WINDOW_MS / 1000} s)`
          : `the window is open on ${window.location.pathname} showing ${ctx.selectedNow() || 'the list'}`;
    console.log(`[NOTIF] Inbound in ${conversationKey} while ${away} - asking.`);
    const preview = getPreviewText(parseEnvelope(content));
    const notificationBody = preview || m.notif_new_message();
    // The sender's name is ASKED for, not just read: see `resolveNotificationSenderName`. Their
    // nickname in THIS conversation wins (owner, 2026-11-14), so the key goes with it.
    void resolveNotificationSenderName(senderId, conversationKey, convo)
      // THE NAME IS ON DISK BEFORE THE NATIVE BUILDER READS IT. Resolving the sender notes the name
      // for `display_names.json`, whose write follows at the end of the task; the Android builder
      // reads that FILE to name a salon's speaker, so posting first raced the write and a proven
      // author could read "Quelqu'un". The nicknames copy (`conversation_nicknames.json`) is read
      // there too, so both are flushed. Each resolves once the write it finds - or the one in
      // flight - is done (or kept after a failure, which it says).
      .then(async (senderName) => {
        await flushNameMirror();
        await flushNicknameMirror();
        return senderName;
      })
      .then((senderName) => {
        return ctx.sendSystemNotification(
          senderName,
          notificationBody,
          conversationKey,
          mentionsMe,
          {
            // ON ANDROID THIS IS THE CALL, not an enrichment of it: the frame no longer builds its own
            // plain notification, it asks the native builder for the SAME one a push would raise. See
            // `nativeNotification.ts` for the pair of notifications this replaced.
            conversationId: conversationKey,
            senderId,
            senderName,
            groupName: notificationGroupName(
              convo.conversationType,
              convo.contactName,
              convo.name,
              notificationGroupTitle(convo, ctx.userId),
              ctx.userId
            ),
            isGroup: notificationIsGroup(convo.conversationType),
            body: notificationBody,
            mentionsMe,
            sentAt,
            serverAt: serverAt ?? 0,
            covers,
            announced,
            authorProven,
          },
          // ASKED AGAIN AT THE POST, ON THE LIVE SELECTION (reviews of #3985): the awaits above let
          // the app come back in front, or the reader move to another conversation, after the
          // decision - and `ctx.selectedContact` is a snapshot from before them. The poster runs this
          // as its LAST synchronous step, after its own awaits (`readerNowSees`).
          () => !canSeeArrivalNow(conversationKey, ctx.selectedNow())
        );
      });
  }

  /**
   * THE FRAME TRIGGER OF A REACTION TO ONE OF MY MESSAGES - the second trigger a message has always
   * had (`notifyInbound`) and a reaction had not, so a reaction landing while the app was open on any
   * other screen notified nobody (owner, 2026-11-17). Called for every reaction frame applied, DM,
   * group or salon; the decision is `reactionNotification.ts`, whose matrix is asserted beside it.
   *
   * NEVER A LOSS, NEVER A DOUBLE: this trigger does not ask whether the app is in front - a flag read
   * now and a push gate read when the push lands can disagree, and their disagreement lost the
   * reaction (review of #3792, round 2). It posts whenever the conversation is off screen, and the
   * reaction's own identity makes its post and the push's ONE notification (`reactionNotification.ts`).
   * Only for a LIVE frame: a catch-up on resume may carry a reaction already announced and dismissed.
   */
  /** Whether the once-per-session line of an `unattributed` reaction has been said. */
  let unattributedSaid = false;

  function notifyInboundReaction(
    reaction: InboundReaction,
    ctx: MessagingContext,
    /** On a re-entry, the account the decision was parked under (`settingsReadyFor`). */
    parkedAccount?: string
  ): void {
    const key = reaction.conversationKey;
    const tag = `${reaction.messageId.slice(0, 8)} in ${key.slice(0, 16)}`;
    const verdict = inboundReactionVerdict(reaction, ctx.userId);
    // The ordinary frame - a reaction to someone else's message - is said nowhere: a salon of two
    // hundred would print a line per heart. A reaction to MINE that is not news is said.
    if (verdict.kind === 'not-mine') return;
    if (verdict.kind === 'unattributed') {
      // ONCE PER SESSION, NOT PER HEART: until its reactor updates, every reaction in a salon this
      // device never drew reads this way, mine or not. The one line names the cause and the cure.
      if (!unattributedSaid) {
        unattributedSaid = true;
        console.warn(
          `[NOTIF] Reaction ${tag} - ${verdict.why}: such a reaction to my message is left to the push alone (said once this session).`
        );
      }
      return;
    }
    if (verdict.kind === 'unresolved') {
      // A LOSS, SAID AS ONE: if this was a reaction to my message, the push was dropped in front
      // and nothing else announces it.
      console.warn(
        `[NOTIF] Reaction ${tag} - ${verdict.why}: whether it is to my message is unknown, so nothing is raised.`
      );
      return;
    }
    if (verdict.kind === 'refused') {
      console.log(`[NOTIF] Reaction to my message ${tag} - ${verdict.why}; nothing raised.`);
      return;
    }
    if (typeof document === 'undefined') return;
    // The switch and the level below are read on this account's best set (`settingsReadyFor`).
    if (
      !settingsReadyFor(`Reaction to my message ${tag}`, parkedAccount, (account) =>
        notifyInboundReaction(reaction, ctx, account)
      )
    ) {
      return;
    }
    const convo = ctx.conversations.get(key);
    const isSalon = key.startsWith('channel_');
    const refusal = reactionTriggerRefusal({
      // THE MESSAGE PATH'S OWN PREDICATE, shared and never re-derived: a reaction never announces
      // louder than a message would in the same place (`ReactionTriggerFacts.arrivalSeen`).
      arrivalSeen: canSeeArrival(ctx, key),
      // A phone has a reaction push that may draw it too; web and desktop have none.
      pushMayDraw: isMobileTauriRuntime(),
      at: reaction.at,
      reactionsAllowed: notificationPreferences.pushAllowed('reactions'),
      // A salon's level is not the server's to apply to a reaction, so neither is it this trigger's
      // (`ReactionTriggerFacts.level`); a private conversation's is read by its MLS group id.
      level: isSalon ? undefined : notificationPreferences.groupLevel(convo?.id ?? key),
    });
    if (refusal) {
      console.log(`[NOTIF] Reaction to my message ${tag} - ${refusal}; nothing raised.`);
      return;
    }
    if (!ctx.sendReactionNotification) {
      console.error(
        `[NOTIF] Reaction to my message ${tag} is owed a notification and this context has no poster for it.`
      );
      return;
    }
    const send = ctx.sendReactionNotification;
    console.log(
      `[NOTIF] Reaction to my message ${tag} while the app is open on ${window.location.pathname} showing ${ctx.selectedNow() || 'the list'} - asking.`
    );
    void resolveNotificationSenderName(
      reaction.reactorId,
      key,
      convo ?? { name: '', contactName: '', conversationType: isSalon ? 'channel' : undefined }
    )
      .then(async (actorName) => {
        // The native builder looks the actor's nickname up in the mirrors, which this resolution
        // feeds: on disk before the post, as for a message (`notifyInbound`).
        await flushNameMirror();
        await flushNicknameMirror();
        return actorName;
      })
      .then((actorName) => {
        return send(
          {
            conversationId: key,
            messageId: reaction.messageId,
            actorId: reaction.reactorId,
            actorName,
            emoji: reaction.emoji,
            ...reactionConversationKind(
              isSalon,
              convo?.conversationType,
              convo
                ? notificationGroupName(
                    convo.conversationType,
                    convo.contactName,
                    convo.name,
                    notificationGroupTitle(convo, ctx.userId),
                    ctx.userId
                  )
                : ''
            ),
            at: reaction.at,
          },
          // The live re-ask, as for a message (`notifyInbound`).
          () => !canSeeArrivalNow(key, ctx.selectedNow())
        );
      })
      .catch((e: unknown) =>
        console.error(`[NOTIF] Reaction to my message ${tag} was not raised: ${String(e)}`)
      );
  }

  /**
   * What `sendChatMessage` needs from this composable: the echo writer and the one that moves a salon
   * echo along. One place, so the composer, a forward and a retry cannot disagree on either.
   */
  /** {@link confirmSelfRow} for a write: a group not held yet is refused too, and a demotion is saved. */
  function confirmSelfStrict(
    ctx: MessagingContext,
    key: string,
    onRefused?: (why: 'not_held' | 'unreadable' | 'foreign') => void
  ): Promise<boolean> {
    return confirmSelfRow(ctx.conversations, key, ctx.ensureMls(), ctx.userId, {
      strict: true,
      onRefused,
      persist: async (k) => {
        const row = ctx.conversations.get(k);
        if (row && ctx.storage) {
          await ctx.storage.saveConversation(toConversationMeta(k, row, ctx.userId));
        }
      },
    });
  }

  function makeSendDeps(ctx: MessagingContext, convo: Conversation): SendMessageDeps {
    return {
      userId: ctx.userId,
      conversation: convo,
      addMessageToChat: (sid: string, content: string, contactName: string, options?: any) =>
        addMessageToChat(sid, content, contactName, ctx, options),
      patchSalonEcho: (key, id, change) =>
        void applySalonEchoChange(ctx.conversations, key, id, change, ctx.log),
      log: ctx.log,
      onChannelWriteRefused: ctx.onChannelWriteRefused,
      ...(convo.conversationType === 'self'
        ? {
            confirmSelf: () => confirmSelfStrict(ctx, convo.id),
          }
        : {}),
    };
  }

  /**
   * What a salon attachment's upload needs from this composable (`salonAttachmentSend.ts`): the
   * gate, the token-bearing upload, the echo writers and the banner of the conversation the send was
   * made in. One place, built at the tap.
   */
  function salonAttachmentDeps(
    ctx: MessagingContext,
    conversationKey: string,
    convo: Conversation,
    messageId: string,
    dimensions: { width?: number; height?: number },
    /** A CanaReel (reels-in-chat RC-8): uploaded as `chat-reel`, its raw take prepared first, its file declared. */
    reel = false
  ): SalonAttachmentDeps {
    const channelId = conversationKey.replace(/^channel_/, '');
    return {
      gate: async () => {
        const reading = readSalonSendGate(channelId);
        if (reading.kind !== 'wait') return reading;
        ctx.log(
          `[MEDIA] ${messageId.slice(0, 8)}… HELD: salon ${channelId.slice(0, 8)}… is not loaded on this device yet`
        );
        return whenSalonSendable(channelId);
      },
      upload: async (file, transport, resume) => {
        // A CANAREEL IS A `chat-reel` AND ALWAYS RESUMABLE (as a DM's take is): swept by age, counted
        // against the member's chat-reel budget, and a cut or a kill sends only the parts the server lacks.
        if (reel) {
          return mediaService.uploadQueuedAttachment(
            new Uint8Array(await file.arrayBuffer()),
            { mimeType: file.type, fileName: file.name },
            getToken,
            dimensions,
            'chat-reel',
            resume,
            transport
          );
        }
        // A FILE OVER ONE REQUEST BODY GOES THROUGH A RESUMABLE SESSION, as a DM attachment does
        // (`MediaService.uploadQueuedAttachment`): a cut, a stall or a kill sends only the parts the
        // server lacks, never the whole file from byte 0. The route is decided from the size alone,
        // so a small file is not read into memory first and keeps its single POST.
        if (resumableEncodingFor(file.size, file.type)) {
          const bytes = new Uint8Array(await file.arrayBuffer());
          return mediaService.uploadQueuedAttachment(
            bytes,
            { mimeType: file.type, fileName: file.name },
            getToken,
            dimensions,
            'ephemeral',
            resume,
            transport
          );
        }
        // `getToken` is the one owner of the access token: it knows the real expiry and renews it,
        // as the DM outbox does. No copy is kept on the context.
        const authToken = await getToken();
        return mediaService.encryptAndUpload(file, authToken, dimensions, 'ephemeral', transport);
      },
      release: async (uploadId, why) => {
        await releaseUploadDurably(
          ctx.userId,
          uploadId,
          why,
          (id, reason) => mediaService.releaseResumableUpload(id, getToken, reason),
          ctx.log
        );
      },
      showContent: (content) =>
        void applySalonEchoChange(
          ctx.conversations,
          conversationKey,
          messageId,
          { kind: 'content', content },
          ctx.log
        ),
      deliver: (payload, reelMediaId) =>
        deliverSalonAttachment(
          messageId,
          conversationKey,
          payload,
          makeSendDeps(ctx, convo),
          reelMediaId
        ),
      ...(reel ? { prepareReel: prepareSalonReel } : {}),
      withdraw: () => {
        const current = ctx.conversations.get(conversationKey);
        if (!current) return;
        ctx.conversations.set(conversationKey, {
          ...current,
          messages: current.messages.filter((m) => !(m.id === messageId && m.awaitingServerId)),
        });
      },
      refused: (sentence) => {
        // A held upload may be refused long after the tap: the banner is the conversation's own.
        if (ctx.selectedNow() === conversationKey) ctx.setSendError(sentence);
        else
          ctx.log(`[MEDIA] ${messageId.slice(0, 8)}… refusal not shown: the conversation changed`);
      },
      notKept: (quota) => {
        showToast(
          quota ? m.chat_salon_attachment_not_kept_quota() : m.chat_salon_attachment_not_kept(),
          'error'
        );
      },
      isOffline: () => connectivity.isOffline,
      describe: (failure) =>
        failure.kind === 'gate'
          ? salonGateRefusalMessage(failure.reason)
          : (describeApiRefusal(failure.status, m.chat_media_action_send()) ??
            m.chat_media_send_error_generic()),
      log: ctx.log,
    };
  }

  /**
   * Retries a salon message whose send was refused (the "Reessayer" of its row). The refusal is
   * shown on the same banner the first attempt used; the row itself carries the state.
   */
  async function retrySend(ctx: MessagingContext, messageId: string): Promise<void> {
    const key = ctx.selectedContact;
    const convo = key ? ctx.conversations.get(key) : undefined;
    if (!key || !convo) return;
    ctx.setSendError('');
    const refusal = await retrySalonSend(messageId, makeSendDeps(ctx, convo));
    if (!refusal) return;
    // A retry may wait for its salon to load: the banner goes to the conversation still on screen.
    if (ctx.selectedNow() === key) ctx.setSendError(refusal);
    else ctx.log(`[SEND] retry refusal not shown: the conversation changed (${refusal})`);
  }

  /**
   * Creates a community poll in the selected salon: drawn at once as a pending row and sent through
   * the salon send machinery, so a poll made with the link down is queued, not refused
   * (`queueSalonPoll`). Throws only when no row could be drawn - the composer keeps its draft and
   * says so; any other refusal is the row's own failed state and its banner.
   */
  async function sendPoll(ctx: MessagingContext, draft: ChannelPollDraft): Promise<void> {
    const key = ctx.selectedContact;
    const convo = key ? ctx.conversations.get(key) : undefined;
    if (!key || !convo) {
      ctx.log(`[SEND] poll not queued: no open salon (${key ?? 'none'})`);
      throw new Error('no salon open for the poll');
    }
    const outcome = await queueSalonPoll(draft, key, makeSendDeps(ctx, convo), convo.name);
    if (!outcome.echoed) throw new Error('the poll row could not be drawn');
    if (outcome.refusal && ctx.selectedNow() === key) ctx.setSendError(outcome.refusal);
  }

  /**
   * Sends again the salon messages a past page life left unanswered (WP-OFF-3): every salon's when
   * `conversationKey` is null (the session is up), one salon's when it was just opened. Each echo is
   * drawn in its own conversation, looked up when its salon is sendable. Returns the texts written
   * before the ledger kept enough to rebuild them, for the caller to hand back to the composer.
   */
  async function resumeUnsentSends(
    ctx: MessagingContext,
    conversationKey: string | null
  ): Promise<UnsentSalonText[]> {
    // BEFORE the orphans are read: a take the `localStorage` ledger lost to a kill is put back from
    // the blob store that committed it strictly (RC-8 step 4), or the resume would never see it.
    await restoreSalonTakesFromBlobStore(ctx.userId, ctx.log);
    return resumeUnsentSalonSends(
      ctx.userId,
      (key) => {
        const convo = ctx.conversations.get(key);
        return convo ? makeSendDeps(ctx, convo) : null;
      },
      conversationKey,
      (entry) => resumeSalonAttachment(ctx, entry)
    );
  }

  /**
   * Draws again, and uploads again from the file kept on the device, a salon attachment a past page
   * life left in the ledger (`salonAttachmentBlob.ts`). Returns false when its salon has no
   * conversation or the row could not be drawn: the entry stays for the salon's next opening. A file
   * that is no longer on the device cannot be sent - the entry is dropped and the member told.
   */
  async function resumeSalonAttachment(
    ctx: MessagingContext,
    entry: UnsentSalonText & {
      sentAt: number;
      attachment: NonNullable<UnsentSalonText['attachment']>;
    }
  ): Promise<boolean> {
    const { messageId, conversationKey, sentAt, attachment } = entry;
    const id = messageId.slice(0, 8);
    const convo = ctx.conversations.get(conversationKey);
    if (!convo) return false;
    let file: File;
    try {
      file = await readSalonAttachment(
        ctx.userId,
        attachment.blobId ?? messageId,
        attachment.blobKeyB64,
        attachment.media
      );
    } catch (error) {
      // ONLY A FILE PROVEN GONE OR UNREADABLE IS DROPPED. Any other failure (the store busy, a
      // transient IndexedDB error) says nothing about the bytes: the entry stays for the next opening.
      if (!(error instanceof OutboxBlobMissingError || error instanceof OutboxBlobCorruptError)) {
        console.warn(
          `[MEDIA] salon attachment ${id}… not resumed: its file could not be read now, entry kept:`,
          error
        );
        return false;
      }
      console.error(
        `[MEDIA] salon attachment ${id}… of a past page life DROPPED: its file is no longer on this device:`,
        error
      );
      clearUnsentSalonText(ctx.userId, messageId);
      // The entry may carry the upload session a past page life opened: nothing will finish it, so
      // it goes back to the server now (durably) instead of waiting for its 24 h sweep.
      const orphan = attachment.media.upload?.uploadId;
      if (orphan) {
        ctx.log(`[MEDIA] salon attachment ${id}… releasing the upload session of its lost file`);
        void releaseUploadDurably(
          ctx.userId,
          orphan,
          'the file of a salon attachment is gone',
          (uploadId, reason) => mediaService.releaseResumableUpload(uploadId, getToken, reason),
          ctx.log
        );
      }
      showToast(m.chat_salon_attachment_lost(), 'error');
      return true;
    }
    const echoReply = entry.replyTo
      ? { id: entry.replyTo.id, senderId: entry.replyTo.senderId, content: entry.replyTo.preview }
      : undefined;
    await addMessageToChat(
      ctx.userId,
      mediaPlaceholder(attachment.media, echoReply),
      conversationKey,
      ctx,
      {
        messageId,
        status: 'pending',
        timestamp: new SvelteDate(sentAt),
        skipDbSave: true,
        salonEcho: true,
        ...(echoReply ? { replyTo: echoReply } : {}),
      }
    );
    if (!ctx.conversations.get(conversationKey)?.messages.some((row) => row.id === messageId)) {
      console.warn(
        `[MEDIA] salon attachment ${id}… not resumed: its row could not be drawn - kept`
      );
      return false;
    }
    ctx.log(
      `[MEDIA] salon attachment ${id}… of a past page life drawn again, uploaded from the kept file`
    );
    startSalonAttachment({
      generation: signOutGeneration(),
      messageId,
      conversationKey,
      sentAt,
      file,
      media: attachment.media,
      replyTo: entry.replyTo,
      deps: salonAttachmentDeps(
        ctx,
        conversationKey,
        convo,
        messageId,
        { width: attachment.media.width, height: attachment.media.height },
        attachment.media.intent === 'reel-message'
      ),
      userId: ctx.userId,
      alreadyKept: true,
      ...(attachment.blobId ? { blobId: attachment.blobId } : {}),
    });
    return true;
  }

  /** Drops a failed salon message the member gave up on: its registration and its row. */
  function discardSend(ctx: MessagingContext, messageId: string): void {
    const key = ctx.selectedContact;
    const convo = key ? ctx.conversations.get(key) : undefined;
    if (!key || !convo) return;
    discardSalonSend(messageId, ctx.userId);
    ctx.conversations.set(key, {
      ...convo,
      messages: convo.messages.filter((m) => !(m.id === messageId && m.awaitingServerId)),
    });
    ctx.log(`[SEND] salon message ${messageId.slice(0, 8)}... discarded by its author`);
  }

  /**
   * Takes an UNCONFIRMED salon message back: its row goes, and its text is returned for the composer
   * (the caller restores it as WP-OFF-1 does). `null` when nothing is registered under the id.
   */
  function takeBackSend(ctx: MessagingContext, messageId: string): string | null {
    const key = ctx.selectedContact;
    const convo = key ? ctx.conversations.get(key) : undefined;
    if (!key || !convo) return null;
    const text = takeBackSalonSend(messageId, ctx.userId);
    if (text === null) {
      ctx.log(`[SEND] take back ${messageId.slice(0, 8)}...: no salon send registered`);
      return null;
    }
    ctx.conversations.set(key, {
      ...convo,
      messages: convo.messages.filter((m) => !(m.id === messageId && m.awaitingServerId)),
    });
    ctx.log(
      `[SEND] unconfirmed salon message ${messageId.slice(0, 8)}... put back in the composer`
    );
    return text;
  }

  /**
   * Replays the orphans buffered for `convoKey`, which has just entered the map (a Welcome).
   *
   * THE REPLAY IS A STEP OF THE STORE CHAIN ({@link bufferedRowsStored}), so a checkpoint's hold
   * taken meanwhile - the Welcome's own `persistNow` is the next thing it does - resolves only once
   * these adds returned: each stored by the live path (a hold is taken), or buffered into the window
   * the hold's own step stores next. It used to run beside the chain, so that export could claim a
   * framed orphan's advance while its row was still being written.
   *
   * THE ENTRIES ARE TAKEN IN THE STEP, NOT AT THE CALL (review of #3887): taken at the call, a framed
   * one was in no ledger until its turn came - a re-ack read in between acknowledged its frame. Its
   * framed entries go through the one settle every store runs ({@link settleFramedOrphans}, which
   * counts their frames until the write landed); the step replays only the unframed ones. Never
   * rejects: each add's failure is its own (`addMessageToChat` keeps a framed one that threw) and is
   * said here.
   */
  function drainOrphanMessages(convoKey: string, ctx: MessagingContext): void {
    const normalized = convoKey.toLowerCase();
    const waiting = orphanBuffer.get(normalized)?.length ?? 0;
    if (waiting === 0) return;
    console.log(`[ORPHAN] Draining ${waiting} buffered message(s) for "${normalized}"`);
    const step = bufferedRowsStored.then(async (): Promise<boolean> => {
      await settleFramedOrphans(ctx, 'drain');
      const entries = orphanBuffer.get(normalized) ?? [];
      const unframed = entries.filter((entry) => !entry.options.frameId);
      const framed = entries.filter((entry) => entry.options.frameId);
      if (framed.length > 0) orphanBuffer.set(normalized, framed);
      else orphanBuffer.delete(normalized);
      const replays = await Promise.allSettled(
        unframed.map((msg) =>
          addMessageToChat(msg.senderId, msg.content, msg.contactName, ctx, msg.options)
        )
      );
      const failed = replays.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failed.length > 0) {
        console.error(
          `[ORPHAN] ${failed.length} of ${unframed.length} replayed message(s) of "${normalized}" failed; first cause:`,
          failed[0].reason
        );
      }
      return unframed.some((msg) => msg.ownSend);
    });
    bufferedRowsStored = step.catch((e: unknown) => {
      console.error(`[ORPHAN] the replay of "${normalized}" threw:`, e);
    });
    // AN OWN SEND'S STATUS IS READ FROM THE DURABLE QUEUE ONCE ITS ROW IS BACK, as at a reload: a
    // row still queued is `pending`, one the queue is done with is not. Its tap-time `pending` was
    // dropped at the buffering, so it can no longer outlive the send (re-review of #2874). OUTSIDE
    // the chain: a queue read is nothing a checkpoint waits for.
    void step
      .then((ownSends) => (ownSends ? applyOutboxPendingStatuses() : undefined))
      .catch((e: unknown) =>
        console.error(`[ORPHAN] queued statuses not re-applied for "${normalized}":`, e)
      );
  }

  /**
   * WHO SENT A MESSAGE TO THE ORPHAN BUFFER, for its line: the one fact that says whether a ratchet
   * advance stands behind the row (a decrypted frame, named by its queued id) or not (every other
   * writer). Derived from what the add carries, so no caller has to remember to say it.
   */
  function orphanSource(
    senderId: string,
    ctx: MessagingContext,
    options: AddMessageToChatOptions
  ): string {
    if (options.frameId) return `decrypted frame ${options.frameId}`;
    if (options.outboxEntry) return 'own send';
    if (options.soleWriter) return 'own notice';
    if (options.isFcmPreview) return 'push preview';
    if (options.isSystem || isSystemSender(senderId)) return 'local notice';
    if (isOwnMessage(senderId, ctx.userId)) return 'own message';
    return 'unframed message';
  }

  /**
   * Keeps a message whose conversation is not in the map yet, for `drainOrphanMessages` to replay -
   * or, FRAMED (decrypted from a queued frame), for the next store to settle ({@link settleFramedOrphans}).
   *
   * NEVER WITH ITS OUTBOX ENTRY (review of #2874). The replay goes back through `addMessageToChat`,
   * and an entry carried along would be written - and so SENT - a second time by
   * `saveMessageWithOutboxEntry`, long after the queue had already sent it from its own row. The
   * buffer keeps the message; the queue alone owns the send. `onPairWritten` goes with the entry:
   * the pair it reports was not written here, and a late call would tell the caller it had been.
   */
  function bufferOrphan(
    normalized: string,
    senderId: string,
    content: string,
    contactName: string,
    options: AddMessageToChatOptions & { skipDbSave?: boolean }
  ): void {
    // THE STATUS GOES WITH THE ENTRY: `pending` was true at the tap and says nothing at the replay,
    // which may come after the queue sent it. The replay asks the queue instead (`drainOrphanMessages`).
    const { outboxEntry, onPairWritten: _reportOnlyAPairWritten, ...kept } = options;
    if (outboxEntry) {
      console.error(
        `[ADD_MSG] ${outboxEntry.id.slice(0, 8)}… own send into "${normalized}", absent from the map: buffered WITHOUT its outbox entry - the queue sends it from its own row`
      );
    }
    const buffer = orphanBuffer.get(normalized) ?? [];
    // THE CAP BINDS THE UNFRAMED ONLY (review of #3887). A FRAMED orphan is a decrypted message whose
    // generation is spent: refused here, it would be lost with nothing to say it but this line
    // (principle 2). It cannot accumulate either - every store settles it, and every drain window
    // closes with one - so it is always kept.
    const unframedHeld = buffer.filter((entry) => !entry.options.frameId).length;
    if (!options.frameId && unframedHeld >= MAX_ORPHAN_MESSAGES_PER_CONVERSATION) {
      console.warn(
        `[ADD_MSG] orphan buffer of "${normalized}" full (${MAX_ORPHAN_MESSAGES_PER_CONVERSATION} unframed) - message not kept`
      );
      return;
    }
    buffer.push({
      senderId,
      content,
      contactName,
      options: outboxEntry ? { ...kept, status: undefined } : kept,
      ...(outboxEntry ? { ownSend: true } : {}),
    });
    orphanBuffer.set(normalized, buffer);
  }

  /**
   * Holds `messages` meant for `normalized`, whose conversation is in no map any more, as orphans
   * ({@link bufferOrphan}) - the ONE place a held batch goes when its home is gone. The framed ones
   * are settled by the next store ({@link settleFramedOrphans}): stored where the thread is if it
   * moved or came back, dropped and said only on a real removal ({@link ORPHAN_REMOVERS}). Their
   * frames stay in the unstored ledger until then.
   */
  function orphanHeldMessages(
    normalized: string,
    contactName: string,
    messages: ReadonlyArray<{ senderId: string; content: string } & AddMessageToChatOptions>,
    why: string
  ): void {
    console.warn(
      `[ADD_MSG] conversation "${normalized}" ${why} - ${messages.length} message(s) held as orphans, not stored yet`
    );
    for (const { senderId, content, ...options } of messages) {
      bufferOrphan(normalized, senderId, content, contactName, options);
    }
  }

  /**
   * Shows and stores one message ({@link addMessageToChatOnce}), and KEEPS an inbound message whose
   * add THREW (rows before ratchet, second review of #3851): its frame decrypted, so its generation is
   * spent and the next checkpoint would make that durable - after which the frame the server still
   * holds can never be decrypted again. Kept as a batch that threw (`unstoredBatches`, with its
   * `frameId`), it withholds its frame's ack, the next store runs it again, and every checkpoint is
   * refused while it cannot be written. Rethrown, so the caller still says its dispatch failed.
   * Only a message a queued frame produced is kept: a send's own row is its outbox's to answer for
   * (`MessagePairWriteError`), and a row no frame produced has no ratchet advance behind it.
   */
  async function addMessageToChat(
    senderId: string,
    content: string,
    contactName: string,
    ctx: MessagingContext,
    options: AddMessageToChatOptions & { skipDbSave?: boolean } = {}
  ) {
    try {
      await addMessageToChatOnce(senderId, content, contactName, ctx, options);
    } catch (e) {
      if (options.frameId && !options.outboxEntry) {
        keepThrownBatch(
          ctx,
          contactName.toLowerCase(),
          [{ senderId, content, ...options }],
          'dispatch',
          e
        );
      }
      throw e;
    }
  }

  /** One add, as {@link addMessageToChat} describes; it may throw, and its caller keeps what threw. */
  async function addMessageToChatOnce(
    senderId: string,
    content: string,
    contactName: string,
    ctx: MessagingContext,
    options: AddMessageToChatOptions & { skipDbSave?: boolean } = {}
  ) {
    const normalized = contactName.toLowerCase();
    // A SALON ROW REMOVED LIVE IS NEVER DRAWN AGAIN, whatever path brought it here (`salonRemovals`).
    if (
      isChannelConversationId(normalized) &&
      wasSalonRowRemoved(normalizeMessageId(options.messageId))
    ) {
      console.log(
        `[ADD_MSG] ${String(options.messageId).slice(0, 8)} of ${normalized.slice(0, 16)} was removed live - not drawn`
      );
      return;
    }

    // An OWN message THIS DEVICE COMPOSED is never deferred, and that is a difference in kind rather
    // than a tuning choice (`bulkWindowHolds` says which arrivals wait for the flush - an own message
    // decrypted from a frame, written on this account's other device, is one of them). The bulk
    // buffer exists to stop a large inbound drain re-rendering the list message by message - but MLS
    // gives no echo of your own message, so THIS call is the only writer the sender's copy will ever
    // get, and the buffer used to be discarded without flushing (by a second drain and by
    // `resetMessageCatchupState`, both closed since #4054). The outbox cannot repair it either:
    // `persistSent` looks the message up in `conversations`, which a buffered message never
    // reached, and returns without writing. So a send composed during any
    // drain window died before it was persisted - the receiver had it and the sender lost it at the
    // next load (WP-ECHO-1). It also explains why the OFFLINE path was always correct: offline there
    // is no inbound drain, so the echo took the live path. One extra item costs nothing to render.
    // The acting device's own visible notice is the same case under a `system` sender
    // (`soleWriter`): nothing echoes it either, so the buffer would be its only copy.
    // AND NOTHING IS BUFFERED WHILE A CHECKPOINT WAITS FOR THE BUFFER'S ROWS
    // (`holdRowsForCheckpoint`): this message's ratchet advance may be in the state it exports, so
    // its row is stored now, by the live path below.
    if (
      bulkIngestActive() &&
      checkpointsHoldingRows === 0 &&
      bulkWindowHolds({
        own: isOwnMessage(senderId, ctx.userId),
        framed: options.frameId !== undefined && !options.outboxEntry,
        soleWriter: options.soleWriter === true,
      })
    ) {
      const convo = ctx.conversations.get(normalized);
      if (!convo) {
        console.warn(
          `[ADD_MSG] conversation "${normalized}" introuvable (bulk) - orphan buffered, source: ${orphanSource(senderId, ctx, options)}`
        );
        bufferOrphan(normalized, senderId, content, contactName, options);
        return;
      }
      const id = normalizeMessageId(options.messageId) ?? crypto.randomUUID();
      const existing = bulkIngestBuffer.get(normalized) ?? [];
      const held = convo.messages.find((m) => m.id === id);
      /**
       * **AN UPGRADE IS NOT A DUPLICATE, AND CALLING IT ONE COSTS THE MESSAGE FOR EVER.**
       *
       * The row this envelope meets may be the FCM notification's caption, put in memory a few
       * hundred milliseconds earlier by `mergeFcmMessagesIntoConversations` - the same id, and
       * deliberately so. The live path below asks `shouldUpgradeMessage` and replaces it; this one
       * only asked whether the id was known, so on every launch where the push preview landed
       * BEFORE the drain reached the frame, the envelope was dropped here as a duplicate. The
       * handler then returned `true`, the frame was acknowledged, and the server deleted the only
       * copy: the bubble reads the caption for good, and nothing can ever repair it.
       *
       * Measured on the Mi 9T, 2026-09-23 (`archive/photoprev.mjs --mode restored`): preview
       * injected at 04:51:34, `[ADD_MSG] Duplicate ignored during a bulk ingest id=57187590` at
       * 04:51:44, `messageCallback → true` in the same millisecond. It is the user's 2026-09-22
       * report, reproduced.
       *
       * **AND THE UPGRADE WAITS FOR THE FLUSH LIKE ANY OTHER ARRIVAL** (2026-11-24). It used to fall
       * through to the live path ("an upgrade adds no row"), which cost a store read, a store write
       * and a render PER PREVIEW: a catch-up of a conversation whose messages had all been notified
       * upgraded them one by one under the open pane (34 of them at ~80 ms on the owner's Android).
       * `batchAddMessages` upgrades a shown preview and writes it by compare-and-set as the live
       * path does, and the frame's ack waits for the close's store (rows before ratchet), so the
       * repair above no longer depends on doing it now. A second copy of the same id in the buffer
       * is still a duplicate.
       */
      const upgrades = held !== undefined && shouldUpgradeMessage(held, content);
      if (existing.some((m) => m.messageId === id) || (held !== undefined && !upgrades)) {
        // A duplicate is ordinary and this is not an accusation - but it is the FIRST of two silent
        // returns on the only path an inbound message can take, and between them they can absorb a
        // message without leaving anything behind. A card that never appeared has to be explainable
        // from a log, and "we already had it" is one of the explanations.
        console.log(`[ADD_MSG] Duplicate ignored during a bulk ingest id=${id}`);
        return;
      }
      existing.push({
        senderId,
        content,
        ...options,
        messageId: id,
        ingestSequence: options.ingestSequence ?? bulkIngestSeq++,
      });
      bulkIngestBuffer.set(normalized, existing);
      raiseOverlayIfWorthAnnouncing();
      return;
    }

    const convo = ctx.conversations.get(normalized);
    if (!convo) {
      console.warn(
        `[ADD_MSG] conversation "${normalized}" introuvable (live) - orphan buffered, source: ${orphanSource(senderId, ctx, options)}`
      );
      bufferOrphan(normalized, senderId, content, contactName, options);
      return;
    }

    const isOwn = isOwnMessage(senderId, ctx.userId);
    // ONE BELIEF, ONE DERIVATION - and this is the seam that MATERIALISES the row, so it is derived
    // here rather than trusted from the caller. `isSystemSender`'s own docblock says why: a writer
    // that sets the sender without the flag produces a notice rendered as an ORDINARY BUBBLE
    // labelled "Utilisateur", because no display name resolves for the sentinel. The `history_bundle`
    // is exactly that writer - `serializeForBundle` carries reactions, tombstones and the edit
    // instant, and has never carried this flag - and the 2026-09-14 fix derived it in the REPLAY's
    // `pushPendingMessage` only, leaving the LIVE bundle merge restating it here. Both halves of one
    // invariant, one of them held.
    //
    // AND THE RENDER IS THE SMALLEST OF THE THREE THINGS IT DECIDES. The same flag gates the unread
    // badge, the arrival tone and the OS notification below, so a notice arriving through a bundle
    // rang a phone and raised a count for a line nobody sent.
    const isSystem = options.isSystem === true || isSystemSender(senderId);
    // One arriving message, so one scan: building an index here would cost the same walk and throw
    // it away. The batch path below is the one that had to change.
    const resolvedTimestamp = resolveMessageTimestamp(
      options,
      (id) => convo.messages.find((m) => m.id === id),
      isOwn
    );
    const newMsg: ChatMessage = {
      id: normalizeMessageId(options.messageId) ?? crypto.randomUUID(),
      senderId: senderId.toLowerCase(),
      content,
      timestamp: new SvelteDate(resolvedTimestamp),
      isOwn,
      replyTo: options.replyTo,
      isSystem,
      status: options.status,
      isFcmPreview: options.isFcmPreview,
      serverTimestamp: options.serverTimestamp,
      ...(options.salonEcho ? { awaitingServerId: true } : {}),
      ...(options.restoredUnverified ? { restoredUnverified: true } : {}),
      ...(options.everyoneVouched === true ? { everyoneVouched: true } : {}),
    };
    // The author's signature and the unverified marker live in the STORED row only (sealed), so
    // every write of this message below carries them.
    const proofFields = {
      ...(options.authorship ? { authorship: options.authorship } : {}),
      ...(options.restoredUnverified ? { restoredUnverified: true } : {}),
      ...(options.deviceLocal ? { deviceLocal: true } : {}),
    };

    const dupIdx = convo.messages.findIndex((m) => m.id === newMsg.id);
    if (dupIdx !== -1) {
      const existing = convo.messages[dupIdx];
      if (shouldUpgradeMessage(existing, content)) {
        // A shown PREVIEW may have met a mutation before it: what is pending lands with the body.
        const settled = await settleWithPending(
          ctx,
          normalized,
          mergeMessageUpgrade(existing, newMsg)
        );
        const upgraded = settled.message;
        // THE CONVERSATION IS READ AGAIN AFTER THE AWAIT. `convo` is the map's value from before
        // `settleWithPending`'s store read, and a notification-tap open draws the stored page in
        // that gap (`renderStoredPage`): writing the old snapshot back put the thread back to the
        // preview rows alone (useMessaging.upgradeSnapshot.svelte.test.ts).
        const current = ctx.conversations.get(normalized);
        // AND SO IS THE ROW. The stored page may have replaced the shown preview by its own copy in
        // the same gap: a copy already a body or a tombstone is kept as it is (the store's write
        // below is a compare-and-set that leaves it too), and a copy still a preview takes the body
        // ONTO itself, so what it carried that the shown preview did not - a reaction - survives.
        const currentRow = current?.messages.find((m) => m.id === newMsg.id);
        let shownRow = upgraded;
        if (currentRow && currentRow !== existing) {
          if (!shouldUpgradeMessage(currentRow, content)) {
            console.log(
              `[ADD_MSG] ${newMsg.id.slice(0, 8)} is no longer a preview in memory - the arriving body leaves it as it is`
            );
            shownRow = currentRow;
          } else {
            // The SAME mutations folded onto the row as it stands, never the fields computed against
            // the shown preview: those would replace the copy's reactions with the preview's.
            const onto = mergeMessageUpgrade(currentRow, newMsg);
            const refold =
              settled.consumed.length > 0 ? settleAgainstPending(onto, settled.consumed) : null;
            shownRow = refold?.fields ? settledChatMessage(onto, refold.fields) : onto;
            if (refold?.fields?.reactions) {
              messageReactions.set(normalized, onto.id, refold.fields.reactions);
            }
          }
        }
        if (current) {
          ctx.conversations.set(normalized, {
            ...current,
            messages: insertMessageOrdered(
              current.messages.filter((m) => m.id !== newMsg.id),
              shownRow
            ),
            lastMessageAt: advanceLastMessageAt(current.lastMessageAt, [shownRow]),
          });
        } else {
          console.warn(
            `[ADD_MSG] conversation "${normalized}" left the map during the upgrade of id=${newMsg.id} - only the stored row is rewritten`
          );
        }
        if (ctx.storage && !(options.skipDbSave ?? isChannelConversationId(normalized))) {
          // Folded onto the stored row by compare-and-set (`mergeShownUpgrades`): a reaction that
          // landed on the stored preview meanwhile is kept, and a row no longer a preview is left.
          // THE BATCH'S OWN WRITE (review of #3851): logged and dropped, a failure left the stored
          // row the notification's caption while the frame was acknowledged and its generation
          // spent - kept now, as a new row's is, and its frame's ack waits for it.
          const write: BatchRowWrite = {
            conversationId: normalized,
            upgradeRows: [
              {
                id: upgraded.id,
                conversationId: normalized,
                senderId: upgraded.senderId,
                content: upgraded.content,
                timestamp: upgraded.timestamp.getTime(),
                serverTimestamp: upgraded.serverTimestamp,
                reactions: upgraded.reactions,
                isDeleted: upgraded.isDeleted,
                isEdited: upgraded.isEdited,
                ...(upgraded.editedAt ? { editedAt: upgraded.editedAt.getTime() } : {}),
                // A reel's recorded 410 is this device's own fact (RC-6): kept across the rewrite.
                ...(upgraded.mediaPurgedAt ? { mediaPurgedAt: upgraded.mediaPurgedAt } : {}),
                isFcmPreview: false,
                ...proofFields,
                ...(settled.fields ? settledStoredPatch(settled.fields) : {}),
              },
            ],
            newRows: [],
            // Removed by the write once the upgrade is on disk, as before.
            consumedById: new SvelteMap([[upgraded.id, [...settled.consumed]]]),
            framesByRow: framesByRowOf([{ messageId: upgraded.id, frameId: options.frameId }]),
          };
          const failure = await writeOrKeep(ctx, write);
          if (failure !== null) {
            console.error(
              '[DB] Failed to upgrade message - kept, the next checkpoint stores it first:',
              failure
            );
          }
          await settlePendingFor(pendingDeps(ctx), normalized, [upgraded.id]);
        }
        const updatedConvo = ctx.conversations.get(normalized);
        if (updatedConvo) {
          publishTabMessageUpdate({
            type: 'message_added',
            conversationId: normalized,
            message: shownRow,
            ...(updatedConvo.lastMessageAt !== undefined
              ? { lastMessageAt: updatedConvo.lastMessageAt }
              : {}),
            unreadCount: updatedConvo.unreadCount ?? 0,
            ...(options.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
          });
        }
        // `selected=` pairs it with the pane's `[CHAT_VIEW]` lines, like the batch line's.
        console.log(
          `[ADD_MSG] ✓ Message upgraded: id=${newMsg.id} selected=${ctx.selectedNow() === normalized}`
        );
        return;
      }
      console.log(`[ADD_MSG] Duplicate ignored id=${newMsg.id}`);
      return;
    }

    // NOT SHOWN IS NOT NEW. Memory is a window, so a body it does not show may be a row the store
    // holds - a re-delivery, a bundle restating old history - and writing it would replace that row
    // whole: its tombstone, its edit, its reactions. The store is asked, by the one id. An own
    // message composed here names a fresh id, so nothing can stand or wait under it.
    const persisted =
      ctx.storage !== null && !(options.skipDbSave ?? isChannelConversationId(normalized));
    const arriving = persisted && !options.outboxEntry;
    let settled: Settled = { message: newMsg, fields: null, consumed: [] };
    if (arriving) {
      const stored = await storedRowsFor(ctx, normalized, [newMsg.id]);
      const verdict = storedBodyVerdict(stored, newMsg.id, content, newMsg.serverTimestamp);
      if (verdict.kind !== 'new') {
        await settleStoredBodies(
          [verdict],
          normalized,
          ctx,
          framesByRowOf([{ messageId: newMsg.id, frameId: options.frameId }])
        );
        return;
      }
      // What reached this device before the body - its author's deletion or edit, everyone's
      // reactions - lands WITH it, so the screen and the store never hold the body without it.
      settled = await settleWithPending(ctx, normalized, newMsg);
      Object.assign(newMsg, settled.message);
    }

    // SHOWN NOW, COUNTED LATER. The unread count is the arrival verdict's, and the verdict is taken
    // after the row's writes (`takeArrivalVerdict`, below): rendered here, the message keeps the
    // count it found until then.
    //
    // ONTO THE ROW AS IT IS NOW, NOT AS IT WAS AT ENTRY, as the batch path and the upgrade above do.
    // `convo` was read before the store read and `settleWithPending`, and this path is not serialized
    // per conversation: the MLS drain applies one frame at a time, but a send, an own notice, a call
    // or device notice and the outbox's lines call `addMessageToChat` outside it. Spreading the entry
    // copy erased whatever such a writer showed in the gap - an own message just sent, its unread
    // count - from memory.
    //
    // AND WHAT THE ENTRY DECIDED IS DECIDED AGAIN WHEN THE GAP CHANGED IT (review of #3988). Two
    // facts read at entry can be false now: the conversation is in the map (it may have been
    // removed - storing the row then would resurrect a deleted conversation's rows), and this id is
    // not shown (another writer may have shown it - a preview to upgrade, a body or a tombstone to
    // leave). Either way this add is not a NEW arrival any more, so it runs none of the effects
    // below (no second count, tone or banner): it re-enters, and the entry-time branches answer -
    // the orphan buffer for a missing conversation, the duplicate/upgrade branch for a shown id.
    // The re-entry cannot reach this point again: both of those branches return, and nothing is
    // awaited between this read and the re-entry's.
    const shownNow = ctx.conversations.get(normalized);
    if (!shownNow || shownNow.messages.some((m) => m.id === newMsg.id)) {
      if (!shownNow) {
        console.warn(
          `[ADD_MSG] conversation "${normalized}" left the map during the store read of id=${newMsg.id} - decided again (orphan buffer), not stored`
        );
      } else {
        console.log(
          `[ADD_MSG] id=${newMsg.id} was shown by another writer during the store read - decided again as a shown row (upgrade or duplicate)`
        );
      }
      return addMessageToChatOnce(senderId, content, contactName, ctx, options);
    }
    ctx.conversations.set(normalized, {
      ...shownNow,
      messages: insertMessageOrdered(shownNow.messages, newMsg),
      lastMessageAt: advanceLastMessageAt(shownNow.lastMessageAt, [newMsg]),
    });
    console.log(`[ADD_MSG] ✓ Message added: id=${newMsg.id} ${clockGapNote(newMsg)}`);

    // ONE ARRIVAL VERDICT, AFTER THE LAST AWAIT BEFORE THE EFFECTS (review of #3985). It was taken
    // here, before the row's writes, while the tone and the notification asked again after them: a
    // reader who backed out of A during the write got the message counted read on arrival (no
    // unread, and for a salon the read signal that clears the banners on their other devices) AND a
    // banner on this one. Taken once, after the writes, it is handed to all four effects - the read
    // on arrival, the read signal, the tone and the notification decision - so they cannot disagree.
    // READ ON ARRIVAL ONLY WHERE THE READER IS READING: the bare selection stays true after they walk
    // to another route or put the window away, which counted a message nobody saw as read. LIVE: the
    // selection of this instant (`ctx.selectedNow()`), with the app-in-front fact.
    const takeArrivalVerdict = (): ArrivalVerdict & { unreadCount: number } => {
      const verdict = arrivalVerdictNow(normalized, ctx.selectedNow());
      const shown = ctx.conversations.get(normalized);
      const row = shown ?? convo;
      // The same question the batch path asks, which until 2026-08-30 it did not: this one forgot
      // the watermark AND counted system messages, so a replayed frame taking the single path could
      // still raise a badge for something already read, and a "X joined" notice raised one for
      // something nobody reads at all.
      const mineNow = countingReadPoint(row, ctx.userId.toLowerCase());
      const shouldMarkUnread =
        !verdict.reading &&
        // THE MEMBER'S LEVEL FOR THIS SALON (none counts nothing, mentions only a message naming them).
        salonArrivalCounts(
          normalized,
          mentionsUser(
            content,
            ctx.userId,
            everyoneMentionOf(isChannelConversationId(normalized), options.everyoneVouched === true)
          )
        ) &&
        isUnreadForUser(newMsg, mineNow.stamped, mineNow.server);
      const unreadCount = shouldMarkUnread
        ? (row.unreadCount ?? 0) + 1
        : verdict.reading
          ? 0
          : (row.unreadCount ?? 0);
      if (shown && shown.unreadCount !== unreadCount) {
        ctx.conversations.set(normalized, { ...shown, unreadCount });
      }
      return { ...verdict, unreadCount };
    };

    const skipDbSave = options.skipDbSave ?? isChannelConversationId(normalized);
    let pairWriteFailure: MessagePairWriteError | ConversationGoneError | null = null;
    if (ctx.storage && !skipDbSave) {
      try {
        const row = {
          id: newMsg.id,
          conversationId: normalized,
          senderId: newMsg.senderId,
          content,
          timestamp: newMsg.timestamp.getTime(),
          serverTimestamp: options.serverTimestamp,
          ...(options.isFcmPreview ? { isFcmPreview: true } : {}),
          ...proofFields,
          ...(settled.fields ? settledStoredPatch(settled.fields) : {}),
        };
        // AN OWN MESSAGE AND THE ENTRY THAT SENDS IT ARE ONE FACT, so they are one write. Persisting
        // the echo and then queuing it was two awaits, and a document torn down between them left a
        // message the sender could see and no queue would ever send (TAB-5, 2026-09-05). Every other
        // caller - an inbound message, an FCM upgrade - has no entry and takes the single-store path.
        if (options.outboxEntry) {
          // ASKED AND REGISTERED IN ONE STEP, as `writeBatchRows` does (`conversationRowWrites.ts`):
          // a removal clears the store only after this pair has landed, and a conversation already
          // out of the map gets neither the row nor the entry - which would otherwise send into a
          // deleted group. Refused with its OWN type (review of #3992): a `MessagePairWriteError`
          // makes the send path hand the entry to the queue anyway; this one stops the send.
          if (!ctx.conversations.has(normalized)) {
            pairWriteFailure = new ConversationGoneError(newMsg.id, normalized);
            console.warn(
              `[ADD_MSG] own message ${newMsg.id.slice(0, 8)} refused, nothing written or queued: the conversation "${normalized}" left the map before its write (${ORPHAN_REMOVERS}) - the send stops and the member is told`
            );
          } else {
            const releaseRowWrite = beginConversationRowWrite(normalized);
            try {
              try {
                await ctx.storage.saveMessageWithOutboxEntry(
                  row,
                  options.outboxEntry,
                  ctx.deviceKeyB64
                );
                options.onPairWritten?.();
              } catch (e) {
                // REPORTED, NEVER SWALLOWED (review of #2843, M1): the caller would otherwise tell
                // the outbox the row is on disk when nothing is. Thrown once the conversation is saved.
                pairWriteFailure = new MessagePairWriteError(newMsg.id, e);
                console.error(
                  pairWriteFailure.entryWritten
                    ? '[DB] the outbox entry was written WITHOUT its message:'
                    : '[DB] the message and its outbox entry were NOT written:',
                  e
                );
              }
              await ctx.saveConversation(normalized);
            } finally {
              releaseRowWrite();
            }
          }
        } else {
          // NEVER OVER A ROW: the store was read above, and another writer (the archive replay runs
          // outside the inbound drain) may have written the id since. Its row stands, and memory
          // takes it. THE BATCH'S OWN WRITE, so a failed one is KEPT as a batch's is: shown and not
          // stored, this message's ratchet advance must not become durable before it - the next
          // checkpoint's hold retries it and is refused while it stands (rows before ratchet).
          const write: BatchRowWrite = {
            conversationId: normalized,
            upgradeRows: [],
            newRows: [row],
            consumedById: new SvelteMap([[row.id, [...settled.consumed]]]),
            framesByRow: framesByRowOf([{ messageId: row.id, frameId: options.frameId }]),
          };
          const failure = await writeOrKeep(ctx, write);
          if (failure !== null) {
            console.error(
              '[DB] Failed to persist message - kept, the next checkpoint stores it first:',
              failure
            );
          }
        }
      } catch (e) {
        console.error('[DB] Failed to persist message:', e);
        // AN INBOUND ROW THAT WAS NEITHER WRITTEN NOR KEPT IS NOT SWALLOWED: rethrown, its caller
        // keeps the message with its frame (`addMessageToChat`), and the rerun asks the store. It is
        // shown, so it is counted first, as it was when the count was taken before the write.
        if (!options.outboxEntry) {
          takeArrivalVerdict();
          throw e;
        }
      }
      // Kept between the read above and the write - or while the message was shown and not stored
      // yet, whoever wrote it: settled now, against the row that stands. The row is written or
      // kept by now, so a failure here is its own line, never a throw that keeps a stored message.
      try {
        await settlePendingFor(pendingDeps(ctx), normalized, [newMsg.id]);
      } catch (e) {
        console.error(
          `[PENDING] the mutations kept for ${newMsg.id.slice(0, 8)} of "${normalized}" were not settled after its write - they stay kept:`,
          e
        );
      }
    }

    // No await from here to the effects: each reads this verdict, none asks again.
    const arrival = takeArrivalVerdict();
    const nextUnreadCount = arrival.unreadCount;
    // The row the effects describe: the one shown now, the entry copy only if it left the map.
    const rowNow = ctx.conversations.get(normalized) ?? convo;

    // THE ROW IS WRITTEN OR KEPT BEFORE ANYTHING THAT MAY THROW (third review of #3851). The
    // effects below - the other tabs, the read signal, the tone, the notification - ran between the
    // render and the write, so one that threw left a row only memory held: the message was kept for
    // a rerun that met it on screen and called it stored, and its frame was acknowledged. Each now
    // runs after the write, isolated: a failed tone or banner never costs the message.
    //
    // A salon echo has no server id yet: announced to the sibling tabs now, it would be a row they
    // can never reconcile. `applySalonEchoChange` announces it once it is re-keyed.
    if (!options.salonEcho) {
      afterTheRow('announcing it to the other tabs', newMsg.id, () =>
        publishTabMessageUpdate({
          type: 'message_added',
          conversationId: normalized,
          message: newMsg,
          ...tabSeed(advanceLastMessageAt(rowNow.lastMessageAt, [newMsg])),
          unreadCount: nextUnreadCount,
          ...(options.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
        })
      );
    }

    // AND THE ONE ANNOUNCEMENT THAT TRAVELS THE OTHER WAY. The call above is leader-only, because
    // only the leader receives inbound frames and only it can speak for the conversation's counts.
    // A message composed HERE is the exception: whichever tab composed it is the only one that
    // knows, and a follower composing one used to tell nobody - TAB-4b, 2026-09-05. `isOwn` is the
    // discriminator and it is already computed above.
    if (isOwn && !options.salonEcho) {
      afterTheRow('announcing the composed message', newMsg.id, () =>
        publishComposedMessage({
          type: 'own_message_composed',
          conversationId: normalized,
          message: newMsg,
          ...tabSeed(advanceLastMessageAt(rowNow.lastMessageAt, [newMsg])),
        })
      );
    }

    // READ ON ARRIVAL IS STILL READ. This is the case the unread counter cannot see: the salon is
    // already open, so the message is read the instant it lands and `nextUnreadCount` stays 0 - and
    // a sibling device holding its banner has been told nothing. See `channelReadSignal`.
    afterTheRow('signalling the read on arrival', newMsg.id, () => {
      if (
        arrival.reading &&
        !isOwn &&
        !isSystem &&
        isChannelConversationId(normalized) &&
        claimChannelReadSignal(normalized, newMsg.timestamp.getTime())
      ) {
        ctx.signalChannelRead?.(normalized, newMsg.timestamp.getTime());
      }
    });

    // Whether a `@tous` in this message may count as a mention of the reader (`everyoneMentionOf`).
    const everyone = everyoneMentionOf(
      isChannelConversationId(normalized),
      options.everyoneVouched === true
    );

    // A TONE ONLY WHERE THE MESSAGE CAN BE SEEN LANDING. Unconditional, it was a ghost: a sound on
    // a phone whose screen shows another conversation, or none, tells the reader something happened
    // and gives them nothing to look at. Where this is false the OS notification is raised instead
    // and carries its channel's own sound, so exactly one audible signal is produced either way.
    // A CATCH-UP ROW IS QUIET ONLY WHILE A DRAIN IS OPEN TO GIVE ITS ONE SIGNAL. A frame marked
    // `catchUp` that no window or overlay is draining (one that overtook the mailbox listing is the
    // case) has no drain end to wait for: it is heard as the live message it is.
    const quietCatchUp =
      options.catchUp === true && (bulkIngestActive() || messageCatchupDepth > 0);
    afterTheRow('playing the arrival tone', newMsg.id, () => {
      if (
        !isOwn &&
        !isSystem &&
        // A message deleted before it arrived says nothing: no tone, no notification.
        !newMsg.isDeleted &&
        // Stale by the SERVER's clock when the row has it: a message delivered late arrives now.
        !isStaleInboundMessage(messageDate(newMsg)) &&
        // A CATCH-UP'S MESSAGE IS NOT HEARD ONE BY ONE (`AddMessageToChatOptions.catchUp`): the drain
        // that brought it gives at most one quiet signal at its end (`quietSignalAfterCatchUp`).
        !quietCatchUp &&
        arrival.seen
      ) {
        playArrivalTone(ctx, normalized, convo, mentionsUser(content, ctx.userId, everyone));
      }
    });

    // ONE DECISION, ASKED BY BOTH INBOUND PATHS - see `notifyInbound`.
    if (!newMsg.isDeleted && quietCatchUp && !isOwn && !isSystem) {
      // The drain's one signal is owed (state, no clock): spent when its last window closes.
      const refusal = cachedLevelRefusal(
        normalized,
        convo,
        mentionsUser(content, ctx.userId, everyone)
      );
      if (arrival.seen && !refusal) catchUpHeardWhereSeen = true;
      else if (arrival.seen) {
        console.log(`[NOTIF] Catch-up row in ${normalized} - ${refusal}; no trill owed.`);
      }
      console.log(
        `[NOTIF] Inbound ${newMsg.id.slice(0, 8)} in ${normalized} came by catch-up - no tone, no notification (unread counts as usual).`
      );
    } else if (!newMsg.isDeleted) {
      afterTheRow('notifying the arrival', newMsg.id, () =>
        notifyInbound(
          ctx,
          normalized,
          rowNow,
          senderId,
          content,
          mentionsUser(content, ctx.userId, everyone),
          isSystem,
          isOwn,
          resolvedTimestamp.getTime(),
          newMsg.serverTimestamp,
          1,
          [{ senderId, at: resolvedTimestamp.getTime(), frameId: options.frameId ?? '' }],
          options.authorProven === true,
          arrival.seen
        )
      );
    }

    if (pairWriteFailure) throw pairWriteFailure;

    // NOTHING HERE MOVES THE PANE. Persisting a message used to end with a bare
    // `chatContainer.scrollTop = chatContainer.scrollHeight`, asking nobody - not whether the
    // reader had scrolled up to read, and not even whether this message belongs to the thread they
    // have open, since `getChatContainer()` is whichever one that is. `ChatArea` owns the position
    // and decides it with `respondToNewMessage`, from the one stick-to-bottom flag.
  }

  /** What keeping and settling a pending mutation reads and writes, from a messaging context. */
  function pendingDeps(ctx: MessagingContext): PendingMutationDeps {
    return {
      storage: ctx.storage,
      deviceKey: () => ctx.deviceKeyB64,
      conversations: ctx.conversations,
      messageReactions,
      log: ctx.log,
    };
  }

  /**
   * The rows the store holds under `ids` IN `conversationId` - `null` when it could not be asked,
   * which is said. A row of another conversation reads as absent: a body never lands on, nor is
   * judged against, a row of a conversation it was not sent in.
   */
  async function storedRowsFor(
    ctx: MessagingContext,
    conversationId: string,
    ids: readonly string[]
  ): Promise<StoredRowsById | null> {
    if (!ctx.storage || ids.length === 0) return null;
    try {
      return await ctx.storage.getMessagesByIds(conversationId, ids, ctx.deviceKeyB64);
    } catch (e) {
      console.error(
        `[ADD_MSG] the store could not say whether it holds ${ids.length} arriving message(s) - they are written only where no row stands:`,
        e
      );
      return null;
    }
  }

  /**
   * What an arriving body does, given what the store holds under its id while memory shows nothing:
   * `new` (nothing stands there - the body is written), `unreadable` (a row this device cannot open,
   * never written over), `held` (the same message, left as the store holds it - its tombstone, edit
   * and reactions included) or `upgrade` (a stored notification preview the body replaces, exactly
   * as a shown one is).
   */
  function storedBodyVerdict(
    stored: StoredRowsById | null,
    id: string,
    content: string,
    serverTimestamp?: number
  ): StoredBodyVerdict {
    if (!stored) return { kind: 'new' };
    if (stored.unreadable.has(id)) return { kind: 'unreadable', id };
    const row = stored.rows.get(id);
    if (!row) return { kind: 'new' };
    if (shouldUpgradeMessage(row, content)) {
      return {
        kind: 'upgrade',
        row,
        content,
        ...(serverTimestamp !== undefined ? { serverTimestamp } : {}),
      };
    }
    return { kind: 'held', id };
  }

  /** A body with what was pending for it settled in, and the entries that settlement consumed. */
  type Settled = {
    message: ChatMessage;
    fields: SettledFields | null;
    consumed: PendingMutation[];
  };

  /**
   * Folds the mutations kept for `msg` (`pendingMutations.ts`) into it BEFORE it is shown or written:
   * its author's deletion or edit, everyone's reactions. Anybody else's deletion or edit is
   * discarded, logged. The consumed entries are removed by the caller once the body is written.
   */
  async function settleWithPending(
    ctx: MessagingContext,
    normalized: string,
    msg: ChatMessage
  ): Promise<Settled> {
    const waiting = (await pendingFor(pendingDeps(ctx), normalized, [msg.id])).get(msg.id) ?? [];
    return settledWith(normalized, msg, waiting);
  }

  /** {@link settleWithPending} on entries already read. */
  /** `msg` with `entries` settled in again - pure, and a no-op when they change nothing. */
  function resettled(msg: ChatMessage, entries: readonly PendingMutation[]): ChatMessage {
    if (entries.length === 0) return msg;
    const settlement = settleAgainstPending(msg, entries);
    return settlement.fields ? settledChatMessage(msg, settlement.fields) : msg;
  }

  function settledWith(
    conversationId: string,
    msg: ChatMessage,
    waiting: readonly PendingMutation[]
  ): Settled {
    if (waiting.length === 0) return { message: msg, fields: null, consumed: [] };
    const settlement = settleAgainstPending(msg, waiting);
    logDiscarded(settlement, msg.senderId);
    // A pending deletion that settles is a deletion: quotes of this message follow it.
    if (settlement.fields?.isDeleted) markQuoteParentDeleted(conversationId, msg.id);
    if (settlement.fields?.reactions) {
      messageReactions.set(conversationId, msg.id, settlement.fields.reactions);
    }
    console.log(
      `[ADD_MSG] ${msg.id.slice(0, 8)} met ${waiting.length} mutation(s) that arrived before it`
    );
    return {
      message: settlement.fields ? settledChatMessage(msg, settlement.fields) : msg,
      fields: settlement.fields,
      // Not every entry: one retained for a proven copy of an unproven body stays kept.
      consumed: settlement.consumed,
    };
  }

  /**
   * Merges the upgrades of SHOWN previews onto their stored rows: a compare-and-set onto each
   * (`previewUpgradeOnto`, which re-asks `shouldUpgradeMessage` of the row as it stands at the
   * write). Never a whole-row write: the stored preview may have taken a reaction, a deletion or
   * another writer's upgrade since memory was read. Resolves the ids merged and the upgrades NOT
   * merged - no row stands under the id, or the row that stands is no longer a preview - which
   * {@link writeBatchRows} inserts where no row stands, once it has asked the map.
   */
  async function mergeShownUpgrades(
    ctx: MessagingContext,
    conversationId: string,
    upgrades: readonly StoredMessage[]
  ): Promise<{ merged: ReadonlySet<string>; notMerged: StoredMessage[] }> {
    if (!ctx.storage || upgrades.length === 0) {
      return { merged: new SvelteSet<string>(), notMerged: [] };
    }
    const byId = new SvelteMap(upgrades.map((row) => [row.id, row]));
    const merged = await ctx.storage.mergeMessages(
      conversationId,
      [...byId.keys()],
      (current) => {
        const upgrade = byId.get(current.id);
        return upgrade ? previewUpgradeOnto(current, upgrade) : null;
      },
      ctx.deviceKeyB64
    );
    return { merged, notMerged: upgrades.filter((row) => !merged.has(row.id)) };
  }

  /** Removes the pending entries a written body consumed; a failure costs a re-settle, which is a no-op. */
  async function removeSettled(ctx: MessagingContext, consumed: readonly PendingMutation[]) {
    if (!ctx.storage || consumed.length === 0) return;
    try {
      await ctx.storage.deletePendingMutations(consumed, ctx.deviceKeyB64);
    } catch (e) {
      console.error(
        `[ADD_MSG] ${consumed.length} settled pending mutation(s) were not removed:`,
        e
      );
    }
  }

  /**
   * RE-READ ON CONFLICT. A body this device was about to write found a row already standing under
   * its id - written by another writer between this one's read and its write. The stored row is the
   * truth, so memory shows it instead of the copy built here.
   */
  async function showStoredInstead(ctx: MessagingContext, normalized: string, ids: string[]) {
    // The store's key is `(conversation, id)`: a row standing here is one of THIS conversation,
    // written between the read and the write. A row another conversation holds under the same id
    // never reaches this path - the arriving body is stored in its own conversation.
    console.debug(
      `[ADD_MSG] ${ids.length} arriving message(s) of "${normalized}" met a row of the same conversation written meanwhile - the stored row stands`
    );
    const stored = await storedRowsFor(ctx, normalized, ids);
    const c = ctx.conversations.get(normalized);
    if (!stored || !c) return;
    const rows = new SvelteMap(
      mapStoredMessagesToChatMessages([...stored.rows.values()], ctx.userId).map((m) => [m.id, m])
    );
    ctx.conversations.set(normalized, {
      ...c,
      messages: c.messages.map((m) => rows.get(m.id) ?? m),
    });
  }

  /**
   * Carries out the {@link storedBodyVerdict}s other than `new`. The rows are not shown, and they
   * stay that way: the page that reaches them reads them from the store. What was pending for them is
   * settled too - an upgrade folds it in before its write, and a held row takes it after
   * (`settlePendingFor`).
   */
  async function settleStoredBodies(
    verdicts: ReadonlyArray<Exclude<StoredBodyVerdict, { kind: 'new' }>>,
    normalized: string,
    ctx: MessagingContext,
    framesByRow: ReadonlyMap<string, string[]>
  ) {
    const touched: string[] = [];
    const upgradeRows: StoredMessage[] = [];
    const consumedById = new SvelteMap<string, PendingMutation[]>();
    for (const verdict of verdicts) {
      if (verdict.kind === 'unreadable') {
        console.warn(
          `[ADD_MSG] ${verdict.id.slice(0, 8)} is stored under a key this device cannot open - the arriving copy does not overwrite it`
        );
        continue;
      }
      if (verdict.kind === 'held') {
        console.log(`[ADD_MSG] Duplicate ignored id=${verdict.id} - stored, not shown`);
        touched.push(verdict.id);
        continue;
      }
      touched.push(verdict.row.id);
      if (!ctx.storage) continue;
      const waiting =
        (await pendingFor(pendingDeps(ctx), normalized, [verdict.row.id])).get(verdict.row.id) ??
        [];
      const { row, content } = verdict;
      // THE FRAME'S SERVER TIME DATES AN UNDATED PREVIEW. The iOS notification extension writes its
      // cache entry with no `serverTimestamp`, so the stored preview is undated; copying only the
      // row's own left it undated for good, and an undated foreign row sorts on the AUTHOR's clock
      // and is bounded out of every read mark (`serverMarkCeiling`): the badge of that row never
      // cleared. The in-memory upgrade already takes the arriving frame's (`mergeMessageUpgrade`).
      const serverTimestamp = verdict.serverTimestamp ?? row.serverTimestamp;
      if (row.serverTimestamp === undefined) {
        console.log(
          `[ADD_MSG] ${row.id.slice(0, 8)} was an undated preview - ` +
            (serverTimestamp !== undefined
              ? 'dated by the arriving frame'
              : 'the arriving frame carries no server time either, it stays undated')
        );
      }
      // What waited for the row lands WITH the body, settled against the row as it was read; the
      // write below is a compare-and-set that leaves a row no longer a preview as it is
      // (`previewUpgradeOnto`), and what arrived since is settled after it (`settlePendingFor`).
      const settlement =
        waiting.length > 0 ? settleAgainstPending({ ...row, content }, waiting) : null;
      if (settlement) logDiscarded(settlement, row.senderId);
      if (settlement?.fields?.isDeleted) markQuoteParentDeleted(normalized, row.id);
      if (settlement) {
        // The same line the ordinary path says (`settledWith`): a parked reaction or edit that
        // settles through the preview upgrade is a settlement too.
        console.log(
          `[ADD_MSG] ${row.id.slice(0, 8)} met ${waiting.length} mutation(s) that arrived before it`
        );
      }
      upgradeRows.push({
        id: row.id,
        conversationId: normalized,
        senderId: row.senderId,
        content,
        timestamp: row.timestamp,
        ...(serverTimestamp !== undefined ? { serverTimestamp } : {}),
        isFcmPreview: false,
        ...(settlement?.fields ? settledStoredPatch(settlement.fields) : {}),
      });
      consumedById.set(row.id, settlement?.consumed ?? []);
    }
    if (upgradeRows.length > 0) {
      // THE BATCH'S OWN WRITE (review of #3851): a failure was logged and dropped, so the stored row
      // stayed the notification's caption while the frame was acknowledged - kept now, and the
      // frames of its rows wait for it.
      const write: BatchRowWrite = {
        conversationId: normalized,
        upgradeRows,
        newRows: [],
        consumedById,
        framesByRow: framesOfWrittenRows(framesByRow, upgradeRows),
      };
      const failure = await writeOrKeep(ctx, write);
      if (failure === null) {
        console.log(
          `[ADD_MSG] ✓ ${upgradeRows.length} stored preview(s) of "${normalized}" upgraded: ${upgradeRows.map((r) => r.id.slice(0, 8)).join(', ')}`
        );
      } else {
        console.error(
          `[DB] ${upgradeRows.length} stored preview(s) of "${normalized}" were not upgraded - kept, the next checkpoint stores them first:`,
          failure
        );
      }
    }
    // A held row takes what waited for it; an upgrade, what was kept after its read.
    if (touched.length > 0) await settlePendingFor(pendingDeps(ctx), normalized, touched);
  }

  /**
   * Appends multiple messages in a single reactive update and one batch IndexedDB write.
   * Used by history replay and bulk catch-up to avoid O(n) individual updates that would
   * cause UI jank. Advances `lastMessageAt` to the newest REAL (non-notice) message of the batch.
   */
  async function batchAddMessages(
    messages: Array<{ senderId: string; content: string } & AddMessageToChatOptions>,
    contactName: string,
    ctx: MessagingContext,
    origin: MessageBatchOrigin,
    /**
     * `storeDecides`: whether a row stands is asked of the STORE for every message, shown or not -
     * the rerun of a live add that threw ({@link KeptBatch.storeDecides}). A row shown and not
     * stored is then written as it is shown.
     */
    { storeDecides = false }: { storeDecides?: boolean } = {}
  ): Promise<void> {
    const normalized = contactName.toLowerCase();
    // A SALON ROW REMOVED LIVE WHILE IT WAITED IN A BUFFER (the catch-up buffer, an orphan buffer, a
    // kept batch) is not drawn by the flush: the removal found no row to mark (`salonRemovals`).
    if (isChannelConversationId(normalized)) {
      const before = messages.length;
      messages = messages.filter((pm) => !wasSalonRowRemoved(normalizeMessageId(pm.messageId)));
      if (messages.length < before) {
        console.log(
          `[ADD_MSG] ${before - messages.length} buffered row(s) of ${normalized.slice(0, 16)} removed live while they waited - not drawn`
        );
      }
    }
    if (messages.length === 0) return;
    const convo = ctx.conversations.get(normalized);
    if (!convo) {
      // NOT DROPPED (review of #4054): a framed row's generation is spent, and dropped it was lost
      // with its frame then acknowledged. Held as orphans, like a batch whose conversation leaves
      // during its loop (below): stored if it comes back, dropped and said only on a real removal.
      orphanHeldMessages(normalized, contactName, messages, 'is not in the map at the batch');
      return;
    }

    // ONE index, built once, for the two questions this loop asks of every incoming message: "do we
    // already hold it" and "what timestamp did we give it". Both used to be a linear scan of the
    // rendered list, so a catch-up of `m` messages into a conversation of `n` cost `2·n·m`
    // comparisons on the main thread - the post-ingest freeze, and a cost that grows with the
    // conversation rather than with the batch. It has to work at any size, so it is an index.
    // Ids seen during THIS batch are added to it too, which is what the separate dedup set did.
    const byId = indexMessagesById(convo.messages);
    // NOT SHOWN IS NOT NEW (see `addMessageToChat`): the ids memory does not show are asked of the
    // store, and the mutations kept for any of them (`pendingMutations.ts`), in ONE read each, whose
    // cost is the batch's and never the conversation's.
    const persisted = ctx.storage !== null && !isChannelConversationId(normalized);
    const batchIds = [
      ...new SvelteSet(
        messages
          .map((pm) => normalizeMessageId(pm.messageId))
          .filter((id): id is string => id !== undefined)
      ),
    ];
    const notShown = storeDecides ? batchIds : batchIds.filter((id) => !byId.has(id));
    const stored =
      persisted && notShown.length > 0 ? await storedRowsFor(ctx, normalized, notShown) : null;
    const waiting = persisted
      ? await pendingFor(pendingDeps(ctx), normalized, batchIds)
      : new SvelteMap<string, PendingMutation[]>();
    const storedVerdicts: Array<Exclude<StoredBodyVerdict, { kind: 'new' }>> = [];
    const settledIds = new SvelteSet<string>();
    // The pending entries each written row consumed, removed once the row is on disk.
    const consumedById = new SvelteMap<string, PendingMutation[]>();
    const upgradeRows: StoredMessage[] = [];
    const newRows: StoredMessage[] = [];
    // A row this batch shows anew, decided against the snapshot read before the loop, and how to
    // decide it again against the row shown when the batch applies (see `reshowOnto`).
    const upgradedById = new SvelteMap<string, Reshown>();
    // Rows a store-decided rerun wrote with what waited for them settled in: shown as written.
    const refreshedById = new SvelteMap<string, Reshown>();
    const brandNew: ChatMessage[] = [];
    // The rows whose open proved their author (a salon's v2 session), for the banner - see
    // `AddMessageToChatOptions.authorProven`. A buffered live frame keeps its options here.
    const authorProvenIds = new SvelteSet<string>();
    // The salon rows whose `@tous` the server vouched for - see `AddMessageToChatOptions.everyoneVouched`.
    const everyoneVouchedIds = new SvelteSet<string>();
    // The rows a catch-up brought - see `AddMessageToChatOptions.catchUp`: counted, never announced.
    const catchUpIds = new SvelteSet<string>();

    let processedCount = 0;
    for (const pm of messages) {
      // Yield to the main thread every 50 messages to avoid UI freeze during large catch-ups.
      processedCount++;
      if (processedCount % 50 === 0) await yieldToMainThread();

      const id = normalizeMessageId(pm.messageId) ?? crypto.randomUUID();
      // Derived per row, for the reason spelt out in `addMessageToChat` above: this is the OTHER
      // seam that materialises a row, and the `history_bundle` reaches BOTH of them.
      const isSystem = pm.isSystem === true || isSystemSender(pm.senderId);
      const existingMsg = byId.get(id);
      if (settledIds.has(id)) continue;
      if (!existingMsg) {
        const verdict = storedBodyVerdict(stored, id, pm.content, pm.serverTimestamp);
        if (verdict.kind !== 'new') {
          storedVerdicts.push(verdict);
          // Settled once in this batch: a second copy of the id meets the same verdict.
          settledIds.add(id);
          continue;
        }
      }
      if (existingMsg && shouldUpgradeMessage(existingMsg, pm.content)) {
        const settled = settledWith(
          normalized,
          mergeMessageUpgrade(existingMsg, {
            content: pm.content,
            senderId: pm.senderId,
            replyTo: pm.replyTo,
            isSystem,
            serverTimestamp: pm.serverTimestamp,
          }),
          waiting.get(id) ?? []
        );
        const upgraded = settled.message;
        const upgrade = {
          content: pm.content,
          senderId: pm.senderId,
          replyTo: pm.replyTo,
          isSystem,
          serverTimestamp: pm.serverTimestamp,
        };
        upgradedById.set(id, {
          from: existingMsg,
          shown: upgraded,
          reshow: (now) =>
            resettled(
              shouldUpgradeMessage(now, pm.content) ? mergeMessageUpgrade(now, upgrade) : now,
              settled.consumed
            ),
        });
        consumedById.set(id, settled.consumed);
        if (ctx.storage) {
          upgradeRows.push({
            id,
            conversationId: normalized,
            senderId: upgraded.senderId,
            content: pm.content,
            timestamp: upgraded.timestamp.getTime(),
            serverTimestamp: pm.serverTimestamp,
            isFcmPreview: false,
            ...(pm.authorship ? { authorship: pm.authorship } : {}),
            ...(pm.restoredUnverified ? { restoredUnverified: true } : {}),
            // This device's record of a reel's 410 (RC-6), carried over the wholesale rewrite.
            ...(upgraded.mediaPurgedAt ? { mediaPurgedAt: upgraded.mediaPurgedAt } : {}),
            ...(settled.fields ? settledStoredPatch(settled.fields) : {}),
          });
        }
        continue;
      }
      if (existingMsg) {
        // SHOWN IS NOT STORED on a rerun the store decides: a row memory holds and the store does
        // not is written as it is shown, and shown as written once what waited for it is settled
        // in. SILENT BY DESIGN: not new to the reader, so nothing announced and no second banner.
        if (
          storeDecides &&
          ctx.storage &&
          storedBodyVerdict(stored, id, pm.content).kind === 'new'
        ) {
          const settled = settledWith(normalized, existingMsg, waiting.get(id) ?? []);
          consumedById.set(id, settled.consumed);
          settledIds.add(id);
          if (settled.fields) {
            refreshedById.set(id, {
              from: existingMsg,
              shown: settled.message,
              reshow: (now) => resettled(now, settled.consumed),
            });
          }
          newRows.push({
            id,
            conversationId: normalized,
            senderId: existingMsg.senderId,
            content: pm.content,
            timestamp: (existingMsg.timestamp instanceof Date
              ? existingMsg.timestamp
              : new SvelteDate(existingMsg.timestamp)
            ).getTime(),
            serverTimestamp: existingMsg.serverTimestamp ?? pm.serverTimestamp,
            ...(isSystem ? { readBy: [] } : {}),
            ...(pm.authorship ? { authorship: pm.authorship } : {}),
            ...(pm.restoredUnverified ? { restoredUnverified: true } : {}),
            ...(settled.fields ? settledStoredPatch(settled.fields) : {}),
          });
        }
        continue;
      }

      const isOwn = isOwnMessage(pm.senderId, ctx.userId);
      const resolvedTimestamp = resolveMessageTimestamp(pm, (mid) => byId.get(mid), isOwn);
      // What reached this device before the body lands WITH it (`settleAgainstPending`).
      const settled = settledWith(
        normalized,
        {
          id,
          senderId: pm.senderId.toLowerCase(),
          content: pm.content,
          timestamp: new SvelteDate(resolvedTimestamp),
          // THE SERVER'S TIME GOES ON THE ROW SHOWN, NOT ONLY ON THE ROW STORED. It is the key the
          // row is ordered and READ at (`messageTime`): without it every message that arrived through
          // a drain was keyed by its author's `sentAt` until the next reload, so this reader's mark
          // was taken on the author's clock and fell short of the very message it had read on the
          // author's screen - the receipt one or two messages late (owner, 2026-11-05).
          serverTimestamp: pm.serverTimestamp,
          isOwn,
          replyTo: pm.replyTo,
          isSystem,
          ingestSequence: pm.ingestSequence,
          ...(pm.restoredUnverified ? { restoredUnverified: true } : {}),
          ...(pm.everyoneVouched === true ? { everyoneVouched: true } : {}),
        },
        waiting.get(id) ?? []
      );
      const newMsg = settled.message;
      consumedById.set(id, settled.consumed);
      brandNew.push(newMsg);
      if (pm.authorProven === true) authorProvenIds.add(id);
      if (pm.everyoneVouched === true) everyoneVouchedIds.add(id);
      if (pm.catchUp === true) catchUpIds.add(id);
      // The index is also the dedup set: a batch carrying the same id twice must add it once.
      byId.set(id, newMsg);

      if (ctx.storage) {
        newRows.push({
          id,
          conversationId: normalized,
          senderId: newMsg.senderId,
          content: pm.content,
          timestamp: (newMsg.timestamp instanceof Date
            ? newMsg.timestamp
            : new SvelteDate(newMsg.timestamp)
          ).getTime(),
          serverTimestamp: pm.serverTimestamp,
          ...(isSystem ? { readBy: [] } : {}),
          ...(pm.authorship ? { authorship: pm.authorship } : {}),
          ...(pm.restoredUnverified ? { restoredUnverified: true } : {}),
          ...(settled.fields ? settledStoredPatch(settled.fields) : {}),
        });
      }
    }
    await settleStoredBodies(storedVerdicts, normalized, ctx, framesByRowOf(messages));

    if (upgradedById.size === 0 && brandNew.length === 0 && newRows.length === 0) {
      // Ordinary - a re-drain of frames this device already holds - and still not silent: it is the
      // difference between "the batch arrived and we had it all" and "the batch never arrived".
      console.log(
        `[ADD_MSG] Batch into "${normalized}": ${messages.length} message(s), all already held`
      );
      return;
    }

    // READ ON ARRIVAL ONLY WHERE THE READER IS READING. The bare selection stays true after they walk
    // to another route or put the window away, which counted a message nobody saw as read.
    // LIVE: read after the storage awaits above (see `canSeeArrival`). ONE VERDICT for the flush's
    // read on arrival and its notification decision, with no await between it and either.
    const arrival = arrivalVerdictNow(normalized, ctx.selectedNow());
    const isConversationOpen = arrival.reading;
    // COUNTED AGAINST THIS USER'S OWN WATERMARK, not against "arrived just now". The two are the
    // same thing only for live traffic; a reconciliation delivers frames that are new to THIS
    // device and were read long ago on another one, and counting those raised a badge the next
    // read receipt in the same replay immediately cleared. Interleaved, the pair made a
    // conversation flash read/unread for the whole reconciliation. The watermark is persisted on
    // the conversation, so it is already loaded before any of this runs - the count was ignoring a
    // fact it held. Deriving it here makes the result independent of the order frames arrive in.
    //
    // AND AGAINST THE ROW AS IT IS NOW, NOT AS IT WAS BEFORE THE LOOP. The loop yields every 50
    // messages, and the boot restore's second phase may merge its stored page into this row in
    // between - the restore asks for the frames it refused as soon as the rows exist
    // (`notifyConversationRowsSeeded`), so the two do overlap. Writing back the copy read before the
    // loop would erase that page; a message the row gained meanwhile is not added a second time.
    const current = ctx.conversations.get(normalized);
    // A CONVERSATION THAT LEFT THE MAP DURING THE LOOP IS NOT WRITTEN INTO (review of #3988): its
    // rows would resurrect a deleted conversation. What this batch would have shown or upgraded
    // goes to the orphan buffer, as the live path's entry does, and is replayed if it comes back.
    if (!current) {
      const pending = new SvelteSet([...brandNew.map((m) => m.id), ...upgradedById.keys()]);
      const orphans = messages.filter((pm) => {
        const id = normalizeMessageId(pm.messageId);
        return id !== undefined && pending.has(id);
      });
      orphanHeldMessages(normalized, contactName, orphans, 'vanished during the batch');
      return;
    }
    const base = current;
    const heldNow = current !== convo ? indexMessagesById(current.messages) : null;
    const toAdd = heldNow ? brandNew.filter((m) => !heldNow.has(m.id)) : brandNew;
    // SHOWN BY ANOTHER WRITER DURING THE LOOP (review of #3988): not new, so neither counted nor
    // announced. A shown PREVIEW takes the body, as at the entry (`shouldUpgradeMessage`); a body or
    // a tombstone is left. Its row is written as an upgrade - a compare-and-set onto a stored
    // preview, inserted only where none stands - never as a new row a stored preview would refuse.
    const lateHeld = heldNow ? brandNew.filter((m) => heldNow.has(m.id)) : [];
    if (lateHeld.length > 0) {
      const lateIds = new SvelteSet(lateHeld.map((m) => m.id));
      // The BODY as it arrived: `msg` is already settled, and a settled deletion's content is the
      // tombstone line, which `shouldUpgradeMessage` would not take for a body.
      const arrivedContent = new SvelteMap(
        messages.map((pm) => [normalizeMessageId(pm.messageId), pm.content] as const)
      );
      for (const msg of lateHeld) {
        const shown = heldNow!.get(msg.id)!;
        const body = arrivedContent.get(msg.id) ?? msg.content;
        const upgrade = {
          content: body,
          senderId: msg.senderId,
          replyTo: msg.replyTo,
          isSystem: msg.isSystem,
          serverTimestamp: msg.serverTimestamp,
        };
        // WITH WHAT WAITED FOR THE BODY, as the store gets it (`settledStoredPatch`) and as the
        // entry-time upgrade shows it: a deletion or an edit its author made before the body arrived,
        // and the reactions, land on the row shown - never the bare body until a reload.
        const consumed = consumedById.get(msg.id) ?? [];
        if (shouldUpgradeMessage(shown, body)) {
          // ONE FUNCTION FOR THE ROW SHOWN NOW AND FOR A RESHOW, so neither can forget a half of it.
          // THE BUBBLE READS `messageReactions` FIRST: `settledWith` set it against the bare body,
          // without the preview's own reactions, so it follows the row this returns, as the live
          // upgrade's does.
          const lateUpgrade = (now: ChatMessage): ChatMessage => {
            const row = resettled(
              shouldUpgradeMessage(now, body) ? mergeMessageUpgrade(now, upgrade) : now,
              consumed
            );
            if (row.reactions) messageReactions.set(normalized, msg.id, row.reactions);
            return row;
          };
          upgradedById.set(msg.id, { from: shown, shown: lateUpgrade(shown), reshow: lateUpgrade });
        }
      }
      for (let i = newRows.length - 1; i >= 0; i--) {
        if (lateIds.has(newRows[i].id)) {
          upgradeRows.push({ ...newRows[i], isFcmPreview: false });
          newRows.splice(i, 1);
        }
      }
      console.log(
        `[ADD_MSG] Batch into "${normalized}": ${lateHeld.length} message(s) shown by another writer during the batch - upgraded where a preview, otherwise left; not counted, not announced`
      );
    }
    const mine = countingReadPoint(base, ctx.userId.toLowerCase());
    // A MUTED SALON RAISES NOTHING and one at `mentions` only what names the member, the server's
    // count of it following the same rule (`salonArrivalCounts`).
    const addedUnread = toAdd.filter(
      (msg) =>
        salonArrivalCounts(
          normalized,
          mentionsUser(
            msg.content,
            ctx.userId,
            everyoneMentionOf(isChannelConversationId(normalized), everyoneVouchedIds.has(msg.id))
          )
        ) && isUnreadForUser(msg, mine.stamped, mine.server)
    ).length;
    const nextUnreadCount = isConversationOpen ? 0 : (base.unreadCount ?? 0) + addedUnread;

    // AGAINST THE ROW SHOWN NOW, like `toAdd`: a live edit or reaction that landed on one of these
    // during the loop's awaits is kept, never shown older for an instant (fifth review of #3851).
    const withUpgrades = base.messages.map((m) => {
      const reshown = upgradedById.get(m.id) ?? refreshedById.get(m.id);
      return reshown ? reshowOnto(reshown, m) : m;
    });
    const merged = mergeMessagesInInputOrder(withUpgrades, toAdd);

    ctx.conversations.set(normalized, {
      ...current,
      unreadCount: nextUnreadCount,
      messages: merged,
      lastMessageAt: advanceLastMessageAt(current.lastMessageAt, merged),
    });

    // THE ONLY INBOUND PATH WITH NO SUCCESS LINE, until 2026-08-20. The live path says
    // `Message added` per message; this one said nothing at all, so a message that took the buffered
    // path was invisible whether it landed or not - which is exactly the state an invitation card
    // that never appeared left the log in. One line per FLUSH rather than per message: a catch-up
    // carries thousands, and the question a reader has is which conversation received how many.
    // System messages are named individually because they are few, and because a card is one.
    const systemIds = toAdd.filter((m) => m.isSystem).map((m) => m.id);
    console.log(
      `[ADD_MSG] Batch into "${normalized}": ${toAdd.length} added, ${upgradedById.size} upgraded, selected=${ctx.selectedNow() === normalized}` +
        (systemIds.length > 0 ? ` - system: ${systemIds.join(', ')}` : '') +
        largestClockGapNote(toAdd)
    );

    // THE SAME QUESTION THE LIVE PATH ASKS, and until 2026-09-05 this path never asked it. A message
    // buffered during a catch-up reaches the user through here and through nowhere else, so a tab
    // in the background - the state that produces a catch-up in the first place - was told about
    // nothing at all (TAB-1). ONE notification per flush, for the LAST inbound message: the
    // 800 ms throttle in `sendSystemNotification` would collapse a per-message loop to one anyway,
    // and the one a reader wants is the most recent, not the oldest.
    // A message deleted before it arrived says nothing, so it is never the one announced.
    // NOTHING BETWEEN THE RENDER AND THE WRITE MAY SKIP THE WRITE: the rows are in memory now, and a
    // re-run of this batch would meet them there and write nothing (rows before ratchet). A failed
    // announcement costs the banner or the other tabs' copy, never the row.
    try {
      const isInbound = (msg: ChatMessage) =>
        !msg.isSystem && !msg.isDeleted && !isOwnMessage(msg.senderId, ctx.userId);
      // ONLY A LIVE ARRIVAL IS ANNOUNCED (`AddMessageToChatOptions.catchUp`): the flush's banner
      // stands for the live messages alone. A catch-up's own rows are counted unread and heard at
      // most once, when the drain ends (`quietSignalAfterCatchUp`).
      const lastInbound = [...toAdd]
        .reverse()
        .find((msg) => isInbound(msg) && !catchUpIds.has(msg.id));
      const caughtUp = toAdd.filter((msg) => isInbound(msg) && catchUpIds.has(msg.id)).length;
      if (caughtUp > 0) {
        console.log(
          `[NOTIF] Batch into "${normalized}" holds ${caughtUp} message(s) from a catch-up - no per-message banner or tone.`
        );
        // Owed only while a drain is open to spend it: with none, nothing would ever clear it.
        if (arrival.seen && (bulkIngestActive() || messageCatchupDepth > 0)) {
          const namesMe = toAdd.some(
            (msg) =>
              isInbound(msg) &&
              catchUpIds.has(msg.id) &&
              mentionsUser(
                msg.content,
                ctx.userId,
                everyoneMentionOf(
                  isChannelConversationId(normalized),
                  everyoneVouchedIds.has(msg.id)
                )
              )
          );
          const refusal = cachedLevelRefusal(normalized, convo, namesMe);
          if (refusal) {
            console.log(`[NOTIF] Catch-up rows in ${normalized} - ${refusal}; no trill owed.`);
          } else catchUpHeardWhereSeen = true;
        }
      }
      // AND IT ASKS THE APP, NOT THE DOCUMENT - THIS GUARD WAS THE ONE SITE IN THIS FILE THAT STILL
      // DID NOT (2026-09-24). `document.visibilityState` is permanently `'visible'` in a backgrounded
      // Android Tauri WebView - `hidden: false` and `hasFocus: true` too, byte for byte its
      // foreground answer, measured on device - so `!== 'visible'` was permanently FALSE there and
      // this line never printed on mobile at all. Not a misleading report: an ABSENT one, on the
      // platform where a catch-up flush is the common case and where the notification behaviour is
      // read from logs. `canSeeArrival` and the `away` label above already route mobile through
      // `isAppInForeground`, which reads the fact the Android activity states for itself; this is the
      // same predicate, and the label names the state it actually observed rather than the
      // document's opinion of it.
      const appAway = isMobileTauriRuntime()
        ? !isAppInFront()
        : typeof document !== 'undefined' && document.visibilityState !== 'visible';
      if (!lastInbound && toAdd.length && appAway) {
        // The other half of the same question: a flush that added messages while the app was away and
        // raised nothing has either seen only own/system rows, or lost them to a predicate.
        const awayState = isMobileTauriRuntime()
          ? isAppInForeground()
            ? 'no longer active'
            : 'backgrounded'
          : document.visibilityState;
        console.log(
          `[NOTIF] Batch into "${normalized}" added ${toAdd.length} while ${awayState}, none of them an inbound message - nothing to raise.`
        );
      }
      // AND ONLY AN ARRIVAL IS NEWS. `brandNew` means "not already in the in-memory map", which on a
      // cold start is EVERY message a peer sends back - the map is being filled for the first time.
      // So the history bundle that repairs a device (`[HISTORY_BUNDLE]`, `systemMessageHandler`) came
      // through here at every launch and raised a notification for its last message: the one the user
      // had already read the notification for, and dismissed. That is `G2` in the user's words -
      // "une notification que j'ai ignoree se raffiche au lancement de l'app" - and the timing said
      // so, because a dismissal only survives until the next launch.
      //
      // The fix is not a clock and not a ledger: the caller KNOWS which of the two it is handing over,
      // and used to throw that away at the door. A restore is silent here, always, on every platform.
      if (lastInbound && origin === 'restore') {
        console.log(
          `[NOTIF] Batch into "${normalized}" restored ${toAdd.length} message(s) from an archive - a replay is not an arrival, nothing raised.`
        );
      } else if (lastInbound) {
        const inbound = toAdd.filter((msg) => isInbound(msg) && !catchUpIds.has(msg.id));
        const frameOfRow = framesByRowOf(messages);
        notifyInbound(
          ctx,
          normalized,
          convo,
          lastInbound.senderId,
          lastInbound.content,
          // ANY message of the flush, not the last one: at `mentions` a catch-up whose mention is not
          // its final line is still a mention, and the one banner must say so.
          inbound.some((msg) =>
            mentionsUser(
              msg.content,
              ctx.userId,
              everyoneMentionOf(isChannelConversationId(normalized), everyoneVouchedIds.has(msg.id))
            )
          ),
          false,
          false,
          lastInbound.timestamp.getTime(),
          lastInbound.serverTimestamp,
          // THE FLUSH RAISES ONE BANNER FOR N MESSAGES, and the server may have pushed each of them.
          inbound.length,
          inbound.map((msg) => ({
            senderId: msg.senderId,
            at: msg.timestamp.getTime(),
            serverAt: msg.serverTimestamp ?? 0,
            // The queue row this message came from: the id a wake notice announced it by.
            frameId: frameOfRow.get(msg.id)?.[0] ?? '',
          })),
          // The banner's message is the LAST one, so its proof is the one that names the speaker.
          authorProvenIds.has(lastInbound.id),
          arrival.seen
        );
      }

      publishTabMessageUpdate({
        type: 'messages_batch',
        conversationId: normalized,
        // AND THE PREVIEWS IT UPGRADED, as shown: a follower holding the caption takes the body
        // (`mergeRelayedBatch`) - the window holds upgrades since #4054, so this is their only relay.
        messages:
          upgradedById.size > 0
            ? [...toAdd, ...merged.filter((m) => upgradedById.has(m.id))]
            : toAdd,
        ...tabSeed(advanceLastMessageAt(base.lastMessageAt, toAdd)),
        unreadCount: nextUnreadCount,
      });
    } catch (e) {
      console.error(
        `[ADD_MSG] Batch into "${normalized}": announcing ${brandNew.length} message(s) failed - their rows are written all the same:`,
        e
      );
    }

    // Single batch DB write (community channels are server-authoritative). An upgrade rewrites the
    // preview it replaces; a NEW row is written only where no row stands - another writer (the
    // archive replay runs outside the inbound drain) may have written the id since the read above,
    // and its row then stands and memory takes it (`showStoredInstead`).
    if (ctx.storage && persisted && (upgradeRows.length > 0 || newRows.length > 0)) {
      const write: BatchRowWrite = {
        conversationId: normalized,
        upgradeRows,
        newRows,
        consumedById,
        framesByRow: framesOfWrittenRows(framesByRowOf(messages), upgradeRows, newRows),
      };
      const failure = await writeOrKeep(ctx, write);
      if (failure !== null) {
        // SHOWN AND NOT STORED: kept for the next checkpoint's hold, which retries it and refuses
        // the export while it fails (rows before ratchet) - a poison row is dropped instead
        // (`writeOrKeep`). Said once, here; the retries say one line each.
        console.error(
          `[DB] batchAddMessages failed - row(s) of "${normalized}" shown and NOT stored, kept for the next checkpoint's hold:`,
          failure
        );
      }
      // Kept between the read above and the writes: settled now, against the rows that stand. The
      // batch is rendered and written by now, so a failure here is ITS OWN line - never a throw
      // that would make the caller keep a batch that is already done.
      try {
        await settlePendingFor(pendingDeps(ctx), normalized, batchIds);
      } catch (e) {
        console.error(
          `[PENDING] the mutations kept for ${batchIds.length} message(s) of "${normalized}" were not settled after their write - they stay kept:`,
          e
        );
      }
    }

    // NOTHING HERE MOVES THE PANE. Persisting a message used to end with a bare
    // `chatContainer.scrollTop = chatContainer.scrollHeight`, asking nobody - not whether the
    // reader had scrolled up to read, and not even whether this message belongs to the thread they
    // have open, since `getChatContainer()` is whichever one that is. `ChatArea` owns the position
    // and decides it with `respondToNewMessage`, from the one stick-to-bottom flag.
  }

  /**
   * A batch's write, its own seam so a checkpoint's hold can retry what failed
   * ({@link unstoredRowWrites}). Resolves `null` once every row is on disk (or another writer's row
   * stands for it), and the failure otherwise - never thrown, and NOT logged here: the batch says it
   * once and a retry says one line for all its writes.
   */
  async function writeBatchRows(ctx: MessagingContext, write: BatchRowWrite): Promise<unknown> {
    const { conversationId, upgradeRows, newRows, consumedById } = write;
    if (!ctx.storage) return null;
    try {
      // An upgrade row carries no reactions, edit or deletion of its own: written by
      // compare-and-set onto the stored row, it adds to them and never erases them.
      const { merged, notMerged } = await mergeShownUpgrades(ctx, conversationId, upgradeRows);
      // NEVER AN INSERT INTO A CONVERSATION THAT LEFT THE MAP (reviews of #3988). ONE question,
      // asked after the merge's await and before every insert and the conversation's own write: a
      // conversation deleted while this write waited - a live batch, a stored preview's upgrade, a
      // kept write retried by a checkpoint's hold - took its rows with it, and inserting them would
      // resurrect rows of a removed conversation. The merge above is safe (it rewrites only a row
      // that stands). The rows are DROPPED, said with their frames, and the write reports success:
      // there is nothing left to retry, so the hold it refused is released.
      if (!ctx.conversations.has(conversationId)) {
        const dropped = [...notMerged, ...newRows];
        if (dropped.length > 0) {
          const frames = dropped.flatMap((row) => write.framesByRow.get(row.id) ?? []);
          console.warn(
            `[ADD_MSG] ${dropped.length} row(s) of "${conversationId}" dropped, not inserted: the conversation left the map before their write (${ORPHAN_REMOVERS}) - nothing written into it, frame(s) ${frames.join(',')}`
          );
        }
        await removeSettled(
          ctx,
          [...merged].flatMap((id) => consumedById.get(id) ?? [])
        );
        return null;
      }
      // REGISTERED IN THE SAME STEP AS THE CHECK, no await between them (`conversationRowWrites.ts`):
      // a removal takes the conversation out of the map, then waits for this before clearing the
      // store, so these inserts land before the clear and are taken by it - never after it.
      const releaseRowWrite = beginConversationRowWrite(conversationId);
      try {
        return await insertBatchRows(ctx, write, merged, notMerged);
      } finally {
        releaseRowWrite();
      }
    } catch (e) {
      return e ?? new Error('batch write failed');
    }
  }

  /** {@link writeBatchRows}' inserts and conversation row, once the map has said the conversation stands. */
  async function insertBatchRows(
    ctx: MessagingContext,
    write: BatchRowWrite,
    merged: ReadonlySet<string>,
    notMerged: StoredMessage[]
  ): Promise<null> {
    const { conversationId, newRows, consumedById } = write;
    if (!ctx.storage) return null;
    const inserted = await ctx.storage.saveMessagesIfAbsent(notMerged, ctx.deviceKeyB64);
    const left = notMerged.length - inserted.size;
    if (left > 0) {
      console.log(
        `[ADD_MSG] ${left} shown preview(s) of "${conversationId}" are no longer previews in the store - the arriving body leaves them as they are`
      );
    }
    const written = await ctx.storage.saveMessagesIfAbsent(newRows, ctx.deviceKeyB64);
    const standing = newRows.filter((row) => !written.has(row.id)).map((row) => row.id);
    if (standing.length > 0) await showStoredInstead(ctx, conversationId, standing);
    await removeSettled(
      ctx,
      [...merged, ...inserted, ...written].flatMap((id) => consumedById.get(id) ?? [])
    );
    await ctx.saveConversation(conversationId);
    return null;
  }

  // ── Send ──────────────────────────────────────────────────────────────────

  /** Main send handler: verifies MLS membership, uploads any pending media files (with client-side AES-GCM encryption), then sends a text message. Handles channel (REST) and DM/group (MLS) paths. */
  /**
   * @param opts.files Send exactly these instead of draining the pending queue, and leave the
   *        queue untouched. One caller: a voice note, which the recorder's gesture has already
   *        committed and which must not carry along whatever else the composer happens to hold.
   * @param opts.elsewhere The files were NOT sent from this conversation's composer (the camera
   *        tab's "Envoyer a...", `sendImageTo`), so nothing of that composer is touched: the reply
   *        armed there stays armed for the member's own next message, a refused file is never
   *        re-staged there, and no banner is raised on whatever conversation is on screen (the
   *        refusal is logged, and the caller says it). The answer is then exact: `true` when every
   *        file was queued, `false` otherwise. No caption goes with such a send.
   */
  async function handleSendChat(
    ctx: MessagingContext,
    messageText: string,
    opts?: {
      files?: import('$lib/media').PendingMediaFile[];
      elsewhere?: boolean;
      /**
       * The text is queued (outbox or salon ledger); its delivery may still be pending. `durable` is
       * false when the salon ledger refused the write.
       */
      onEnqueued?: (durable: boolean) => void;
    }
  ): Promise<boolean | undefined> {
    const elsewhere = opts?.elsewhere === true;
    const text = elsewhere ? '' : messageText.trim();
    const sendsQueue = !opts?.files;
    /** The banner of the conversation on screen - never raised by a send made from elsewhere. */
    const sayOnScreen = (message: string) => {
      if (elsewhere) {
        if (message) ctx.log(`[SEND] (sent from elsewhere, no banner) ${message}`);
      } else ctx.setSendError(message);
    };
    const filesToSend = opts?.files ?? [...pendingMediaFilesFor(ctx.selectedContact)];
    const fileEntries = filesToSend;
    const mediaCaption = text || undefined;
    let sentMediaMessageCount = 0;
    /** A held salon upload was refused because the account signed out - see the media catch. */
    let sessionEndedDuringSend = false;
    /** A file of this send was refused and given back to the staging (the catch below). */
    let mediaRestaged = false;
    /** The conversation left the map between the tap and a file's write - see the media loop. */
    let conversationGoneDuringSend = false;

    // JSON-quoted: a `"` in a member's text closes a hand-written quote, and the in-app log's
    // redaction then keeps the words after it as ordinary log words (appLogRedact, 2026-10-14).
    ctx.log(
      `[SEND] handleSendChat: contact=${JSON.stringify(ctx.selectedContact)} chars=${text.length} files=${filesToSend.length}`
    );

    if (!text && filesToSend.length === 0) {
      ctx.log('[SEND] Abort: no text and no file');
      return;
    }
    if (!ctx.selectedContact) {
      ctx.log('[SEND] Abort: no contact selected.');
      // FALSE: nothing was queued, so the caller gives the text back.
      return false;
    }
    const convo = ctx.conversations.get(ctx.selectedContact);
    if (!convo) {
      ctx.log(`[SEND] Abort: no conversation found for "${ctx.selectedContact}".`);
      return false;
    }

    // A row typed "Mes notes" takes a text OR a file only when its MLS tree says so (nothing is claimed yet).
    const sentTo = ctx.selectedContact;
    const selfRefusal: { why: 'not_held' | 'unreadable' | 'foreign' } = { why: 'foreign' };
    if (
      convo.conversationType === 'self' &&
      !(await confirmSelfStrict(ctx, sentTo, (why) => {
        selfRefusal.why = why;
      }))
    ) {
      ctx.log('[SEND] Abort: the row is typed Mes notes but its MLS tree does not confirm it.');
      // Say what is true: the group is still arriving from another device (nothing to do), or it is held
      // but its tree throws (not readable on this device now), or the tree is not the account's own.
      sayOnScreen(
        selfRefusal.why === 'not_held'
          ? m.conversation_self_arriving()
          : selfRefusal.why === 'unreadable'
            ? m.conversation_self_unreadable()
            : m.chat_send_error_generic()
      );
      return false;
    }

    const sentFrom = ctx.selectedContact;
    const isChannel = isChannelConversationId(ctx.selectedContact);
    ctx.log(
      `[SEND] convo: groupId="${convo.id}" lifecycle=${convo.lifecycle} isChannel=${isChannel}`
    );

    // THE STAGED FILES ARE CLAIMED IN THE TICK THEY ARE READ, BEFORE THE FIRST AWAIT. A send still
    // awaits before its entry is durable - the file read, the pair write, a held salon - and the
    // staging used to be cleared only after a pre-send barrier that lasted 18 s on a stalled link
    // (2026-10-31): every Send tap meanwhile read the same files again and queued another copy under
    // a new id - 13 taps, 13 copies of one video. Now a second Send finds nothing staged and aborts
    // as an empty send. ONLY WHAT THIS SEND TOOK leaves: a file staged in the same conversation
    // meanwhile belongs to the NEXT send. A voice note (`opts.files`) never entered the staging.
    /** The account that tapped: a failure after a sign-out gives nothing back to the next one. */
    const tapGeneration = signOutGeneration();
    if (sendsQueue && fileEntries.length > 0) {
      setPendingMediaFiles(
        sentFrom,
        pendingMediaFilesFor(sentFrom).filter((entry) => !fileEntries.includes(entry))
      );
    }

    // A DM/GROUP FILE IS QUEUED AT THE TAP, LIKE A TEXT. Its placeholder and its outbox entry are
    // written below with no wait before them; whether the group can take it NOW is the outbox's
    // question, asked at the flush exactly as it is for a text: `waitForMessageQueueIdle('outbox
    // flush')` before any lane runs (so the file is sealed at the current epoch), then per entry the
    // `isGroupHealthy` gate (a row awaiting re-admission is HELD there and resumed by its Welcome),
    // `isGroupActive` (an evicted group retires the entry) and the deleted-group read - all three
    // BEFORE the upload is paid. A composer-side barrier answered the same questions a second time,
    // earlier and slower (18 s on a stalled link, 2026-10-31, with nothing on screen meanwhile), and
    // its answer could go stale before the flush ran anyway. The one refusal left is the text path's
    // own (`sendChatMessage`): a conversation deleted server-side takes nothing new.
    if (filesToSend.length > 0 && !isChannel && convo.lifecycle === 'removed') {
      if (sendsQueue) {
        restageInOrder(sentFrom, fileEntries);
        ctx.log(
          `[SEND] media refused: ${sentFrom.slice(0, 8)}… is deleted, ${fileEntries.length} file(s) back in its staging`
        );
      } else {
        // A voice note or a chat-reel take never came from the staging: it is lost, and said so.
        ctx.log(
          `[SEND] media refused: ${sentFrom.slice(0, 8)}… is deleted, ${fileEntries.length} file(s) NOT re-staged (a voice note or a chat-reel take)`
        );
      }
      // No await since the tap: the conversation on screen is still `sentFrom`.
      sayOnScreen(m.chat_conversation_deleted_message());
      // FALSE: nothing was queued, so the composer gives back the caption it cleared at the tap.
      return false;
    }

    // A send made from elsewhere is not an answer: the reply armed in this composer stays armed.
    const currentReplyingTo = elsewhere ? null : (replyByConversation.get(sentFrom) ?? null);
    if (!elsewhere) replyByConversation.delete(sentFrom);
    // THE REPLY ARMED AT THE TAP GOES WITH THE FIRST FILE, like the caption: a message that answers
    // another stays an answer whether it is typed or carries a photo (owner, 2026-11-10: the reply
    // was consumed here and the file went out as a plain message).
    const quoted = currentReplyingTo ? quoteReference(currentReplyingTo) : undefined;
    const mediaReplyTo: OutboxEntry['replyTo'] = quoted
      ? { id: quoted.id, senderId: quoted.senderId, preview: quoted.content }
      : undefined;
    if (quoted && fileEntries.length > 0) {
      ctx.log(
        `[REPLY] ${sentFrom.slice(0, 8)}… the reply to ${quoted.id.slice(0, 8)}… goes with the first of ${fileEntries.length} file(s)`
      );
    }
    sayOnScreen('');

    const mediaTypeFromMime = (mime: string): 'image' | 'video' | 'audio' | 'file' =>
      mime.startsWith('image/')
        ? 'image'
        : mime.startsWith('video/')
          ? 'video'
          : mime.startsWith('audio/')
            ? 'audio'
            : 'file';

    // ONE SEND, ONE BATCH: the photos and videos picked together and sent in this gesture share an id
    // every reader groups them by (`MediaMsg.batch_id`); two separate sends never do, whatever the gap.
    const batches = assignMediaBatch(
      fileEntries.map((entry) => mediaTypeFromMime(entry.file.type)),
      () => crypto.randomUUID()
    );
    if (batches.some(Boolean)) {
      ctx.log(
        `[SEND] ${fileEntries.length} file(s) of one send: ${batches[batches.findIndex(Boolean)]?.batchCount} photos/videos stacked as one batch`
      );
    }

    if (fileEntries.length > 0) {
      // The staging was claimed at the tap, above; a failure below re-stages what is unsent.
      // EVERY FILE OF ONE TAP IS DATED BY THE TAP, one millisecond apart in staging order: the queue
      // orders by `sentAt`, and dating each file once the previous one's write had ended let a text
      // typed during a long write fall BETWEEN two files the member sent before it.
      const tappedAt = Date.now();
      // WHERE THE FILES GO: the conversation the send was made in, or - when a duplicate-group merge
      // re-keyed that DM while the send was reading a file - the row it was moved to.
      let sendKey = sentFrom;
      let sendGroupId = convo.id;
      try {
        for (let index = 0; index < fileEntries.length; index++) {
          const entry = fileEntries[index];
          const captionForFile = index === 0 ? mediaCaption : undefined;
          const replyForFile = index === 0 ? mediaReplyTo : undefined;
          const echoReplyForFile = index === 0 ? quoted : undefined;
          const messageId = crypto.randomUUID();
          const sentAt = tappedAt + index;

          // WHAT THE FILE IS, said once for both paths: the queue entry's description and the
          // placeholder envelope the row is drawn with until its upload names the blob.
          const type = mediaTypeFromMime(entry.file.type);
          const described: Omit<NonNullable<OutboxEntry['media']>, 'fileBytes'> = {
            kind: mediaKindFromEnvelope(type),
            mimeType: entry.file.type,
            size: entry.file.size,
            fileName: entry.file.name,
            width: entry.width,
            height: entry.height,
            ...(entry.placeholder ? { placeholder: entry.placeholder } : {}),
            caption: captionForFile,
            ...(entry.voiceNote ? { voiceNote: true } : {}),
            ...(entry.durationMs ? { durationMs: entry.durationMs } : {}),
            ...(entry.loudness ? { loudness: entry.loudness } : {}),
            ...batches[index],
          };
          // The quote the placeholder row is drawn with (the real envelope is built from the same
          // reference once the upload names the blob).
          const placeholderReply = echoReplyForFile
            ? {
                id: echoReplyForFile.id,
                senderId: echoReplyForFile.senderId,
                content: echoReplyForFile.content,
              }
            : undefined;
          const placeholder = mediaPlaceholder(described, placeholderReply);

          if (isChannel) {
            // A SALON ATTACHMENT IS DRAWN AT THE TAP, AND ITS ROW CARRIES ITS UPLOAD (2026-11-02).
            // It used to be uploaded INLINE with no row at all: the file left the composer and the
            // message appeared only when the server's frame came back - for a heavy file, a long
            // silence the member read as a lost message. The echo is drawn now (memory only, like a
            // salon text's), and `salonAttachmentSend.ts` waits for the salon's gate, uploads with
            // real progress into the row's upload view, then hands the message to the salon send.
            await addMessageToChat(ctx.userId, placeholder, sentFrom, ctx, {
              messageId,
              status: 'pending',
              timestamp: new SvelteDate(sentAt),
              skipDbSave: true,
              salonEcho: true,
              ...(echoReplyForFile ? { replyTo: echoReplyForFile } : {}),
            });
            // The salon left the map since the tap (`addMessageToChat` buffers instead of drawing):
            // no row means no upload, and the catch gives the file back to the staging.
            if (!ctx.conversations.get(sentFrom)?.messages.some((row) => row.id === messageId)) {
              throw new SalonEchoNotDrawnError(messageId);
            }
            startSalonAttachment({
              // The account that TAPPED: a sign-out during the echo write above starts nothing.
              generation: tapGeneration,
              messageId,
              conversationKey: sentFrom,
              sentAt,
              file: entry.file,
              media: described,
              replyTo: replyForFile,
              deps: salonAttachmentDeps(ctx, sentFrom, convo, messageId, {
                width: entry.width,
                height: entry.height,
              }),
              // Its file and ledger entry are kept on the device before the first byte leaves.
              userId: ctx.userId,
            });
          } else {
            // MLS: queue the media. The flusher uploads then sends once the group is ready
            // (the optimistic message shows a skeleton + pending clock until then).
            // READ BEFORE THE PLACEHOLDER IS WRITTEN: a read that throws (revoked file, no memory)
            // after it left a `mediaId: ''` row with no outbox entry - an orphan the bubble could only
            // draw as a spinner for ever. The catch below re-stages the file when this throws.
            // IN FLIGHT FROM BEFORE THE PLACEHOLDER: the bubble must not read the outbox's "absent"
            // during the durable INSERT as an orphan (outboxActivity).
            const endInflight = beginOutboxEnqueue(messageId);
            try {
              const fileBytes = new Uint8Array(await entry.file.arrayBuffer());
              // PROVED NON-EMPTY BEFORE ANYTHING IS WRITTEN: a media entry with no byte can never
              // upload, and once queued it is a message the member sees stuck (P1, 1.8.1). Every
              // staged file was read at the pick (`ownPickedFile`), so reaching this is a path that
              // staged without it - refused here, typed, and never re-staged by the catch below.
              if (fileBytes.length === 0) {
                console.error(
                  `[MEDIA] ${messageId.slice(0, 8)}… a staged ${entry.file.type || 'typeless'} file read EMPTY at the send - not queued (staged without its bytes read at the pick)`
                );
                throw new PickedFileUnreadableError('empty', entry.file.size);
              }
              const outboxEntry: OutboxEntry = {
                id: messageId,
                conversationId: convo.id,
                sentAt,
                kind: 'media',
                media: { ...described, fileBytes },
                ...(replyForFile ? { replyTo: replyForFile } : {}),
                status: 'pending',
                attempts: 0,
                createdAt: sentAt,
              };
              // THE PLACEHOLDER AND ITS ENTRY ARE ONE WRITE, as a text's echo and entry are
              // (`sendChatMessage`): a kill between two writes left a `mediaId: ''` row no queue
              // knew about. `pairWritten` is what `addMessageToChat` REPORTS it wrote, never
              // inferred; a pair write that failed is thrown typed, and the outbox then writes its
              // own row. Either way the entry is durable before the upload starts, so the file
              // survives a kill between the tap and its transfer.
              let pairWritten = false;
              // THE ACCOUNT IS ASKED BEFORE EACH WRITE, not once at the tap: the read above and the
              // pair write below are awaits, and a sign-out inside one hands `enqueueOutboxMessage`
              // (the module's ACTIVE controller) to the next account, which would send this file
              // as itself (review of #2874, M1). Dropped, never re-staged, and said in the log.
              if (signOutGeneration() !== tapGeneration) {
                ctx.log(
                  `[MEDIA] ${messageId.slice(0, 8)}… dropped before its write: signed out since the tap`
                );
                sessionEndedDuringSend = true;
                break;
              }
              // AND THE CONVERSATION, with no await from here to the write: one that left the map
              // since the tap would send this placeholder into the orphan buffer, which is not where
              // a send belongs (review of #2874). Two ways out of the map, two answers:
              //  - RE-KEYED: a duplicate-group merge moved the DM's row to the group just joined
              //    (`setupMessageHandler`, the Welcome path). The file follows it, found by the same
              //    predicate the merge used, so the two cannot disagree about which row the DM is;
              //  - GONE (deleted, left): the file is dropped and the MEMBER IS TOLD, never only the
              //    log - a file and its caption vanishing behind a log line is a silent loss.
              if (!ctx.conversations.get(sendKey)) {
                const followed =
                  (convo.conversationType ?? 'group') === 'direct'
                    ? findDirectConversationByPeer(
                        ctx.conversations,
                        convo.directPeerId ?? convo.contactName
                      )
                    : undefined;
                if (followed) {
                  ctx.log(
                    `[MEDIA] ${messageId.slice(0, 8)}… ${sendKey.slice(0, 8)}… was re-keyed to ${followed[0].slice(0, 8)}… since the tap (a duplicate group merged) - the file follows it`
                  );
                  [sendKey, sendGroupId] = [followed[0], followed[1].id];
                  outboxEntry.conversationId = sendGroupId;
                } else {
                  ctx.log(
                    `[MEDIA] ${messageId.slice(0, 8)}… dropped before its write: ${sendKey.slice(0, 8)}… left the conversation list since the tap - ${fileEntries.length - index} file(s) not sent`
                  );
                  sayOnScreen(m.chat_media_conversation_gone());
                  conversationGoneDuringSend = true;
                  break;
                }
              }
              try {
                await addMessageToChat(ctx.userId, placeholder, sendKey, ctx, {
                  messageId,
                  status: 'pending',
                  timestamp: new SvelteDate(sentAt),
                  outboxEntry,
                  onPairWritten: () => {
                    pairWritten = true;
                  },
                  ...(echoReplyForFile ? { replyTo: echoReplyForFile } : {}),
                });
              } catch (pairError) {
                // GONE BETWEEN THE CHECK ABOVE AND THE WRITE: nothing was written, and nothing may be
                // queued - the same answer as the check, said to the member the same way.
                if (pairError instanceof ConversationGoneError) {
                  ctx.log(
                    `[MEDIA] ${messageId.slice(0, 8)}… refused at its write: ${sendKey.slice(0, 8)}… left the conversation list - ${fileEntries.length - index} file(s) not sent`
                  );
                  sayOnScreen(m.chat_media_conversation_gone());
                  conversationGoneDuringSend = true;
                  break;
                }
                if (!(pairError instanceof MessagePairWriteError)) throw pairError;
                // THE ENTRY REACHED DISK ALONE (SQLite writes it first): the queue owns it, so it
                // is not written a second time and the file is not given back (M2).
                pairWritten = pairError.entryWritten;
                ctx.log(
                  pairError.entryWritten
                    ? `[MEDIA] ${messageId.slice(0, 8)}… its entry was written WITHOUT its placeholder row - the queue owns it: ${String(pairError.cause)}`
                    : `[MEDIA] ${messageId.slice(0, 8)}… its placeholder and entry were NOT written together - the outbox writes its own row: ${String(pairError.cause)}`
                );
              }
              if (signOutGeneration() !== tapGeneration) {
                // Whatever was written stays in the LEAVING account's store, whose own queue sends
                // it at its next sign-in; it is never handed to the next account's.
                ctx.log(
                  `[MEDIA] ${messageId.slice(0, 8)}… not handed to the queue: signed out during its write (written=${pairWritten})`
                );
                sessionEndedDuringSend = true;
                break;
              }
              try {
                await enqueueOutboxMessage(
                  outboxEntry,
                  pairWritten ? { alreadyDurable: true } : undefined
                );
              } catch (enqueueError) {
                // THE ROW IS ON DISK BESIDE ITS PLACEHOLDER: the queue owns it - this session's, or
                // the next one's - so the file is neither withdrawn nor re-staged (a second Send
                // would then post it twice). Counted as queued.
                if (enqueueError instanceof MessageWrittenError) {
                  console.error(
                    `[MEDIA] ${messageId.slice(0, 8)}… written with its entry, but the live queue refused it - the next flush sends it:`,
                    enqueueError
                  );
                  ctx.log(
                    `[MEDIA] ${messageId.slice(0, 8)}… durable, the live queue refused it - left to the next flush: ${String(enqueueError.cause)}`
                  );
                  sentMediaMessageCount++;
                  continue;
                }
                // The placeholder is on screen and in the store, and the catch below re-stages the
                // file: leaving the row would be an orphan that a second Send then duplicates.
                ctx.log(
                  `[MEDIA] ${messageId.slice(0, 8)}… not queued, withdrawing its placeholder: ${String(enqueueError)}`
                );
                const current = ctx.conversations.get(sendKey);
                if (current) {
                  ctx.conversations.set(sendKey, {
                    ...current,
                    messages: current.messages.filter((m) => m.id !== messageId),
                  });
                }
                await forgetLocalMessage(messageId, sendGroupId, ctx);
                throw enqueueError;
              }
            } finally {
              endInflight();
            }
          }
          sentMediaMessageCount++;
        }
        // A send from elsewhere is one of several: its caller plays the one tone.
        if (sentMediaMessageCount > 0 && !elsewhere) {
          ctx.playSendTone?.();
        }
      } catch (error) {
        // ONLY WHAT HAPPENS BEFORE A ROW EXISTS LANDS HERE: the file read, the pair write, the
        // queue's refusal, an echo that could not be drawn. A salon upload no longer does - its row
        // carries its failure, with its Retry (`salonAttachmentSend.ts`). The status is READ rather
        // than assumed: `refusalStatus` answers null for the queue's own failures, and the generic
        // line stands.
        const status = refusalStatus(error);
        // A FILE WITH NO BYTE IS NEVER GIVEN BACK: re-staged, the next Send would refuse it again.
        const emptyFile = error instanceof PickedFileUnreadableError;
        const mediaRefusal = emptyFile
          ? m.chat_media_unreadable()
          : (describeApiRefusal(status, m.chat_media_action_send()) ??
            enqueueRefusalMessage(error));
        // The file that threw is the first one not sent: the loop stops at it.
        const restageable = fileEntries.slice(sentMediaMessageCount + (emptyFile ? 1 : 0));
        const unsent = fileEntries.length - sentMediaMessageCount;
        // The staging is per conversation, but the refusal is said on the banner of the conversation
        // ON SCREEN: an unsent file goes back only where the member still is, so the banner and the
        // file are seen together.
        if (signOutGeneration() !== tapGeneration) {
          // THE ACCOUNT THAT MADE THIS SEND HAS LEFT. Nothing of it may reach the next account: this
          // composable outlives a sign-out, so a re-staged file would sit in the NEXT account's
          // composer, and the caption below would be held for the next session's gate and sealed
          // by whoever signs in. No banner either - it would be the next account's.
          sessionEndedDuringSend = true;
          ctx.log(
            `[MEDIA] ${unsent} file(s) dropped, not re-staged: signed out since the tap (${String(error)})`
          );
        } else if (elsewhere) {
          // NOT FROM THIS COMPOSER: nothing goes back into it, and the caller counts the refusal.
          console.error(
            `[MEDIA] ${sentFrom.slice(0, 8)}… ${unsent} file(s) sent from elsewhere NOT queued (status=${status ?? 'none'}): ${String(error)}`
          );
        } else if (ctx.selectedNow() === sentFrom) {
          if (restageable.length > 0) restageInOrder(sentFrom, restageable);
          mediaRestaged = restageable.length > 0;
          // THE FIRST FILE WAS NOT SENT: the reply it carried goes back with it, so the retry is
          // still an answer.
          if (sentMediaMessageCount === 0 && currentReplyingTo) {
            replyByConversation.set(sentFrom, currentReplyingTo);
            ctx.log(`[REPLY] re-armed in "${sentFrom.slice(0, 8)}…": its file was given back`);
          }
          ctx.setSendError(mediaRefusal);
          ctx.log(
            `[MEDIA] send failed (status=${status ?? 'none'}), ${restageable.length} file(s) re-staged${emptyFile ? ', 1 empty file dropped' : ''}: ${String(error)}`
          );
        } else {
          // THE MEMBER MOVED ON. The refusal can only be said on the banner of the conversation now
          // on screen, so the file is dropped and that banner names the cause, rather than waiting
          // unexplained in a composer the member is not looking at.
          ctx.setSendError(m.chat_media_dropped_other_conversation({ cause: mediaRefusal }));
          ctx.log(
            `[MEDIA] send failed (status=${status ?? 'none'}), ${unsent} file(s) DROPPED, not re-staged: the conversation changed since the send: ${String(error)}`
          );
        }
      }
    }

    // A send from elsewhere carries no caption: its answer is whether every file was queued.
    if (elsewhere) return sentMediaMessageCount === fileEntries.length;
    if (sessionEndedDuringSend) {
      ctx.log('[SEND] caption not sent: the session ended during the media send');
      return;
    }
    if (conversationGoneDuringSend) {
      // The banner above already said it. FALSE when nothing of this send went out, so the composer
      // gives the caption back to the draft it was written in rather than losing it as well.
      ctx.log('[SEND] caption not sent: the conversation left the list during the media send');
      return sentMediaMessageCount === 0 && text ? false : undefined;
    }
    // THE CAPTION BELONGS TO THE FIRST FILE, and a refused first file given back to the staging
    // takes it back with it: sent alone it would arrive as a text that captions nothing (review of
    // #2874, L3). FALSE, so the composer gives it back to the draft beside the file. A file DROPPED
    // because the member moved on (L4) leaves its caption to be sent, so the words are not lost too.
    if (mediaRestaged && sentMediaMessageCount === 0 && text) {
      ctx.log('[SEND] caption not sent alone: its file was refused - given back with it');
      return false;
    }
    if (sentMediaMessageCount > 0 || !text) return;

    // THE CONVERSATION THE SEND WAS MADE IN, never the one on screen now: a salon upload may have
    // been held for its salon above, and a caption falling through to here after a refused upload
    // went to whichever conversation the member had moved to meanwhile.
    const result = await sendChatMessage(
      text,
      sentFrom,
      currentReplyingTo,
      makeSendDeps(ctx, convo),
      opts?.onEnqueued ? { onEnqueued: opts.onEnqueued } : undefined
    );

    // Text/reply now always succeed (captured into the outbox); only a hard block
    // (deleted group) or a channel error surfaces a message to the user.
    if (!result.success) {
      if (result.error) {
        ctx.log(`[SEND] Failed: ${result.error}`);
        // A SALON SEND MAY ANSWER LONG AFTER THE CLICK - held until its salon loads - and the
        // banner belongs to the conversation on screen. Its row keeps the failure either way.
        if (ctx.selectedNow() === sentFrom) ctx.setSendError(result.error);
        else ctx.log(`[SEND] banner not shown: the conversation changed since the send`);
      }
      // THE TEXT LIVES IN A ROW (failed, with its retry) when the send was echoed: the composer has
      // nothing to take back, and restoring it would put the message in the thread twice (WP-OFF-2).
      if (result.echoed) return true;
      // Nothing was drawn: the reply target goes back too, so the caller can restore the draft and
      // lose nothing (WP-OFF-1).
      if (isChannel && currentReplyingTo) {
        replyByConversation.set(sentFrom, currentReplyingTo);
      }
      return false;
    }

    ctx.log('[SEND] handleSendChat completed (message queued).');
    ctx.playSendTone?.();
    return true;
  }

  // ── File handling ─────────────────────────────────────────────────────────

  /** Validates and enqueues files for sending. Images are auto-compressed with canvas API before queuing. Files exceeding the configured size limit are rejected with an error message. */
  /**
   * The size ceiling and the image compression, applied to picked files - and NOTHING staged.
   *
   * Split out of {@link handleFilesSelected} because a voice note is sent the moment the finger
   * lifts and never joins the pending queue, yet it must obey exactly the same ceiling and the
   * same refusal message. Two call sites, one rule: a second copy of the size check is a thing
   * that can disagree with the first.
   *
   * A file over the limit is REFUSED, not shrunk: the caller gets a shorter array than it passed, and
   * `refused` says so (a file dropped, whether refused or cancelled, has already been said on the banner
   * where it was a refusal) - the caller never infers it from what the banner shows.
   */
  async function prepareMediaFiles(
    files: File[],
    ctx: MessagingContext,
    hd = false
  ): Promise<{ ready: import('$lib/media').PendingMediaFile[]; refused: boolean }> {
    const readyFiles: import('$lib/media').PendingMediaFile[] = [];
    // THE CEILING IS THE SERVER'S, ASKED FOR RATHER THAN BUILT IN, and `null` means it could not be
    // asked - in which case nothing is refused here and the server's 413 decides, as it always did.
    // It is one request per origin per page, awaited here because this function is already async and
    // a picker that has not yet been answered has nothing to refuse.
    const limits = await mediaService.uploadLimits();
    /**
     * Refuses `file` when it is over the ceiling, saying so; `true` when refused. Asked of the
     * REPORTED size first (a huge file is not read only to be refused), and again of the bytes read
     * when they differ from what the picker reported.
     */
    const refusedAsTooLarge = (file: File): boolean => {
      if (limits === null || !refusedBeforePreparation(file, limits)) return false;
      const size = (file.size / 1024 / 1024).toFixed(1);
      // TOLD the configured ceiling, COMPARED against it minus the AES-GCM tag - see
      // `uploadLimits`. Announcing the compared number would say "49 Mo" of a 50 MB server.
      const mediaMaxSizeMb = Math.round(limits.maxBytes / 1024 / 1024);
      ctx.setSendError(m.chat_media_too_large({ size, limit: mediaMaxSizeMb }));
      // The LOG is dev-facing and stays English, and it names the file the banner cannot: the
      // banner tells the user one file was too big, this says WHICH, so a report of "it refused my
      // picture" is answerable without asking them to reproduce it.
      ctx.log(
        `[MEDIA] refused a ${file.type || 'typeless'} file - ${size} Mo over the ${mediaMaxSizeMb} Mo limit`
      );
      return true;
    };
    for (const picked of files) {
      // A VIDEO IS RE-ENCODED ON THE DEVICE FIRST (decision C3), so its PICKED size says nothing
      // about what is uploaded: a 200 MB camera clip leaves as ~30 MB. The ceiling is the encoder's
      // budget instead, and a video that cannot fit it is refused there, by its own fault. Its
      // source is read whole by the encoder NOW, at the pick, and what is staged is the encoder's
      // own output - so a video already owns its bytes before it is staged.
      // THE BYTES DECIDE, NOT THE LABEL: a picker may hand a clip over typed '' (`looksLikeVideo`).
      if (await looksLikeVideo(picked)) {
        const prepared = await prepareChatVideo(picked, limits?.maxPlaintextBytes, ctx);
        if (prepared) readyFiles.push(prepared);
        continue;
      }
      if (refusedAsTooLarge(picked)) continue;
      // THE BYTES ARE READ NOW, AT THE PICK, AND ONLY THOSE ARE STAGED (`ownPickedFile.ts`): an
      // Android picker's `File` is a view of another app's `content://` URI, and read at the Send
      // tap it came back EMPTY and was queued with zero bytes (P1, 1.8.1). A file with no readable
      // byte is refused here, said, and never staged - so it can never be queued.
      let file: File;
      try {
        file = await ownPickedFile(picked);
      } catch (e) {
        if (!(e instanceof PickedFileUnreadableError)) throw e;
        // A SIZE REFUSAL IS SAID AS ONE: the Android copy handed over an empty file because the
        // pick was over its ceiling, and told the page by name (`pickCopyState`) - "could not be
        // read" would send the member to a file that is perfectly readable.
        const limitMb = e.reason === 'empty' ? pickCopy.takeRefusal(picked.name) : null;
        if (limitMb !== null) {
          ctx.log(
            `[MEDIA] refused a picked ${picked.type || 'typeless'} file: over the ${limitMb} Mo the phone's copy takes`
          );
          ctx.setSendError(m.chat_media_pick_too_large({ limit: limitMb }));
          continue;
        }
        console.error(
          `[MEDIA] refused a picked ${picked.type || 'typeless'} file at the pick (${e.reason}, reported ${e.reportedSize} bytes): ${String(e.cause ?? e.message)}`
        );
        ctx.log(
          `[MEDIA] refused a picked ${picked.type || 'typeless'} file: ${e.reason}, reported ${e.reportedSize} bytes`
        );
        ctx.setSendError(m.chat_media_unreadable());
        continue;
      }
      if (file.size !== picked.size) {
        // The picker's reported length was wrong (a provider that states none says 0): the bytes
        // read are what is sent, and the line says the two differed.
        ctx.log(`[MEDIA] a picked file reported ${picked.size} bytes and read ${file.size}`);
        if (refusedAsTooLarge(file)) continue;
      }
      let entry: import('$lib/media').PendingMediaFile = { file };
      // EVERY PICTURE GOES THROUGH `compressImage`, which re-encodes it (no metadata survives: no
      // GPS, no device) and hands a GIF back as it is, with its size, after SNIFFING its bytes -
      // the label `file.type` is only the picker's guess. One that cannot be re-encoded here is
      // REFUSED and never sent whole (owner, 2026-11-29; wiki chat, "A picture is always re-encoded").
      const { compressImage, chatPhotoPreset, looksLikeImage } = await import('$lib/media');
      if (await looksLikeImage(file)) {
        try {
          const originalSize = file.size;
          const { maxWidth, maxHeight, quality } = chatPhotoPreset(hd);
          const compressed = await compressImage(file, maxWidth, maxHeight, quality);
          entry = {
            file: compressed.file,
            hd,
            // Kept when the encode changed the bytes, so the HD switch can go back to them.
            ...(compressed.reencoded ? { source: file } : {}),
            width: compressed.width > 0 ? compressed.width : undefined,
            height: compressed.height > 0 ? compressed.height : undefined,
          };
          if (compressed.file === file && compressed.width === 0) {
            ctx.log(
              `[MEDIA] a ${file.type} of ${file.size} bytes has no readable size - sent without one`
            );
          }
          if (compressed.file.size < originalSize) {
            const savedPercent = ((1 - compressed.file.size / originalSize) * 100).toFixed(0);
            ctx.log(
              `Image compressee: ${(originalSize / 1024 / 1024).toFixed(1)} Mo -> ${(compressed.file.size / 1024 / 1024).toFixed(1)} Mo (-${savedPercent}%)`
            );
          }
        } catch (e) {
          // NO FALLBACK TO THE ORIGINAL: it carries its metadata. The refusal is said and logged.
          console.warn('[MEDIA] picture refused, not staged:', e);
          ctx.log(`[MEDIA] a ${file.type} of ${file.size} bytes was refused: ${String(e)}`);
          ctx.setSendError(m.image_not_cleanable());
          continue;
        }
      }
      if (entry.file.type.startsWith('image/')) {
        // The receiver's box shows this while the blob downloads (`MediaMsg.placeholder`).
        const { placeholderForImageFile } = await import('$lib/utils/mediaPlaceholder');
        const placeholder = await placeholderForImageFile(entry.file);
        if (placeholder) entry = { ...entry, placeholder };
      }
      readyFiles.push(entry);
    }
    return { ready: readyFiles, refused: readyFiles.length < files.length };
  }

  /**
   * Re-encodes one picked video for the chat (`prepareVideoForUpload`), its progress and cancel
   * drawn by the composer through {@link videoPreparation}.
   *
   * @returns The entry to stage, or `null` when it was refused (said on the banner) or cancelled
   *          (nothing said: the member asked for it).
   */
  function prepareChatVideo(
    file: File,
    maxBytes: number | undefined,
    ctx: MessagingContext
  ): Promise<import('$lib/media').PendingMediaFile | null> {
    // ONE AT A TIME: a second pick while a video is encoding waits for it, so the one progress
    // line and its cancel always belong to the video actually running.
    const run = videoPreparationChain.then(() => prepareOneChatVideo(file, maxBytes, ctx));
    videoPreparationChain = run.catch(() => undefined);
    return run;
  }

  async function prepareOneChatVideo(
    file: File,
    maxBytes: number | undefined,
    ctx: MessagingContext
  ): Promise<import('$lib/media').PendingMediaFile | null> {
    // ALREADY ENCODED AT PICK TIME (`preparedAtPick.ts`): staged as is, never encoded twice.
    const atPick = preparedAtPick(file, maxBytes);
    if (atPick) {
      ctx.log(`[MEDIA] video staged as prepared at pick: ${atPick.file.size} bytes`);
      return {
        file: atPick.file,
        ...(atPick.dims?.width ? { width: atPick.dims.width } : {}),
        ...(atPick.dims?.height ? { height: atPick.dims.height } : {}),
        ...(atPick.placeholder ? { placeholder: atPick.placeholder } : {}),
        ...(atPick.durationMs ? { durationMs: atPick.durationMs } : {}),
        ...(atPick.loudness ? { loudness: atPick.loudness } : {}),
      };
    }
    try {
      const prepared = await prepareVideoForUpload(file, videoPreparation.optionsFor(maxBytes));
      ctx.log(
        `[MEDIA] video prepared: ${(prepared.sourceBytes / 1024 / 1024).toFixed(1)} Mo -> ` +
          `${(prepared.outputBytes / 1024 / 1024).toFixed(1)} Mo, ${prepared.width}x${prepared.height}`
      );
      return {
        file: prepared.file,
        width: prepared.width,
        height: prepared.height,
        // Declared with the message (owner, 2026-11-10): whole ms, never 0 ("not declared").
        durationMs: Math.max(1, Math.round(prepared.durationSeconds * 1000)),
        // Declared with the message: what the reader's player normalises to (owner, 2026-11-11).
        ...(prepared.loudness ? { loudness: prepared.loudness } : {}),
      };
    } catch (e) {
      if (!isVideoPrepareError(e)) throw e;
      const message = videoPrepareFailureMessage(e);
      if (message === null) {
        ctx.log(`[MEDIA] video of ${file.size} bytes not staged: cancelled`);
        return null;
      }
      ctx.log(`[MEDIA] video of ${file.size} bytes refused: ${e.fault} - ${e.message}`);
      ctx.setSendError(message);
      return null;
    } finally {
      videoPreparation.finish();
    }
  }

  /** Stages picked files in the pending queue, to be sent with the next message. */
  async function handleFilesSelected(
    files: File[],
    ctx: MessagingContext,
    opts?: { stillWanted?: () => boolean }
  ) {
    // The conversation the files were picked IN, read before the preparation (a video re-encode)
    // gives the member time to open another one.
    const stagedIn = ctx.selectedContact;
    if (!stagedIn) {
      ctx.log(`[MEDIA] ${files.length} file(s) not staged: no conversation is open`);
      return;
    }
    // A CANAREEL FILMED IN A DM, A GROUP OR A SALON IS SENT AT ONCE, RAW (RC-5, RC-8): the review's
    // "Send" was the send, and the take is safer in a durable queue - the outbox for a DM or a group,
    // the salon ledger for a salon: encrypted, prepared there and resumed after a kill - than in a
    // staging list a reload empties.
    const takes = files.filter(isChatReelTake);
    for (const take of takes) await sendChatReelTake(take, ctx);
    const others = files.filter((f) => !takes.includes(f));
    if (others.length === 0) return;
    const photoHdAtPick = photoHdFor(stagedIn);
    const { ready: readyFiles, refused } = await prepareMediaFiles(others, ctx, photoHdAtPick);
    if (readyFiles.length === 0) return;
    // A SUCCESSFUL PICK CLEARS THE PREVIOUS REFUSAL (1.8.4-alpha.1, Mi 9T: the HEIC notice stayed up over the GIF
    // picked next). Only a notice that is showing is cleared, and never one this very pick raised.
    if (!refused && ctx.getSendError()) ctx.setSendError('');
    // ASKED AFTER THE PREPARATION, which can take seconds: a sign-out during it has already emptied
    // the queues (`forgetAccount`), and staging now would hand this account's file to the next one.
    if (opts?.stillWanted && !opts.stillWanted()) {
      ctx.log(`[MEDIA] ${readyFiles.length} file(s) not staged: no longer wanted (signed out)`);
      return;
    }
    ctx.log(`[MEDIA] ${readyFiles.length} file(s) staged in ${stagedIn}`);
    setPendingMediaFiles(stagedIn, [...pendingMediaFilesFor(stagedIn), ...readyFiles]);
    // The switch may have moved while these were prepared (a video or a big photo takes seconds):
    // a pass re-encodes whatever now disagrees with it.
    if (photoHdFor(stagedIn) !== photoHdAtPick) await queuePhotoSync(stagedIn, ctx);
  }

  /**
   * Sends a finished recording immediately, as its own message.
   *
   * THE GESTURE ALREADY MEANT SEND. `VoiceRecorder` is hold-to-talk with slide-to-cancel: by the
   * time a blob reaches here the user has held the microphone, watched the clock run and lifted
   * their finger AWAY from the bin - three deliberate acts whose only reading is "send this". The
   * recording nevertheless landed in the pending queue and waited for a fourth act, behind a
   * "1 fichier(s) en attente" banner, which is a confirmation the gesture had already given.
   *
   * It goes out ALONE, and that is the reason for the `files` override rather than a stage-then-
   * send: draining the pending queue here would post a half-written caption and any photo staged
   * beside it, neither of which the user asked to send by lifting their finger off a microphone.
   */
  async function sendVoiceNote(
    file: File,
    ctx: MessagingContext,
    loudness: MediaLoudness | null = null
  ) {
    // THE SOUND WAS MEASURED WHILE IT WAS RECORDED (owner, 2026-11-12; `recordingLoudness.ts`):
    // the send waits for nothing more. Carried in `MediaRef.loudness` to every reader's player, DM,
    // group and salon alike - all three leave through `buildMediaMessage`. Null (not measured, or
    // silence) sends the note unmeasured, as every note before this was.
    const { ready } = await prepareMediaFiles([file], ctx);
    // Empty means the ceiling refused it - `prepareMediaFiles` has already said so on both surfaces.
    if (ready.length === 0) return;
    // THIS IS THE ONLY PLACE IN THE APPLICATION THAT KNOWS. Past it, a recording and an imported
    // audio file are the same bytes with the same mime type, and the only thing left to read is a
    // file name the recorder chose - which is a distinction carried in prose. So the gesture is
    // declared here and travels with the message; see `MediaRef.voiceNote`.
    await handleSendChat(ctx, '', { files: ready.map((f) => voiceNoteEntry(f, loudness)) });
  }

  /**
   * Queues the chat camera's RAW take, at once, as a TAKE with ONE SEND (reels-in-chat RC-5, RC-13):
   * the single conversation is the one-target case of "Envoyer a...", through the same rows and the
   * same transaction ({@link sendChatReelTakeTo}).
   */
  async function sendChatReelTake(file: File, ctx: MessagingContext) {
    const sendKey = ctx.selectedContact;
    if (!sendKey) {
      ctx.log(`[MEDIA] a chat reel take was NOT sent: no conversation is open`);
      return;
    }
    await sendChatReelTakeTo(file, [sendKey], ctx);
  }

  /**
   * Queues a RAW take as ONE take and one send per conversation in `targetKeys` (reels-in-chat RC-12,
   * 15.1): written in ONE outbox transaction, every target drawing its own bubble from the press.
   * Nothing is prepared here: the outbox prepares the take inside its upload task, where a kill, a
   * cancel and a weak link are already handled. Only the ThumbHash of the camera's first picture is
   * computed now, so every tile has its picture from the first frame.
   *
   * `opts.takeId` and `opts.awaitsPublish` are for a take ALSO published on CanaReels (15.5): the
   * outbox then waits for the publish step's upload instead of making its own.
   *
   * @returns what was queued (`takeId`, the conversations written), or `null` when nothing was -
   *   no target is held, a sign-out came in between, or the write was refused (the member is told
   *   through `setSendError`).
   */
  async function sendChatReelTakeTo(
    file: File,
    targetKeys: readonly string[],
    ctx: MessagingContext,
    opts: { takeId?: string; awaitsPublish?: boolean } = {}
  ): Promise<{ takeId: string; queued: number } | null> {
    const unique = targetKeys.filter((k, i) => targetKeys.indexOf(k) === i);
    const salonKeys = unique.filter(isChannelConversationId);
    const groupKeys = unique.filter((k) => !isChannelConversationId(k));
    const takeId = opts.takeId ?? crypto.randomUUID();
    ctx.log(
      `[MEDIA] a reel take to ${groupKeys.length} conversation(s) and ${salonKeys.length} salon(s)`
    );
    let queued = 0;
    if (groupKeys.length > 0) {
      const sent = await sendChatReelTakeToGroups(file, groupKeys, ctx, { ...opts, takeId });
      queued += sent?.queued ?? 0;
    }
    if (salonKeys.length > 0) queued += await sendReelToSalons(file, salonKeys, ctx);
    if (queued === 0) return null;
    return { takeId, queued };
  }

  /**
   * One CanaReel take into each salon of `salonKeys` (reels-in-chat RC-8): a salon has no MLS group,
   * so there is no shared outbox take - each salon gets its own ATTACHMENT, drawn at the tap and
   * durable in the salon ledger like any salon file, whose RAW take is encoded once for all of them
   * (`prepareSalonReel`) and uploaded as a `chat-reel`, the message declaring the file so a salon
   * moderator's delete can purge it (15.4). A salon this device does not hold is skipped, said.
   *
   * @returns how many salons the take was handed to.
   */
  async function sendReelToSalons(
    file: File,
    salonKeys: readonly string[],
    ctx: MessagingContext
  ): Promise<number> {
    const tapGeneration = signOutGeneration();
    const sentAt = Date.now();
    const declaration = chatReelPendingDeclaration(sentAt);
    const describe = (
      placeholder?: string
    ): Omit<NonNullable<OutboxEntry['media']>, 'fileBytes'> => ({
      kind: mediaKindFromEnvelope('video'),
      mimeType: file.type,
      size: file.size,
      fileName: file.name,
      ...(placeholder ? { placeholder } : {}),
      prepare: 'chat-reel',
      ...declaration,
    });
    // THE POSTER'S THUMBHASH is computed while the first file is written (started now, awaited only
    // after the first keep), so it never delays the durable point.
    const poster = capturePosterOf(file);
    const placeholderP: Promise<string | undefined> = poster
      ? import('$lib/utils/mediaPlaceholder')
          .then(({ placeholderForImageFile }) =>
            placeholderForImageFile(new File([poster], 'poster.jpg', { type: poster.type }))
          )
          .then((p) => p ?? undefined)
          .catch((e) => {
            console.warn('[MEDIA] reel poster ThumbHash failed - the tile has no placeholder:', e);
            return undefined;
          })
      : Promise.resolve(undefined);
    let started = 0;
    // ONE SALON AT A TIME, each bubble drawn right after ITS OWN keep: the first tap is answered
    // after one file write, not N. THE DURABLE POINT comes first (RC-8 step 4: a kill 0.3 s after
    // the tap lost the take when the keep started after the poster and the echo): the file and the
    // ledger entry are written BEFORE the bubble, the tone or the upload, and the id is LIVE from then
    // (`keptAtTap`), so no orphan sweep takes it while this loop still owns it.
    for (const [index, key] of salonKeys.entries()) {
      const convo = ctx.conversations.get(key);
      if (!convo) {
        ctx.log(`[MEDIA] reel target salon ${key.slice(0, 8)}… skipped: no such salon here`);
        continue;
      }
      if (signOutGeneration() !== tapGeneration) {
        ctx.log(`[MEDIA] reel to salons: signed out after ${started} salon(s) - the rest dropped`);
        break;
      }
      const messageId = crypto.randomUUID();
      const at = sentAt + index;
      const blobKeyB64 = await keepSalonTakeAtTap({
        userId: ctx.userId,
        messageId,
        conversationKey: key,
        sentAt: at,
        file,
        media: describe(),
        log: ctx.log,
      });
      const kept = blobKeyB64 !== null;
      const placeholder = await placeholderP;
      let described = describe(placeholder);
      try {
        described = describe(placeholder);
        if (signOutGeneration() !== tapGeneration) {
          throw new Error('signed out since the tap');
        }
        await addMessageToChat(ctx.userId, mediaPlaceholder(described, undefined), key, ctx, {
          messageId,
          status: 'pending',
          timestamp: new SvelteDate(at),
          skipDbSave: true,
          salonEcho: true,
        });
        if (!ctx.conversations.get(key)?.messages.some((row) => row.id === messageId)) {
          throw new SalonEchoNotDrawnError(messageId);
        }
        if (signOutGeneration() !== tapGeneration) {
          throw new Error('signed out since the tap');
        }
        // The entry gains the poster's ThumbHash the recipients need, after a kill too - only while
        // this send still owns it. A refused rewrite leaves the valid entry without the poster.
        if (kept && placeholder && isSalonTakeKeptAtTap(messageId)) {
          const rewrote = recordSalonTakeEntry(
            { userId: ctx.userId, messageId, conversationKey: key, sentAt: at, media: described },
            blobKeyB64
          );
          if (!rewrote) {
            console.warn(
              `[MEDIA] ${messageId.slice(0, 8)}... ledger refused the poster rewrite - a restart resumes the take without its placeholder`
            );
          }
        }
        startSalonAttachment({
          generation: tapGeneration,
          messageId,
          conversationKey: key,
          sentAt: at,
          file,
          media: described,
          deps: salonAttachmentDeps(ctx, key, convo, messageId, {}, true),
          userId: ctx.userId,
          alreadyKept: kept,
        });
        started += 1;
        if (started === 1) ctx.playSendTone?.();
      } catch (e) {
        // ONE SALON'S FAILURE IS ITS OWN: said, and the others still go. What was kept for a take the
        // member never saw is dropped, or the next salon opening would send it.
        console.error(`[MEDIA] reel take NOT queued in salon ${key.slice(0, 8)}…:`, e);
        ctx.log(`[MEDIA] reel take NOT queued in salon ${key.slice(0, 8)}…: ${String(e)}`);
        // Only while nothing registered it: a throw after `startSalonAttachment` must never drop the
        // blob of a queued attachment.
        if (kept && !isSalonAttachmentPending(messageId))
          await abandonSalonTake(ctx.userId, messageId, String(e), ctx.log);
        if (signOutGeneration() !== tapGeneration) {
          ctx.log(`[MEDIA] reel to salons: signed out - the rest dropped`);
          break;
        }
      }
    }
    ctx.log(
      `[MEDIA] reel take of ${file.size} bytes handed to ${started} of ${salonKeys.length} salon(s)`
    );
    return started;
  }

  /** The DM and group half of {@link sendChatReelTakeTo}: ONE take, one outbox send per conversation. */
  async function sendChatReelTakeToGroups(
    file: File,
    targetKeys: readonly string[],
    ctx: MessagingContext,
    opts: { takeId: string; awaitsPublish?: boolean }
  ): Promise<{ takeId: string; queued: number } | null> {
    const targets: ChatReelTarget[] = [];
    for (const key of targetKeys) {
      const convo = ctx.conversations.get(key);
      if (!convo) {
        ctx.log(`[MEDIA] chat reel target ${key.slice(0, 8)}… skipped: no such conversation here`);
        continue;
      }
      targets.push({ messageId: crypto.randomUUID(), groupId: convo.id, conversationKey: key });
    }
    if (targets.length === 0) {
      ctx.log(`[MEDIA] a chat reel take was NOT sent: no target conversation is held`);
      return null;
    }
    const tapGeneration = signOutGeneration();
    let placeholder: string | undefined;
    const poster = capturePosterOf(file);
    if (poster) {
      const { placeholderForImageFile } = await import('$lib/utils/mediaPlaceholder');
      placeholder =
        (await placeholderForImageFile(new File([poster], 'poster.jpg', { type: poster.type }))) ??
        undefined;
    }
    const sentAt = Date.now();
    const takeId = opts.takeId;
    // IN FLIGHT FROM BEFORE THE ROWS: a bubble must not read the outbox's "absent" during the
    // durable write as an orphan (outboxActivity).
    const endInflights = targets.map((t) => beginOutboxEnqueue(t.messageId));
    let queued = false;
    try {
      const rows = buildChatReelTake({
        takeId,
        sentAt,
        senderId: ctx.userId,
        bytes: new Uint8Array(await file.arrayBuffer()),
        mimeType: file.type,
        fileName: file.name,
        placeholder,
        targets,
      });
      // THE ACCOUNT IS ASKED BEFORE THE WRITE: a sign-out during the reads above would hand this take
      // to the next account's queue (review of #2874, M1).
      if (signOutGeneration() !== tapGeneration) {
        ctx.log(`[MEDIA] chat reel ${takeId.slice(0, 8)}… dropped: signed out since the tap`);
        return null;
      }
      try {
        await enqueueOutboxTake(
          rows.take,
          rows.sends,
          opts.awaitsPublish ? { awaitsPublish: true } : undefined
        );
      } catch (e) {
        // THE ROWS ARE ON DISK (their echo may not be): the queue owns the take and sends it, so the
        // bubbles are drawn below. Anything else wrote nothing, and the member is told.
        if (!(e instanceof MessageWrittenError)) {
          ctx.log(`[MEDIA] chat reel ${takeId.slice(0, 8)}… NOT queued: ${String(e)}`);
          ctx.setSendError(enqueueRefusalMessage(e));
          return null;
        }
        console.error(`[MEDIA] chat reel ${takeId.slice(0, 8)}… queued, with a fault:`, e);
      }
      queued = true;
      ctx.log(
        `[MEDIA] chat reel ${takeId.slice(0, 8)}… of ${file.size} bytes queued raw to ${targets.length} conversation(s) - the outbox prepares it${placeholder ? '' : ' (no poster)'}`
      );
      // The echoes' rows are already on disk (written with the take): drawn only, never written
      // again. A failure drawing one is the bubble's, never the take's: the queue owns the sends.
      for (const [i, send] of rows.sends.entries()) {
        const key = targets[i].conversationKey;
        try {
          await addMessageToChat(ctx.userId, send.message.content, key, ctx, {
            messageId: send.message.id,
            status: 'pending',
            timestamp: new SvelteDate(sentAt),
            skipDbSave: true,
          });
          await ctx.saveConversation(key);
        } catch (e) {
          console.error(
            `[MEDIA] chat reel ${takeId.slice(0, 8)}… queued, but its bubble in ${key.slice(0, 8)}… could not be drawn:`,
            e
          );
        }
      }
      ctx.playSendTone?.();
      return { takeId, queued: targets.length };
    } catch (e) {
      if (queued) throw e;
      // BEFORE the write: the bytes could not be read or the rows not built - nothing is queued.
      console.error(`[MEDIA] chat reel ${takeId.slice(0, 8)}… NOT queued:`, e);
      ctx.setSendError(m.chat_media_send_error_generic());
      return null;
    } finally {
      for (const end of endInflights) end();
    }
  }

  /**
   * Sends a PHOTO from the camera tab's "Envoyer a..." (D-photo, owner 2026-11-16) to every
   * conversation in `targetKeys` as an ORDINARY image message: prepared once, then sent through the
   * composer's own path (`handleSendChat` with `files`, which queues it durably at the tap) once per
   * conversation - so each one is exactly the image a member would have attached there, and the
   * staging of the conversation is never touched. One upload per conversation (a photo is small);
   * the one-file sharing of a reel take is the outbox's video take, which an image does not enter.
   *
   * @returns how many conversations the photo was handed to, or `null` when none (nothing held,
   *   the preparation refused it - already said by `prepareMediaFiles` - or a sign-out came in).
   */
  async function sendImageTo(
    file: File,
    targetKeys: readonly string[],
    ctx: MessagingContext
  ): Promise<number | null> {
    const keys = targetKeys.filter(
      (k, i) => targetKeys.indexOf(k) === i && ctx.conversations.has(k)
    );
    ctx.log(`[MEDIA] a camera photo to ${keys.length} of ${targetKeys.length} conversation(s)`);
    if (keys.length === 0) return null;
    const tapGeneration = signOutGeneration();
    const { ready } = await prepareMediaFiles([file], ctx);
    if (ready.length === 0) return null;
    let handed = 0;
    for (const key of keys) {
      if (signOutGeneration() !== tapGeneration) {
        ctx.log(`[MEDIA] camera photo: signed out after ${handed} send(s) - the rest dropped`);
        break;
      }
      // ONE CONVERSATION'S FAILURE IS ITS OWN: it is counted and said, and the others still go.
      // `elsewhere`: the reply armed in that composer, its staging and the banner are not this send's.
      try {
        const queued = await handleSendChat({ ...ctx, selectedContact: key }, '', {
          files: ready,
          elsewhere: true,
        });
        if (queued) handed += 1;
        else console.error(`[MEDIA] camera photo NOT queued in ${key.slice(0, 8)}…`);
      } catch (e) {
        console.error(`[MEDIA] camera photo NOT sent to ${key.slice(0, 8)}…:`, e);
      }
    }
    if (handed > 0) ctx.playSendTone?.();
    return handed > 0 ? handed : null;
  }

  /** Removes a staged (not yet sent) file from the pending media queue by its index. */
  function removePendingMediaFile(conversationKey: string | null, index: number) {
    if (!conversationKey) return;
    setPendingMediaFiles(
      conversationKey,
      pendingMediaFilesFor(conversationKey).filter((_, i) => i !== index)
    );
  }

  // ── Reactions / edit / delete ─────────────────────────────────────────────

  /**
   * Writes a locally-applied mutation (reaction, edit, delete) back to the encrypted store.
   *
   * The sender never receives an MLS echo of their own control event, so this is the ONLY thing
   * that makes the mutation survive a reload on the device that issued it - the peers get theirs
   * from `systemMessageHandler`. Without it the optimistic in-memory update is dropped on the next
   * load and the pre-edit body comes back.
   *
   * Best-effort by design: the control event is already durable in the outbox, so a failed write
   * costs a stale local row, never a lost mutation for the group.
   *
   * A MESSAGE SHOWN WITH NO ROW UNDER `conversationId` KEEPS THE ACT (`act`) as a pending mutation,
   * as a peer's act is kept: the row may be on its way - a re-keyed 1:1 whose stored history is still
   * moving onto the joined group (review of #3406), a message shown before its writer stored it - and
   * that writer's own look settles the entry (`settlePendingFor`). Written nowhere, the act was on
   * screen only, and a reload brought the old body back.
   *
   * THE KEY IS NORMALIZED HERE, ONCE: every writer settles under the lowercased conversation id, and
   * the callers hand the shown key as they hold it (`selectedContact`, a map key) - an entry kept
   * under another case waited for a look that never came.
   *
   * WRITE FIRST, LOOK SECOND - the protocol of `pendingMutationStore.ts`. The compare-and-set is
   * tried first (the common case costs that one write); only when it wrote nothing does one look at
   * the row's key (`getMessageStanding`) say why, and EVERY outcome but a written row keeps the act: a
   * row still moving here, none yet, or one the merge left because it already carried the shown state
   * - kept, then settled at once by the keep's own look. A row that left between the write and the
   * look is therefore kept, never lost.
   *
   * A ROW THAT STANDS AND DOES NOT OPEN (sealed under another key, or left under the old group by a
   * move) keeps the act too, as a peer's act is kept for such a row: a key change in flight (a PIN
   * reseal) may open it again, and the act would be gone for good. Said once, with that reason.
   */
  async function persistLocalMutation(
    shownKey: string,
    msg: ChatMessage,
    ctx: MessagingContext,
    act: Pick<PendingMutation, 'kind' | 'slot' | 'rank' | 'text' | 'removed'>
  ): Promise<void> {
    if (!ctx.storage) return;
    const conversationId = shownKey.toLowerCase();
    try {
      if (await writeLocalMutation(conversationId, msg, ctx)) return;
      const entry = {
        conversationId,
        messageId: msg.id,
        sender: canonicalUserId(ctx.userId),
        ...act,
      };
      const standing = await ctx.storage.getMessageStanding(
        conversationId,
        msg.id,
        ctx.deviceKeyB64
      );
      if (standing.kind === 'unreadable') {
        await keepPendingMutationForUnreadable(pendingDeps(ctx), entry, Date.now());
        return;
      }
      await keepPendingMutation(
        pendingDeps(ctx),
        entry,
        Date.now(),
        standing.kind === 'readable'
          ? 'was not written onto its row (unchanged, or it arrived after the write)'
          : `found no row under ${conversationId.slice(0, 8)}... yet (not stored, or still moving here)`
      );
    } catch (e) {
      ctx.log(`[DB] Failed to persist local mutation on ${msg.id}: ${String(e)}`);
    }
  }

  /**
   * The in-place half of {@link persistLocalMutation}: the shown state merged onto the stored row of
   * `conversationId`; whether it was written. No row there (one still moving onto the shown
   * conversation, or none yet) is handled by the caller.
   */
  async function writeLocalMutation(
    conversationId: string,
    msg: ChatMessage,
    ctx: MessagingContext
  ): Promise<boolean> {
    if (!ctx.storage) return false;
    // A patch, not a rewrite: `serverTimestamp` is known to the delivery path and not to this
    // one, and a full-row write erased it every time the user reacted.
    const patch = {
      content: msg.content,
      reactions: messageReactions.get(conversationId, msg.id),
      isDeleted: msg.isDeleted,
      isEdited: msg.isEdited,
      ...(msg.editedAt ? { editedAt: msg.editedAt.getTime() } : {}),
    };
    // The reactions are JOINED onto the row's, pair by pair (`mergeReactions`), never written over
    // them: the row may hold a reaction memory has not met (a catch-up's held write landed since), and
    // replacing the list erased it at rest for good - the next reload had no copy to bring it back.
    // What the row then holds goes back to the screen too (`set` joins), or a reaction the store kept
    // would stay invisible until the conversation was opened again.
    let heldAtRest: StoredMessage['reactions'];
    const written = await ctx.storage.mergeMessages(
      conversationId,
      [msg.id],
      (current) => {
        heldAtRest = patch.reactions
          ? (mergeReactions(current.reactions ?? [], patch.reactions) ??
            current.reactions ??
            patch.reactions)
          : current.reactions;
        return mergeStoredMessage(current, {
          ...patch,
          ...(heldAtRest ? { reactions: heldAtRest } : {}),
        });
      },
      ctx.deviceKeyB64
    );
    if (heldAtRest && heldAtRest.length > 0) {
      messageReactions.set(conversationId, msg.id, heldAtRest);
    }
    return written.has(msg.id);
  }

  /** Toggles an emoji reaction on a message: adds it if absent, removes it if the user already used that emoji. Updates state optimistically in memory and DB before sending the MLS message. */
  async function handleAddReaction(messageId: string, emoji: string, ctx: MessagingContext) {
    if (!ctx.selectedContact) return;
    const conversationKey = ctx.selectedContact.toLowerCase();
    const convo = ctx.conversations.get(conversationKey);
    if (!convo) return;
    const meNorm = ctx.userId.toLowerCase();
    const existing = messageReactions.get(conversationKey, messageId) ?? [];
    const alreadyReacted = activeReactions(existing).some(
      (r) => r.userId === meNorm && r.emoji === emoji
    );

    // The cap is enforced HERE and nowhere else: it limits what the user may place, and a device
    // refusing a frame that already reached the group would never converge with one that took it.
    if (!alreadyReacted && !canAddDistinctReactionEmoji(existing, emoji)) {
      ctx.log(
        `[REACTION] Maximum of ${MAX_DISTINCT_MESSAGE_REACTIONS} distinct reactions reached on this message.`
      );
      return;
    }

    // One clock reading for the optimistic update and the frame, so this device and its peers hold
    // the same timestamp for this pair and the merge is a no-op when the echo comes back.
    const at = Date.now();
    const updated = applyReaction(existing, meNorm, emoji, at, alreadyReacted);
    if (!updated) return;

    messageReactions.set(conversationKey, messageId, updated);

    // Immediate in-memory and DB update to survive page reload.
    const msgIdx = convo.messages.findIndex((m) => m.id === messageId);
    if (msgIdx !== -1) {
      const nextMsgs = [...convo.messages];
      nextMsgs[msgIdx] = { ...nextMsgs[msgIdx], reactions: updated };
      ctx.conversations.set(conversationKey, { ...convo, messages: nextMsgs });
      await persistLocalMutation(conversationKey, nextMsgs[msgIdx], ctx, {
        kind: 'reaction',
        slot: emoji,
        rank: at,
        ...(alreadyReacted ? { removed: true } : {}),
      });
    }

    const act: ControlAct = { kind: 'reaction', emoji, remove: alreadyReacted, at };
    const queued = await sendControlAct(messageId, act, controlDeps(ctx, convo));
    settleControl(ctx, convo.id, messageId, act, queued);
  }

  /** The deps every control act is sent with, from the context of the moment. */
  function controlDeps(ctx: MessagingContext, convo: Conversation) {
    return {
      mlsService: ctx.ensureMls(),
      userId: ctx.userId,
      deviceKeyB64: ctx.deviceKeyB64,
      conversation: convo,
    };
  }

  /**
   * Sends one reaction, edit or pin act (a delete has its own outcome - see `deleteMessage`). `text`
   * is an edit's new body text, the one piece of an act a refusal does not store.
   *
   * @returns whether the durable queue took it.
   */
  async function sendControlAct(
    messageId: string,
    act: Exclude<ControlAct, { kind: 'delete' }>,
    deps: ReturnType<typeof controlDeps>,
    text = ''
  ): Promise<boolean> {
    switch (act.kind) {
      case 'reaction':
        return act.remove
          ? removeReaction(messageId, act.emoji, act.at, deps)
          : addReaction(messageId, act.emoji, act.at, deps);
      case 'edit':
        return editMessage(messageId, text, act.editedAt, deps);
      case 'pin':
        return setMessagePinned(messageId, act.pinned, act.at, deps);
    }
  }

  /**
   * Settles the mention of one control act: a refusal by the durable queue records a notice for THAT
   * act (message, kind, emoji); a taken act clears only the refusal it supersedes - the same key, or
   * every refusal on the message for a delete. A 👍 refused then a pin taken keeps the 👍's notice.
   * `ctx` is the one the act was issued with, so `ctx.userId` is the ISSUING account: a slow act that
   * settles after an account switch writes to that account's list and never rebinds the store.
   */
  function settleControl(
    ctx: MessagingContext,
    conversationId: string,
    messageId: string,
    act: ControlAct,
    queued: boolean
  ): void {
    if (!queued) {
      recordControlRefusal(ctx.userId, { conversationId, messageId, act });
    } else if (act.kind === 'delete') {
      clearMessageControlRefusals(messageId, ctx.userId);
    } else {
      clearControlRefusal(ctx.userId, messageId, act);
    }
  }

  /**
   * Whether the local state still SHOWS the refused act. A refusal outlives a reload, the optimistic
   * state it describes may not have (a failed row write): retrying an act this device no longer shows
   * would hand the peers what this device lacks. Not standing = moot, dropped, nothing sent.
   */
  function refusalStillStands(refusal: ControlRefusal, msg: ChatMessage, me: string): boolean {
    const { act } = refusal;
    if (msg.isDeleted) return false;
    switch (act.kind) {
      case 'delete':
        return true;
      case 'edit':
        return msg.editedAt?.getTime() === act.editedAt;
      case 'pin': {
        const held = pinEntries(refusal.conversationId).find((e) => e.id === msg.id);
        return held?.at === act.at && held.pinned === act.pinned;
      }
      case 'reaction':
        return (messageReactions.get(refusal.conversationId, msg.id) ?? msg.reactions ?? []).some(
          (r) =>
            r.userId.toLowerCase() === me &&
            r.emoji === act.emoji &&
            (r.at ?? 0) === act.at &&
            (r.removed === true) === act.remove
        );
    }
  }

  /**
   * Runs a refused act again (the Retry of `ControlRefusedNotice`), with the context and the
   * conversation of THIS moment - never a snapshot taken when it was refused. The refusal is cleared
   * as soon as the queue takes the act and BEFORE any local follow-up, so a follow-up that throws
   * cannot leave a mention whose second tap would queue the act twice.
   *
   * @returns true when the queue took it.
   */
  async function retryRefusedControl(
    refusal: ControlRefusal,
    ctx: MessagingContext
  ): Promise<boolean> {
    const { messageId, act } = refusal;
    const tag = `[OUTBOX] retry "${act.kind}" on ${messageId.slice(0, 8)}`;
    const found = [...ctx.conversations.entries()].find(([, c]) => c.id === refusal.conversationId);
    if (!found) {
      ctx.log(`${tag}: its conversation is gone here, the refusal is dropped`);
      clearMessageControlRefusals(messageId, ctx.userId);
      return false;
    }
    const [convoKey, convo] = found;
    const msg = convo.messages.find((m) => m.id === messageId);
    if (!msg) {
      ctx.log(`${tag}: the message is not loaded, kept for a later Retry`);
      return false;
    }
    if (!refusalStillStands(refusal, msg, ctx.userId.toLowerCase())) {
      ctx.log(`${tag}: no longer shown locally, the refusal is moot and dropped`);
      clearControlRefusal(ctx.userId, messageId, act);
      return false;
    }
    const deps = controlDeps(ctx, convo);
    if (act.kind === 'delete') {
      const outcome = await deleteMessage(messageId, deps);
      if (outcome === 'refused') return false;
      settleControl(ctx, convo.id, messageId, act, true);
      await applyDeleteLocally(outcome, messageId, convoKey, ctx);
      return true;
    }
    const text = act.kind === 'edit' ? envelopeBodyText(msg.content) : undefined;
    const queued = await sendControlAct(messageId, act, deps, text);
    if (queued) settleControl(ctx, convo.id, messageId, act, true);
    else ctx.log(`${tag}: refused again, the notice stays`);
    return queued;
  }

  /**
   * Drops a message row from the encrypted store.
   *
   * Only for a message WITHDRAWN before it was sent: a deletion the peers know about keeps its row,
   * because the tombstone has to survive a reload. Best-effort like `persistLocalMutation`, and for
   * the same reason - but the cost of a failure is the opposite one, a row that comes back on the
   * next load and that no peer can ever match.
   */
  async function forgetLocalMessage(
    messageId: string,
    conversationId: string,
    ctx: MessagingContext
  ): Promise<void> {
    if (!ctx.storage) return;
    try {
      // The stored key is lowercased (`persistLocalMutation`); the caller hands the shown key.
      await ctx.storage.deleteMessage(conversationId.toLowerCase(), messageId);
    } catch (e) {
      ctx.log(`[DB] Failed to drop withdrawn message ${messageId}: ${String(e)}`);
    }
  }

  /** Sends a "delete_message" MLS system message and marks the message as deleted in the local conversation state. Only the original sender can delete their own message. */
  async function handleDeleteMessage(messageId: string, ctx: MessagingContext) {
    if (!ctx.selectedContact) return;
    const convo = ctx.conversations.get(ctx.selectedContact);
    if (!convo) return;

    // Ownership check: only the sender can delete their own message
    const target = convo.messages.find((m) => m.id === messageId);
    if (!target || !isOwnMessage(target.senderId, ctx.userId)) return;

    const convoKey = ctx.selectedContact;
    const act: ControlAct = { kind: 'delete' };
    const outcome = await deleteMessage(messageId, controlDeps(ctx, convo));
    // THE QUEUE REFUSED THE DELETE: the peers still hold the message, so it is NOT shown as deleted
    // here. The mention carries Retry, and only a retry the queue takes writes the tombstone.
    settleControl(ctx, convo.id, messageId, act, outcome !== 'refused');
    if (outcome === 'refused') return;
    await applyDeleteLocally(outcome, messageId, convoKey, ctx);
  }

  /**
   * The takes an "everywhere" run is ending right now: a second press (a double tap during the
   * confirmation's outro, another bubble of the same take) while one runs ends nothing - it would
   * send a delete for sends the first run withdrew, which no peer ever received.
   */
  const everywhereRunning = new SvelteSet<string>();

  /**
   * "Annuler partout" / "Supprimer partout" (reels-in-chat 15.2, 15.7): ends every message the take
   * of `messageId` was queued as, in each conversation. A send that WENT is deleted for everyone
   * through the one delete path ({@link deleteMessage}); a send still QUEUED is withdrawn - and when
   * the queue no longer holds it (the reach is a snapshot), it is deleted for everyone only if the
   * take now counts it as gone out, skipped otherwise (it failed or was withdrawn: no peer has it).
   * The take settles from its rows as they go (the last withdrawal releases its session, the last
   * deletion gives the file's hold back, D-delete-one). One run per take at a time
   * (`everywhereRunning`). A conversation no longer on this device is skipped and counted.
   */
  async function handleDeleteReelEverywhere(
    messageId: string,
    ctx: MessagingContext
  ): Promise<{ ended: number; skipped: number; running: boolean }> {
    const reach = await outboxReelTakeReachOf(messageId);
    if (!reach) {
      ctx.log(`[MEDIA] delete everywhere ${messageId.slice(0, 8)}…: no take names it - nothing`);
      return { ended: 0, skipped: 0, running: false };
    }
    if (everywhereRunning.has(reach.takeId)) {
      ctx.log(
        `[MEDIA] delete everywhere ${messageId.slice(0, 8)}…: take ${reach.takeId.slice(0, 8)}… is already being ended - this press ends nothing`
      );
      return { ended: 0, skipped: 0, running: true };
    }
    everywhereRunning.add(reach.takeId);
    try {
      ctx.log(
        `[MEDIA] delete everywhere ${messageId.slice(0, 8)}…: ${reach.queued.length} queued and ${reach.standing.length} sent message(s) of take ${reach.takeId.slice(0, 8)}…`
      );
      let ended = 0;
      let skipped = 0;
      for (const [send, wasQueued] of [
        ...reach.queued.map((s) => [s, true] as const),
        ...reach.standing.map((s) => [s, false] as const),
      ]) {
        const found = [...ctx.conversations.entries()].find(
          ([, c]) => c.id === send.conversationId
        );
        if (!found) {
          ctx.log(
            `[MEDIA] ${send.id.slice(0, 8)}…: its conversation is not on this device - skipped`
          );
          skipped++;
          continue;
        }
        const [convoKey, convo] = found;
        if (wasQueued && !(await endQueuedSend(send.id, messageId, convoKey, convo.id, ctx)))
          continue;
        if (wasQueued) {
          ended++;
          continue;
        }
        if (await deleteForEveryone(send.id, convoKey, convo, ctx)) ended++;
      }
      return { ended, skipped, running: false };
    } finally {
      everywhereRunning.delete(reach.takeId);
    }
  }

  /**
   * Ends a send the reach saw QUEUED: withdrawn while the queue holds it; once it left the queue,
   * deleted for everyone only if its take now counts it as gone out (`standing`), skipped otherwise -
   * it failed or was withdrawn, and a delete would name a message no peer has. Whether it was ended.
   */
  async function endQueuedSend(
    sendId: string,
    takeMessageId: string,
    convoKey: string,
    conversationId: string,
    ctx: MessagingContext
  ): Promise<boolean> {
    if (await cancelOutboxMessage(sendId)) {
      settleControl(ctx, conversationId, sendId, { kind: 'delete' }, true);
      await applyDeleteLocally('withdrawn', sendId, convoKey, ctx);
      return true;
    }
    // NOT WITHDRAWN: it is on the wire, or it left the queue since the snapshot. Its settlement says
    // which, then the take's record decides - never a delete for an id that never went.
    await awaitOutboxSettled(sendId, conversationId);
    const now = await outboxReelTakeReachOf(sendId);
    const convo = ctx.conversations.get(convoKey);
    if (now?.standing.some((s) => s.id === sendId) && convo) {
      return deleteForEveryone(sendId, convoKey, convo, ctx);
    }
    if (now?.queued.some((s) => s.id === sendId) && (await cancelOutboxMessage(sendId))) {
      await applyDeleteLocally('withdrawn', sendId, convoKey, ctx);
      return true;
    }
    ctx.log(
      `[MEDIA] ${sendId.slice(0, 8)}… (take of ${takeMessageId.slice(0, 8)}…): left the queue without going out - skipped, no peer has it`
    );
    return false;
  }

  /** Deletes a sent message of a take for everyone through the one delete path. Whether it was taken. */
  async function deleteForEveryone(
    sendId: string,
    convoKey: string,
    convo: Conversation,
    ctx: MessagingContext
  ): Promise<boolean> {
    const outcome = await deleteMessage(sendId, controlDeps(ctx, convo));
    settleControl(ctx, convo.id, sendId, { kind: 'delete' }, outcome !== 'refused');
    if (outcome === 'refused') return false;
    await applyDeleteLocally(outcome, sendId, convoKey, ctx);
    return true;
  }

  /**
   * The local half of a delete the queue took (or that never needed it): a withdrawal drops the row,
   * a broadcast tombstones it. Reads the conversation from the map at THIS moment, by key.
   */
  async function applyDeleteLocally(
    outcome: 'withdrawn' | 'broadcast',
    messageId: string,
    convoKey: string,
    ctx: MessagingContext
  ): Promise<void> {
    // A CHAT REEL DELETED FOR EVERYONE (D-delete-one, RC-13): its take's record marks it, and the
    // file's hold is given back once no message citing it stands. A withdrawal settles the take
    // inside the outbox already; anything but a reel's send is ignored there.
    if (outcome === 'broadcast') await outboxReelSendDeleted(messageId);
    // A withdrawal is not a deletion the peers have to be told about - it is a message that never
    // existed anywhere but here, so the row goes, rather than becoming a tombstone standing for
    // nothing. Measured before the fix: every withdrawal left a row no other device held, which
    // `recon.mjs` reports as a loss on the sender for ever.
    if (outcome === 'withdrawn') {
      const convo = ctx.conversations.get(convoKey);
      if (!convo) {
        ctx.log(`[DELETE] withdrawn ${messageId.slice(0, 8)}: its conversation left the map`);
        return;
      }
      ctx.conversations.set(convoKey, {
        ...convo,
        messages: convo.messages.filter((m) => m.id !== messageId),
      });
      await forgetLocalMessage(messageId, convo.id, ctx);
      return;
    }
    await tombstoneLocalMessage(messageId, ctx, convoKey);
  }

  /**
   * Marks `messageId` deleted in the local conversation (the row stays: the tombstone survives a
   * reload). The conversation is read from the map NOW: writing back a snapshot taken before an await
   * would resurrect whatever arrived meanwhile, and a conversation that left the map stays gone.
   */
  async function tombstoneLocalMessage(
    messageId: string,
    ctx: MessagingContext,
    key: string
  ): Promise<void> {
    const convo = ctx.conversations.get(key);
    if (!convo) {
      ctx.log(
        `[DELETE] tombstone of ${messageId.slice(0, 8)} skipped: its conversation left the map`
      );
      return;
    }
    const msgs = [...convo.messages];
    const idx = msgs.findIndex((m) => m.id === messageId);
    markQuoteParentDeleted(key, messageId);
    if (idx !== -1) {
      msgs[idx] = { ...msgs[idx], isDeleted: true, content: chat_system_message_deleted() };
      ctx.conversations.set(key, { ...convo, messages: msgs });
      await persistLocalMutation(key, msgs[idx], ctx, { kind: 'delete', slot: '', rank: 0 });
    }
  }

  /**
   * RECORDS THE `410` A CONVERSATION REEL'S VIEWER MET (RC-6, [reels-in-chat](docs/wiki/frontend/modules/reels-in-chat.md)
   * 15.4): on the message in memory, so every later render of the row draws the tombstone, and on
   * its local row, so a reload does too - one `410` per message per device, never one per scroll.
   *
   * A local fact, the first one kept: a row already carrying it is left alone. The conversation is
   * the one the viewer was OPENED FROM (`reelOpenedFrom`, bound when it opened - never searched by id:
   * ids travel to peers, and never the conversation selected when the answer comes back). A stored
   * row is keyed by its conversation, so the row is written whether or not memory still holds the
   * message. A write that fails is said with its cost - the next tap on that tile asks again.
   */
  async function recordReelPurged(
    conversationKey: string,
    messageId: string,
    atMs: number,
    ctx: MessagingContext
  ): Promise<void> {
    // THE CONVERSATION THE REEL WAS OPENED FROM, never a search by id across all of them: a message
    // id travels to peers, so another conversation may hold a row of the same id that comes first
    // in the map, and the instant would land on the wrong thread.
    // An existing own row wins over a recorded move (`homeOfRows`).
    const key = ctx.conversations.has(conversationKey)
      ? conversationKey
      : (movedKeyOf(conversationKey) ?? conversationKey);
    // The stored key is lowercased (`persistLocalMutation`); the map key is the one shown.
    const conversationId = key.toLowerCase();
    const convo = ctx.conversations.get(key);
    const idx = convo ? convo.messages.findIndex((msg) => msg.id === messageId) : -1;
    if (!convo || idx === -1) {
      console.warn(
        `[REEL] 410 on ${messageId.slice(0, 8)} not recorded in memory: its conversation does not hold the row`
      );
      ctx.log(
        `[REEL] 410 on ${messageId.slice(0, 8)} not recorded in memory: its conversation does not hold the row`
      );
    } else {
      if (convo.messages[idx].mediaPurgedAt) return;
      const msgs = [...convo.messages];
      msgs[idx] = { ...msgs[idx], mediaPurgedAt: atMs };
      ctx.conversations.set(key, { ...convo, messages: msgs });
    }
    if (!ctx.storage) {
      ctx.log(
        `[REEL] 410 on ${messageId.slice(0, 8)} not persisted: no storage - a reload asks again`
      );
      return;
    }
    try {
      // THE FIRST INSTANT IS THE STORED ONE when there is one: memory may not hold the message (or
      // hold it from before a reload of another tab), so "already recorded" is asked of the row
      // itself, and an existing record is never overwritten - memory is aligned to it instead.
      const stored = await ctx.storage.getMessage(conversationId, messageId, ctx.deviceKeyB64);
      if (!stored) {
        ctx.log(
          `[REEL] 410 on ${messageId.slice(0, 8)} NOT persisted (its row is absent or unreadable) - a reload asks again`
        );
        return;
      }
      if (stored.mediaPurgedAt) {
        alignMemoryPurge(messageId, stored.mediaPurgedAt, ctx, key);
        ctx.log(`[REEL] 410 on ${messageId.slice(0, 8)} already on its row - the first kept`);
        return;
      }
      await ctx.storage.updateMessage(
        conversationId,
        messageId,
        { mediaPurgedAt: atMs },
        ctx.deviceKeyB64
      );
      // `updateMessage` writes nothing on a row it cannot read, and says nothing: the read back is
      // what tells "on disk" from "asked".
      const back = await ctx.storage.getMessage(conversationId, messageId, ctx.deviceKeyB64);
      ctx.log(
        back?.mediaPurgedAt
          ? `[REEL] 410 on ${messageId.slice(0, 8)} recorded on its row`
          : `[REEL] 410 on ${messageId.slice(0, 8)} NOT persisted (its row is absent or unreadable) - a reload asks again`
      );
    } catch (e) {
      ctx.log(
        `[REEL] 410 on ${messageId.slice(0, 8)} NOT persisted (${String(e).slice(0, 120)}) - a reload asks again`
      );
    }
  }

  /** Sets memory's copy of a message's recorded 410 to the stored instant, read from the map NOW. */
  function alignMemoryPurge(
    messageId: string,
    atMs: number,
    ctx: MessagingContext,
    key: string
  ): void {
    const convo = ctx.conversations.get(key);
    const idx = convo ? convo.messages.findIndex((msg) => msg.id === messageId) : -1;
    if (!convo || idx === -1) {
      console.warn(
        `[REEL] ${messageId.slice(0, 8)} not aligned to the stored 410: its conversation does not hold the row`
      );
      return;
    }
    if (convo.messages[idx].mediaPurgedAt === atMs) return;
    const msgs = [...convo.messages];
    msgs[idx] = { ...msgs[idx], mediaPurgedAt: atMs };
    ctx.conversations.set(key, { ...convo, messages: msgs });
  }

  /** Sends an "edit_message" MLS system message and updates the message content and editedAt in the local conversation state. Only the original sender can edit their own message. */
  async function handleEditMessage(messageId: string, text: string, ctx: MessagingContext) {
    // THE CONVERSATION THE EDIT STARTED ON, kept across the send: the reader may select another one
    // meanwhile, and the edit belongs to this one (review of #3988).
    const key = ctx.selectedContact;
    if (!key) return;
    const convo = ctx.conversations.get(key);
    if (!convo) return;

    // Ownership check: only the sender can edit their own message
    const target = convo.messages.find((m) => m.id === messageId);
    if (!target || !isOwnMessage(target.senderId, ctx.userId)) return;
    // The same rule every receiver applies: an empty text removes a media message's caption and
    // empties nothing else (`editFitsBody`).
    if (!editFitsBody(target.content, text)) {
      ctx.log(`[EDIT] ${messageId.slice(0, 8)} not sent - an empty text edits only a caption`);
      return;
    }

    // ONE INSTANT FOR BOTH HALVES - see handleTogglePin below, which has always done this. Taking
    // it twice dated the local apply and the broadcast differently for the same act, and now that
    // the timestamp decides which of two concurrent edits survives, the difference is a device that
    // can lose to its own frame.
    const editedAt = Date.now();
    const act: ControlAct = { kind: 'edit', editedAt };
    const queued = await sendControlAct(messageId, act, controlDeps(ctx, convo), text);
    settleControl(ctx, convo.id, messageId, act, queued);
    // READ AGAIN AFTER THE SEND, as `tombstoneLocalMessage` does: writing back the copy from before
    // it erased from memory whatever landed in the conversation while the act was queued.
    const live = ctx.conversations.get(key);
    if (!live) {
      ctx.log(`[EDIT] ${messageId.slice(0, 8)} not applied here: its conversation left the map`);
      return;
    }
    const msgs = [...live.messages];
    const idx = msgs.findIndex((m) => m.id === messageId);
    // The row is defended against our own edit by the same rule that defends it against a peer's:
    // if it already holds a later one, this edit lost and the broadcast above will lose everywhere.
    if (idx !== -1 && editSupersedes({ editedAt, content: text }, msgs[idx])) {
      msgs[idx] = {
        ...msgs[idx],
        isEdited: true,
        editedAt: new SvelteDate(editedAt),
        // The edited TEXT goes back into the body this row already holds - see `applyEditToBody`.
        // Writing `text` straight into `content` dropped the reply reference, which is carried by
        // that body and by nothing else; this device kept showing the quote from its in-memory
        // `replyTo` until the first reload, which is why the loss was first seen on the PEER's PC.
        content: applyEditToBody(msgs[idx].content, text),
      };
      ctx.conversations.set(key, { ...live, messages: msgs });
      await persistLocalMutation(key, msgs[idx], ctx, {
        kind: 'edit',
        slot: '',
        rank: editedAt,
        text,
      });
    }
  }

  /**
   * Toggles a message's pinned state: applies it locally (optimistic - the sender gets no
   * MLS echo) and broadcasts a "pin"/"unpin" system message so all members converge.
   */
  async function handleTogglePin(messageId: string, ctx: MessagingContext) {
    if (!ctx.selectedContact) return;
    const convo = ctx.conversations.get(ctx.selectedContact);
    if (!convo) return;
    const next = !isMessagePinned(convo.id, messageId);
    // One instant for both halves - see setMessagePinned. Taking it twice would date the local
    // apply and the broadcast differently, for the same act.
    const at = Date.now();
    applyPin(convo.id, messageId, next, at);
    const act: ControlAct = { kind: 'pin', pinned: next, at };
    const queued = await sendControlAct(messageId, act, controlDeps(ctx, convo));
    settleControl(ctx, convo.id, messageId, act, queued);
  }

  /**
   * Queues the silent `nickname` frame of an MLS conversation ("Modifier les pseudos") - the `send`
   * of a group `NicknamePlace`. The register is moved by the caller once this answers true
   * (`saveNickname`), so a refused frame leaves no name only this device shows.
   *
   * @returns whether the durable queue took it; false too when the conversation is not open here.
   */
  async function sendNickname(
    conversationKey: string,
    userId: string,
    nickname: string | null,
    at: number,
    ctx: MessagingContext
  ): Promise<boolean> {
    const convo = ctx.conversations.get(conversationKey);
    if (!convo) {
      console.warn(
        `[NICKNAME] not sent: conversation ${conversationKey.slice(0, 8)} is not loaded`
      );
      return false;
    }
    return setConversationNickname(userId, nickname, at, controlDeps(ctx, convo));
  }

  // ── Reply ─────────────────────────────────────────────────────────────────

  /** Sets the message the user is replying to, which will be embedded as a quote preview in the next send. */
  function handleReply(conversationKey: string, message: ChatMessage) {
    if (!conversationKey) {
      console.log('[REPLY] handleReply ignored: no conversation is open');
      return;
    }
    console.log(`[REPLY] armed in "${conversationKey}" on message ${message.id}`);
    replyByConversation.set(conversationKey, message);
  }

  /** The reply armed in `conversationKey`, or null: what that conversation's composer shows. */
  function replyFor(conversationKey: string | null | undefined): ChatMessage | null {
    return conversationKey ? (replyByConversation.get(conversationKey) ?? null) : null;
  }

  /** Clears the pending reply of ONE conversation (user dismissed its reply banner). */
  function cancelReply(conversationKey: string) {
    if (!conversationKey) return;
    console.log(`[REPLY] cancelled in "${conversationKey}"`);
    replyByConversation.delete(conversationKey);
  }

  /**
   * Forwards a message (text OR media) to ANOTHER conversation, without touching
   * the current composition state (reply / pending files).
   *
   * Media: the envelope already carries the encrypted blob reference (mediaId) + the
   * decryption key (CEK/iv). The SAME media envelope is re-sent (no re-upload),
   * giving members of the target conversation access to the same blob via the forwarded key.
   *
   * The target may be a DM, a group OR a community channel; the source may equally be any of
   * them. Only the transport differs - MLS for the first two, the channel epoch key for the
   * third - and both directions cross freely, so a channel message can be forwarded into a DM
   * and vice versa. A channel target re-encrypts under its own key, and the blob stays reachable
   * because the CEK travels inside the forwarded envelope.
   */
  async function forwardMessage(
    sourceContent: string,
    targetName: string,
    ctx: MessagingContext
  ): Promise<{ success: boolean; error?: string }> {
    const convo = ctx.conversations.get(targetName);
    if (!convo) return { success: false, error: m.chat_forward_error_conversation_missing() };

    const env = parseEnvelope(sourceContent);

    // A reel message is never relayed: the forward would copy its key and ref into a conversation
    // that outlives the reel's 30-day audience. The bubble hides the button; THIS is the rule.
    if (env.kind === 'media' && isReelMessage(env.media)) {
      ctx.log(`[FORWARD] refused: a reel message is never forwarded (target "${targetName}")`);
      return { success: false, error: m.chat_forward_error_reel() };
    }

    // Channels are server-authoritative and always sendable: no MLS group, no outbox, and no
    // local echo (the `channel.message.created` broadcast is what renders the bubble).
    if (isChannelConversationId(targetName)) {
      try {
        if (env.kind === 'media') {
          // In the salon's lane, like a text: received after every message written before it.
          await runInSalonTurn(targetName, 'forward', () =>
            sendEncryptedChannelMessage(
              targetName,
              encodeAppMessage({
                ...mkMedia(forwardedMediaMsg(env.media, env.caption)),
                messageId: crypto.randomUUID(),
                sentAt: Date.now(),
              })
            )
          );
          return { success: true };
        }
        const channelText = env.kind === 'text' ? env.text.trim() : '';
        if (!channelText)
          return { success: false, error: m.chat_forward_error_nothing_to_forward() };
        return await sendChatMessage(channelText, targetName, null, makeSendDeps(ctx, convo), {
          forwarded: true,
        });
      } catch (e) {
        // A file forwarded behind a HELD message is refused, not queued unseen: the member is told
        // and still holds it.
        if (e instanceof SalonLaneHeldError) {
          ctx.log(`[FORWARD] channel forward to "${targetName}" refused: the salon is held`);
          return { success: false, error: m.salon_post_waits_for_held_messages() };
        }
        // The session ended while it waited: nothing to say to anyone.
        if (e instanceof SalonTurnAbandonedError) {
          console.debug(`[FORWARD] channel forward to "${targetName}" dropped: the session ended`);
          return { success: false };
        }
        // `sendChatMessage` RETURNS its refusal, already localized, rather than throwing it - so
        // anything reaching this catch is unexpected and has nothing to add beyond "it failed".
        ctx.log(`[FORWARD] channel forward failed for "${targetName}": ${String(e)}`);
        return { success: false, error: m.chat_forward_error_fallback() };
      }
    }

    const mlsService = ctx.ensureMls();

    try {
      if (env.kind === 'media') {
        // Media forward is an inline upload+send: it still needs a ready MLS group.
        if (convo.lifecycle !== 'active')
          return { success: false, error: m.chat_forward_error_conversation_not_ready() };
        const media = env.media;
        const messageId = crypto.randomUUID();
        const protoBytes = encodeAppMessage({
          ...mkMedia(forwardedMediaMsg(media, env.caption)),
          messageId,
          sentAt: Date.now(),
        });
        // From whichever tab forwards: a follower hands the frame to the leader (`frameFromAnyTab`).
        await sendFrameFromThisTab(mlsService, convo.id, protoBytes, { messageId });
        const payload = serializeEnvelope(
          mkMediaEnvelope({ ...media }, env.caption, undefined, true)
        );
        // Sent already (the frame left above): its state says it was composed here (`ownMessageAppended`).
        await addMessageToChat(ctx.userId, payload, targetName, ctx, { messageId, status: 'sent' });
        return { success: true };
      }

      const text = env.kind === 'text' ? env.text.trim() : '';
      if (!text) return { success: false, error: m.chat_forward_error_nothing_to_forward() };
      return await sendChatMessage(text, targetName, null, makeSendDeps(ctx, convo), {
        forwarded: true,
      });
    } catch (e) {
      // Same as the channel branch above, and for the same reason.
      ctx.log(`[FORWARD] MLS forward failed for "${targetName}": ${String(e)}`);
      return { success: false, error: m.chat_forward_error_fallback() };
    }
  }

  /**
   * Sends `text` to a conversation that is NOT necessarily the one on screen, through the same
   * `sendChatMessage` the composer reaches (echo + durable outbox entry in one write). Used for a
   * reply typed in a notification while the page holds the MLS state (`quickReplyDrain.ts`).
   *
   * `queued` is true once the message is the queue's or a visible failed row's: it is then owned by
   * the page and must not be handed back. False means nothing was written.
   *
   * `messageId` names the message (a quick reply's `replyId`), so {@link heldAs} can answer for it.
   */
  async function sendTextTo(
    text: string,
    targetName: string,
    ctx: MessagingContext,
    messageId?: string
  ): Promise<{ outcome: OutboxSettlement | 'not-queued' | 'gone'; error?: string }> {
    const convo = ctx.conversations.get(targetName);
    // A CONVERSATION THAT WILL NEVER TAKE IT is `gone`, read from the facts - the row in memory, else
    // the stored row - never from a refusal's wording (round-4 review of #2843): REMOVED, and only
    // that. A notification proves its conversation exists on the server, so a row MISSING here is a
    // Welcome this device has not installed yet (a first contact), not a gone conversation: it is
    // `not-queued`, like one stored and not loaded yet, and a later take retries it.
    if (convo?.lifecycle === 'removed') return { outcome: 'gone', error: 'conversation removed' };
    if (!convo) {
      if (!ctx.storage) return { outcome: 'not-queued', error: 'no storage to look it up' };
      let stored: Awaited<ReturnType<IStorage['getConversation']>>;
      try {
        stored = await ctx.storage.getConversation(targetName);
      } catch (e) {
        // Unreadable proves nothing: the reply waits for a take that can read it.
        ctx.log(`[SEND] sendTextTo: the conversation row could not be read: ${String(e)}`);
        return { outcome: 'not-queued', error: 'conversation row unreadable' };
      }
      if (stored?.lifecycle === 'removed')
        return { outcome: 'gone', error: 'conversation removed' };
      if (!stored) {
        ctx.log(
          `[SEND] sendTextTo: ${targetName.slice(0, 8)} has no row here yet, its Welcome is awaited`
        );
        return { outcome: 'not-queued', error: 'conversation not installed yet' };
      }
      return { outcome: 'not-queued', error: 'conversation not loaded yet' };
    }
    const result = await sendChatMessage(
      text,
      targetName,
      null,
      makeSendDeps(ctx, convo),
      messageId ? { messageId } : undefined
    );
    if (!(result.success || result.echoed === true)) {
      return { outcome: 'not-queued', error: result.error };
    }
    // QUEUED IS NOT SENT (review of #2843, H1): the enqueue only starts the flush. A caller that
    // holds a process for this message waits for the queue to SETTLE it. A salon's text is not in
    // the queue; a notification never offers a reply into a salon, so it is only said pending.
    if (!result.messageId) return { outcome: 'pending' };
    return { outcome: await awaitOutboxSettled(result.messageId, convo.id) };
  }

  /**
   * What this account's store HOLDS of message `messageId`, read from disk and never from memory:
   * a quick reply whose acknowledgement was lost is settled from it (`quickReplyDrain.ts`). Throws
   * when there is no store or it cannot be read - nothing may then be called lost.
   */
  async function heldAs(
    messageId: string,
    ctx: MessagingContext
  ): Promise<OutboxSettlement | null> {
    const storage = ctx.storage;
    if (!storage) throw new Error('no store to read the message from');
    const entry = await storage.getOutboxEntry(messageId, ctx.deviceKeyB64, { withFile: false });
    // The reply's id is all the drain knows: the row is the one THIS ACCOUNT authored under it.
    const row = entry
      ? null
      : await ownStoredMessage(storage, messageId, ctx.userId, ctx.deviceKeyB64);
    return settlementHeld(entry, row);
  }

  // ── Exposed API ───────────────────────────────────────────────────────────

  return {
    /** Reactive map of emoji reactions keyed by message ID. */
    messageReactions,
    /** The frame trigger of a reaction to one of this account's messages - see the function. */
    notifyInboundReaction,

    /** The message the user is replying to IN a given conversation (null when none is pending there). */
    replyFor,
    /** The text typed in a given conversation's composer. */
    draftFor,
    lateDraftWriter,
    /** Replaces the text of a given conversation's composer. */
    setDraft,
    /** The files staged IN a given conversation, sent by its next handleSendChat. */
    pendingMediaFilesFor,
    /** Forgets every staged file and armed reply of the account that signed out. */
    forgetAccount,
    /** Drops the drafts of conversations that left the list between two snapshots of its keys. */
    forgetDraftsOfLeft,
    videoPreparation,
    /** True while the MLS queue is draining after reconnect (catch-up in progress). */
    get isCatchupOverlayVisible() {
      return isCatchupOverlayVisible;
    },
    get isMessageCatchupActive() {
      return isMessageCatchupActive;
    },

    /** Appends a single message to a conversation's reactive state and persists it to DB. */
    addMessageToChat,
    /** Buffers incoming messages during MLS queue catch-up (pair with endBulkMessageIngest). */
    beginBulkMessageIngest,
    /** Flushes buffered messages after MLS queue catch-up. */
    endBulkMessageIngest,
    /** Stores the buffered rows before a checkpoint exports their ratchet advance (rows before ratchet). */
    holdRowsForCheckpoint,
    /** The UI buffer's bulk-ingest observer, every hook in one object (see `SessionCallbacks`). */
    bulkIngestObserver,
    /** Resets overlay + bulk buffer (e.g. after a desynced catch-up on mobile). */
    resetMessageCatchupState,
    /**
     * Replays the buffered orphan messages for a conversation that has just been added to the
     * map (e.g. after processing an MLS Welcome).
     * Called via MessageHandlerDeps.drainOrphanMessages.
     */
    drainOrphanMessages,
    /** Appends multiple messages in one reactive update and one batch DB write. */
    batchAddMessages,
    /** Main send handler: uploads pending media then sends a text message. */
    handleSendChat,
    retrySend,
    sendPoll,
    discardSend,
    takeBackSend,
    resumeUnsentSends,
    forwardMessage,
    /** Sends a text to any conversation through the composer's send path (a notification reply). */
    sendTextTo,
    /** What the store holds of one message: a quick reply's settlement after a lost acknowledgement. */
    heldAs,
    /** Validates and enqueues files (with image compression) for the next send. */
    handleFilesSelected,
    /** Queues a raw reel take to several conversations at once (RC-12's send-to sheet). */
    sendChatReelTakeTo,
    /** A camera photo sent to several conversations as ordinary image messages (D-photo). */
    sendImageTo,
    /** Sends a finished recording straight out, alone - the microphone gesture already said send. */
    sendVoiceNote,
    /** Removes a staged file from the pending media queue by index. */
    removePendingMediaFile,
    /** Whether a conversation's staged photos are set to HD, and the toggle itself. */
    photoHdFor,
    setPhotoHd,
    /** Toggles an emoji reaction on a message (add if absent, remove if present). */
    handleAddReaction,
    /** Sends a delete_message MLS event and marks the message as deleted locally. */
    handleDeleteMessage,
    handleDeleteReelEverywhere,
    recordReelPurged,
    /** Sends an edit_message MLS event and updates the message content locally. */
    handleEditMessage,
    /** Toggles a message's pinned state (optimistic local + pin/unpin MLS system event). */
    handleTogglePin,
    /** Queues a conversation's `nickname` frame (`saveNickname`'s group send). */
    sendNickname,
    /** Runs a refused reaction/edit/pin/delete again (the notice's Retry), with a fresh context. */
    retryRefusedControl,
    /** Sets the message to reply to (shown as a quote in the next send). */
    handleReply,
    /** Clears the pending reply state. */
    cancelReply,
  };
}
