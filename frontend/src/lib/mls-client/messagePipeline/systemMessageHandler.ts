import type { Conversation, MessageReaction } from '$lib/types';
import type { IncomingDeliveryMeta } from '$lib/mls-client/incomingDelivery';
import {
  canonicalIdentity,
  canonicalUserId,
  canonicalUserOf,
  sameDeviceIdentity,
} from '$lib/mls-client/leafIdentity';
import {
  serializeEnvelope,
  applyEditToBody,
  editFitsBody,
  mkChannelInviteEnvelope,
  mkChannelInviteSentEnvelope,
  channelInviteMessageId,
  groupNameNoticeId,
} from '$lib/envelope';
import { resolveDisplayNames } from '$lib/utils/users/displayName';
import {
  memberLeftContent,
  ownRenameSettledByRelay,
  nameChangeNoticeDue,
  receivedNoticeTime,
  visibleNoticeContent,
} from '$lib/utils/chat/visibleNotices';
import { isRedrawableNoticeEvent } from '$lib/utils/chat/restoredAuthorship';
import { editSupersedes } from '$lib/utils/chat/editPrecedence';
import { clearMessageControlRefusals } from '$lib/utils/chat/controlRefusals.svelte';
import { markQuoteParentDeleted } from '$lib/utils/chat/deletedQuoteParents.svelte';
import { purgeConversation, retireConversation } from '$lib/utils/chat/conversations';
import { dropGroupState } from '$lib/utils/chat/dropGroupState';
import { recordEviction } from '$lib/utils/chat/eviction';
import { digestIdentity, noteProbeReceived } from '$lib/utils/chat/historyDigestRendezvous';
import { answerHistoryDigest, pullFromOverheardDigest } from '$lib/utils/chat/historyDiffAnswer';
import { parseHistoryDigest, selectEntryIdsForPrefixes } from '$lib/utils/chat/historyManifest';
import { mergeHistoryFloor, parseHistorySince } from '$lib/utils/chat/historyWindow';
import { parseHistoryStateKey, parseUnentitledWindows } from '$lib/utils/chat/historyStateKey';
import {
  answerAfterMailboxDrained,
  holdsUnrepairedProof,
  noteCannotRepair,
  noteCoverageShortfall,
  noteRepairLanded,
} from '$lib/utils/chat/historyReconcile';
import { owedPullTicket } from '$lib/utils/chat/historyOverheardPull';
import { dropOwnExcludedMessages } from '$lib/utils/chat/historyEntitlement';
import {
  mergeVettedRow,
  upgradedRow,
  upgradePatch,
  vetBundle,
  type BundleEntry,
  type BundleHeldRow,
  type BundleRowDecision,
} from '$lib/utils/chat/bundleVetting';
import type { RecordedAuthorship } from '$lib/crypto/messageAuthorship';
import { noteIntegrityFinding } from '$lib/mls-client/integrityFindings';
import {
  boundAddressedMessages,
  answerSecretOf,
  parseHistoryRequestId,
  takeAddressedAsk,
} from '$lib/utils/chat/historyAddressing';
import {
  historySealAad,
  openHistoryContent,
  parseHistoryAnswerKey,
  HistorySealError,
} from '$lib/crypto/historySeal';
import {
  historyGroupStartFor,
  historyRangeStartFor,
  readHistoryEntries,
  sendHistoryBundleForIds,
  nameAnswerSender,
  sendHistoryDigest,
  sendHistoryGrantAsk,
} from '$lib/utils/chat/groupActions';
import {
  HISTORY_GRANT_ASK_EVENT,
  HISTORY_GRANT_EVENT,
  issuedGrantFor,
  parseHistoryGrant,
} from '$lib/utils/chat/historyGrant';
import {
  derivedUnreadCount,
  mergeReadWatermarks,
  parseReadWatermarks,
  boundedServerMarks,
  ownReadMarksOf,
  receivedReadWatermarkMark,
  withOwnReadAdvanced,
  withReadMark,
} from '$lib/utils/chat/readState';
import { boundedByVerifiedSentAt, withVettedBundleServerTimes } from '$lib/utils/chat/messageTime';
import { applyPin, mergePinEntries } from '$lib/stores/pinStore.svelte';
import { mergeBundleNicknames } from '$lib/utils/users/conversationNicknames.svelte';
import {
  clearRegisterOwed,
  noteRegisterDeclined,
  type RegisterDecline,
} from '$lib/utils/chat/registerOwed';
import { applyNicknameFrame, nicknameMembersOf } from '$lib/utils/chat/nicknameFrame';
import { m } from '$lib/paraglide/messages';
import type { MessageHandlerDeps } from './deps';
import type {
  PendingMutation,
  StoredMessage,
  StoredMessagePatch,
  StoredRowsById,
} from '$lib/db/types';
import { keepPendingMutation, settlePendingFor } from '$lib/utils/chat/pendingMutationStore';
import { mergeStoredMessage } from '$lib/db/messagePayload';
import { adoptSharedDeviceLocalRows } from '$lib/utils/chat/deviceLocalAdopt';
import { isPushPreview } from '$lib/utils/chat/messageMerge';
import { publishConversationRead, publishReadState } from '$lib/mls-client/tabMessageSync';
import {
  DISCUSSIONS_CLEARED_EVENT,
  parseClearedMarks,
  withSeedRaisedTo,
} from '$lib/utils/chat/discussionsClearedFrame';
import { CALENDAR_PERSONAL_EVENT } from '$lib/timetable/personalLayerFrame';
import { resolveConversationKey } from '$lib/utils/chat/openConversationFromId';
import { recordNativeReadElsewhere } from '$lib/utils/nativeNotification';
import { absorbDuringDrain } from './drainTally';
import {
  applyNameStatement,
  applyRenameFrame,
  boundedRestatedGroupName,
  reportOutrankedStatement,
  GROUP_NAME_REFUSAL_TEXT,
  GROUP_NAME_SKIP_TEXT,
  reportRenameRefusal,
  withRestatedGroupName,
} from '$lib/utils/chat/groupName';
import {
  applyGroupImageFrame,
  boundedRestatedGroupImage,
  GROUP_IMAGE_REFUSAL_TEXT,
  GROUP_IMAGE_SKIP_TEXT,
  restatementNeedsServerWord,
  serverPictureStatementOf,
  withRestatedGroupImage,
  type ServerPictureStatement,
} from '$lib/utils/chat/groupImage';
import { rememberGroupImageRef } from '$lib/utils/chat/groupImageRefs.svelte';
import {
  answerOutrankedStatement,
  backfillRenameAuthor,
  settleOwedAnswerByRead,
} from '$lib/utils/chat/nameStatementAnswer';

/**
 * Context passed to handleSystemEvent - extends MessageHandlerDeps with
 * per-message fields that are only known inside the message-processing callback.
 */
export interface SystemEventContext extends MessageHandlerDeps {
  /** Snapshot of the conversation at the moment the system message was received. */
  convo: Conversation;
  /** Conversation key in the conversations map (= MLS group id). */
  convoKey: string;
  /** Normalised (lowercase) sender user id. */
  senderNorm: string;
  /**
   * The frame's OWN id, as the sender minted it (`mkVisibleSystem`), or undefined for a frame that
   * sent none (a transport frame, or a silent `groupNamed` statement whose notice derives its id).
   *
   * It is what makes a notice written here the SAME ROW as the one the archive replay writes for
   * the same event, and as the one a peer's `history_bundle` carries - all three compare ids, and
   * before this existed all three minted their own, so one membership change drew one bubble per
   * replay and per bundle. A notice with no id, and none derivable, is REFUSED (`writeNotice`), never
   * given a random one.
   */
  messageId?: string;
  /**
   * The frame's own `sentAt` (Unix ms) as the sender minted it (`mkVisibleSystem`), or undefined for
   * a frame that carries none. With `deliveryMeta.queuedCreatedAt` it dates the notice this event
   * draws ({@link receivedNoticeTime}) - when the event happened, never when this device learnt of it.
   */
  sentAt?: number;
  /**
   * The event frame's own author proof, as mls-core verified it (`recordAuthorship`). Kept on the
   * row an `edit_message` or `delete_message` changes, so a history bundle can prove the change to a
   * device that never saw this frame - and on the notice row a visible event draws, so a restoring
   * device verifies the signed event and redraws the sentence. Absent for an unsigned frame (an
   * older sender).
   */
  authorship?: RecordedAuthorship;
  /** Persist MLS state to storage immediately (used when group membership changes). */
  /** Queue metadata for messages received via the offline delivery queue. */
  deliveryMeta?: IncomingDeliveryMeta;
}

/**
 * May `senderNorm` rewrite or remove `target`? Only its own author may.
 *
 * WHY THIS IS ENFORCED ON RECEIPT, not only where the action is offered. `isOwnMessage` gates the
 * edit and delete controls, but it runs on the device that SENDS the event - it decides what to put
 * on the wire, and a check that lives on the attacker's side of the wire is not a check. Every other
 * member then applied `delete_message` / `edit_message` by message id alone, so a member of a group
 * could silently remove or rewrite ANY other member's message on EVERY device in it. Nothing else
 * would have caught it: DMs and groups carry no server authority over their content the way channels
 * do, precisely because the server cannot read them.
 *
 * The identity is the one MLS itself authenticated for the frame, which is what makes this
 * sufficient rather than advisory: a member can lie about the message id, never about who they are.
 *
 * Refusing is silent to the user by design - the honest reading is that a peer sent something it had
 * no right to send, which is not the local user's problem to act on - but it is never silent in the
 * log, because a swallowed branch in a best-effort path leaves nothing else behind.
 */
function mutationIsAuthorised(
  target: { senderId?: string },
  senderNorm: string,
  kind: 'edit' | 'delete',
  log: (msg: string) => void
): boolean {
  // The ONE canonical user id (leafIdentity.ts), as the replay and MLS compare it.
  const owner = canonicalUserId(target.senderId ?? '');
  if (owner && owner === canonicalUserId(senderNorm)) return true;
  log(
    `[MLS] Refused ${kind === 'edit' ? 'an edit' : 'a delete'} of a message owned by ${owner.slice(0, 8) || 'unknown'} from ${senderNorm.slice(0, 8)} - only the author may mutate it`
  );
  return false;
}

/**
 * Applies one `delete_message` to this device, wherever its target is - or is not yet.
 *
 * **THE TARGET IS LOOKED FOR WHERE IT IS KEPT, NOT ONLY WHERE IT IS SHOWN** (owner's report,
 * 2026-11-02: a message the other person deleted was still shown on a device signed in after the
 * deletion). Memory holds a WINDOW - nothing at all for a conversation the boot restore has not
 * reached (`loadExistingConversations` seeds every row with `messages: []`), the last page for one
 * that was opened - and this handler used to look there alone. A deletion whose target was stored
 * but not shown was acknowledged and forgotten, and nothing brings it back: its frame is consumed
 * (`noteFrameConsumed`), so the archive replay skips it. So the store is asked next.
 *
 * **AND A DELETION CAN ARRIVE BEFORE ITS TARGET.** A device that was away receives the message and
 * its deletion in ONE catch-up drain, and the drain buffers inbound bodies until it ends
 * (`beginBulkMessageIngest`) while it handles this frame at once: the body is in neither memory nor
 * the store yet. A body may also reach this device only later, through a bundle or the archive
 * replay. Dropping the deletion then had the same ending, so it is KEPT as a pending mutation, in its
 * own store and never as a message row (`keepPendingMutation`, `pendingMutations.ts`), and settled
 * against the body's AUTHOR when the body arrives.
 *
 * Only the author may delete (`mutationIsAuthorised`) - against the held row when there is one.
 */
async function applyDeletion(targetId: string, ctx: SystemEventContext): Promise<void> {
  const { storage, deviceKey, conversations, convoKey, senderNorm, log, authorship, deliveryMeta } =
    ctx;
  const c = conversations.get(convoKey);
  const held = c?.messages.find((row) => row.id === targetId);
  // Looked up at rest even when shown: a writer shows a message BEFORE it stores it (`keepUntilStored`).
  const found = await storedTarget(ctx, targetId, 'DELETE');
  if (found.kind === 'unreadable' && !held) return;
  const stored = found.kind === 'stored' ? found.row : null;
  const target = held ?? stored;
  if (target && !mutationIsAuthorised(target, senderNorm, 'delete', log)) return;
  const tombstoneBody = m.chat_system_message_deleted();

  if (target) {
    // Keyed by id, so a reply quoting a parent this thread never loaded shows the placeholder too.
    markQuoteParentDeleted(convoKey, targetId);
    if (held && c) {
      conversations.set(convoKey, {
        ...c,
        messages: c.messages.map((row) =>
          row.id === targetId ? { ...row, isDeleted: true, content: tombstoneBody } : row
        ),
      });
    }
    // Deleted by another of the author's devices: a refused act on it has nothing left to retry.
    clearMessageControlRefusals(targetId);
    log(
      `[DELETE] ${targetId.slice(0, 8)} deleted by its author ${senderNorm.slice(0, 8)} - ${held ? 'shown' : 'stored, not shown'}`
    );
    if (!storage || found.kind === 'unreadable') return;
    if (!stored) {
      await keepUntilStored(ctx, targetId, 'delete', 0, authorship ? { proof: authorship } : {});
      return;
    }
    try {
      // The tombstone and the replacement body, nothing else: the edit flags and the read state of
      // the message being deleted are not this handler's to rewrite. The original signed bytes go
      // with the body (`authorship`/`editProof: null`), and the author's signed deletion stays, so a
      // bundle can prove the tombstone to a device that missed it.
      const tombstone = {
        isDeleted: true,
        content: tombstoneBody,
        authorship: null,
        editProof: null,
        ...(authorship ? { deleteProof: authorship } : {}),
      };
      // A compare-and-set scoped to this conversation, like every rewrite of a stored row.
      await storage.mergeMessages(
        convoKey,
        [targetId],
        (current) => mergeStoredMessage(current, tombstone),
        deviceKey()
      );
    } catch (e) {
      // KEPT, NEVER ONLY LOGGED (second review of #3851): the frame is acknowledged and its
      // generation spent, so a tombstone shown and not written came back at the next reload. Parked
      // as a pending mutation, it is written onto its row at the next look; a store that refuses the
      // park too says so at ERROR (`parkPendingMutation`).
      console.error(
        `[DELETE] tombstone of ${targetId.slice(0, 8)} not written to its row - kept as a pending mutation:`,
        e
      );
      await keepPendingMutation(
        ctx,
        {
          conversationId: convoKey,
          messageId: targetId,
          sender: senderNorm,
          kind: 'delete',
          slot: '',
          rank: 0,
          ...(authorship ? { proof: authorship } : {}),
        },
        deliveryMeta?.queuedCreatedAt,
        'could not be written onto its stored row'
      );
    }
    return;
  }

  // Neither shown nor stored: the deletion arrived first.
  await keepPendingMutation(
    ctx,
    {
      conversationId: convoKey,
      messageId: targetId,
      sender: senderNorm,
      kind: 'delete',
      slot: '',
      rank: 0,
      ...(authorship ? { proof: authorship } : {}),
    },
    deliveryMeta?.queuedCreatedAt
  );
}

/**
 * Keeps a mutation whose target is SHOWN but not stored yet: a writer shows a message before it
 * stores it, so a mutation handled in between found it on screen and wrote to a row that was not
 * there - the screen took it, the store never did, and a reload brought the body back. Kept as a
 * pending mutation, it is written with the row by the writer's own look after its write
 * (`settlePendingFor`, which consumes an entry only once the row at rest carries it).
 */
async function keepUntilStored(
  ctx: SystemEventContext,
  targetId: string,
  kind: 'delete' | 'edit',
  rank: number,
  rest: Pick<PendingMutation, 'text' | 'proof'>
): Promise<void> {
  ctx.log(
    `[PENDING] ${targetId.slice(0, 8)} is shown and not stored yet - its ${kind} is kept for the write`
  );
  await keepPendingMutation(
    ctx,
    {
      conversationId: ctx.convoKey,
      messageId: targetId,
      sender: ctx.senderNorm,
      kind,
      slot: '',
      rank,
      ...rest,
    },
    ctx.deliveryMeta?.queuedCreatedAt
  );
}

/** Where a mutation's target stands in the store. */
type StoredTarget =
  | { kind: 'stored'; row: StoredMessage }
  | { kind: 'unreadable' }
  | { kind: 'absent' };

/**
 * Looks a mutation's target up in the store, by primary key - the row memory does not show
 * (`applyDeletion` says why memory is a window). A row this device cannot open is reported as such
 * and is never written: it is not absent.
 */
async function storedTarget(
  ctx: SystemEventContext,
  targetId: string,
  tag: 'DELETE' | 'EDIT'
): Promise<StoredTarget> {
  if (!ctx.storage) return { kind: 'absent' };
  try {
    // Scoped to THIS conversation: a frame of one conversation never reaches a row of another.
    const found = await ctx.storage.getMessagesByIds(ctx.convoKey, [targetId], ctx.deviceKey());
    const row = found.rows.get(targetId);
    if (row) return { kind: 'stored', row };
    if (found.unreadable.has(targetId)) {
      console.warn(
        `[${tag}] ${targetId.slice(0, 8)} is stored under a key this device cannot open - left as it is`
      );
      return { kind: 'unreadable' };
    }
  } catch (e) {
    ctx.log(`[${tag}] stored row of ${targetId.slice(0, 8)} could not be read: ${String(e)}`);
  }
  return { kind: 'absent' };
}

/**
 * Applies one `edit_message` wherever its target is - shown, stored but not shown, or not here yet.
 * The same three places as {@link applyDeletion}, for the same report: an edit looked for its target
 * in memory alone and was forgotten when memory did not show it.
 *
 * - **Shown or stored**: only the author may edit, a tombstone is final, and an edit older than the
 *   one the row holds is dropped (`editSupersedes`) - the rules the live path always had, now also
 *   against the stored row.
 * - **Not here yet**: KEPT as a pending mutation (`keepPendingMutation`), settled against the body's
 *   author when it arrives (`pendingMutations.ts`).
 * - **Here only as a push PREVIEW** (`isPushPreview`: flagged, or a non-envelope body an older
 *   build stored unflagged): not here yet either. The caption is not the
 *   body - an edit applied to it was laid under the body when the body arrived (the upgrade takes
 *   the body's content and kept `isEdited`), so the edit was lost. Kept the same way, it is settled
 *   by the upgrade itself (`settleWithPending`, `settledWith`), against the body's author.
 */
async function applyEdit(
  targetId: string,
  newText: string,
  sentEditedAt: unknown,
  ctx: SystemEventContext
): Promise<void> {
  const { storage, deviceKey, conversations, convoKey, senderNorm, log, authorship, deliveryMeta } =
    ctx;
  // Dated by the sender, so two devices converge whatever order the edits reach them in; a frame
  // from a client too old to send the time is dated on arrival (`legacy-compatibility.md`).
  const editedAtMs = typeof sentEditedAt === 'number' ? sentEditedAt : Date.now();
  const c = conversations.get(convoKey);
  const held = c?.messages.find((row) => row.id === targetId);
  // Looked up at rest even when shown, as in `applyDeletion`.
  const found = await storedTarget(ctx, targetId, 'EDIT');
  if (found.kind === 'unreadable' && !held) return;
  const stored = found.kind === 'stored' ? found.row : null;
  const target = held ?? stored;
  const previewOnly = !!target && isPushPreview(target);
  if (previewOnly) {
    log(
      `[PENDING] ${targetId.slice(0, 8)} is here only as a push preview - its edit is kept for the body`
    );
  }

  if (!target || previewOnly) {
    await keepPendingMutation(
      ctx,
      {
        conversationId: convoKey,
        messageId: targetId,
        sender: senderNorm,
        kind: 'edit',
        slot: '',
        rank: editedAtMs,
        text: newText,
        ...(authorship ? { proof: authorship } : {}),
      },
      deliveryMeta?.queuedCreatedAt
    );
    return;
  }
  if (!mutationIsAuthorised(target, senderNorm, 'edit', log)) return;
  if (!editFitsBody(target.content, newText)) {
    log(`[MLS] Dropped an edit of ${targetId.slice(0, 8)} - an empty text edits only a caption`);
    return;
  }
  // A DELETE IS ABSORBING: THE TOMBSTONE WINS, WHATEVER THE ORDER. The tombstone lives in `content`,
  // so an edit applied on top of it would put the deleted text back on screen.
  if (target.isDeleted) {
    log(
      `[MLS] Dropped an edit of ${targetId.slice(0, 8)} - the message is deleted and a tombstone is final`
    );
    return;
  }
  // AN EDIT OLDER THAN THE ONE THIS ROW ALREADY CARRIES IS DROPPED, and dropping it is what makes two
  // devices agree (MUT-18) - see `editSupersedes`.
  if (!editSupersedes({ editedAt: editedAtMs, content: newText }, target)) {
    log(
      `[MLS] Dropped an edit of ${targetId.slice(0, 8)} dated ${editedAtMs} - the row already holds a later one`
    );
    return;
  }
  // THE EDIT CARRIES A TEXT, NOT A BODY: the reply reference lives inside the envelope in `content`,
  // so the text is applied to the body this row holds (`applyEditToBody`).
  const editedContent = applyEditToBody(target.content, newText);
  if (held && c) {
    conversations.set(convoKey, {
      ...c,
      messages: c.messages.map((row) =>
        row.id === targetId
          ? { ...row, isEdited: true, editedAt: new Date(editedAtMs), content: editedContent }
          : row
      ),
    });
  }
  log(
    `[EDIT] ${targetId.slice(0, 8)} edited by its author ${senderNorm.slice(0, 8)} - ${held ? 'shown' : 'stored, not shown'}`
  );
  if (!storage || found.kind === 'unreadable') return;
  if (!stored) {
    await keepUntilStored(ctx, targetId, 'edit', editedAtMs, {
      text: newText,
      ...(authorship ? { proof: authorship } : {}),
    });
    return;
  }
  try {
    // The author's signed edit replaces any earlier one: it is what proves THIS body. Decided again
    // on the row as it stands at the write (a compare-and-set): a deletion or a later edit stored
    // since the read above wins, and the text is applied to the body the row holds THEN.
    await storage.mergeMessages(
      convoKey,
      [targetId],
      (current) =>
        current.isDeleted ||
        !editFitsBody(current.content, newText) ||
        !editSupersedes({ editedAt: editedAtMs, content: newText }, current)
          ? null
          : mergeStoredMessage(current, {
              content: applyEditToBody(current.content, newText),
              isEdited: true,
              editedAt: editedAtMs,
              editProof: authorship ?? null,
            }),
      deviceKey()
    );
  } catch (e) {
    // KEPT, NEVER ONLY LOGGED (second review of #3851), as a tombstone is above.
    console.error(
      `[EDIT] edit of ${targetId.slice(0, 8)} not written to its row - kept as a pending mutation:`,
      e
    );
    await keepPendingMutation(
      ctx,
      {
        conversationId: convoKey,
        messageId: targetId,
        sender: senderNorm,
        kind: 'edit',
        slot: '',
        rank: editedAtMs,
        text: newText,
        ...(authorship ? { proof: authorship } : {}),
      },
      ctx.deliveryMeta?.queuedCreatedAt,
      'could not be written onto its stored row'
    );
  }
}

/** The rows the store holds under a bundle's ids memory does not show; nothing when it cannot say. */
async function storedRowsForBundle(
  ctx: SystemEventContext,
  ids: readonly string[]
): Promise<StoredRowsById> {
  const none: StoredRowsById = { rows: new Map(), unreadable: new Set() };
  if (!ctx.storage || ids.length === 0) return none;
  try {
    return await ctx.storage.getMessagesByIds(ctx.convoKey, ids, ctx.deviceKey());
  } catch (e) {
    console.error(
      `[HISTORY_BUNDLE] the store could not say which of ${ids.length} relayed message(s) it holds - they are vetted as new: ${String(e)}`
    );
    return none;
  }
}

/**
 * The stored fields a merged row writes: what {@link mergeVettedRow} may have moved, and nothing
 * else. The body is left alone EXCEPT on a deletion, which must purge it at rest - the tombstone is
 * meant to be all that survives - and on an edit the merge took, which supersedes it.
 */
function mergedRowPatch(
  msg: {
    content: string;
    isDeleted?: boolean;
    isEdited?: boolean;
    editedAt?: Date;
    reactions?: MessageReaction[];
    serverTimestamp?: number;
  },
  reactions: MessageReaction[] | undefined,
  bodyEdited: boolean,
  editProof: RecordedAuthorship | undefined,
  deleteProof: RecordedAuthorship | undefined
): StoredMessagePatch {
  return {
    reactions: reactions ?? msg.reactions,
    serverTimestamp: msg.serverTimestamp,
    // A tombstone purges the original signed bytes with the body.
    ...(msg.isDeleted
      ? {
          isDeleted: true,
          content: msg.content,
          authorship: null,
          editProof: null,
          ...(deleteProof ? { deleteProof } : {}),
        }
      : {}),
    ...(!msg.isDeleted && bodyEdited ? { content: msg.content, editProof: editProof ?? null } : {}),
    ...(msg.isEdited ? { isEdited: true } : {}),
    ...(msg.editedAt ? { editedAt: msg.editedAt.getTime() } : {}),
  };
}

/** A stored row as `mergeVettedRow` reads one. */
function storedRowForMerge(row: StoredMessage) {
  return {
    id: row.id,
    senderId: row.senderId,
    content: row.content,
    ...(row.isDeleted ? { isDeleted: true } : {}),
    ...(row.isEdited ? { isEdited: true } : {}),
    ...(typeof row.editedAt === 'number' ? { editedAt: new Date(row.editedAt) } : {}),
    ...(row.reactions ? { reactions: row.reactions } : {}),
    ...(row.restoredUnverified ? { restoredUnverified: true } : {}),
    ...(row.serverTimestamp !== undefined ? { serverTimestamp: row.serverTimestamp } : {}),
  };
}

/**
 * Merges a vetted bundle onto the rows memory does NOT show, in the store (`mergeVettedRow`, the one
 * rule): a held row that is stored but outside memory's window, and a row the bundle added that
 * memory did not take. The rows memory shows are merged by the caller, in memory and at rest.
 */
async function mergeVettedIntoStore<E extends BundleEntry>(
  ctx: SystemEventContext,
  decisions: Map<string, { entry: E; decision: BundleRowDecision }>
): Promise<void> {
  const { conversations, convoKey, storage, deviceKey, senderNorm, log } = ctx;
  if (!storage || decisions.size === 0) return;
  const shown = new Set((conversations.get(convoKey)?.messages ?? []).map((row) => row.id));
  const ids = [...decisions.keys()].filter((id) => !shown.has(id));
  if (ids.length === 0) return;
  const stored = await storedRowsForBundle(ctx, ids);
  const candidates = [...stored.rows.keys()].filter((id) => decisions.has(id));
  let merged = 0;
  if (candidates.length > 0) {
    try {
      // Merged onto each row as it stands AT THE WRITE (a compare-and-set): the read above only
      // chose the candidates, so a deletion stored meanwhile is what the merge sees and keeps.
      merged = (
        await storage.mergeMessages(
          convoKey,
          candidates,
          (row) => {
            const vetted = decisions.get(row.id);
            if (!vetted) return null;
            const out = mergeVettedRow(
              storedRowForMerge(row),
              vetted.entry,
              vetted.decision,
              senderNorm,
              row.reactions
            );
            return out.changed
              ? mergeStoredMessage(
                  row,
                  mergedRowPatch(
                    out.next,
                    out.reactions,
                    out.bodyEdited,
                    out.editProof,
                    out.deleteProof
                  )
                )
              : null;
          },
          deviceKey()
        )
      ).size;
    } catch (e) {
      log(
        `[HISTORY_BUNDLE] merged state of ${candidates.length} stored row(s) not persisted: ${String(e)}`
      );
    }
  }
  // A row this bundle PROVED may now settle what waited for it: a deletion or an edit by its author
  // that was retained while the stored copy's author was only a claim (`restoredUnverified`).
  await settlePendingFor(ctx, convoKey, [...decisions.keys()]);
  if (merged > 0) {
    log(
      `[HISTORY_BUNDLE] merged metadata onto ${merged} stored message(s) not shown in ${convoKey.slice(0, 8)}…`
    );
  }
}

/**
 * The most this device will answer to one scrollback ask, whatever the asker requests.
 *
 * The bound belongs on the ANSWERING side as well as the asking one: `limit` arrives from a peer,
 * and a peer that names a million turns a reader's scroll into an unbounded store dump. Sized to a
 * few screens, which is what a scroll gesture is worth - reaching further is more scrolling.
 */
const HISTORY_RANGE_MAX = 200;

/**
 * Validates the `from` of a probe and returns it, or `null` after logging why it was refused.
 *
 * `senderNorm` is the user the delivery server's ENVELOPE names - NOT, as this comment claimed until
 * 2026-09-28, the one MLS authenticated: the verified credential was dropped where the plaintext was
 * returned. The two are compared since WP-G2-1 (`verifiedSender`, measured, not refused), and this
 * check becomes one against the verified sender with the refusal half (channel-encryption section
 * 21). The device half of `from` is self-asserted either way. Cross-checking the user means the only
 * thing a member can misreport is which of its OWN devices it is - which costs a mis-addressed bundle
 * its owner can already read, never another member's history.
 *
 * One function because every leg of the exchange establishes identity the same way, and a check
 * copied five times is a check that will exist in four places after the next edit.
 */
function probeSender(
  data: any,
  senderNorm: string,
  log: (msg: string) => void,
  tag: string
): string | null {
  const from = String(data?.from ?? '');
  // Parsed by the ONE identity reader (`leafIdentity.ts`): `from` must name a DEVICE, so a bare user
  // id or a second colon names nobody, and the user half compares as Rust compares it.
  const device = canonicalIdentity(from);
  const claimedUser = device === null ? null : canonicalUserOf(device);
  if (claimedUser === null || claimedUser !== canonicalUserId(senderNorm)) {
    log(`[${tag}] Rejected: "${from}" does not match the MLS sender ${senderNorm}`);
    return null;
  }
  return from;
}

/**
 * The `requestId` of a history ask (`history_digest`, `history_pull`, `history_range`), or `null`
 * when it carries none usable - and then the ask is MALFORMED, never an older client: every build
 * since step A (#2270, first in the stable `v1.5.0`) mints one, and the floor is past it (D211). An
 * addressed answer to an ask with no id would be refused by its asker, so nothing is answered.
 */
function historyAskId(
  data: any,
  senderNorm: string,
  convoKey: string,
  log: (msg: string) => void,
  tag: string
): string | null {
  const requestId = parseHistoryRequestId(data?.requestId);
  if (requestId !== undefined) return requestId;
  log(
    `[${tag}] No request id from ${senderNorm} for ${convoKey.slice(0, 8)}… - every build since step A mints one, so the ask is malformed - ignored`
  );
  return null;
}

/**
 * Why a history ask with no usable `answerKey` is refused, as a TYPE - the one call site that tells
 * it from a defect reads this, never the line's prose.
 */
export const KEYLESS_HISTORY_ASK = 'history-ask-without-answer-key' as const;

/** Asks already said once: (tag, sender, conversation) - a peer repeats its ask on every resume. */
const keylessAsksSaid = new Set<string>();

/** Forgets which keyless asks were said: they name senders of the account that logs out. */
export function resetKeylessHistoryAsks(): void {
  keylessAsksSaid.clear();
}

/**
 * Says, ONCE per sender and conversation, that an ask without an `answerKey` was refused.
 *
 * STAYS AT ERROR, DEDUPLICATED (owner's 2026-11-22 log, a `HISTORY_DIGEST` line; review of #3958).
 * The frame cannot say who sent it: a device below the `1.7.0` floor that has not met the update gate
 * (the floor is enforced IN THE CLIENT ONLY, legacy-compatibility.md) still sends keyless asks, but a
 * CURRENT build sending one would be a defect or a forgery, and nothing in the frame (it carries no
 * build) separates the two. A line that cannot rule out a bug must accuse, so it is not demoted; it is
 * said once per (tag, sender, conversation) because a peer asks again on each resume, and it names
 * both possible causes. Cleared on logout: it names senders of the account that left.
 */
function noteKeylessHistoryAsk(
  tag: string,
  senderNorm: string,
  convoKey: string,
  log: (msg: string) => void
): void {
  const key = `${tag}|${senderNorm}|${convoKey}`;
  log(`[${tag}] ${KEYLESS_HISTORY_ASK}: ask without a well-formed answer key ignored`);
  if (keylessAsksSaid.has(key)) return;
  keylessAsksSaid.add(key);
  console.error(
    `[${tag}] ${KEYLESS_HISTORY_ASK} from ${senderNorm} for ${convoKey.slice(0, 8)}… - a build below the 1.7.0 floor that has not met the update gate, or a defect or forgery (the frame names no build, so it cannot tell); refused, answered nothing`
  );
}

/**
 * The `answerKey` of a history ask, or `null` when it carries none usable - and then the ask is
 * from a build older than option B (#3775, first in the stable `v1.7.0`) that the client-side floor
 * has not reached yet ({@link noteKeylessHistoryAsk}). An answer must be sealed to the asker's key,
 * so an ask without one is answered nothing, as one with no id is (D211).
 */
function historyAskKey(
  data: any,
  senderNorm: string,
  convoKey: string,
  log: (msg: string) => void,
  tag: string
): string | null {
  const answerKey = parseHistoryAnswerKey(data?.answerKey);
  if (answerKey !== undefined) return answerKey;
  noteKeylessHistoryAsk(tag, senderNorm, convoKey, log);
  return null;
}

/**
 * Applies one `discussions_cleared` frame: the account's other device cleared its Discussions badges,
 * so this device raises the count-only seed of each named conversation it holds.
 *
 * REFUSED unless the frame is the account's own, on its self thread (a member of any other group could
 * otherwise clear a badge), and unless it carries the server's time to bound it. Nothing here touches a
 * read mark or sends a receipt (principle 1). A conversation this device does not hold is logged and
 * skipped: the seed is local, and a row restored later is counted from its own state.
 *
 * KNOWN LIMIT: a frame arriving on a self row this device still types `group` (a Welcome whose group
 * read failed, before `retaggedAsSelf` runs) is refused here and consumed, so that one clear is lost
 * on this device. The server's `kind` is not known at frame time, and an own-sender check alone would
 * let a clear ride any group; the cost is one badge that stays until the row is next read.
 */
async function applyDiscussionsCleared(
  data: Record<string, unknown>,
  ctx: SystemEventContext
): Promise<void> {
  const { conversations, convoKey, senderNorm, userId, saveConversation, log } = ctx;
  const tag = `[READ] discussions_cleared from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}...`;
  log(`${tag} received`);
  if (
    senderNorm !== userId.toLowerCase() ||
    conversations.get(convoKey)?.conversationType !== 'self'
  ) {
    console.error(`${tag} REFUSED: not this account's own frame on its self thread`);
    return;
  }
  const serverAt = ctx.deliveryMeta?.queuedCreatedAt;
  if (!(typeof serverAt === 'number' && serverAt > 0)) {
    console.error(`${tag} REFUSED: it carries no server time to bound it`);
    return;
  }
  const { marks, dropped } = parseClearedMarks(data);
  if (dropped > 0) console.error(`${tag} ${dropped} unreadable entry(ies) dropped`);
  let applied = 0;
  for (const { c, upTo } of marks) {
    // `c` is the GROUP ID the sender's row carries; this device keys a direct conversation by its
    // contact (or a legacy `self::sender` key), so the id is resolved to the map key the same way a
    // notification or a deep link is (`resolveConversationKey`).
    const key = resolveConversationKey(conversations, c);
    const row = key === null ? undefined : conversations.get(key);
    if (key === null || !row) {
      log(`${tag} ${c.slice(0, 8)}... is not held here, skipped`);
      continue;
    }
    const next = withSeedRaisedTo(row, userId, upTo, serverAt);
    if (next === row) continue;
    conversations.set(key, next);
    applied += 1;
    // The follower tabs drop the badge too, with the seed (no mark: nobody learns anything). They
    // RECOUNT under it (`recountUnderSeed`): a row newer than `upTo` stays counted there as here.
    publishConversationRead(
      key,
      next.lastMessageAt ?? 0,
      undefined,
      next.localReadSeed ?? undefined
    );
    if (ctx.catchupWrites?.deferring()) {
      ctx.catchupWrites.deferConversationSave(key, ctx.deliveryMeta?.queuedMessageId);
    } else {
      await saveConversation?.(key).catch((e: unknown) => {
        console.error(`${tag} row ${c.slice(0, 8)}... not persisted: ${String(e)}`);
      });
    }
  }
  log(`${tag} ${applied}/${marks.length} badge(s) cleared`);
}

/** A dropped snapshot is asked for again: the durable mark makes this device announce its own next. */
async function markLost(userId: string): Promise<void> {
  const { markPersonalLayerLost } = await import('$lib/timetable/personalLayerLost');
  markPersonalLayerLost(userId);
}

/**
 * Applies one `calendar_personal` frame: a snapshot of the Calendrier's personal layer sent by one of
 * the account's own devices on its self thread. Refused unless it is the account's own frame on its
 * self thread (a member of any other group must not write the layer). The merge, the sealed copy and
 * the answer to a peer that lacked something are in `timetable/personalLayerSync.ts`.
 *
 * A frame that cannot be kept (a self row this device still types `group`, no device key, a copy it
 * cannot examine) is consumed, so the drop is MARKED durably (`personalLayerLost.ts`) and this device
 * announces its own snapshot at its next flush: the devices holding more answer.
 */
async function applyCalendarPersonal(
  data: Record<string, unknown>,
  ctx: SystemEventContext
): Promise<void> {
  const { conversations, convoKey, senderNorm, userId, log } = ctx;
  const tag = `[CAL-PERSONAL] snapshot from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}...`;
  log(`${tag} received`);
  if (
    senderNorm !== userId.toLowerCase() ||
    conversations.get(convoKey)?.conversationType !== 'self'
  ) {
    console.error(`${tag} REFUSED: not this account's own frame on its self thread`);
    // Another account's frame is nothing to ask again for; our own on a row not yet typed self is.
    if (senderNorm === userId.toLowerCase()) await markLost(userId);
    return;
  }
  const key = ctx.deviceKey();
  if (!key) {
    console.error(
      `${tag} NOT KEPT: no device key in hand; this device asks again at its next announcement`
    );
    await markLost(userId);
    return;
  }
  const { receivePersonalSnapshot } = await import('$lib/timetable/personalLayerSync');
  // The device the delivery says sent the frame must be the snapshot's own: acknowledgements are credited to it.
  const outcome = await receivePersonalSnapshot(
    userId,
    key,
    convoKey,
    data,
    ctx.deliveryMeta?.senderDeviceId
  );
  if ('refused' in outcome) {
    console.error(`${tag} REFUSED: ${outcome.refused}`);
    return;
  }
  if (outcome.dropped > 0) console.error(`${tag} ${outcome.dropped} unreadable entry(ies) dropped`);
  log(`${tag} merged=${outcome.merged} answered=${outcome.answered}`);
}

/**
 * Dispatches a decoded MLS system event to the appropriate handler.
 *
 * Called from setupMessageHandler after JSON-parsing `msg.system.data`.
 * Always returns `true` (ACK) - unknown events are silently ignored so
 * they don't block the delivery queue.
 */

export async function handleSystemEvent(
  event: string,
  data: any,
  ctx: SystemEventContext
): Promise<boolean> {
  const {
    mlsService,
    storage,
    userId,
    deviceKey,
    conversations,
    messageReactions,
    addMessageToChat,
    batchAddMessages,
    deleteConversation,
    saveConversation,
    getSelectedContact,
    setSelectedContact,
    onReadStateAdvanced,
    log,
    convo,
    convoKey,
    senderNorm,
    messageId,
    sentAt,
    deliveryMeta,
    authorship,
  } = ctx;

  /**
   * Writes the notice this event draws, DATED BY THE FRAME ({@link receivedNoticeTime}): its `sentAt`
   * and the server's acceptance, exactly as a received text row is. Every notice branch below writes
   * through here, so none of them can fall back to this device's clock again - which is what put
   * "X added A, B" below the whole conversation on a device that drained the frame late.
   *
   * With neither time the row is NOT drawn, and that is refused at ERROR: no delivery route of this
   * build omits the server time, so reaching it means a route lost it, and the fix belongs there.
   */
  const writeNotice = async (content: string, id: string | undefined): Promise<void> => {
    const dated = receivedNoticeTime(sentAt, deliveryMeta?.queuedCreatedAt);
    if (!id) {
      // No id-less notice is drawn any more (floor 1.12.0, legacy-compatibility): a random id here is
      // exactly the row a replay and a bundle would duplicate. The senders mint one (`mkVisibleSystem`)
      // or derive one both ends compute alike (`groupNameNoticeId`); reaching this means a route lost it.
      console.error(
        `[NOTICE] REFUSED to draw '${event}' from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}...: ${dated ? 'the frame carries no message id and none is derivable' : 'there is no date to derive an id from (no sentAt, no server time)'} - an id minted on this device would duplicate on every replay`
      );
      return;
    }
    if (!dated) {
      console.error(
        `[NOTICE] REFUSED to draw '${event}' from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}… (id ${id?.slice(0, 8) ?? 'none'}): the frame carries no sentAt and its delivery no server time - no durable instant dates it, and this device's clock is not one`
      );
      return;
    }
    await addMessageToChat('system', content, convoKey, {
      isSystem: true,
      messageId: id,
      ...dated,
      // THE FRAME'S OWN SIGNATURE STAYS WITH ITS ROW: a bundle relays it, and a device restoring the
      // notice verifies the signed event and redraws the sentence itself (`vetRestoredNotice`).
      // Only a notice the frame itself can vouch for: drawn by an event the device can redraw, under
      // the frame's own id. A card or a derived id carries none (it could only ever read as forged).
      ...(authorship && id === messageId && isRedrawableNoticeEvent(event) ? { authorship } : {}),
    });
  };

  // `decrypt_failed` was the narrow repair: a peer that could not decrypt asked every member to
  // re-send whatever it had sent in the last two minutes. It is gone, and this branch stays only to
  // absorb it from a peer running an older build - answering would restart exactly the broadcast the
  // deletion removes, and the requester's own history diff repairs it correctly and by name.
  if (event === 'decrypt_failed') {
    log(
      `[MLS] Ignoring a legacy decrypt_failed from ${senderNorm} in ${convoKey.slice(0, 8)}… - the history diff repairs this by name`
    );
    return true;
  }

  // A peer is telling us, in sixteen characters, everything it holds for this conversation, so the
  // elected member can answer "we agree" without either side opening its store. The first leg of
  // every reconciliation and usually the only one.
  //
  // Only RECORDED here: the election arrives by a different transport, and the two are joined by the
  // rendezvous so they can land in either order.
  if (event === 'history_state') {
    const from = probeSender(data, senderNorm, log, 'HISTORY_STATE');
    if (!from) return true;
    const key = parseHistoryStateKey(data?.key);
    if (!key) {
      log(`[HISTORY_STATE] Malformed key from ${senderNorm} for ${convoKey.slice(0, 8)}…`);
      return true;
    }
    const since = parseHistorySince(data?.since);
    if (since === null) {
      log(`[HISTORY_STATE] No window stated by ${senderNorm} for ${convoKey.slice(0, 8)}…`);
      return true;
    }
    const unentitled = parseUnentitledWindows(data?.unentitled);
    // `incomplete` is read as a strict `true`: anything else is an ordinary probe, which is what
    // every older build sends.
    noteProbeReceived(convoKey, from, {
      kind: 'state',
      key,
      since,
      // The spans the asker was not entitled to (`historyStateKey.ts`): absent from older builds,
      // and read as none when malformed, so the comparison then covers everything as before.
      ...(unentitled.length > 0 ? { unentitled } : {}),
      ...(data?.incomplete === true ? { incomplete: true } : {}),
    });
    log(
      `[HISTORY_STATE] From ${senderNorm} for ${convoKey.slice(0, 8)}… - ${key}, from ${since > 0 ? new Date(since).toISOString() : 'the beginning'}`
    );
    return true;
  }

  // The elected member compared our state key against its own, found them different, and is asking
  // us to describe ourselves properly. The SECOND leg of one solicitation, which is why the digest
  // it triggers lands on the same rendezvous rather than starting a new exchange.
  if (event === 'history_digest_request') {
    const me = digestIdentity(userId, mlsService.getDeviceId());
    if (String(data?.to ?? '').toLowerCase() !== me.toLowerCase()) return true;
    if (!probeSender(data, senderNorm, log, 'HISTORY_STATE')) return true;

    log(
      `[HISTORY_STATE] ${senderNorm} holds something different for ${convoKey.slice(0, 8)}… - describing our store`
    );
    // OUR MAILBOX FIRST: a digest computed while this device is still applying its own queue
    // describes a store it is in the middle of completing, so the asker diffs against a snapshot
    // that was already wrong when it was taken.
    // The digest carries the same proof the state key did, read again NOW: a repair that landed in
    // between discharged it, and this second leg must not claim a gap that is closed.
    answerAfterMailboxDrained(mlsService, convoKey, () =>
      sendHistoryDigest(
        convoKey,
        me,
        {
          storage,
          deviceKeyB64: deviceKey(),
          mlsService,
          log,
        },
        holdsUnrepairedProof(convoKey)
      ).catch((e) =>
        log(`[HISTORY_DIGEST] Could not answer ${senderNorm}: ${String(e).slice(0, 120)}`)
      )
    );
    return true;
  }

  // A peer is telling us what it holds for this conversation, so that whichever member the server
  // elects can answer a solicitation with the DIFFERENCE rather than its whole store (WP-HIST-3).
  if (event === 'history_digest') {
    const from = probeSender(data, senderNorm, log, 'HISTORY_DIGEST');
    if (!from) return true;
    const digest = parseHistoryDigest(data?.digest);
    if (!digest) {
      log(`[HISTORY_DIGEST] Malformed digest from ${senderNorm} for ${convoKey.slice(0, 8)}…`);
      return true;
    }
    // The window the asker drew, carried to whichever leg of the exchange ends up answering. Stating
    // none is malformed: every sender types it as required, so its absence is a broken frame rather
    // than an old peer, and answering it in full would be inventing a window on the asker's behalf.
    const since = parseHistorySince(data?.since);
    if (since === null) {
      log(`[HISTORY_DIGEST] No window stated by ${senderNorm} for ${convoKey.slice(0, 8)}…`);
      return true;
    }
    const requestId = historyAskId(data, senderNorm, convoKey, log, 'HISTORY_DIGEST');
    if (requestId === null) return true;
    const answerKey = historyAskKey(data, senderNorm, convoKey, log, 'HISTORY_DIGEST');
    if (answerKey === null) return true;
    const incomplete = data?.incomplete === true;
    const register = data?.register === true;
    const destination = noteProbeReceived(convoKey, from, {
      kind: 'digest',
      digest,
      since,
      requestId,
      answerKey,
      ...(incomplete ? { incomplete: true } : {}),
      ...(register ? { register: true as const } : {}),
    });
    const size =
      digest.mode === 'ids'
        ? `${digest.ids.length} id(s)`
        : `${digest.ranges.length} slice(s) at depth ${digest.depth}`;
    log(
      `[HISTORY_DIGEST] From ${senderNorm} for ${convoKey.slice(0, 8)}… - ${digest.mode}, ${size}, asking from ${since > 0 ? new Date(since).toISOString() : 'the beginning'}`
    );

    // THE LATE HALF OF AN EXCHANGE WE OPENED, and answering it here is what stops a slow peer from
    // costing messages permanently. `handleHistoryRequest` waits `DIGEST_TTL_MS` for this frame and
    // then returns; the digest that arrives afterwards used to be recorded and never looked at
    // again, and nothing anywhere would ask a second time - measured 2026-09-05, a device that had
    // just rejoined took 67 s to drain twenty external joins against that 60 s wait and stayed three
    // messages short for ever.
    //
    // It needs no continuation because it needs no memory: the digest carries the manifest and the
    // window, our store carries the rest. `takeDigestSolicitation` is what keeps it addressed - this
    // leg is a group broadcast, so every member records it, and only the one that ASKED consumes an
    // outstanding solicitation and answers. The election still elects exactly one responder.
    // `noteProbeReceived` claims the solicitation IN THE SAME STEP and never stores this digest: a
    // stored copy was consumed again by a later election of ours for the same asker, which answered
    // the same `requestId` twice.
    if (destination === 'solicitation') {
      // SILENT, because this IS the road now and it says nothing a reader can act on. The line above
      // reports the digest, and `[HISTORY_REQ] ... diff with <them>` reports what it produced; a
      // third line between them announced a road that no longer has an alternative, once per group
      // per enrolment.
      //
      // OUR MAILBOX FIRST, for the same reason every other store read in this file waits: a diff
      // resolved mid-drain names what we hold SO FAR and tells the asker that is all there is.
      answerAfterMailboxDrained(mlsService, convoKey, () =>
        answerHistoryDigest({
          groupId: convoKey,
          requesterIdentity: from,
          selfIdentity: digestIdentity(userId, mlsService.getDeviceId()),
          digest,
          since,
          requestId,
          answerKey,
          incomplete,
          register,
          deps: { storage, deviceKeyB64: deviceKey(), mlsService, log },
        }).catch((e) =>
          log(
            `[HISTORY_DIGEST] Late answer failed for ${convoKey.slice(0, 8)}…: ${String(e).slice(0, 120)}`
          )
        )
      );
    } else if (destination === 'stored') {
      // OVERHEARD: an exchange between two other members, and the author's full list of what it
      // holds. Not ours to ANSWER - the election picked one responder - but it is the only evidence
      // this device may ever get of a message it lacks, so we ask the author for that and nothing
      // else. It used to fall through here without a line (production, 2026-10-13: a browser saw
      // its owner's phone list seven ids, held six, and never said so). See `pullFromOverheardDigest`.
      // The ticket is taken NOW, while this is still the session and the conversation the digest
      // arrived in; the pull runs after the drain, and a sign-out or a leave can fall in between.
      const ticket = owedPullTicket(convoKey);
      answerAfterMailboxDrained(mlsService, convoKey, () =>
        pullFromOverheardDigest({
          groupId: convoKey,
          holderIdentity: from,
          selfIdentity: digestIdentity(userId, mlsService.getDeviceId()),
          digest,
          ticket,
          deps: { storage, deviceKeyB64: deviceKey(), mlsService, log },
        }).catch((e) =>
          log(
            `[HISTORY_DIGEST] Overheard-digest pull failed for ${convoKey.slice(0, 8)}…: ${String(e).slice(0, 120)}`
          )
        )
      );
    }
    return true;
  }

  // A MEMBER GRANTED A NEWCOMER THEIR HISTORY (owner, 2026-11-25, `historyGrant.ts`). The frame IS the
  // notice every member reads, so it is drawn on every device; the newcomer's own devices also ask
  // the granting device for that history, sealed to their ask.
  if (event === HISTORY_GRANT_EVENT) {
    if (convo.conversationType !== 'group') {
      console.error(
        `[HISTORY_GRANT] REFUSED a grant from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}… - only a private group carries one (this is a ${convo.conversationType ?? 'conversation of no type'})`
      );
      return true;
    }
    const read = parseHistoryGrant(data, senderNorm, deliveryMeta?.senderDeviceId);
    if ('refused' in read) {
      console.error(
        `[HISTORY_GRANT] REFUSED a grant from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}… - ${read.refused}`
      );
      return true;
    }
    const text = await visibleNoticeContent(HISTORY_GRANT_EVENT, data, senderNorm);
    if (text) await writeNotice(text, messageId);
    const grant = read.grant;
    if (canonicalUserId(grant.newcomer) !== canonicalUserId(userId)) {
      log(
        `[HISTORY_GRANT] ${senderNorm.slice(0, 8)} granted ${grant.newcomer.slice(0, 8)} their history in ${convoKey.slice(0, 8)}… - notice drawn`
      );
      return true;
    }
    // OURS: asked once the mailbox drained, like every ask - a digest computed mid-drain describes
    // a store still being completed.
    const me = digestIdentity(userId, mlsService.getDeviceId());
    log(
      `[HISTORY_GRANT] ${senderNorm.slice(0, 8)} granted us their history in ${convoKey.slice(0, 8)}… from ${grant.since > 0 ? new Date(grant.since).toISOString() : 'the beginning'} - asking ${grant.granter}`
    );
    answerAfterMailboxDrained(mlsService, convoKey, () =>
      sendHistoryGrantAsk(convoKey, grant, me, {
        storage,
        deviceKeyB64: deviceKey(),
        mlsService,
        log,
      })
        .then(() => undefined)
        .catch((e) =>
          log(`[HISTORY_GRANT] Ask failed for ${convoKey.slice(0, 8)}…: ${String(e).slice(0, 120)}`)
        )
    );
    return true;
  }

  // THE NEWCOMER'S ASK UNDER A GRANT: answered by the granting device alone, and only against a
  // grant that very device recorded, to that very person (`issuedGrantFor`). Every other member
  // ignores it - it is addressed (`to`), and the history it asks for is the granter's own.
  if (event === HISTORY_GRANT_ASK_EVENT) {
    const me = digestIdentity(userId, mlsService.getDeviceId());
    if (!sameDeviceIdentity(String(data?.to ?? ''), me)) return true;
    const from = probeSender(data, senderNorm, log, 'HISTORY_GRANT');
    if (!from) return true;
    const grantId = typeof data?.grantId === 'string' ? data.grantId : '';
    const grant = issuedGrantFor(userId, convoKey, grantId, senderNorm);
    if (grant === null) {
      console.error(
        `[HISTORY_GRANT] REFUSED a grant ask from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}… - this device issued no grant ${grantId.slice(0, 8) || '(none named)'} to them here`
      );
      return true;
    }
    const digest = parseHistoryDigest(data?.digest);
    const asked = parseHistorySince(data?.since);
    if (!digest || asked === null) {
      log(`[HISTORY_GRANT] Malformed grant ask from ${senderNorm} for ${convoKey.slice(0, 8)}…`);
      return true;
    }
    const requestId = historyAskId(data, senderNorm, convoKey, log, 'HISTORY_GRANT');
    if (requestId === null) return true;
    const answerKey = historyAskKey(data, senderNorm, convoKey, log, 'HISTORY_GRANT');
    if (answerKey === null) return true;
    // Never earlier than the grant: an ask reaching further back than what was granted is answered
    // from the grant's date.
    const since = Math.max(asked, grant.since);
    log(
      `[HISTORY_GRANT] ${senderNorm.slice(0, 8)} asks for the history we granted in ${convoKey.slice(0, 8)}… - answering from ${since > 0 ? new Date(since).toISOString() : 'the beginning'}`
    );
    answerAfterMailboxDrained(mlsService, convoKey, () =>
      answerHistoryDigest({
        groupId: convoKey,
        requesterIdentity: from,
        selfIdentity: me,
        digest,
        since,
        requestId,
        answerKey,
        grantSince: grant.since,
        deps: { storage, deviceKeyB64: deviceKey(), mlsService, log },
      }).catch((e) =>
        log(
          `[HISTORY_GRANT] Answer failed for ${convoKey.slice(0, 8)}…: ${String(e).slice(0, 120)}`
        )
      )
    );
    return true;
  }

  // Scrollback: a reader reached the top of what their device holds and is asking for the page
  // before it. Same rendezvous, same election, different boundary - and bounded by `limit`, so the
  // answer is one page whatever the conversation's size.
  if (event === 'history_range') {
    const from = probeSender(data, senderNorm, log, 'HISTORY_RANGE');
    if (!from) return true;
    const before = Number(data?.before);
    const limit = Number(data?.limit);
    const since = parseHistorySince(data?.since);
    if (
      !Number.isFinite(before) ||
      before <= 0 ||
      !Number.isFinite(limit) ||
      limit <= 0 ||
      since === null
    ) {
      log(`[HISTORY_RANGE] Unusable range from ${senderNorm} for ${convoKey.slice(0, 8)}…`);
      return true;
    }
    const requestId = historyAskId(data, senderNorm, convoKey, log, 'HISTORY_RANGE');
    if (requestId === null) return true;
    const answerKey = historyAskKey(data, senderNorm, convoKey, log, 'HISTORY_RANGE');
    if (answerKey === null) return true;
    noteProbeReceived(convoKey, from, {
      kind: 'range',
      before: Math.floor(before),
      limit: Math.min(Math.floor(limit), HISTORY_RANGE_MAX),
      since,
      requestId,
      answerKey,
    });
    log(
      `[HISTORY_RANGE] ${senderNorm} wants up to ${limit} message(s) before ${new Date(before).toISOString()} in ${convoKey.slice(0, 8)}…`
    );
    return true;
  }

  // A peer has finished answering us and is stating where its OWN history begins - which it only
  // does when that is later than the instant we asked from. THE FOURTH TRIGGER: this is the one edge
  // raised by an answer rather than by something this device noticed about itself, and it is what
  // tells a clipped answer apart from a conversation that simply has no more past.
  if (event === 'history_coverage') {
    const me = digestIdentity(userId, mlsService.getDeviceId());
    if (String(data?.to ?? '').toLowerCase() !== me.toLowerCase()) return true;
    const from = probeSender(data, senderNorm, log, 'HISTORY_COVERAGE');
    if (!from) return true;
    const coveredFrom = Number(data?.coveredFrom);
    if (!Number.isFinite(coveredFrom) || coveredFrom <= 0) {
      log(`[HISTORY_COVERAGE] Unusable coverage from ${senderNorm} for ${convoKey.slice(0, 8)}…`);
      return true;
    }

    // OUR OWN WINDOW, not the `since` the peer echoed back. The question this answers is "does that
    // peer cover what THIS device wants", and only this device is entitled to say what that is - the
    // echo is what the peer compared against, which is one round trip old and, either side of
    // midnight, a different day.
    const since = await historyRangeStartFor(convoKey, storage);
    // AND WHERE THE GROUP BEGAN, a fact this device holds about its own row: a shortfall below it
    // is a past nobody can hold, and walking the membership for it was 8 elections on BIG-1.
    const startedAt = await historyGroupStartFor(convoKey, storage);
    void noteCoverageShortfall(
      mlsService,
      convoKey,
      from,
      { since, coveredFrom: Math.floor(coveredFrom), startedAt },
      log
    ).catch((e) =>
      log(
        `[HISTORY_COVERAGE] Chase failed for ${convoKey.slice(0, 8)}…: ${String(e).slice(0, 120)}`
      )
    );
    return true;
  }

  // A member we asked while holding frames we cannot read compared its store against ours and holds
  // nothing we lack - so it cannot be the one that repairs them. THE WALK ADVANCES ON THIS ANSWER:
  // it is excluded and another member elected (HEAL-repair, the coin flip of 2026-09-08).
  if (event === 'history_cannot_repair') {
    const me = digestIdentity(userId, mlsService.getDeviceId());
    if (String(data?.to ?? '').toLowerCase() !== me.toLowerCase()) return true;
    const from = probeSender(data, senderNorm, log, 'HISTORY_RECONCILE');
    if (!from) return true;
    void noteCannotRepair(mlsService, convoKey, from, log).catch((e) =>
      log(
        `[HISTORY_RECONCILE] Walk past ${from} failed for ${convoKey.slice(0, 8)}…: ${String(e).slice(0, 120)}`
      )
    );
    return true;
  }

  // The mirror image: a peer diffed our digest against its own store, found messages IT lacks, and
  // is asking us for them by name. Every leg of this exchange is a group broadcast, so the first
  // thing to establish is whether it was meant for us at all.
  //
  // This is where the exchange terminates, and that is deliberate: a pull is answered by a bundle,
  // and a bundle asks for nothing. Nothing here can re-enter the loop it came from.
  if (event === 'history_pull') {
    const me = digestIdentity(userId, mlsService.getDeviceId());
    if (String(data?.to ?? '').toLowerCase() !== me.toLowerCase()) return true;

    // Our answer is a group broadcast addressed back to the puller, so its identity is established
    // here exactly as every other leg does it. An unusable `from` is dropped rather than answered to
    // nobody - a bundle with no addressee is pure traffic.
    const puller = probeSender(data, senderNorm, log, 'HISTORY_PULL');
    if (!puller) return true;

    const deps = { storage, deviceKeyB64: deviceKey(), mlsService, log };
    const ids = Array.isArray(data?.ids)
      ? (data.ids as unknown[]).filter((id): id is string => typeof id === 'string' && !!id.trim())
      : [];
    // The depth the prefixes were computed at travels with them: a prefix names a slice of the id
    // space only relative to a depth, and re-deriving it from our OWN store's size would name a
    // different slice on each device.
    const depth = Number(data?.depth);
    const prefixes =
      Array.isArray(data?.prefixes) && Number.isInteger(depth) && depth >= 1
        ? (data.prefixes as unknown[]).filter(
            (p): p is string => typeof p === 'string' && p.length === depth && /^[0-9a-f]+$/.test(p)
          )
        : [];
    // The puller's own window, which is NOT the one we would have used: it may retain five years
    // where we keep ninety days, or the reverse. Only the asker may set the bound on its answer, so
    // a pull that states none is declined rather than answered over a window we invented for it.
    const since = parseHistorySince(data?.since);
    if (since === null) {
      log(`[HISTORY_PULL] No window stated by ${senderNorm} for ${convoKey.slice(0, 8)}…`);
      return true;
    }
    const requestId = historyAskId(data, senderNorm, convoKey, log, 'HISTORY_PULL');
    if (requestId === null) return true;
    const answerKey = historyAskKey(data, senderNorm, convoKey, log, 'HISTORY_PULL');
    if (answerKey === null) return true;

    // EVERYTHING THAT READS THE STORE WAITS FOR OUR MAILBOX - the selection as much as the send. A
    // prefix slice resolved mid-drain names the messages we hold SO FAR, so the bundle is short of
    // exactly the frames we were about to apply, and the puller is told that is all there is.
    // Parsing above is pure and stays inline; only what depends on the store is deferred.
    answerAfterMailboxDrained(mlsService, convoKey, async () => {
      let wanted = ids;
      if (wanted.length === 0 && prefixes.length > 0) {
        // A range diff resolves to a slice of the id space, never to a message, so the asker cannot
        // name what it wants: it names the slice and we send everything we hold in it. The receiver
        // dedupes by id, so over-sending costs bandwidth and nothing else.
        const entries = await readHistoryEntries(convoKey, deps);
        if (entries === null) {
          log(
            `[HISTORY_PULL] Store unreadable - cannot answer ${senderNorm} for ${convoKey.slice(0, 8)}…`
          );
          return;
        }
        wanted = selectEntryIdsForPrefixes(entries, prefixes, depth);
      }
      if (wanted.length === 0) {
        log(
          `[HISTORY_PULL] ${senderNorm} asked for nothing usable in ${convoKey.slice(0, 8)}… - ignored`
        );
        return;
      }

      log(
        `[HISTORY_PULL] ${senderNorm} wants ${wanted.length} message(s) from ${convoKey.slice(0, 8)}…`
      );
      await sendHistoryBundleForIds(convoKey, wanted, deps, {
        to: puller,
        since,
        requestId,
        seal: { answerKey, answerer: me },
      }).catch((e) => log(`[HISTORY_PULL] Answer failed: ${String(e).slice(0, 120)}`));
    });
    return true;
  }

  if (event === 'channel_invitation') {
    const channelId = String(data.channelId || '');
    const channelName = String(data.channelName || channelId);
    const workspaceName = data.workspaceName ? String(data.workspaceName) : undefined;
    const workspaceImageMediaId = data.workspaceImageMediaId
      ? String(data.workspaceImageMediaId)
      : undefined;

    if (!channelId) {
      // An invitation naming no salon cannot be rendered and cannot be deduplicated either - the
      // stable id is derived from it. Refusing is right; refusing in silence is what made an
      // invitation that reached a device and produced nothing unattributable from any log.
      log(
        `[CHANNEL_INVITE] refusing an invitation from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}… - it names no channel`
      );
      return true;
    }

    const inviteeId = String(data.inviteeId || '');
    const inviteMessageId = channelInviteMessageId(channelId, inviteeId);

    if (senderNorm === userId) {
      // The inviter's OTHER devices: MLS never returns a message to the device that sent it, so
      // this branch is only ever reached on a second device. The sending device inserts the same
      // card locally in `inviteMemberToChannel`.
      const inviteeDisplayName = String(data.inviteeName || data.inviteeId || '');
      await writeNotice(
        serializeEnvelope(
          mkChannelInviteSentEnvelope(
            channelId,
            workspaceName ?? channelName,
            workspaceName,
            inviteeDisplayName,
            workspaceImageMediaId
          )
        ),
        inviteMessageId
      );
      log(
        `[CHANNEL_INVITE] our own invitation of ${inviteeId.slice(0, 8)} to ${channelId.slice(0, 8)}, seen from another device - card ${inviteMessageId} into ${convoKey.slice(0, 8)}…`
      );
    } else {
      // The invitee receives the invitation card
      const inviterDisplayName = String(data.inviterName || '');
      const inviteEnvelope = serializeEnvelope(
        mkChannelInviteEnvelope(
          channelId,
          workspaceName ?? channelName,
          workspaceName,
          inviterDisplayName,
          workspaceImageMediaId
        )
      );
      await writeNotice(inviteEnvelope, inviteMessageId);
      // THE ONLY THING THE INVITEE IS EVER TOLD. A direct invitation makes them a member with no
      // gesture of their own, so this card is the whole notification - and one line saying it was
      // written, naming the conversation it went into, is what separates "never delivered" from
      // "delivered into a conversation nobody is looking at".
      log(
        `[CHANNEL_INVITE] invited to ${channelId.slice(0, 8)} by ${senderNorm.slice(0, 8)} - card ${inviteMessageId} into ${convoKey.slice(0, 8)}…`
      );
    }

    return true;
  }

  if (event === 'groupRenamed' && data.newName) {
    // DATED BY THE SERVER'S ACCEPTANCE OF THE FRAME, and applied only when it is the newest statement
    // this device holds (`groupName.ts`): a rename read after a later one - a drain, a replay page -
    // no longer puts the older name back. The notice is history and is drawn either way.
    // The server time is BOUNDED by the frame's signed sentAt, so a hostile server cannot lock a name
    // in by stamping it far in the future.
    const outcome = applyRenameFrame(
      convo,
      data.newName,
      deliveryMeta?.queuedCreatedAt,
      sentAt,
      senderNorm
    );
    if ('row' in outcome) {
      conversations.set(convoKey, outcome.row);
      if (storage) await saveConversation(convoKey);
      log(`📝 Group renamed by ${senderNorm}`);
    } else if ('refused' in outcome) {
      reportRenameRefusal(convo.id, outcome.refused, `rename by ${senderNorm.slice(0, 8)}`);
    } else if (outcome.skipped === 'not-a-group') {
      console.warn(
        `[GROUP_NAME] rename by ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}… NOT applied: ${GROUP_NAME_SKIP_TEXT[outcome.skipped]}`
      );
    } else {
      log(
        `[GROUP_NAME] rename by ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}… kept the name held (${convo.nameAt ?? 'undated'}): ${GROUP_NAME_SKIP_TEXT[outcome.skipped]}`
      );
    }
    const text = await visibleNoticeContent('groupRenamed', data, senderNorm);
    if (text) await writeNotice(text, messageId);
    return true;
  }

  if (event === 'groupNamed') {
    // A SILENT STATEMENT OF THE NAME (sealed-names.md, step 2): a creation, or the one-time
    // restatement of a group that existed before names were dated. The rename's rule at a
    // statement's rank (`applyNameStatement`): a rename beats it whatever the dates, so a member's
    // restatement crossing a real rename never puts the old name back. Silent while it only DATES the
    // name shown; a NOTICE naming its MLS sender as soon as it CHANGES that name (#3888 re-review):
    // any member can send one, and a name changed with no trace is a forgery nobody can see.
    const isAnswer = typeof data.answers === 'string';
    const outcome = applyNameStatement(
      convo,
      data.name,
      deliveryMeta?.queuedCreatedAt,
      sentAt,
      isAnswer ? { renameAt: data.renameAt } : undefined
    );
    const where = `name ${isAnswer ? 'answer' : 'statement'} by ${senderNorm.slice(0, 8)}`;
    const save = (key: string) => (storage ? saveConversation(key) : Promise.resolve());
    if ('row' in outcome) {
      conversations.set(convoKey, outcome.row);
      if (storage) await saveConversation(convoKey);
      // A newly invited member's placeholder replaced is no change anyone made (`nameChangeNoticeDue`).
      const changed = nameChangeNoticeDue(convo, outcome.row);
      log(
        `[GROUP_NAME] ${where} ${changed ? 'CHANGED' : 'dated'} the name of ${convoKey.slice(0, 8)}…${changed ? ' - noticed' : ''}`
      );
      if (changed) {
        const text = await visibleNoticeContent(
          'groupRenamed',
          { newName: outcome.row.name },
          senderNorm
        );
        // A statement carries no id of its own: derive one every device (and a replay) computes alike.
        const noticeId =
          messageId ??
          groupNameNoticeId(
            convoKey,
            senderNorm,
            outcome.row.name,
            // The signed `sentAt` alone: `applyNameStatement` refuses a frame without it, so a
            // statement that reaches here always has one, and no server-time form can diverge.
            sentAt
          );
        log(`[GROUP_NAME] notice id ${noticeId ?? 'none'} (${messageId ? 'frame' : 'derived'})`);
        if (text) await writeNotice(text, noticeId);
      }
    } else if ('refused' in outcome) {
      reportRenameRefusal(convo.id, outcome.refused, where);
    } else if (outcome.skipped === 'not-a-group') {
      console.warn(
        `[GROUP_NAME] ${where} in ${convoKey.slice(0, 8)}… NOT applied: ${GROUP_NAME_SKIP_TEXT[outcome.skipped]}`
      );
    } else if (
      isAnswer &&
      (await settleOwedAnswerByRead({
        conversations,
        convoKey,
        answer: { id: messageId, name: data.name, renameAt: data.renameAt },
        save,
        log,
      }))
    ) {
      // Another device of this user answered first, with what this one owed: nothing to send.
    } else if (reportOutrankedStatement(convo, data.name, where)) {
      // A SPLIT THIS DEVICE CAN HEAL, when the rename it holds is its user's: the stating device
      // shows a name the group was renamed away from. Owed once, never to an answer
      // (`answerOutrankedStatement`). A rename dated before its author was stored learns it first.
      if (storage) {
        await backfillRenameAuthor({
          storage,
          deviceKeyB64: deviceKey(),
          conversations,
          convoKey,
          save,
          log,
        });
      }
      await answerOutrankedStatement({
        mlsService,
        userId,
        send: nameAnswerSender(mlsService, userId, deviceKey()),
        conversations,
        convoKey,
        statedName: data.name,
        statement: { id: messageId, isAnswer },
        save,
        log,
      });
    }
    return true;
  }

  if (event === 'groupImageChanged') {
    // THE PICTURE'S RULE IS THE NAME'S (`groupImage.ts`): dated by the server's acceptance of this
    // frame, bounded by its signed `sentAt`, and applied only when newer than the picture held - a
    // replay page read after a live frame no longer walks a picture back. A frame that carries an
    // `image` names an ENCRYPTED picture, its key material inside this MLS content.
    const outcome = applyGroupImageFrame(convo, data, deliveryMeta?.queuedCreatedAt, sentAt);
    const where = `photo statement by ${senderNorm.slice(0, 8)}`;
    if ('row' in outcome) {
      conversations.set(convoKey, outcome.row);
      if (outcome.row.imageMediaId && outcome.row.imageRef) {
        rememberGroupImageRef(convoKey, outcome.row.imageMediaId, outcome.row.imageRef);
      }
      if (storage) await saveConversation(convoKey);
      log(
        `🖼️ Group photo changed by ${senderNorm} (media=${outcome.row.imageMediaId ?? 'null'}, ${outcome.row.imageRef ? 'sealed' : 'public'}, dated ${outcome.row.imageAt})`
      );
    } else if ('refused' in outcome) {
      // Never applied: a picture nobody can date or open is not one to draw. The notice below is the
      // fact that a member sent the frame, and stays.
      console.error(
        `[GROUP_IMAGE] REFUSED the ${where} in ${convoKey.slice(0, 8)}…: ${GROUP_IMAGE_REFUSAL_TEXT[outcome.refused]}`
      );
    } else {
      log(
        `[GROUP_IMAGE] ${where} in ${convoKey.slice(0, 8)}… not applied: ${GROUP_IMAGE_SKIP_TEXT[outcome.skipped]}`
      );
    }
    const text = await visibleNoticeContent('groupImageChanged', data, senderNorm);
    if (text) await writeNotice(text, messageId);
    return true;
  }

  if (event === 'memberRemoved' && data.targetUser) {
    if (data.targetUser.toLowerCase() === userId.toLowerCase()) {
      // Current user was excluded. Mirror the peer-delete (`groupDeleted`) handling instead of a
      // silent purge: forget the WASM state (we can no longer decrypt future epochs) but KEEP the
      // local conversation as `removed`. The user reads the history behind a banner and deletes it
      // manually - which dismisses it on ALL their devices. A silent purge here dropped the
      // conversation everywhere with no visible trace.
      // Deferred, which is what `persistMlsStateNow` did here: the pipeline's persister coalesces,
      // and the conversation row saying `removed` is written durably by `recordEviction` below.
      await dropGroupState(mlsService, convo.id, {
        reason: 'we were removed from the group',
        checkpoint: 'deferred',
        release: true,
        log,
      });
      // THE ANNOUNCEMENT IS ONE OF SIX EVIDENCES, NOT A SEPARATE ENDING. The retire and the notice
      // used to be written out here, and they were the only pair of the five learning sites that
      // did both - which is why the other four each lacked one half.
      await recordEviction({
        conversations,
        groupId: convo.id,
        evidence: 'system-event',
        // The server's acceptance of the announcement its author sent right after the Remove commit.
        removedAt: deliveryMeta?.queuedCreatedAt,
        askRemovedAt: () => mlsService.ownRemovalAt(convo.id),
        ownerId: userId,
        saveConversation,
        addMessageToChat,
        log,
      });
      log(`[INFO] Excluded from group "${convoKey}" by ${senderNorm} - marked removed`);
    } else {
      const text = await visibleNoticeContent('memberRemoved', data, senderNorm);
      if (text) await writeNotice(text, messageId);
    }
    return true;
  }

  if (event === 'memberLeft' && data.userId) {
    // THE DEPARTURE NOTICE HAD A WRITER ON THE REPLAY AND NONE HERE. `leaveGroupAndBroadcast` has
    // always broadcast this frame and `applyReplaySystemEvent` has always rendered it, so a member
    // walking out showed NOTHING to anybody until that member's next archive replay - and then at
    // its original place in the scrollback rather than at the moment it happened. This branch is
    // the missing half, and it renders the same Paraglide message against the same frame id so the
    // bubble it writes and the one the replay writes are the SAME ROW rather than two.
    const leaver = String(data.userId);

    // Only the party that left may say so. The id is a self-asserted payload field where the
    // sender is the identity MLS itself authenticated, so this is the one cross-check available -
    // and without it any member could announce any other member's departure to the whole group.
    // The send site never disagrees: `notifyMembershipChange` is handed the caller's own id.
    if (canonicalUserId(leaver) !== canonicalUserId(senderNorm)) {
      log(
        `[MLS] Refused a memberLeft from ${senderNorm.slice(0, 8)} announcing ${leaver.slice(0, 8)} - only the leaver may announce its own departure`
      );
      return true;
    }

    // OUR OWN DEPARTURE, REACHING ANOTHER OF OUR DEVICES. MLS never returns a frame to the client
    // that sent it, so this is only ever a sibling device, and it must not draw "you left the
    // group" into a conversation it is about to lose: leaving de-registers the USER, so the server
    // refuses that group's membership check on every device, and `verifyMembership` retires the row
    // from there. Logged rather than silent, because that retire happens on a different loop.
    if (canonicalUserId(leaver) === canonicalUserId(userId)) {
      log(
        `[INFO] We left "${convoKey}" from another device - no notice here, the membership check retires it`
      );
      return true;
    }

    await writeNotice(await memberLeftContent(leaver), messageId);
    log(`[INFO] ${leaver} left group "${convoKey}"`);
    return true;
  }

  if (event === 'memberAdded') {
    // The ONE rendering (`visibleNotices.ts`): the adder's device writes the same row under the
    // same id itself, since MLS never hands it this frame.
    const text = await visibleNoticeContent('memberAdded', data, senderNorm);
    if (text) await writeNotice(text, messageId);
    return true;
  }

  if (event === 'groupDeleted') {
    const getName = await resolveDisplayNames([senderNorm]);
    const senderName = getName(senderNorm);
    await dropGroupState(mlsService, convo.id, {
      reason: 'the group was deleted by a member',
      checkpoint: 'deferred',
      release: true,
      log,
    });

    if (senderNorm === userId) {
      // Deletion performed by us on another device: remove immediately
      // without user interaction (syncing our own action).
      if (getSelectedContact() === convoKey) setSelectedContact(null);
      // A purge removes the row, so nothing keyed by the group is reachable through the UI any
      // more - but the awaiting-history marker is keyed by the GROUP, not by the row, and outlives
      // it. That is where this rig's orphan markers came from: conversations deleted on another
      // device, whose markers then sat in localStorage until the 30-day horizon.
      await purgeConversation({
        conversations,
        key: convoKey,
        groupId: convo.id,
        deleteStored: deleteConversation,
      });
      log(`[INFO] Group deleted on another device - conversation removed immediately`);
    } else {
      // Deleted by another participant: add a visible message and set the
      // conversation to `removed` so the user can read the history before closing.
      await writeNotice(m.chat_system_conversation_deleted({ sender: senderName }), messageId);
      await retireConversation({
        conversations,
        key: convoKey,
        groupId: convo.id,
        saveConversation,
        confirmed: true,
      });
      log(`[INFO] Group deleted by ${senderNorm} - conversation marked removed`);
    }
    return true;
  }

  if (event === 'read_watermark') {
    const c = conversations.get(convoKey);
    if (c) {
      // A `read_watermark` says which clock it is on (`serverAt` from this build, a bare `at` from an
      // older one).
      const received = receivedReadWatermarkMark(data, deliveryMeta?.queuedCreatedAt);
      if (received.refused) {
        console.error(
          `[READ] REFUSED a read mark from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}…: ${received.refused}`
        );
      }
      const mark = received.mark ?? null;
      const at = mark?.at ?? 0;
      const merged = mark ? withReadMark(c, senderNorm, mark.at, mark.clock) : null;
      // Read by OURSELVES on another device: clear the badge here too, which is the whole point of
      // the watermark travelling between our own devices. The count follows the watermark rather
      // than being zeroed, so a message newer than what was read there stays counted.
      const selfRead = senderNorm === userId;
      const next =
        selfRead && mark ? withOwnReadAdvanced(c, senderNorm, mark.at, mark.clock) : (merged ?? c);
      // INSIDE A CATCH-UP WINDOW the effects DERIVED from the mark (tab sync, native banner decision,
      // UI receipt) are held and applied once per reader and conversation at the close, with the
      // greatest mark ({@link CatchupWrites.deferReadMarkEffects}); the row's own marks above are
      // still updated per frame. Decided ONCE and with no await before the hand-over below.
      const collapseEffects = mark !== null && ctx.catchupWrites?.deferring() === true;
      const publishEffect = () => {
        if (mark) publishReadState(convoKey, senderNorm, mark.at, mark.clock);
      };
      const advancedEffects = (advanced = merged !== null) => {
        // READ ELSEWHERE, LEARNED OVER THE SOCKET: the server pushes only an un-ACKed frame, so the
        // push that used to be the Android cancel's only trigger never comes for a receipt this
        // WebView took (owner's report, 2026-11-20). OUTSIDE `next !== c`: a mark this row already
        // held (learned on a reconnect) moves nothing here, and its banner still has to go. The
        // native side decides the cancel against the lines of its shade, not this row, which can lag
        // behind it - a newer message keeps its banner there.
        if (selfRead && mark) {
          void recordNativeReadElsewhere(convoKey, 'read_watermark', mark.at, mark.clock);
        }
        if (advanced) {
          log(
            `[READ] ${senderNorm} has read up to ${new Date(at).toISOString()} (${mark?.clock} clock)`
          );
          onReadStateAdvanced?.({ conversationKey: convoKey, senderId: senderNorm, at });
        }
      };
      if (next !== c) {
        conversations.set(convoKey, next);
        // Only this tab has the socket: a follower tab of the same browser learns the receipt, and
        // this account's read on another device, from here or not at all (`read_state`).
        if (!collapseEffects) publishEffect();
        // The read state lives on the conversation row, so this save is what persists it - for a
        // peer's watermark as much as for our own.
        // NO AWAIT between this check and the hand-over (`catchupWrites.ts`): a hold beginning in
        // between would flush before the save is held, and the checkpoint would export uncovered.
        if (ctx.catchupWrites?.deferring()) {
          // INSIDE A CATCH-UP WINDOW the row is saved once, at the window's close (`catchupWrites.ts`),
          // as memory holds it then - the row the last of these per-frame saves would have written.
          ctx.catchupWrites.deferConversationSave(convoKey, deliveryMeta?.queuedMessageId);
          // ONE LINE PER CONVERSATION, said when the window closes (`drainTally.ts`): a catch-up held
          // one save per frame and printed this line for each.
          if (!absorbDuringDrain('read-save-held', convoKey, 'saves')) {
            log(`[READ] save of ${convoKey.slice(0, 8)}… held for the window's close`);
          }
        } else {
          await saveConversation?.(convoKey).catch((e: unknown) => {
            console.error(
              `[READ] read mark of ${convoKey.slice(0, 8)}… not persisted: ${String(e)}`
            );
          });
        }
      }
      if (collapseEffects && mark && ctx.catchupWrites) {
        // NO AWAIT between the `deferring()` read above and this hand-over (`catchupWrites.ts`): the
        // save branch above awaits only when NOT deferring.
        ctx.catchupWrites.deferReadMarkEffects({
          conversationKey: convoKey,
          senderId: senderNorm,
          clock: mark.clock,
          at: mark.at,
          changed: next !== c,
          advanced: merged !== null,
          apply: (seen) => {
            if (seen.changed) publishEffect();
            advancedEffects(seen.advanced);
          },
        });
      } else {
        advancedEffects();
      }
    }
    return true;
  }

  if (event === 'delete_message') {
    if (data.messageId) {
      await applyDeletion(String(data.messageId), ctx);
    } else {
      log(
        `[DELETE] a delete_message from ${senderNorm.slice(0, 8)} names no message - nothing to do`
      );
    }
    return true;
  }

  // A STRING, NOT A TRUTHY ONE: an empty text removes a media message's caption, and whether it
  // fits its target is `editFitsBody`'s to say once the target is known.
  if (event === 'edit_message' && data.messageId && typeof data.newContent === 'string') {
    await applyEdit(String(data.messageId), data.newContent, data.editedAt, ctx);
    return true;
  }

  if (event === 'history_bundle') {
    // A BROADCAST BUNDLE IS FOR EVERYONE: an answer from an older peer, or from a server that
    // predates addressed answers, reaches every member and its messages are free to take - the merge
    // below dedupes by id, and nothing about the addressee is discharged by reading it.
    //
    // AN ADDRESSED ONE IS BELIEVED ONLY AS THE ANSWER TO OUR OWN ASK (step A, rule 5 of
    // docs/wiki/protocols/history-answer-addressing.md). The server routed it to this device alone,
    // so nobody else in the group can see what it carries; accepting it unsolicited would let one
    // member show this device a history the rest of the group never saw. So it must name an ask this
    // device made (or its admission, for the inviter's push), it may carry only messages inside what
    // that ask asked for, and it may only ADD them - the conversation state it restates is merged on
    // the push alone, which is the one answer whose reader has no state of its own yet.
    const addressee = String(data?.to ?? '');
    const me = digestIdentity(userId, mlsService.getDeviceId()).toLowerCase();
    type BundleMsg = {
      id: string;
      senderId: string;
      content: string;
      timestamp: number;
      reactions?: import('$lib/types').MessageReaction[];
      isDeleted?: boolean;
      isEdited?: boolean;
      editedAt?: number;
      serverTimestamp?: number;
      authorship?: RecordedAuthorship;
      editProof?: RecordedAuthorship;
      deleteProof?: RecordedAuthorship;
      authorUnproven?: boolean;
    };
    let incoming: BundleMsg[] = Array.isArray(data?.messages) ? data.messages : [];
    let addOnly = false;
    // An addressed answer RELAYED BY A SIBLING DEVICE OF OUR OWN USER: its sender is MLS-verified, so
    // our own read marks may be taken from it although nothing else may (see the merge below).
    let ownMarksOnly = false;
    // The inviter's join push to THIS device, accepted below: one of the two bundles a nickname
    // register is taken from (see the nickname merge).
    let joinPush = false;
    // The answer to OUR register ask (`registerOwed.ts`): the other one - the state this device was
    // owed since its admission, asked for because the push may never have reached it.
    let registerAnswer = false;
    // The start date of the history grant this answer was taken under (`historyGrant.ts`), set only
    // for a sealed, addressed answer to our grant ask from its granter.
    let grantSince: number | undefined;
    // Where the conversation STATE an answer restates is read from: the frame itself, or - for a
    // sealed answer - what opened under our ask, never the clear routing beside it.
    let bundleState: any = data;
    if (deliveryMeta?.addressed === true) {
      const requestId = parseHistoryRequestId(data?.requestId);
      const claimsJoin = data?.join === true && requestId === undefined;
      // THE ANSWERER IS THE DEVICE MLS VERIFIED: the decrypt compared the envelope's device with the
      // credential, which it can only do when the envelope names one - so an answer naming none has
      // no device to close the ask for, and is refused.
      const answeringDevice = deliveryMeta.senderDeviceId;
      // SEALED TO OUR ASK (option B, `$lib/crypto/historySeal`): an ask that carried a key is
      // answered with its content sealed to it, and only the secret kept beside the ask opens it.
      // OPENED BEFORE THE ASK IS TAKEN (review of #3775): bytes that do not open take no answerer
      // slot, so a member relaying garbage cannot crowd out the honest answer.
      const sealed = typeof data?.sealed === 'string' ? (data.sealed as string) : undefined;
      // The secret of OUR keyed ask this answer names, read once: it decides both refusals below.
      const secret =
        addressee.toLowerCase() === me && answeringDevice && requestId !== undefined
          ? answerSecretOf(convoKey, requestId)
          : undefined;
      if (secret && sealed === undefined) {
        // REFUSED BEFORE THE ASK IS TAKEN, like bytes that do not open: every build at the floor
        // (`1.7.0`) seals an answer to a keyed ask (option B), so one in clear is a defect or a
        // forgery - and taken first, a member who read the ask's id (or a build below the floor)
        // could fill the answerer slots with clear `last` chunks and crowd out the honest answer.
        secret.fill(0);
        console.error(
          `[HISTORY_ADDRESSED] REFUSED an unsealed history_bundle in ${convoKey.slice(0, 8)}… from ${senderNorm.slice(0, 8)} - it answers an ask that carried a key (${incoming.length} message(s) not ingested)`
        );
        return true;
      }
      if (secret && sealed !== undefined && requestId !== undefined && answeringDevice) {
        try {
          const content = await openHistoryContent(
            mlsService.historySealEngine(),
            secret,
            historySealAad(convoKey, requestId, me, digestIdentity(senderNorm, answeringDevice)),
            sealed
          );
          incoming = Array.isArray(content.messages) ? (content.messages as BundleMsg[]) : [];
          bundleState = content;
        } catch (e) {
          const code = e instanceof HistorySealError ? e.code : 'contract';
          // At error, never ingested, and the two causes said apart: OUR engine failing is a
          // defect of this build; bytes that do not open under our ask were sealed to another key
          // or another context (a member relaying another's answer), or are no answer at all.
          console.error(
            code === 'contract'
              ? `[HISTORY_SEAL] OUR engine failed to open a sealed history_bundle in ${convoKey.slice(0, 8)}… from ${senderNorm.slice(0, 8)} - not ingested: ${String(e).slice(0, 160)}`
              : `[HISTORY_ADDRESSED] REFUSED a sealed history_bundle in ${convoKey.slice(0, 8)}… from ${senderNorm.slice(0, 8)} - it does not open under our ask (${code})`
          );
          return true;
        } finally {
          secret.fill(0);
        }
      }
      // WHY THIS FRAME IS REFUSED, by name: each cause is a different defect or a different peer,
      // and one sentence covering all of them could not tell the 2026-11-24 repeats (one answerer's
      // second copy of an ask it had already closed) from a forgery or an ask lost to a reload.
      const refusal: string | null =
        addressee.toLowerCase() !== me
          ? 'not-addressed-to-us'
          : !answeringDevice
            ? 'no-sending-device'
            : requestId === undefined && !claimsJoin
              ? 'names-no-ask'
              : null;
      const result =
        refusal === null && answeringDevice
          ? takeAddressedAsk(
              convoKey,
              requestId,
              `${senderNorm}:${answeringDevice}`,
              data?.last === true
            )
          : null;
      const taken = result?.taken ?? null;
      const reason =
        refusal ??
        result?.refused ??
        (taken !== null && (taken.ask.kind === 'join') !== claimsJoin ? 'kind-mismatch' : null);
      if (reason === 'ask-no-longer-held') {
        // OUR OWN ASK, ANSWERED AFTER THIS PAGE LOST IT: the server routes an answer to the device,
        // so a page started between the ask and its answer receives it (`historyAddressing.ts`).
        // The durable record proves this device made it; the key that opens it went with the page
        // that asked, so nothing can be taken from it - the designed outcome of a restart, not a
        // forgery, and the next reconciliation of this group asks again.
        log(
          `[HISTORY_ADDRESSED] an addressed history_bundle in ${convoKey.slice(0, 8)}… from ${senderNorm.slice(0, 8)} answers an ask an earlier page of this device made, before the page restarted - its key went with that page, not ingested; the next reconciliation asks again`
        );
        return true;
      }
      if (reason === 'ask-already-closed') {
        // A LATE EXTRA ANSWER to an ask every allowed answerer finished (the same account's other
        // seat, seen on a new device), OR a frame the server REDELIVERED after a restart because its
        // ack had not left: the answers it would repeat were taken (a crash before their rows landed
        // is healed by the next reconciliation asking again) - nothing forged, said at debug, by
        // its name, never at error.
        console.debug(
          `[HISTORY_ADDRESSED] a late history_bundle in ${convoKey.slice(0, 8)}… from ${senderNorm.slice(0, 8)} answers an ask every answerer already finished - ignored (${incoming.length} message(s) not ingested)`
        );
        return true;
      }
      if (reason !== null || taken === null) {
        // At error: an honest peer answers only an ask that carried an id, and closes it once, so
        // each of these is a forged frame or a defect - an ask this device made and this page no
        // longer holds is `ask-no-longer-held`, said above, and a join push after a restart is
        // taken under the durable admission - each worth a reader's attention, and the comparison
        // runs again on the next connection either way. A
        // SECOND responder to the same ask is not here (the rendezvous can re-elect once); a THIRD
        // is `answerers-full`, because nothing honest produces one (MAX_ANSWERERS_PER_ASK).
        // `answered-already` is the same answerer closing the same ask twice. Names in
        // `AskRefusal`, plus the envelope checks above and `kind-mismatch` (a join push answering a
        // non-join ask, or the reverse).
        console.error(
          `[HISTORY_ADDRESSED] REFUSED an addressed history_bundle in ${convoKey.slice(0, 8)}… from ${senderNorm.slice(0, 8)} - ${reason}${reason === 'not-addressed-to-us' ? ` (addressed to ${addressee.slice(0, 8) || 'nobody'}…)` : ''} (${incoming.length} message(s) not ingested)`
        );
        return true;
      }
      const ask = taken.ask;
      // AN ANSWER UNDER OUR GRANT ASK: `takeAddressedAsk` took it from the granting device alone, so
      // our pre-arrival drop is lifted from the grant's date for THIS answer and no other.
      if (ask.kind === 'digest' && ask.grant !== undefined) grantSince = ask.grant.since;
      if (sealed !== undefined && !taken.keyed) {
        // Nothing honest seals an answer to an ask that carried no key - the join push today.
        console.error(
          `[HISTORY_ADDRESSED] REFUSED a sealed history_bundle in ${convoKey.slice(0, 8)}… from ${senderNorm.slice(0, 8)} - it answers a ${ask.kind} ask that carried no key`
        );
        return true;
      }
      const bounded = boundAddressedMessages(ask, incoming);
      if (bounded.outOfBound > 0) {
        console.error(
          `[HISTORY_ADDRESSED] ${bounded.outOfBound} message(s) of an addressed ${ask.kind} answer from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}… lie outside what we asked - dropped`
        );
      }
      incoming = bounded.kept;
      joinPush = ask.kind === 'join';
      // A REGISTER ANSWER is solicited by the register ask this device made, and says it answers one
      // INSIDE what opened under that ask: only then may an answer to an ask hand over the
      // conversation's state, as the push does. A register ask always carries a key, so an answer
      // that opened nothing (`bundleState` is still the clear frame) is never one.
      registerAnswer =
        ask.kind === 'digest' &&
        ask.register === true &&
        bundleState !== data &&
        bundleState?.register === true;
      if (!registerAnswer && sealed === undefined && data?.register === true) {
        // Nothing honest says `register` in clear: the flag rides the sealed content only. Only the
        // join push (an unkeyed ask) reaches here unsealed - an unsealed answer to a keyed ask was
        // refused above.
        console.error(
          `[HISTORY_ADDRESSED] an unsealed history_bundle from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}… claims to answer a register ask - taken as an ordinary answer, its state ignored`
        );
      }
      // A REGISTER ANSWER STAYS ADD-ONLY: it hands over the nickname register and nothing else. Any
      // member can answer a register ask (its key rides the ask), and a floor or read marks taken
      // from one would let that member hide history from this device for good; the nickname merge
      // bounds what it can do (history-answer-addressing.md, "The newcomer asks for its register").
      addOnly = !joinPush;
      ownMarksOnly = addOnly && canonicalUserId(senderNorm) === canonicalUserId(userId);
      if (ownMarksOnly) {
        log(
          `[HISTORY_BUNDLE] ${convoKey.slice(0, 8)}… answer relayed by a sibling device of ours - our own read marks may be taken from it`
        );
      }
      // It carries the STATE and nothing else: a message riding it would be one an answer to an ask
      // could then change rather than only add, so none is taken from it (the responder sends none).
      if (registerAnswer && incoming.length > 0) {
        console.error(
          `[HISTORY_ADDRESSED] a register answer from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}… carried ${incoming.length} message(s) - dropped, it carries the state only`
        );
        incoming = [];
      }
      // A DECLINE (sealed under our register ask): the elected device never took a register either
      // (`register: 'none'`), or withholds history from this unvouched device (`'withheld'`). It
      // carries nothing to take; it gives the ask back and rules that device out
      // (`noteRegisterDeclined`, which names the cause), against the group's OTHER devices as the
      // TREE lists them.
      const decline: RegisterDecline | undefined =
        bundleState?.register === 'none' || bundleState?.register === 'withheld'
          ? bundleState.register
          : undefined;
      if (
        ask.kind === 'digest' &&
        ask.register === true &&
        bundleState !== data &&
        decline !== undefined
      ) {
        if (incoming.length > 0) {
          console.error(
            `[HISTORY_ADDRESSED] a register decline from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}… carried ${incoming.length} message(s) - dropped, it carries nothing`
          );
        }
        let others: string[] = [];
        try {
          others = (await mlsService.getGroupMemberIdentities(convoKey))
            .map((leaf) => leaf.toLowerCase())
            .filter((leaf) => leaf !== me);
        } catch (e) {
          // The decline still gives its ask back; only "every device declined" cannot be decided.
          console.warn(
            `[REGISTER] ${convoKey.slice(0, 8)}… roster unreadable - the decline from ${senderNorm.slice(0, 8)} rules nobody else out: ${String(e).slice(0, 120)}`
          );
        }
        noteRegisterDeclined(
          userId,
          convoKey,
          digestIdentity(senderNorm, answeringDevice ?? '').toLowerCase(),
          others,
          decline
        );
        return true;
      }
    } else if (typeof data?.sealed === 'string') {
      // A BROADCAST is never sealed by an honest answerer - only an addressed answer is.
      console.error(
        `[HISTORY_ADDRESSED] REFUSED a sealed history_bundle in ${convoKey.slice(0, 8)}… from ${senderNorm.slice(0, 8)} - it was not addressed`
      );
      return true;
    } else if (addressee && addressee.toLowerCase() !== me) {
      log(
        `[HISTORY_BUNDLE] ${convoKey.slice(0, 8)}… - broadcast answer for ${addressee.slice(0, 8)}…, ingesting it anyway`
      );
    }
    try {
      // A RELAYED SERVER TIME IS BELIEVED ONLY INSIDE WHAT THE SERVER ITSELF SAYS (`messageTime.ts`):
      // it is the order key and the read-mark key, and this member wrote it, not the server.
      const vettedTimes = withVettedBundleServerTimes(incoming, deliveryMeta?.queuedCreatedAt);
      if (vettedTimes.dropped > 0) {
        console.error(
          `[HISTORY_BUNDLE] ${vettedTimes.dropped} server time(s) relayed by ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}… lie outside the bundle's own server time (${deliveryMeta?.queuedCreatedAt ?? 'unknown'}) - dropped, those rows keep their sentAt`
        );
      }
      const msgs: BundleMsg[] = vettedTimes.rows;
      // EVERY REFUSAL BELOW IS ONE OF THESE: a proof that does not hold is a member forging
      // history, which is logged at ERROR and reported - never merely skipped.
      const refuseForged = (what: string, id: string, why: string): void => {
        log(
          `[AUTHORSHIP] REFUSED a restored ${what} ${id.slice(0, 8)} relayed by ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}…: ${why}`
        );
        noteIntegrityFinding({
          kind: 'forged-history',
          groupId: convoKey,
          peer: senderNorm,
          detail: what,
          proven: true,
        });
      };

      // 0) The conversation's own state - read watermarks and the shared history floor - which
      //    travels ONCE for the whole conversation rather than once per message. Merged before
      //    anything else so the unread recount in step 3 sees it, and merged even for an empty
      //    bundle: "you are missing no messages, and here is who has read what" is a perfectly
      //    ordinary answer. Both merges are `max`, so a value restated by every chunk is free.
      //    Not from an addressed answer to an ask (`addOnly`): it may only add messages.
      const beforeMerge = addOnly ? undefined : conversations.get(convoKey);
      // THE ASKER'S OWN READ MARKS, FROM ITS OWN SIBLING (an addressed answer is `addOnly`, so none of
      // its state is merged above). When the asker's own marks were among the lost frames, the repaired
      // conversation turned unread because the answer that restored its rows never restated them.
      // ONLY this user's entries, bounded by the bundle's server time like every restated server
      // mark; other members' marks and the history floor stay refused.
      if (ownMarksOnly) {
        const own = conversations.get(convoKey);
        const ownNorm = canonicalUserId(userId);
        if (own) {
          const stamped = ownReadMarksOf(
            parseReadWatermarks(bundleState.readWatermarks),
            ownNorm,
            deliveryMeta?.queuedCreatedAt
          );
          const server = ownReadMarksOf(
            parseReadWatermarks(bundleState.serverReadWatermarks),
            ownNorm,
            deliveryMeta?.queuedCreatedAt
          );
          if (stamped.dropped + server.dropped > 0) {
            // EXPECTED INPUT, NOT A DEFECT: a sibling whose clock runs ahead of the server's stamps
            // read marks the server has not reached yet, and the next read_watermark carries them
            // again. `queuedCreatedAt` is missing only when the server row's own time did not parse
            // (never from a healthy queue row, every pull and live frame carries it): then the bound
            // is 0 and every own mark is refused, which the line says by its `none`.
            log(
              `[HISTORY_BUNDLE] ${stamped.dropped + server.dropped} own read mark(s) relayed by our sibling device in ${convoKey.slice(0, 8)}… lie after the bundle's own server time (${deliveryMeta?.queuedCreatedAt ?? 'none'}) - not taken (stamped dropped ${stamped.dropped}, server dropped ${server.dropped})`
            );
          }
          const mergedStamped = mergeReadWatermarks(own.readWatermarks, stamped.kept ?? undefined);
          const mergedServer = mergeReadWatermarks(
            own.serverReadWatermarks,
            server.kept ?? undefined
          );
          if (mergedStamped || mergedServer) {
            conversations.set(convoKey, {
              ...own,
              ...(mergedStamped ? { readWatermarks: mergedStamped } : {}),
              ...(mergedServer ? { serverReadWatermarks: mergedServer } : {}),
            });
            for (const [map, before, clock] of [
              [mergedStamped, own.readWatermarks, 'stamped'],
              [mergedServer, own.serverReadWatermarks, 'server'],
            ] as const) {
              for (const [reader, at] of Object.entries(map ?? {})) {
                if ((before?.[reader] ?? 0) < at) publishReadState(convoKey, reader, at, clock);
              }
            }
            log(
              `[HISTORY_BUNDLE] own read mark(s) of ${convoKey.slice(0, 8)}… taken from our sibling device's answer`
            );
            await saveConversation?.(convoKey).catch((e: unknown) => {
              log(
                `[HISTORY_BUNDLE] own read marks of ${convoKey.slice(0, 8)}… not persisted: ${String(e)}`
              );
            });
          }
        } else {
          log(
            `[HISTORY_BUNDLE] ${convoKey.slice(0, 8)}… no conversation row held - the sibling's own read marks are not taken`
          );
        }
      }
      // Whether every merge of the state this bundle restates HAD its input - what ends the
      // register this device is owed (below). A merge that could not run took nothing.
      let stateTaken = !joinPush || beforeMerge !== undefined;
      if (beforeMerge) {
        const mergedWatermarks = mergeReadWatermarks(
          beforeMerge.readWatermarks,
          parseReadWatermarks(bundleState.readWatermarks)
        );
        // The server-clock marks travel beside the stamped ones; an older sender has none.
        // Bounded like a read_watermark frame: none above the server's time for this bundle.
        const bundleServerMarks = boundedServerMarks(
          parseReadWatermarks(bundleState.serverReadWatermarks),
          deliveryMeta?.queuedCreatedAt
        );
        if (bundleServerMarks.dropped > 0) {
          console.error(
            `[HISTORY_BUNDLE] ${bundleServerMarks.dropped} server-clock read mark(s) relayed by ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}… lie after the bundle's own server time - dropped`
          );
        }
        const mergedServerWatermarks = mergeReadWatermarks(
          beforeMerge.serverReadWatermarks,
          bundleServerMarks.kept ?? undefined
        );
        const mergedFloor = mergeHistoryFloor(beforeMerge.historyFloor, bundleState.floor);
        if (mergedWatermarks || mergedServerWatermarks || mergedFloor !== null) {
          const merged = {
            ...beforeMerge,
            ...(mergedWatermarks ? { readWatermarks: mergedWatermarks } : {}),
            ...(mergedServerWatermarks ? { serverReadWatermarks: mergedServerWatermarks } : {}),
            ...(mergedFloor !== null ? { historyFloor: mergedFloor } : {}),
          };
          conversations.set(convoKey, merged);
          // The marks restated reach the follower tabs too, each entry that moved (`read_state`);
          // the floor is not theirs.
          for (const [map, before, clock] of [
            [mergedWatermarks, beforeMerge.readWatermarks, 'stamped'],
            [mergedServerWatermarks, beforeMerge.serverReadWatermarks, 'server'],
          ] as const) {
            for (const [reader, at] of Object.entries(map ?? {})) {
              if ((before?.[reader] ?? 0) < at) publishReadState(convoKey, reader, at, clock);
            }
          }
          await saveConversation?.(convoKey).catch((e: unknown) => {
            stateTaken = false;
            log(
              `[HISTORY_BUNDLE] conversation state of ${convoKey.slice(0, 8)}… not persisted: ${String(e)}`
            );
          });
        }
      }

      // The pin register rides beside them, merged entry by entry on the same `at` the frames
      // carry. Reported only when something actually moved - a bundle restating what we already
      // hold is the common case and says nothing.
      const pinsMerged = addOnly ? 0 : mergePinEntries(convoKey, bundleState.pins);
      if (pinsMerged > 0) {
        log(
          `[HISTORY_BUNDLE] ${pinsMerged} pin state(s) converged for ${convoKey.slice(0, 8)}… from ${senderNorm.slice(0, 8)}`
        );
      }
      // And the nickname register - from the inviter's JOIN PUSH to this device ONLY (review of
      // #3177): a member admitted after a `nickname` frame went out learns the names from it (it
      // carries them even when every message is withheld). Its entries are the relayer's word about
      // what others did, so they are taken UNVERIFIED, only about current members of the tree, dated
      // within the bundle's server time - and a broadcast or a replayed bundle carries none at all.
      // And the group's dated name - from the inviter's JOIN PUSH, or from the REGISTER ANSWER this
      // device asked for (like the nicknames): it is how a member admitted after the last rename
      // learns the name from the members. Since sealed names step 3 the server's list names no group
      // a current build created or renamed, so a newcomer whose join push never came (offline when
      // it was admitted) learns the name ONLY from the register answer. Bounded by the bundle's own
      // server time, and taken only onto a row no frame has dated yet - the same rule for both.
      if ((joinPush || registerAnswer) && bundleState?.groupName !== undefined) {
        const how = joinPush ? 'join push' : 'register answer';
        const restated = boundedRestatedGroupName(
          bundleState.groupName,
          deliveryMeta?.queuedCreatedAt
        );
        if ('refused' in restated) {
          console.error(
            `[GROUP_NAME] REFUSED the name ${senderNorm.slice(0, 8)}'s ${how} restates for ${convoKey.slice(0, 8)}…: ${GROUP_NAME_REFUSAL_TEXT[restated.refused]}`
          );
        } else {
          const held = conversations.get(convoKey);
          // Taken only onto a row no frame has dated: a relay never beats a frame read here.
          const named = held ? withRestatedGroupName(held, restated.kept) : null;
          if (named && 'row' in named) {
            conversations.set(convoKey, named.row);
            await saveConversation?.(convoKey).catch((e: unknown) => {
              log(
                `[GROUP_NAME] name of ${convoKey.slice(0, 8)}… taken from the ${how} but not persisted: ${String(e)}`
              );
            });
            log(
              `[GROUP_NAME] name of ${convoKey.slice(0, 8)}… dated ${restated.kept.at} taken from ${senderNorm.slice(0, 8)}'s ${how}`
            );
          } else if (named) {
            log(
              `[GROUP_NAME] name ${senderNorm.slice(0, 8)}'s ${how} restates for ${convoKey.slice(0, 8)}… not taken: ${GROUP_NAME_SKIP_TEXT[named.skipped]}`
            );
          }
        }
      }
      // THE GROUP'S DATED PICTURE rides the same two bundles as its name, bounded and taken by the same
      // rule: a member admitted after the last picture frame was never sent it, and the server names
      // no encrypted picture (`groupImage.ts`).
      if ((joinPush || registerAnswer) && bundleState?.groupImage !== undefined) {
        const how = joinPush ? 'join push' : 'register answer';
        const restated = boundedRestatedGroupImage(
          bundleState.groupImage,
          deliveryMeta?.queuedCreatedAt
        );
        if ('refused' in restated) {
          console.error(
            `[GROUP_IMAGE] REFUSED the picture ${senderNorm.slice(0, 8)}'s ${how} restates for ${convoKey.slice(0, 8)}…: ${GROUP_IMAGE_REFUSAL_TEXT[restated.refused]}`
          );
        } else {
          const held = conversations.get(convoKey);
          let server: ServerPictureStatement | null = null;
          let readable = true;
          if (held && restatementNeedsServerWord(held, restated.kept)) {
            const asked = await serverPictureStatementOf(mlsService, userId, convoKey);
            if (asked === 'failed') {
              // Nothing is taken on an unchecked word, and the register stays owed to be asked again.
              stateTaken = false;
              readable = false;
            } else server = asked;
          }
          const taken =
            held && readable ? withRestatedGroupImage(held, restated.kept, server) : null;
          if (taken && 'row' in taken) {
            conversations.set(convoKey, taken.row);
            if (taken.row.imageMediaId && taken.row.imageRef) {
              rememberGroupImageRef(convoKey, taken.row.imageMediaId, taken.row.imageRef);
            }
            await saveConversation?.(convoKey).catch((e: unknown) => {
              log(
                `[GROUP_IMAGE] picture of ${convoKey.slice(0, 8)}… taken from the ${how} but not persisted: ${String(e)}`
              );
            });
            log(
              `[GROUP_IMAGE] picture of ${convoKey.slice(0, 8)}… dated ${restated.kept.at} taken from ${senderNorm.slice(0, 8)}'s ${how}`
            );
          } else if (taken) {
            log(
              `[GROUP_IMAGE] picture ${senderNorm.slice(0, 8)}'s ${how} restates for ${convoKey.slice(0, 8)}… not taken: ${GROUP_IMAGE_SKIP_TEXT[taken.skipped]}`
            );
          }
        }
      }
      if (
        (joinPush || registerAnswer) &&
        Array.isArray(bundleState?.nicknames) &&
        bundleState.nicknames.length > 0
      ) {
        const members = await nicknameMembersOf(
          mlsService,
          convoKey,
          joinPush ? 'join push' : 'register answer'
        );
        if (members === null) stateTaken = false;
        const nicknamesMerged = members
          ? mergeBundleNicknames(convoKey, bundleState.nicknames, {
              members,
              serverAt: deliveryMeta?.queuedCreatedAt,
            })
          : 0;
        if (nicknamesMerged > 0) {
          log(
            `[HISTORY_BUNDLE] ${nicknamesMerged} nickname(s) taken (unverified) for ${convoKey.slice(0, 8)}… from ${senderNorm.slice(0, 8)}'s ${joinPush ? 'join push' : 'register answer'}`
          );
        }
      }
      // THE STATE WAS TAKEN: the register this device was owed since its admission is no longer
      // asked - but only when every merge had its input. One that could not run (no row, a save
      // refused, no roster to check the nicknames against) took nothing, and ending the ask then
      // would leave this device without the state for good.
      if (joinPush || registerAnswer) {
        const how = joinPush ? 'join push' : 'register answer';
        if (stateTaken) {
          clearRegisterOwed(userId, convoKey, how);
        } else {
          console.warn(
            `[REGISTER] ${convoKey.slice(0, 8)}… - the ${how} from ${senderNorm.slice(0, 8)} could not be taken whole - the register is still owed, and asked again`
          );
        }
      }

      if (msgs.length > 0) {
        // HELD MEANS SHOWN OR STORED. Memory is a window, so every id of the bundle memory does not
        // show is asked of the store, in ONE read whose cost is the bundle's: a stored row is held -
        // never added again over itself, and open to what the bundle may change on it.
        const shownRows = new Map(
          (conversations.get(convoKey)?.messages ?? convo.messages).map((row) => [row.id, row])
        );
        const storedRows = await storedRowsForBundle(
          ctx,
          msgs.map((entry) => entry.id).filter((id) => !shownRows.has(id))
        );
        const existingIds = new Set([
          ...shownRows.keys(),
          ...storedRows.rows.keys(),
          ...storedRows.unreadable,
        ]);
        // HYGIENE, NOT A CONTROL (user, 2026-10-14: a Remove holds against a later re-add). The
        // answering peer withholds what was sent while a member was out; a message that still
        // reaches us from inside OUR OWN window is dropped here, each one logged. Only the messages
        // we would ADD are checked - one we already hold changes nothing - so a bundle restating
        // our own store costs no read. An unreadable window set ingests none of them.
        const fresh = await dropOwnExcludedMessages(
          convoKey,
          userId,
          msgs.filter((m) => !existingIds.has(m.id)),
          { mlsService, log },
          grantSince
        );
        // 1) WHAT THE BUNDLE MAY DO, decided by the ONE rule every bundle goes through, live or
        //    replayed from the archive (`bundleVetting.ts`): each message on its author's signature
        //    or its relayer's own word, a held MARKED row upgraded by a proof, and what each entry
        //    may change on its row - reactions, a tombstone, an edit. Decided before any write
        //    because a signature check is asynchronous and the merge below is not. An addressed
        //    answer to an ask (`addOnly`) changes only the rows it adds or upgrades.
        const heldRows = new Map<string, BundleHeldRow>();
        for (const row of conversations.get(convoKey)?.messages ?? []) heldRows.set(row.id, row);
        for (const row of storedRows.rows.values()) {
          if (!heldRows.has(row.id)) heldRows.set(row.id, row);
        }
        const forgedIds = new Set<string>();
        const vettedBundle = await vetBundle(
          mlsService,
          convoKey,
          {
            entries: msgs,
            fresh: fresh ?? [],
            held: heldRows,
            relayer: senderNorm,
            mutateHeld: !addOnly,
            // An addressed answer adds, and still carries a deletion onto a held row: the state key
            // counts it, so without this two devices differing only on it never agree.
            tombstoneHeld: true,
          },
          log,
          (what, id, why) => {
            forgedIds.add(id);
            refuseForged(what, id, why);
          }
        );
        // A held row flagged DEVICE-LOCAL that a peer relays by its id is shared: clear the flag so
        // the next digest describes it and the two stores agree (`deviceLocalAdopt.ts`). Only after
        // vetting, and only for entries it did not refuse: a refused entry changes nothing. A row
        // only memory shows has no flag to clear (the in-memory message carries none, and every
        // later write of a stored row is a compare-and-set merge, never a whole-row save from memory).
        await adoptSharedDeviceLocalRows(
          ctx.storage,
          convoKey,
          msgs.map((entry) => entry.id).filter((id) => existingIds.has(id) && !forgedIds.has(id)),
          ctx.deviceKey(),
          log
        );
        if (vettedBundle.unverified > 0) {
          log(
            `[AUTHORSHIP] ${vettedBundle.unverified} restored message(s) in ${convoKey.slice(0, 8)}… relayed by ${senderNorm.slice(0, 8)} carry no author proof - kept, marked unverified`
          );
        }

        // 2) The upgrades, in memory and at rest: the proven copy replaces the marked row ENTIRELY -
        //    sender, body and time - and the unproven edit state goes with it (a verified EDITED
        //    message carries its signed edit, which step 4 applies to this original).
        const upgrades = vettedBundle.upgrades;
        const beforeUpgrade = conversations.get(convoKey);
        if (upgrades.size > 0 && beforeUpgrade) {
          conversations.set(convoKey, {
            ...beforeUpgrade,
            messages: beforeUpgrade.messages.map((row) => {
              const up = upgrades.get(row.id);
              return up ? upgradedRow(row, up, userId) : row;
            }),
          });
          log(
            `[AUTHORSHIP] ${upgrades.size} held unverified message(s) in ${convoKey.slice(0, 8)}… proven by a copy relayed by ${senderNorm.slice(0, 8)} - upgraded`
          );
          for (const [id, up] of upgrades) {
            try {
              // Scoped to this conversation, a compare-and-set like every rewrite of a stored row.
              await storage?.mergeMessages(
                convoKey,
                [id],
                (current) => mergeStoredMessage(current, upgradePatch(up)),
                deviceKey()
              );
            } catch (e) {
              log(`[AUTHORSHIP] upgrade of ${id.slice(0, 8)} not persisted: ${String(e)}`);
            }
          }
        }

        // 3) Add only the genuinely new messages. The add-path (AddMessageToChatOptions) cannot
        //    carry reactions/tombstones, so that metadata is merged in step 4 for new AND existing
        //    messages alike. A signed message is taken from the signed bytes - content and time -
        //    whatever the relayer wrote beside them.
        let belowSigned = 0;
        const toAdd = vettedBundle.fresh.map(({ entry: m, verdict }) => {
          // The relayed server time checked once more, against the SIGNED sentAt: the first check
          // could only read the relayer's own `timestamp` (`boundedByVerifiedSentAt`).
          const serverTimestamp =
            verdict.kind === 'verified'
              ? boundedByVerifiedSentAt(m.serverTimestamp, verdict.timestamp)
              : m.serverTimestamp;
          if (serverTimestamp === undefined && m.serverTimestamp !== undefined) belowSigned++;
          return {
            senderId: canonicalUserId(m.senderId),
            content: verdict.kind === 'verified' ? verdict.content : m.content,
            messageId: m.id,
            timestamp: new Date(verdict.kind === 'verified' ? verdict.timestamp : m.timestamp),
            // The order key: the relayed server time that survived both checks, or none.
            ...(typeof serverTimestamp === 'number' ? { serverTimestamp } : {}),
            // Kept whenever it was not refused - also when it could not be checked NOW - so this
            // device relays it on and a later reader can still prove it.
            ...(m.authorship ? { authorship: m.authorship } : {}),
            ...(verdict.kind === 'unverified' ? { restoredUnverified: true } : {}),
          };
        });
        if (belowSigned > 0) {
          console.error(
            `[HISTORY_BUNDLE] ${belowSigned} server time(s) relayed by ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}… lie below the SIGNED sentAt - dropped, those rows keep their sentAt`
          );
        }
        if (toAdd.length > 0) {
          // NAMES ITS CONVERSATION AND ITS SENDER, like the pin line above it. This said
          // "from the inviting peer" and nothing else - wrong twice on a device rejoining forty
          // groups at once: the sender is whichever member the server's RANDOM election picked, not
          // an inviter, and a reader could not tell which of the forty conversations was repaired.
          // The repair is the one event this whole subsystem exists to produce, and it was the only
          // line in this block a reader could not attribute. It also made a campaign clause
          // unsatisfiable: HEAL-REVOKE-4 filters each client's trail by the group's id prefix, so
          // `theAskerAPPLIEDTheAnswer` could never be true, on any run, however well the product
          // behaved.
          log(
            `[HISTORY_BUNDLE] ${toAdd.length} messages received for ${convoKey.slice(0, 8)}… from ${senderNorm.slice(0, 8)}`
          );
          // THE REPAIR LANDED - the one thing that discharges a proof of incompleteness. Our store
          // changed, so every member that said it holds nothing we lack compared against a store
          // this device no longer has (`historyReconcile.ts`, `unrepaired`).
          noteRepairLanded(convoKey, senderNorm.slice(0, 8), log);
          if (batchAddMessages) {
            // A RESTORE, AND THE WHOLE POINT OF THE DISTINCTION. A member answered this device's
            // ask with its own archive; every message in it has been delivered before, which is why
            // somebody still had it to send. Announcing the last one at every launch is `G2`.
            await batchAddMessages(toAdd, convoKey, 'restore');
          } else {
            for (const item of toAdd) {
              await addMessageToChat(item.senderId, item.content, convoKey, item);
            }
          }
        }

        // A ROW ADDED UNDER THE ID OF ONE OF THIS DEVICE'S OWN RENAME FRAMES whose fate it never
        // learnt is the proof that frame landed, and its server time is the one every member dated
        // the name by (`ownRenameFromRelay`, `groupName.ts`) - the heal of a rename this device
        // stopped re-sending. Re-read after the adds, which rewrote the row.
        if (toAdd.length > 0) {
          const held = conversations.get(convoKey);
          const healed = held
            ? ownRenameSettledByRelay(
                held,
                toAdd.map((item) => ({
                  id: item.messageId,
                  content: item.content,
                  ...(typeof item.serverTimestamp === 'number'
                    ? { serverTimestamp: item.serverTimestamp }
                    : {}),
                })),
                senderNorm,
                log,
                userId
              )
            : null;
          if (healed) {
            conversations.set(convoKey, healed);
            await saveConversation?.(convoKey).catch((e: unknown) => {
              log(
                `[GROUP_NAME] name of ${convoKey.slice(0, 8)}… settled by a relayed copy but not persisted: ${String(e)}`
              );
            });
          }
        }

        // 4) Merge what step 1 allowed onto the conversation's rows (`mergeVettedRow`) - first the
        //    rows memory does not show, in the store: a held row that is stored but not shown, and a
        //    row step 3 added that memory did not take.
        await mergeVettedIntoStore(ctx, vettedBundle.decisions);
        const c = conversations.get(convoKey);
        if (c) {
          const changedIds = new Set<string>();
          // The rows whose BODY an edit replaced - written at rest below.
          const bodyEditedIds = new Set<string>();
          // The proofs a merge took, written at rest with the change they prove.
          const editProofs = new Map<string, RecordedAuthorship>();
          const deleteProofs = new Map<string, RecordedAuthorship>();
          const nextMessages = c.messages.map((existing) => {
            const vetted = vettedBundle.decisions.get(existing.id);
            if (!vetted) return existing;
            const merged = mergeVettedRow(
              existing,
              vetted.entry,
              vetted.decision,
              senderNorm,
              messageReactions.get(convoKey, existing.id)
            );
            if (!merged.changed) return existing;
            changedIds.add(existing.id);
            if (merged.reactions) messageReactions.set(convoKey, existing.id, merged.reactions);
            if (merged.bodyEdited) bodyEditedIds.add(existing.id);
            if (merged.editProof) editProofs.set(existing.id, merged.editProof);
            if (merged.deleteProof) deleteProofs.set(existing.id, merged.deleteProof);
            return merged.next;
          });
          // 3) Recount the unread badge against our own watermark, which step 0 may have just
          //    advanced. Step 1 went through the add-path, which counts EVERY incoming message as
          //    unread because it cannot see read state - a message this user already read on
          //    another device is below the watermark and must not raise a badge here.
          //    Clamped to the current value: an open conversation was already zeroed by the
          //    add-path and must never regain a badge, and a genuine new member - no saved mark
          //    and no own message - keeps the full count.
          //    At the SAME read point a cold start derives the count from (`derivedUnreadCount`), so
          //    the badge this bundle leaves is the one the next load re-derives.
          const stillUnread = derivedUnreadCount(
            { ...c, messages: nextMessages },
            userId.toLowerCase()
          );
          const nextUnreadCount = Math.min(c.unreadCount ?? 0, stillUnread);
          if (changedIds.size > 0 || nextUnreadCount !== (c.unreadCount ?? 0)) {
            conversations.set(convoKey, {
              ...c,
              messages: nextMessages,
              unreadCount: nextUnreadCount,
            });
            log(
              `[HISTORY_BUNDLE] merged metadata onto ${changedIds.size} message(s), unread ${c.unreadCount ?? 0} -> ${nextUnreadCount}`
            );
            if (storage) {
              for (const msg of nextMessages) {
                if (!changedIds.has(msg.id)) continue;
                try {
                  // The metadata the merge above may have moved. The body is left alone EXCEPT on
                  // a deletion, which must purge it at rest: the tombstone is meant to be all that
                  // survives, and writing the row without it put the original text back on disk -
                  // and on an edit the AUTHOR's own bundle carried, which supersedes it.
                  // Scoped to THIS conversation: memory may show an id the store holds in another
                  // (a relayed copy naming it), and that row is never this bundle's to rewrite.
                  const patch = mergedRowPatch(
                    msg,
                    messageReactions.get(convoKey, msg.id),
                    bodyEditedIds.has(msg.id),
                    editProofs.get(msg.id),
                    deleteProofs.get(msg.id)
                  );
                  await storage.mergeMessages(
                    convoKey,
                    [msg.id],
                    (current) => mergeStoredMessage(current, patch),
                    deviceKey()
                  );
                } catch (e) {
                  // Non-blocking: memory already holds the merge, the next bundle restates it.
                  log(
                    `[HISTORY_BUNDLE] merged state of ${msg.id.slice(0, 8)} not persisted: ${String(e)}`
                  );
                }
              }
            }
          }
        }
      }
    } catch (e) {
      // A malformed bundle is ignored, never silently: it is the only trace of a peer that
      // answered a history request with something this device could not apply.
      log(
        `[HISTORY_BUNDLE] ${convoKey.slice(0, 8)}… from ${senderNorm.slice(0, 8)} not applied: ${String(e)}`
      );
    }
    return true;
  }

  // Retired live shapes (floor 1.12.0, docs/wiki/legacy-compatibility.md): only a client below the
  // floor still sends them, so the drop ACCUSES rather than passing silently. The replay of the
  // archive still reads them until 2027-02-14.
  if (event === 'remove_reaction' || event === 'read_receipt') {
    console.error(
      `[LEGACY] DROPPED a live ${event} frame from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}...: a client below the floor sent a retired frame shape`
    );
    return true;
  }

  if ((event === 'pin' || event === 'unpin') && data.messageId) {
    // `at` is the sender's clock, and the merge needs it: every client above the floor sends it. A
    // frame without one is refused, never dated on receipt (this device's clock is no sender's).
    const at = Number(data.at);
    if (!(at > 0)) {
      console.error(
        `[PINS] REFUSED a ${event} frame from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}...: it carries no \`at\``
      );
      return true;
    }
    applyPin(convoKey, String(data.messageId), event === 'pin', at);
    return true;
  }

  if (event === DISCUSSIONS_CLEARED_EVENT) {
    await applyDiscussionsCleared(data, ctx);
    return true;
  }

  if (event === CALENDAR_PERSONAL_EVENT) {
    await applyCalendarPersonal(data, ctx);
    return true;
  }

  if (event === 'nickname') {
    // THE SERVER'S TIME BOUNDS THE FRAME, NEVER THE RECEIVER'S CLOCK. Every copy carries it: a pulled
    // one as its queue row's `createdAt`, a live one because chat-delivery publishes that same
    // `createdAt` and the gateway forwards it (`live_mls_frame`, which says so when it cannot). A
    // frame without it is a defect upstream, and it is refused - an unbounded date could freeze the
    // name, and this device's clock is no server's.
    const serverAt = deliveryMeta?.queuedCreatedAt;
    if (!(typeof serverAt === 'number' && serverAt > 0)) {
      console.error(
        `[NICKNAME] REFUSED a nickname frame from ${senderNorm.slice(0, 8)} in ${convoKey.slice(0, 8)}…: it carries no server time to bound it`
      );
      return true;
    }
    applyNicknameFrame(convoKey, data, senderNorm, {
      fallbackAt: serverAt,
      serverAt,
      members: await nicknameMembersOf(mlsService, convoKey, 'live frame'),
      log,
    });
    return true;
  }

  // Unknown system event - ACK silently to avoid blocking the delivery queue
  return true;
}
