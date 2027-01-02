import { swallowed } from '$lib/utils/swallowed';
import type { SvelteMap } from 'svelte/reactivity';
import { bumpOutboxQueueVersion } from './outboxActivity.svelte';
import { DELIVERY, reactionNotice, type FrameDelivery } from '$lib/mls-client/frameDelivery';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import type { IStorage, OutboxEntry } from '$lib/db';
import type { StoredMessagePatch } from '$lib/db/types';
import { mergeStoredMessage } from '$lib/db/messagePayload';
import { editSupersedes } from './editPrecedence';
import type {
  OutboxAdoptedUpload,
  OwedRekey,
  OutboxReelTakeSend,
  OutboxResumableUpload,
  ParkedCause,
  PendingGroupExit,
  StoredMessage,
} from '$lib/db/types';
import { owedFor } from '$lib/utils/chat/pendingGroupExits';
import {
  OutboxPayloadUnreadableError,
  outboxKindHoldsBlob,
  REEL_TAKE_QUEUE,
  REEL_TAKE_RECORDS,
} from '$lib/db/outboxCodec';
import { REEL_TAKE_MAX_SENDS } from '$lib/db/sqliteBatch';
import { IdbConnectionClosedError } from '$lib/db/idbConnection';
import {
  OutboxBlobCorruptError,
  OutboxBlobMissingError,
  OutboxBlobWriteError,
} from '$lib/db/outboxBlob';
import { restoreSalonTakesFromBlobStore } from './salonTakeRestore';
import type { AddMessageToChatOptions, ChatMessage, Conversation } from '$lib/types';
import type { ChatReelHoldAnswer, MediaRef } from '$lib/media';
import type { MediaLoudness } from '$lib/video/loudnessMeter';
import { isMediaBatch } from '$lib/mediaBatch';
import type { ReleaseAnswer } from './uploadReleaseMarks';
import type { PublishedReelUpload } from '$lib/reels/publishReel';
import { recordOwnAuthorship } from '$lib/crypto/messageAuthorship';
import { canonicalUserId } from '$lib/mls-client/leafIdentity';
import { ownStoredMessage } from '$lib/utils/chat/ownStoredMessage';
import {
  decodeAppMessage,
  encodeAppMessage,
  mediaEncodingProtoField,
  mediaReelProtoFields,
  mediaLoudnessProtoField,
  mediaBatchProtoField,
  mediaKindToType,
  mediaPlaceholderProtoField,
  mkMedia,
  mkReply,
  mkText,
} from '$lib/proto/codec';
import {
  applyEditToBody,
  envelopeBodyText,
  serializeEnvelope,
  mkMediaEnvelope,
  mkTextEnvelope,
  parseEnvelope,
} from '$lib/envelope';
import { quotePreviewEntitled, type PlaceableMessage } from './historyEntitlement';
import { fromHex } from '$lib/utils/hex';
import { isChannelConversationId } from '$lib/utils/chat/channelCrypto';
import { m } from '$lib/paraglide/messages';
import { refusalStatus } from '$lib/utils/apiRefusal';
import { uploadRefusalCause } from '$lib/utils/mediaErrors';
import { logMlsMetric } from '$lib/mls-client/mlsRecoveryMetrics';
import { classifyOutgoingSendError } from '$lib/mls-client/mlsSendError';
import { recordEviction } from '$lib/utils/chat/eviction';
import { findConversationKeyByGroupId } from '$lib/utils/chat/conversations';
import { movedKeyOf } from '$lib/utils/chat/conversationMoves';
import {
  adoptOrphanedMirrorEntries,
  MirrorAdoptionError,
  mirrorHoldsSentLines,
  nativeLinesWaitFor,
  reportNativeQueueUnreachable,
  syncOutboxMirror,
  type MirrorAdoptionSide,
  type MirrorClaims,
} from '$lib/utils/chat/outboxMirror';
import { onConversationStored } from '$lib/db/conversationStored';
import { registerGroupFollower, type RekeyOutcome } from './groupFollowers';
import { finalRekeyTarget, planRekeyRecord } from './owedRekeys';
import { isTauriRuntime } from '$lib/utils/openExternal';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { isAppInView, onAppViewChange } from '$lib/utils/appForeground';
import { installReachabilityProbe } from '$lib/utils/reachabilityProbe';
import {
  ExclusionsRefusedError,
  GroupDeletedError,
  SendEdgeRefusedError,
  SenderNotActiveError,
  SendServerError,
  SendUnavailableError,
  type SentFrame,
} from '$lib/mls-client/mlsDeliveryApi';
import {
  backoffFor,
  MAX_RETRY_AFTER_MS,
  MAX_UNAVAILABLE_ANSWERS,
  unavailableHoldMs,
} from './retryLadder';
import {
  UPLOAD_NO_ANSWER_ATTEMPTS,
  UPLOAD_PROGRESS_MARGIN_BYTES,
  UploadAbortedError,
  UploadGaveUpError,
  UploadNetworkError,
  UploadStalledError,
  type UploadProgress,
  type XhrUploadOptions,
} from '$lib/utils/uploadXhr';
import {
  clearAllUploads,
  clearTextWait,
  clearUpload as clearUploadView,
  patchUpload as patchUploadView,
  setTextWait,
  setUnsentReason,
  setUploadRetry,
  type UnsentReason,
  uploadViewOf as viewOfUpload,
} from './uploadProgress.svelte';
import {
  getIsTabLeader,
  getTabLeadership,
  requestLeaderHandover,
  whenTabLeadershipDecided,
} from '$lib/mls-client/tabLeader';
import { promotedSinceLoad } from '$lib/mls-client/stateAuthority';
import {
  requestLeaderOutboxFlush,
  publishOutboxEntrySent,
  publishOutboxEntryCancelled,
  publishOutboxEntryFailed,
  publishOutboxEntryRetired,
  subscribeTabOutboxEvents,
  type TabOutboxEvent,
  forwardReelTakeWrite,
  acknowledgeReelTakeAdoption,
} from '$lib/mls-client/tabMessageSync';
import { MessageWrittenError, OutboxEntryWrittenAloneError } from './messageWrittenError';
import { FollowerTabSendError } from '$lib/mls-client/commitSubmission';
import { insertMessageOrdered, replaceMessageOrdered } from './messageOrder';
import { mapStoredMessagesToChatMessages } from './messageUtils';
import { noteServerTime } from './serverClock';
import { beginConversationRowWrite } from './conversationRowWrites';
import { mlsGestureHost } from '$lib/mls-client/mlsGestureHost';

/** How the queue left one message for now - see {@link OutboxController.awaitSettled}. */
export type OutboxSettlement = 'sent' | 'failed' | 'pending';

/**
 * How a message stands from what is ON DISK alone - what a quick reply whose acknowledgement was
 * lost is settled from (`quickReplyDrain.ts`, review of #3927):
 * - its queue entry: `pending`, or `failed` once parked for the member at
 *   {@link MAX_CONSECUTIVE_SERVER_ERRORS};
 * - else its row: `sent` ONLY when the row carries what a delivery writes on it - the signature of
 *   this device's send (`authorship`) or the server's receive time, both written by `persistSent`
 *   BEFORE the entry is deleted. A row with neither never left: an echo whose entry was never
 *   written (a process dead between the two writes of the fallback path, the TAB-5 orphan), or one
 *   with an unsent reason - `failed`, shown with its Retry, never drawn answered (round-3 review);
 * - else nothing: `null`.
 */
export function settlementHeld(
  entry: OutboxEntry | null,
  row: Pick<StoredMessage, 'unsentReason' | 'authorship' | 'serverTimestamp'> | null
): OutboxSettlement | null {
  if (entry) return isServerFailureTerminal(entry) ? 'failed' : 'pending';
  if (!row) return null;
  if (row.unsentReason) return 'failed';
  return row.authorship || row.serverTimestamp !== undefined ? 'sent' : 'failed';
}

/**
 * Consecutive LOCAL failures of ONE attachment - this device could not read, decode or hold the file
 * (see {@link isLocalAttachmentFailure}) - after which it is parked as `error`. About five minutes of
 * the ladder, short enough that a Pixel 6a is not made to decode a 13 MB file every minute for ever
 * (2026-10-10). NOTHING ELSE COUNTS: a transport failure, a 5xx, a roster repair or an edge refusal
 * is about the network or the server, and a relay outage of five minutes must not tell the member
 * that their file is unreadable.
 */
export const MAX_UNEXPECTED_ATTEMPTS = 8;

/**
 * CONSECUTIVE 5xx answers after which a text (or reply) is parked as FAILED, with a Retry, instead of
 * climbing the ladder for ever (user, 2026-10-18). Each counted 5xx is held at least
 * {@link SERVER_ERROR_HOLD_MS}, so that is at least four minutes of a server answering errors. Counted in the durable row (`OutboxEntry.serverErrors`), so a
 * reload keeps the run; any other ANSWER, a success or the member's retry resets it, and a transport
 * failure - nobody answered - neither counts nor resets. Attachments and controls (reactions, edits,
 * deletes, pins, read marks) are not bounded by it.
 *
 * **A "NOT NOW" ANSWER IS NOT COUNTED (2026-11-09, roadmap R05).** `502`, `503` and `504`
 * (`SendUnavailableError`, `unavailableAnswer.ts`) say the service is not serving right now - a
 * deploy rotating a container answers them for its few seconds - and none of them refuses the
 * message. They are held on the plain ladder like a transport failure, resumed by a reconnect,
 * shown as waiting for the server, and neither count nor reset this run: only a 5xx that says the
 * service itself failed (`500`, `501`...) does. They have their own bound,
 * {@link MAX_UNAVAILABLE_ANSWERS}.
 */
export const MAX_CONSECUTIVE_SERVER_ERRORS = 5;

/**
 * The bound on "not now" answers, shared with the salon send (`retryLadder.ts`). For a text the park
 * writes {@link MAX_CONSECUTIVE_SERVER_ERRORS} into `serverErrors`, so the one terminal predicate
 * ({@link isServerFailureTerminal}), the one Retry and every reader stay as they are; the count itself
 * (`OutboxEntry.unavailableAnswers`) is never set back below a multiple of it (`unavailableRunStart`):
 * it is also what tells a withdrawal the frame may have been stored.
 */
export { MAX_UNAVAILABLE_ANSWERS };

/**
 * The SHORTEST hold after a counted 5xx: the ladder's top step. On the plain ladder five 5xx land at
 * about 0, 2, 7, 22 and 52 s, so a deploy whose container restarts for a minute (the edge answers 502
 * meanwhile) failed every text sent during it. Held here, five in a row span at least four minutes.
 */
export const SERVER_ERROR_HOLD_MS = 60_000;

/** The longest a server's `Retry-After` may hold a text - one value for both send paths (`retryLadder.ts`). */
export { MAX_RETRY_AFTER_MS };

/**
 * The hold after the `attempts`-th attempt failed with a COUNTED 5xx: the ladder's own step, raised
 * to {@link SERVER_ERROR_HOLD_MS}, and to the server's `Retry-After` when it sent one (capped at
 * {@link MAX_RETRY_AFTER_MS}). Still a ladder step - the entry's own clock - never a deadline.
 */
export function serverErrorHoldMs(attempts: number, retryAfterMs: number | null): number {
  return Math.max(
    backoffFor(attempts),
    SERVER_ERROR_HOLD_MS,
    Math.min(retryAfterMs ?? 0, MAX_RETRY_AFTER_MS)
  );
}

/** A message the member TYPED (a text or a reply): its own row, with no file to upload. */
function isTypedEntry(entry: OutboxEntry): boolean {
  return entry.kind === 'text' || entry.kind === 'reply';
}

/** The kinds {@link MAX_CONSECUTIVE_SERVER_ERRORS} applies to: a message the member typed. */
function boundedOnServerErrors(entry: OutboxEntry): boolean {
  return isTypedEntry(entry);
}

/**
 * Where a "not now" count stands after the member's Retry: rounded UP to the next multiple of
 * {@link MAX_UNAVAILABLE_ANSWERS}, so the next park comes after exactly that many fresh answers,
 * and never down to 0 - a count above 0 is the durable evidence a withdrawal reads that the frame
 * may have been stored.
 */
export function unavailableRunStart(count: number): number {
  return Math.ceil(count / MAX_UNAVAILABLE_ANSWERS) * MAX_UNAVAILABLE_ANSWERS;
}

/**
 * True when `entry` reached its terminal 5xx state ({@link MAX_CONSECUTIVE_SERVER_ERRORS}) and waits
 * for the member's retry. Read from the DURABLE count, so every reader - the flusher after a reload,
 * the status pass, the native mirror - takes the same decision.
 */
export function isServerFailureTerminal(entry: OutboxEntry): boolean {
  return boundedOnServerErrors(entry) && (entry.serverErrors ?? 0) >= MAX_CONSECUTIVE_SERVER_ERRORS;
}

/**
 * What a terminal entry ({@link isServerFailureTerminal}) failed on, in words: the native drain's
 * TYPED verdict when it was adopted from a line marked unsendable (`nativeRefusal`), the 5xx run
 * otherwise. Both park at the same count; only this field tells which one happened.
 */
export function terminalFailureCause(entry: OutboxEntry): string {
  switch (entry.nativeRefusal) {
    case 'refused':
      return 'the server refused it for good when the background service sent it (a final 4xx)';
    case 'not_encryptable':
      return 'the background service could not encrypt it for good (group not held here, device removed, or a malformed frame)';
    case 'conversation_deleted':
      return 'it was typed in a notification for a conversation this device deleted (never sent)';
    case 'unrecorded':
      return 'the background service marked it unsendable (its build recorded no cause)';
    case undefined:
      switch (entry.parkedCause) {
        case 'server_error':
          return `the server answered 5xx on ${entry.serverErrors} attempts in a row`;
        case 'not_now':
          return `the server answered "not now" ${entry.unavailableAnswers ?? 0} times with no success between`;
        case undefined:
          return 'parked by a build that recorded no cause';
      }
  }
}

/**
 * The author's own row a queued TEXT or REPLY stands for, built from the entry alone - its text is
 * encrypted in it, so the entry is enough to show what will be sent. `null` for every other kind: a
 * control frame has no row, and a file's placeholder needs what only its send path knows.
 *
 * ONE builder for the two places a row is made from an entry: the adoption of a native mirror line
 * (`adoptMirrorEntry`) and an entry found queued with no row (`restoreQueuedRow`).
 */
export function ownRowOfQueuedText(entry: OutboxEntry, userId: string): StoredMessage | null {
  if (entry.kind !== 'text' && entry.kind !== 'reply') return null;
  // THE ENVELOPE AN OWN SEND STORES (`sendChatMessage`), never the raw text: a raw body loses a
  // reply's quote for good, and a text that happens to be JSON would be read back as another kind.
  const quote = entry.replyTo
    ? { id: entry.replyTo.id, senderId: entry.replyTo.senderId, content: entry.replyTo.preview }
    : undefined;
  return {
    id: entry.id,
    conversationId: entry.conversationId,
    senderId: userId.toLowerCase(),
    content: serializeEnvelope(
      mkTextEnvelope(entry.text ?? '', quote, entry.forwarded === true, entry.linkPreview)
    ),
    timestamp: entry.sentAt,
  };
}

/**
 * True when the server (or something in front of it) ANSWERED the attempt, read from the TYPE: a
 * status-carrying refusal, `sender_not_active`, an edge refusal, a 410. A transport failure and a
 * local error are not answers.
 */
function isSendAnswer(e: unknown): boolean {
  return (
    refusalStatus(e) !== null ||
    e instanceof SenderNotActiveError ||
    e instanceof SendEdgeRefusedError ||
    e instanceof GroupDeletedError
  );
}

/**
 * The queued attachment cannot be read on THIS device: its row failed to load, or a raw take holds no
 * bytes to prepare. Typed, so the outbox never decides "local" from a message. An ordinary
 * attachment with no bytes is {@link OutboxAttachmentEmptyError}, permanent rather than counted.
 */
export class LocalAttachmentError extends Error {
  constructor(why: string, cause?: unknown) {
    super(why, { cause });
    this.name = 'LocalAttachmentError';
  }
}

/**
 * A queued attachment that still owes its upload HOLDS NO BYTE: there is nothing to send, and no
 * retry, reload or network can give it any - the file was read empty before it was queued (an
 * Android picker's `content://` view read at the Send tap, P1 of 1.8.1; see `ownPickedFile.ts`).
 *
 * PERMANENT, CLASSIFIED AT THE THROW. It is deliberately NOT a {@link LocalAttachmentError}: that
 * type is COUNTED as a maybe-passing local failure (a decode the renderer refused) and climbed the
 * ladder for eight attempts, which is how a member saw a picked photo retry six times before they
 * withdrew it. This one fails the entry for good at its first meeting, with a line in the thread.
 */
export class OutboxAttachmentEmptyError extends Error {
  constructor(readonly declaredSize: number) {
    super(`the queued attachment holds no bytes to upload (declared ${declaredSize})`);
    this.name = 'OutboxAttachmentEmptyError';
  }
}

/**
 * The raw take of a queued chat reel could not be PREPARED (reels-in-chat RC-5): the encoder refused
 * it, or the prepared file could not be stored. Not an answer and not the link: the entry is parked
 * as failed with the take KEPT, so the member's retry prepares it again and a delete withdraws it.
 */
export class OutboxPrepareError extends Error {
  constructor(why: string, cause?: unknown) {
    super(why, { cause });
    this.name = 'OutboxPrepareError';
  }
}

/**
 * The preparer REFUSED this take for good (RC-5): a fact of the file or of this engine - unreadable,
 * too long, a codec the engine cannot handle - that a new preparation of the same take on the same
 * device answers the same way. Thrown by the PREPARER, classified at its throw; the outbox fails the
 * entry for good with `notice` (a Paraglide sentence the preparer chose) instead of parking a
 * retry that cannot succeed.
 */
export class OutboxPrepareRefusedError extends Error {
  constructor(
    readonly notice: string,
    cause?: unknown
  ) {
    super('the take was refused by its preparer', { cause });
    this.name = 'OutboxPrepareRefusedError';
  }
}

/**
 * The take's preparation was STOPPED BY THE APP LEAVING THE VIEW (the encoder's `interrupted` fault,
 * typed at its throw from the lifecycle edges): not a fact of the take, not the link. The outbox keeps
 * it, untouched, and prepares it again on the edge that brings the app back in view - the publish
 * queue's rule ([posts](docs/wiki/frontend/modules/posts.md#the-background-publish-queue)).
 */
export class OutboxPrepareInterruptedError extends Error {
  constructor(cause?: unknown) {
    super('the take preparation was interrupted as the app left the view', { cause });
    this.name = 'OutboxPrepareInterruptedError';
  }
}

/** What a preparation hands back: the bytes to upload, and what the message says about them. */
export interface PreparedOutboxMedia {
  bytes: Uint8Array;
  mimeType: string;
  fileName?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  /** The video's or voice note's measured sound - see `MediaRef.loudness`. */
  loudness?: MediaLoudness;
}

/**
 * A row patch that touches the media DESCRIPTION only. The bytes (`fileBytes`) would make the store
 * re-write the blob, and a `blob` ref held in memory may be older than the one the row names (the
 * prepared file replaced the raw take) - so both are dropped and the store keeps its own.
 */
function mediaDescriptionPatch(
  media: NonNullable<OutboxEntry['media']>,
  extra: Partial<NonNullable<OutboxEntry['media']>>
): Partial<OutboxEntry> {
  const { fileBytes: _bytes, blob: _blob, ...rest } = media;
  return { media: { ...rest, ...extra } };
}

/**
 * A message could NOT be handed to the queue: there is no storage layer, no controller is active, or
 * the durable write failed. Typed and thrown, never swallowed: the caller still holds the file and
 * the optimistic row, and a swallowed one left a `mediaId: ''` placeholder that nothing would ever
 * upload (the orphan seen on the Mi 9T, alpha.3).
 */
export class OutboxEnqueueError extends Error {
  constructor(why: string, cause?: unknown) {
    super(why, { cause });
    this.name = 'OutboxEnqueueError';
  }
}

/**
 * A chat-reel take names more conversations than ONE take may reach on this client
 * ({@link REEL_TAKE_MAX_SENDS}, the same on both engines): refused before anything is written. The
 * sheet never offers more (it caps at the smaller of this and the server's `chatReelMaxTargets`),
 * so meeting this is a caller's defect, typed so it is never read from a message.
 */
export class ReelTakeTooManySendsError extends OutboxEnqueueError {
  constructor(readonly sends: number) {
    super(`a chat-reel take for ${sends} conversations (at most ${REEL_TAKE_MAX_SENDS})`);
    this.name = 'ReelTakeTooManySendsError';
  }
}

/**
 * True when an enqueue failed because the device is out of storage (the attachment's blob was
 * refused with `QuotaExceededError`): the one enqueue failure a member can act on, read from the
 * TYPE of the cause chain and never from a message.
 */
export function isEnqueueQuotaFailure(e: unknown): boolean {
  return (
    e instanceof OutboxEnqueueError && e.cause instanceof OutboxBlobWriteError && e.cause.quota
  );
}

/** The closed-connection error under a refused enqueue's blob write, or `null`. */
function enqueueConnectionFailure(e: unknown): IdbConnectionClosedError | null {
  if (!(e instanceof OutboxEnqueueError) || !(e.cause instanceof OutboxBlobWriteError)) return null;
  return e.cause.cause instanceof IdbConnectionClosedError ? e.cause.cause : null;
}

/**
 * True when an enqueue failed because the local store's connection was closed and could not be
 * used again (the blob write's cause is an {@link IdbConnectionClosedError} other than
 * `server-lost`): the member's browser storage is the fault and a restart is the cure, so the
 * composer says that and not the generic line. Read from the TYPE of the cause chain, never from a
 * message.
 */
export function isEnqueueStorageClosedFailure(e: unknown): boolean {
  const failure = enqueueConnectionFailure(e);
  return failure !== null && failure.reason !== 'server-lost';
}

/**
 * True when the browser lost its storage server DURING the blob write (`server-lost`): the
 * connection is already dropped and the next write reopens it, so the composer says to try again,
 * not to restart.
 */
export function isEnqueueStorageLostFailure(e: unknown): boolean {
  return enqueueConnectionFailure(e)?.reason === 'server-lost';
}

/**
 * True for the failures that are about this device and no one else, read from the TYPE: the outbox's
 * own {@link LocalAttachmentError}, the platform's `NotReadableError`/`NotFoundError` on a file, and a
 * `RangeError` (an allocation the renderer refused).
 */
export function isLocalAttachmentFailure(e: unknown): boolean {
  if (e instanceof LocalAttachmentError || e instanceof RangeError) return true;
  return (
    typeof DOMException !== 'undefined' &&
    e instanceof DOMException &&
    (e.name === 'NotReadableError' || e.name === 'NotFoundError')
  );
}

const textEncoder = new TextEncoder();

/**
 * The body a sent message is stored with: the copy on screen, unless the STORED row holds a later
 * edit, whose text then goes onto the sent body (`applyEditToBody`, so the attachment reference and
 * the quote are the send's).
 *
 * WHY THE STORED ROW DECIDES (owner, 2026-11-11; review of #3368). The copy on screen is the
 * flushing tab's: a leader flushing a follower's queued photo holds the caption typed at the tap,
 * while the follower's edit is at rest, and writing the screen's body put the old caption back
 * under a "modifie" mark that a reload then showed. The same holds for a text edited in a follower
 * tab. Decided by `editSupersedes`, so a later edit held only in memory still wins.
 */
export function sentRowContent(
  shown: { content: string; isEdited?: boolean; editedAt?: Date | number | null },
  stored: Pick<StoredMessage, 'content' | 'isEdited' | 'editedAt'>
): string {
  if (!stored.isEdited) return shown.content;
  const storedEdit = { editedAt: stored.editedAt ?? null, content: stored.content };
  // An undated edit on screen has no clock to defend, so the stored one keeps it (editSupersedes).
  const shownAt = shown.editedAt instanceof Date ? shown.editedAt.getTime() : shown.editedAt;
  if (
    shown.isEdited &&
    typeof shownAt === 'number' &&
    editSupersedes({ editedAt: shownAt, content: shown.content }, storedEdit)
  ) {
    return shown.content;
  }
  return applyEditToBody(shown.content, envelopeBodyText(stored.content));
}

/**
 * True when `entry` cannot go out while any of `ids` is unsent: a reply quoting one of them, or a
 * control event (reaction, edit, delete, pin) whose pre-encoded proto carries one of the ids as a
 * string - the protobuf carries a message id as its UTF-8 bytes, so a byte search is exact for a
 * UUID and needs no decoding. An unrelated message is independent and may pass a parked one.
 */
function dependsOnAny(entry: OutboxEntry, ids: Set<string>): boolean {
  if (ids.size === 0) return false;
  // ONLY A TEXT REPLY: its quote is a clear-readable payload at the queue read. A queued FILE's
  // payload is NOT decoded there (media rows come back as scheduling columns), so its quote is
  // checked in `flushOne` once the full row is loaded, against the same held-back set.
  if (entry.kind === 'reply' && entry.replyTo && ids.has(entry.replyTo.id)) return true;
  if (entry.kind !== 'control' || !entry.controlProto) return false;
  const proto = entry.controlProto;
  for (const id of ids) {
    const needle = textEncoder.encode(id);
    outer: for (let i = 0; i + needle.length <= proto.length; i++) {
      for (let j = 0; j < needle.length; j++) if (proto[i + j] !== needle[j]) continue outer;
      return true;
    }
  }
  return false;
}

/**
 * Delivery class of a queued entry.
 *
 * Control events (reaction, edit, delete, pin, read receipt) are mutations of existing history:
 * they must not notify, and they must be durable. Their per-device queue entry is deleted on ACK,
 * so the group's shared log is the only thing left that can hand one to a device that was offline.
 *
 * Shared by the flusher and the native-background mirror, so which path happens to deliver a frame
 * never changes how it is classified.
 */
export function deliveryForOutboxEntry(entry: OutboxEntry): FrameDelivery {
  if (entry.kind !== 'control') return DELIVERY.visible;
  // A REACTION PLACEMENT RINGS ITS MESSAGE'S AUTHOR, and nobody else: the frame names them in clear
  // (`notifyUserId`) so the server wakes their devices visibly while the emoji stays sealed. Read from
  // the proto itself, which already states the author (`ReactionMsg.target_author_id`), so the outbox
  // row carries nothing more and the web flush and the native mirror agree. A removal, a reaction whose
  // author the reactor did not know and every other control frame stay silent.
  const reaction = entry.controlProto ? decodeAppMessage(entry.controlProto)?.reaction : undefined;
  if (reaction && !reaction.removed && reaction.targetAuthorId) {
    return reactionNotice(reaction.targetAuthorId);
  }
  return DELIVERY.mutation;
}

/**
 * Build the plaintext proto AppMessage for a queued text/reply entry (sentAt = original compose
 * time). Returns null for media (whose proto can only be built once the file is uploaded). Shared
 * by the flusher and the native-background mirror so both encode the exact same bytes.
 */
export function buildOutboxProto(entry: OutboxEntry): Uint8Array | null {
  // A take (RC-13) is no message at all, and a media message is built only once its file is uploaded.
  if (entry.kind === 'media' || entry.kind === 'reel-take') return null;
  // Control events (reaction/edit/delete/pin/read-receipt) carry their AppMessage proto verbatim:
  // it was encoded once at enqueue time and is epoch-independent, so it is sent as-is.
  if (entry.kind === 'control') return entry.controlProto ?? null;
  if (entry.kind === 'reply' && entry.replyTo) {
    return encodeAppMessage({
      ...mkReply(
        entry.text ?? '',
        {
          id: entry.replyTo.id,
          senderId: entry.replyTo.senderId,
          preview: entry.replyTo.preview,
        },
        entry.linkPreview
      ),
      messageId: entry.id,
      sentAt: entry.sentAt,
    });
  }
  return encodeAppMessage({
    ...mkText(entry.text ?? '', entry.forwarded === true, entry.linkPreview),
    messageId: entry.id,
    sentAt: entry.sentAt,
  });
}

/**
 * Who withdrew a queued entry. A withdrawn entry whose send then FAILS is over whatever the cause,
 * but what that means differs: the author deleted it (`user`), a newer read mark replaced it
 * (`superseded`), the group is being left or deleted (`exit`), or another tab withdrew it.
 */
export type WithdrawReason = 'user' | 'superseded' | 'exit' | 'removed' | 'other-tab';

/**
 * What a group-ending withdrawal says it was: the member's own exit (it drained first), or the removal
 * of the conversation by any other remover (nothing was sent first). Only these two are group endings.
 */
const GROUP_ENDINGS: Partial<Record<WithdrawReason, string>> = {
  exit: 'the group exit',
  removed: 'the removal of its conversation',
};

/** Dependencies driving the outbox flusher. Built once per session and registered globally. */
/**
 * What {@link OutboxDeps.onReelSendFailed} is told: ONE send refused on its own (`send`), or a verdict
 * on the take's file that ends every send still queued (`take`) - said once, never once per send.
 */
export type ReelSendFailure =
  | { kind: 'send'; conversationId: string }
  | { kind: 'take'; conversationIds: string[] };

/** {@link OutboxController.reelTakeReachOf}: a take's sends still queued, and those that went and stand. */
export interface ReelTakeReach {
  /** The take's id: what a run that ends its sends holds, so a second press waits for none. */
  takeId: string;
  /** Sends whose row is still queued: "Annuler partout" withdraws them. */
  queued: OutboxReelTakeSend[];
  /** Sends that went and were not deleted for everyone since: "Supprimer partout" deletes them. */
  standing: OutboxReelTakeSend[];
}

export interface OutboxDeps {
  mlsService: IMlsService;
  storage: IStorage | null;
  userId: string;
  deviceKey: () => string;
  conversations: SvelteMap<string, Conversation>;
  log: (msg: string) => void;
  /** Emit a non-destructive welcome_request for a group missing from the WASM. */
  requestReAdd: (groupId: string) => Promise<void>;
  /**
   * Repair a group the SERVER refuses our frames for while the WASM still holds it.
   *
   * SEPARATE FROM `requestReAdd` BECAUSE THE PROOF IS DIFFERENT, not because the action is. That one
   * is entered when this device notices it holds no tree; this one is entered on the server's own
   * refusal, which is the only evidence that a tree we DO hold is worthless. `requestReAdd` alone
   * cannot serve here - it skips any group still in the WASM, which is every group in this
   * population.
   */
  recoverRosterDisagreement: (groupId: string) => Promise<void>;
  /** True when the group can be sent into (in the WASM, not in an unresolved epoch gap). */
  isGroupHealthy: (groupId: string) => boolean;
  /** Mark a conversation deletedRemotely (banner) when the group is gone server-side. */
  markDeletedRemotely?: (groupId: string) => void;
  /**
   * Posts a system message into a conversation, for {@link recordEviction}'s removal notice.
   *
   * The outbox had no chat surface at all, which is why a queue killed by an eviction used to leave
   * a red bubble and no explanation of it anywhere.
   */
  addMessageToChat?: (
    senderId: string,
    content: string,
    contactName: string,
    options?: AddMessageToChatOptions
  ) => Promise<void>;
  /**
   * Persists a conversation row, so a retire written here survives the reload.
   *
   * Without it `recordEviction` would leave `lifecycle: 'removed'` in memory only, and the next
   * load would bring back the conversation whose queue had just been killed by the eviction.
   */
  saveConversation?: (key: string) => Promise<void>;
  /**
   * Encrypt + upload a queued media file, returning the server media ref (queued-media flush).
   * `resume.persist` durably records a resumable session's state (`media.upload`) before its first
   * part leaves, so a relaunch resumes it; an uploader that does not resume never calls it.
   */
  uploadMedia?: (
    media: NonNullable<OutboxEntry['media']>,
    transport?: XhrUploadOptions,
    resume?: { persist: (state: OutboxResumableUpload) => Promise<void> }
  ) => Promise<MediaRef>;
  /**
   * Prepares the RAW take of an entry marked `media.prepare` (a chat reel, RC-5): runs inside the
   * upload task, holding its upload slot, cancellable through `signal`. Rejects with
   * `UploadAbortedError` on a cancel, {@link OutboxPrepareRefusedError} when the take can NEVER be
   * prepared here (failed for good), anything else when this attempt failed (parked, retryable).
   */
  prepareMedia?: (
    media: NonNullable<OutboxEntry['media']>,
    opts: { signal: AbortSignal; onProgress: (fraction: number) => void }
  ) => Promise<PreparedOutboxMedia>;
  /**
   * Gives back the resumable upload session `uploadId` of an entry the member WITHDREW (RC-5), so
   * its staged parts, its slot among the owner's four open sessions and its budget are not held for
   * the server's 24 h sweep. Best effort: resolves either way and logs what happened.
   */
  releaseUpload?: (uploadId: string, why: string) => Promise<void>;
  /**
   * Places the CHAT HOLD on the file a chat-reel take ADOPTED from the CanaReels publish step
   * (RC-13, reels-in-chat 15.5; `MediaService.holdChatReel`): `held` makes it the take's file,
   * `refused` makes the take upload its own, `unanswered` holds the take for a retry. Never rejects.
   */
  holdChatReel?: (mediaId: string) => Promise<ChatReelHoldAnswer>;
  /**
   * SENDS OF A CHAT-REEL TAKE FAILED FOR GOOD (reels-in-chat 15.2): the member who pressed "Envoyer
   * a..." on the camera tab is no longer in those threads to see their bubbles, so the session says
   * it ONCE per cause: one send refused on its own names its conversation; a verdict on the take
   * itself (its file refused, over today's budget, lost, expired) is said once for the whole take,
   * with the conversations it reached (`conversationIds` empty when they are no longer known).
   * Called after the threads' own lines; never rejects.
   */
  onReelSendFailed?: (failure: ReelSendFailure) => void;
  /**
   * Gives back the chat hold of a take's file (RC-13; `MediaService.releaseChatReel`): no send went,
   * or the last message that cited it was deleted for everyone. `answered` lets the take row go;
   * `unanswered` keeps it, owed, and asked again. Never rejects.
   */
  releaseChatReel?: (mediaId: string) => Promise<ReleaseAnswer>;
  /**
   * True when the session is in a state where sending can succeed. Returns false for a session
   * unlocked offline that has no access token yet: the browser can report `online` before the
   * token is reissued, and a flush in that window fails every entry for a reason that has nothing
   * to do with the entry. `promoteOfflineSession` flushes explicitly once it is ready.
   */
  canFlush?: () => boolean;
}

/**
 * An entry of which only the NEWEST per conversation needs to be sent - a read watermark, merged as
 * `max` on every receiver. See history-reconciliation, "The sender says only what is new".
 */
export type LatestWins =
  | {
      /** What this entry carries; larger is newer. */
      value: number;
      /** What a queued entry carries when it is of the same kind, else null (it is left alone). */
      valueOf: (queued: OutboxEntry) => number | null;
    }
  | {
      /**
       * The entry being queued is ALWAYS the newest (its caller serialises the encode and the enqueue), so it
       * is never covered by a queued one and supersedes every queued entry `matches` accepts.
       */
      always: true;
      matches: (queued: OutboxEntry) => boolean;
    };

/** Options of {@link OutboxController.enqueue}. */
export interface EnqueueOptions {
  /**
   * The row reached disk in the transaction that wrote the message it echoes
   * ({@link IStorage.saveMessageWithOutboxEntry}), so only the live half - the mirror and the flush
   * - is still owed.
   */
  alreadyDurable?: boolean;
  /**
   * Supersede the unsent entries of the same kind in the same conversation: not queued at all when one
   * of them already covers it, otherwise written FIRST and the older ones withdrawn after.
   */
  latestWins?: LatestWins;
}

/** Public surface of the per-session outbox controller. */
export interface OutboxController {
  /** Persist a queued message and schedule a flush. */
  enqueue: (entry: OutboxEntry, opts?: EnqueueOptions) => Promise<void>;
  /**
   * Withdraw a queued message that has not left this device yet.
   *
   * Returns whether the message is GUARANTEED never to have been sent, which is the discriminator
   * the caller needs and cannot compute itself: `false` means either that nothing was queued under
   * that id (it went out on an earlier flush) or that this very entry is inside its send right now.
   * Both of those are "the peers have it", and both are answered by a `delete_message` event; only
   * `true` means there is nothing out there to tell anyone about.
   */
  cancelPending: (messageId: string) => Promise<boolean>;
  /**
   * Settles one conversation's queue before this device leaves or deletes it, and resolves only once
   * nothing of it is queued or on the wire.
   *
   * Once the server has ended the membership no entry of the group can be delivered - its POST is
   * answered 403 and it would sit parked until the next sign-in, for a group this device no longer
   * holds (GRP-6, 2026-10-22: a read watermark queued as the leaver closed the conversation, refused
   * 54 ms after the leave). So the exit calls this BEFORE its server step:
   *  1. a lane already running for the group is AWAITED, so a send in flight settles first;
   *  2. the exit claims the lane, and drains it - the membership and the MLS state still exist, so
   *     a text written just before leaving is sent rather than dropped;
   *  3. what could not be sent (offline, held, backing off, an upload still running) is withdrawn
   *     under the same claim, and logged by kind as lost.
   * An ALLOWLIST by construction: only rows whose `conversationId` is exactly `conversationId`.
   *
   * @returns how many entries were lost (withdrawn unsent).
   */
  drainForExit: (conversationId: string, exitKind: 'leave' | 'delete') => Promise<number>;
  /**
   * Whether the durable queue holds an entry for this message id: `true`/`false` from the light read
   * (no payload decode), `null` when the queue could not be read - which is NOT "absent".
   */
  hasEntry: (messageId: string) => Promise<boolean | null>;
  /**
   * The reason an own attachment was retired unsent, as its STORED row records it
   * (`StoredMessage.unsentReason`) - the bubble's answer after a reload. `null` when none was
   * recorded or the row cannot be read.
   */
  storedUnsentReason: (messageId: string) => Promise<UnsentReason | null>;
  /**
   * Resolves once the queue has SETTLED `messageId` for now: delivered (`sent`), out of the queue
   * unsent with a failed or withdrawn row the page shows (`failed`), or still queued with no flush
   * left running that could move it before a retry (`pending`). Decided by events - an attempt's
   * outcome, the end of the last running flush - and by the queue and the row as they stand, never
   * by a clock. For a caller that must know a message LEFT, not only that it was queued (the iOS
   * quick reply holding its process, review of #2843, H1).
   *
   * IT ENDS, AND THIS IS WHY (round 4). A waiter is answered by the FIRST of:
   * - its registration, when the controller is disposed (`pending`), the message is out of the
   *   queue (read from its row), or nothing is running (`pending` - `releaseUnsettled`);
   * - an attempt on it (`drainLane` settles with that attempt's outcome);
   * - the end of whatever was running when it registered. Every thing that can be running answers
   *   the waiters in a `finally` of its own: a flush (`runFlush`), a lane it started (which can
   *   outlive it when a sibling lane threw), and the lane an exit claims (`drainForExit`). Each
   *   calls `releaseUnsettled`, which answers them once NOTHING runs - so the last one to end does;
   * - `dispose()` (a sign-out, a session swap), which answers every waiter left.
   * The premise is that a running flush or lane ends, and an explicit deadline bounds it, not the
   * transport: every POST a lane awaits in `mlsDeliveryApi.ts` (`postApplicationMessage`, the commit)
   * runs under the `write` head deadline of `requestDeadline.ts` (30 s plus the body's upload time),
   * whose expiry is a typed `RequestDeadlineError` (surfaced as `DeliveryUnreachableError`), and the
   * key package round under `raceDeadline`, whose expiry is a `DeliveryDeadlineError`. No lane awaits
   * a promise only a later flush would resolve.
   */
  awaitSettled: (messageId: string, conversationId: string) => Promise<OutboxSettlement>;
  /** Drain the outbox. Gated on tab leadership here, not by the caller. Coalesces concurrent calls. */
  flush: () => Promise<void>;
  /**
   * THE MLS STATE IS HANDED TO THE BACKGROUND ENGINES (a mobile app leaving the screen): from now on
   * this process encrypts nothing - no flush starts a lane, and a running lane stops before its next
   * attempt - and this resolves once every lane has ended its attempt in flight. The leave awaits it
   * BEFORE its checkpoint, so the exported state holds every ratchet advance this process made, and
   * none is made after it: a warm send after the export and a native drain from that export would
   * both spend the same generation, which the peer refuses as `SecretReuseError` (review of #4249).
   * Durable for the controller's life, not a clock: only {@link takeBack} lifts it.
   */
  handOff: () => Promise<void>;
  /**
   * The return has reloaded the state the background engines may have advanced, and reconciled what
   * they sent: this process drains the queue again, at once if a flush was held meanwhile.
   */
  takeBack: () => void;
  /**
   * ONE GROUP BECAME SENDABLE (a Welcome installed, an external join landed): every entry of it held
   * for that repair skips its backoff ONCE - the `resuming` mark a reconnect gives `transportHeld` -
   * and the queue is drained. An ALLOWLIST: only entries of `conversationId` whose last hold was the
   * group repair. A transport, 5xx or parked hold is about something a group becoming ready does not
   * change, and keeps its clock.
   */
  resumeGroup: (conversationId: string) => Promise<void>;
  /**
   * "Try this attachment again NOW" (a bubble's retry): skips its backoff, and abandons a transfer
   * that is on the wire but stalled. A file over one request body (and every chat reel) resumes
   * through its session and sends only the parts the server does not hold; a smaller file is one
   * request and is sent again whole.
   */
  retryUpload: (messageId: string) => void;
  /** Mark already-loaded messages whose id is still queued as `pending` (reload / history load). */
  applyPendingStatuses: () => Promise<void>;
  /**
   * Take into the queue what the native side queued while the page was away - a reply typed in the
   * shade, an entry its drain marked unsendable - on a return to the front. Resolves to how many
   * were adopted. See {@link adoptNativeOutboxEntries}.
   */
  adoptNativeEntries: () => Promise<number>;
  /** Stop the internal backoff timer. */
  dispose: () => void;
  /**
   * Queues a CHAT-REEL TAKE and its sends (reels-in-chat RC-13, 15.2): the `reel-take` row holding
   * the file and one `media` row per conversation naming it (`media.takeId`), with each send's
   * optimistic message - ALL IN ONE TRANSACTION (`IStorage.saveReelTake`), so a kill leaves neither
   * a take nobody sends nor a send with no take. The take is prepared and uploaded ONCE; each send
   * goes into its conversation once the file is there, and fails, retries or is withdrawn on its own.
   *
   * `awaitsPublish`: the CanaReels publish step of the same press may upload the file first (15.5) -
   * the take waits for {@link adoptPublishedUpload} or {@link endPublishWait}, in this page life only.
   *
   * @throws {OutboxEnqueueError} nothing was written; {@link MessageWrittenError} the rows are on disk.
   */
  enqueueTake: (
    take: OutboxEntry,
    sends: Array<{ entry: OutboxEntry; message: StoredMessage }>,
    opts?: { awaitsPublish?: boolean }
  ) => Promise<void>;
  /**
   * The publish step uploaded the file (15.5, D-onefile): written on the take row BEFORE the post is
   * created, so the chats keep that file however the post ends. The chat hold is placed by the take
   * before its first send; until then the raw take is kept, so a refused hold costs an upload, never
   * the take. A take whose sends are all gone, or that holds its own file, DECLINES - the post keeps
   * its file. A follower tab FORWARDS it to the leader, which writes take rows: the answer then is
   * the leader's, and only its acknowledgement says it was taken.
   */
  adoptPublishedUpload: (
    takeId: string,
    uploaded: PublishedReelUpload
  ) => Promise<ReelTakeAdoption>;
  /**
   * The publish step of `takeId` ended (posted, failed or cancelled): the take stops waiting for it.
   * The wait lives in the LEADER tab (only it writes take rows), so a follower forwards the end - after
   * the leader acknowledged an adoption this tab forwarded, never before it.
   */
  endPublishWait: (takeId: string) => void;
  /**
   * How far the take naming `messageId` reaches - read from the take row or its SENT-TAKE RECORD
   * (15.7) and the queue - for the bubble's "Annuler partout" / "Supprimer partout" (15.2, 15.7): its
   * sends still QUEUED and its sends that went and still STAND. Each is then ended through the ONE
   * message delete path (a queued one withdrawn, a sent one deleted for everyone), and the take
   * settles from its rows as they go. `null` for a message no take names (any other message, an
   * expired record) or a queue that cannot be read - an unknown is never drawn as "one conversation".
   */
  reelTakeReachOf: (messageId: string) => Promise<ReelTakeReach | null>;
  /**
   * D-delete-one: the sender deleted `messageId` for everyone. The take's record marks it, and when
   * no message citing the file is left (none queued, none sent and still standing), the file's chat
   * hold is released. A message no take names is ignored.
   */
  reelSendDeleted: (messageId: string) => Promise<void>;
}

/** What an adoption of the publish step's upload did (15.5): written, declined, or handed to the leader. */
export type ReelTakeAdoption = 'adopted' | 'declined' | 'forwarded';

/**
 * Result of attempting to flush a single entry. `uploading`: an attachment whose UPLOAD is running
 * or owed (WP-OFF-9) - it holds back only what depends on it, never the rest of its conversation.
 */
/** Redo passes after which a re-key still owed is reported (`redoOwedRekeys`), counted durably. */
const OWED_REKEY_WARN_AT = 5;

/**
 * `moved` is an entry the store now addresses to ANOTHER group (its DM was re-keyed): not sent from
 * this lane, and NOT settled - the message is still on its way, so its waiters stay for the lane of
 * the group it now belongs to. `gone` is the entry withdrawn for good.
 */
type FlushOutcome = 'sent' | 'retry' | 'error' | 'skip' | 'gone' | 'moved' | 'parked' | 'uploading';

/** What a finished upload left the flusher: the server ref to send, or the failure to classify. */
type SettledUpload =
  | { ok: true; media: NonNullable<OutboxEntry['media']> }
  | { ok: false; error: unknown };

/** One attachment's transfer, running OUTSIDE its conversation's lane (WP-OFF-9). */
interface UploadTask {
  /**
   * The conversations whose lanes wait on this transfer: the attachment's own, or - for a chat-reel
   * take (RC-13) - every conversation one of its sends is queued for.
   */
  conversationIds: string[];
  /** `null` while the transfer runs. */
  settled: SettledUpload | null;
  /**
   * The upload ended and its message's send has not been tried yet: that ONE attempt is due at once,
   * whatever backoff the upload attempts left on the row. Cleared when it is tried, so a send that
   * then fails takes the ladder like any message (review of #2061).
   */
  sendDue: boolean;
  /**
   * The quote the file answers, read from the FULL row when the transfer started. The lane meets the
   * entry again through the queue's slim read, which leaves a media row's payload (so its quote)
   * undecoded: without this the send, the row and the proto were all built with no `replyTo`.
   */
  replyTo?: OutboxEntry['replyTo'];
}

/**
 * How many attachments may be on the wire at once, across conversations. Separate from
 * {@link MAX_CONCURRENT_SENDS} since WP-OFF-9: an upload no longer holds a send slot, so a big file
 * never keeps a text from the wire. Two, not more: on a weak uplink every extra body only makes each
 * of them finish later.
 */
export const MAX_CONCURRENT_UPLOADS = 2;

/**
 * How many conversations may have a frame on the wire at once. Lanes (below) remove head-of-line
 * blocking between conversations; this bounds what they may cost a weak link: three concurrent POSTs
 * is enough that one stalled lane never freezes the rest, and few enough that a 50 kbit/s uplink is
 * not carved into slivers each of which then misses its deadline.
 */
export const MAX_CONCURRENT_SENDS = 3;

/**
 * How long an attachment may move no byte before its bubble says so (`stalled`). DISPLAY ONLY: the
 * transport's own guard (`DEFAULT_UPLOAD_IDLE_MS`) is what abandons the attempt, and this merely
 * tells the member sooner than that that nothing is moving and a retry is on offer.
 */
export const UPLOAD_STALL_HINT_MS = 10_000;

/**
 * Builds, from an uploaded attachment's ref, the proto to send and the real media envelope to
 * swap into the optimistic placeholder message. Shared by the DM/group queue and the salon
 * attachment send (`salonAttachmentSend.ts`), so an attachment is encoded ONE way whichever path
 * carries it.
 */
export function buildMediaMessage(
  entry: Pick<OutboxEntry, 'id' | 'sentAt'>,
  media: NonNullable<OutboxEntry['media']>,
  ref: NonNullable<NonNullable<OutboxEntry['media']>['uploadedRef']>,
  replyTo?: OutboxEntry['replyTo']
): { proto: Uint8Array; content: string } {
  // What the sender declared (a reel message's intent, length and expiry hint): empty for an
  // ordinary attachment, which therefore encodes exactly as before.
  const declaration = {
    ...(media.intent ? { intent: media.intent } : {}),
    ...(media.durationMs ? { durationMs: media.durationMs } : {}),
    ...(media.expiresAtMs ? { expiresAtMs: media.expiresAtMs } : {}),
  };
  const fullRef: MediaRef = {
    type: mediaKindToType(media.kind),
    mediaId: ref.mediaId,
    key: ref.key,
    iv: ref.iv,
    mimeType: media.mimeType,
    size: media.size,
    fileName: media.fileName,
    width: media.width,
    height: media.height,
    ...(media.placeholder ? { placeholder: media.placeholder } : {}),
    ...(media.voiceNote ? { voiceNote: true } : {}),
    ...(ref.encoding ? { encoding: ref.encoding } : {}),
    ...declaration,
    ...(media.loudness ? { loudness: media.loudness } : {}),
    ...(isMediaBatch(media) ? { batchId: media.batchId, batchCount: media.batchCount } : {}),
  };
  const proto = encodeAppMessage({
    ...mkMedia({
      kind: media.kind,
      mediaId: ref.mediaId,
      key: fromHex(ref.key),
      iv: fromHex(ref.iv),
      mimeType: media.mimeType,
      size: media.size,
      fileName: media.fileName ?? '',
      voiceNote: media.voiceNote ?? false,
      caption: media.caption,
      ...(media.width && media.height ? { width: media.width, height: media.height } : {}),
      ...mediaPlaceholderProtoField(media.placeholder),
      ...mediaEncodingProtoField(ref.encoding),
      ...mediaReelProtoFields(declaration),
      ...mediaLoudnessProtoField(media.loudness),
      ...mediaBatchProtoField(media),
      // THE MESSAGE THIS FILE ANSWERS, the same reference a text reply carries (a reply that gets
      // a photo attached stays a reply on both sides). Absent for an ordinary attachment.
      ...(replyTo
        ? { replyTo: { id: replyTo.id, senderId: replyTo.senderId, preview: replyTo.preview } }
        : {}),
    }),
    messageId: entry.id,
    sentAt: entry.sentAt,
  });
  return {
    proto,
    content: serializeEnvelope(
      mkMediaEnvelope(
        fullRef,
        media.caption,
        replyTo
          ? { id: replyTo.id, senderId: replyTo.senderId, content: replyTo.preview }
          : undefined
      )
    ),
  };
}

/**
 * Creates the outbox controller. The flusher re-encodes the proto against the current epoch at
 * send time (so epoch changes are transparent), is idempotent on the stable messageId (a re-send
 * after a crash is deduplicated by the receiver), and never sends into an unhealthy group.
 *
 * It has ONE flusher, `runFlush`, and every trigger - the five wired below and the three outside
 * this module - reaches it. Which they are and why the three outside cannot be folded in is on
 * {@link flushOutbox}.
 */
export function createOutbox(deps: OutboxDeps): OutboxController {
  const { conversations, storage, mlsService, deviceKey, log, canFlush } = deps;

  /**
   * ONE LANE PER CONVERSATION (WP-OFF-5). The flush used to await its entries one by one across the
   * whole queue, so one stalled POST - measured: no deadline, no limit - froze every message queued
   * behind it, in every conversation. Conversations share nothing a send needs (each group has its
   * own ratchet, and `runAsEpochSend` is per group), so each one drains in its own lane while a
   * stalled one holds only itself.
   *
   * ORDER IS PER CONVERSATION AND IT IS KEPT BY CONSTRUCTION: inside a lane the next entry is not
   * attempted until the previous one SENT (or is gone). An entry that must retry or is backing off
   * holds its successors, which the old loop did not - it attempted the later ones anyway, so a
   * failed message could be overtaken by the next one.
   *
   * ONE EXCEPTION, BY DESIGN (WP-OFF-9): an attachment whose UPLOAD runs or is owed does not hold its
   * successors - only what depends on it. Display order is the SERVER's acceptance time
   * (`messageOrder.ts`, owner 2026-10-31), so a text sent after the file and accepted before it is
   * drawn above it on every device - the author's included: until its send answers, the file sits
   * below every dated row, and it then takes its `receivedAt`.
   */
  /**
   * Ids whose last attempt failed for want of an ANSWER (a transport failure or a deadline), as
   * opposed to a refusal or a held group. Only those may skip their backoff when the link comes
   * back (WP-OFF-6): the ladder exists to keep a dead link from being hammered, and a link that has
   * just proven itself alive is no longer that. A refusal (`sender-not-active`, a group not yet
   * sendable) is a fact about the GROUP and no reconnect changes it, so those keep their clock.
   * In memory only, on purpose: after a reload the ladder is at most 60 s and the boot flush is
   * the trigger. An entry answered "not now" (502/503/504, `SendUnavailableError`) is held here too:
   * the server was not serving, and a reconnect is the best event there is that it serves again.
   */
  const transportHeld = new Set<string>();
  /**
   * Ids whose last attempt was HELD FOR THEIR GROUP (not sendable yet, or awaiting the Welcome of a
   * re-admission), with their conversation: the entries {@link OutboxController.resumeGroup} resumes
   * when that group becomes ready. In memory, like `transportHeld` and for the same reason.
   */
  const repairHeld = new Map<string, string>();
  /**
   * How many times each conversation was announced ready in this page life. Read at the gate and
   * again after a repair hold is written: a group that became ready BETWEEN the two - an external join
   * completed inside the `requestReAdd` this very attempt awaited, a Welcome processed meanwhile -
   * found nothing in `repairHeld` to resume, so the hold resumes itself. A count of events, not a clock.
   */
  const readyAnnouncements = new Map<string, number>();
  /**
   * Ids that were answered 403: parked, never re-posted by this controller. In memory on purpose -
   * a restart earns ONE more attempt per entry (bounded), and a sign-in builds a new controller.
   */
  const forbiddenParked = new Set<string>();
  /** Conversations already told (once) that the edge is blocking their sends. */
  const edgeNoticed = new Set<string>();
  /** The subset armed by a reconnect: each id skips its backoff ONCE, then is forgotten. */
  const resuming = new Set<string>();
  /**
   * Entries whose upload the GATEWAY blocked (a CrowdSec 403 ban page). A ban is time-limited and
   * says nothing about the file, so the entry is KEPT - never deleted, never auto-retried in a loop -
   * until the member taps retry (or deletes it). In memory by design: a reload makes ONE new attempt,
   * which re-parks it if the ban still stands.
   */
  const parked = new Set<string>();
  /**
   * Entries and takes whose preparation the APP LEAVING THE VIEW stopped
   * ({@link OutboxPrepareInterruptedError}), each also in `parked` so no pass prepares it out of
   * view. The edge that brings the app back in view resumes them, ONCE ({@link holdForView}). In
   * memory: a reload's first pass prepares the take again anyway.
   */
  const viewHeld = new Set<string>();
  /**
   * Entries adopted from the native mirror whose CLAIM did not land: the mirror still holds them as
   * native lines, which a background drain may send. Not sent from here until a mirror write that
   * holds them lands ({@link writeMirror}), so the server's messageId dedup is never what stands
   * between them and a double send. SHOWN FAILED, WITH ITS RETRY, which tries the claim again: a
   * conversation never sits "pending" on a claim that cannot land. Rebuilt from DURABLE state, never
   * carried across a reload: the mirror still names such a line as native, and the controller's
   * start pass ({@link claimAtStart}) reads it back and holds it before the first flush.
   */
  const unclaimed = new Set<string>();
  /** The moved entries of a re-key held in `unclaimed` until a mirror write that holds them lands. */
  const rekeyHeld = new Set<string>();
  /**
   * The groups whose entries this page is MOVING right now (`performRekey`, from before its storage
   * write until everything after it landed). A lane that read its entry under such a group does not
   * claim it - read synchronously, with no await before the claim, so it needs no lock and no wait.
   */
  const moving = new Map<string, number>();
  /**
   * Per old group: how many times a move's write has COMMITTED here, bumped by `performRekey` in the
   * continuation of that write, before any other await. A lane reads it before its store reads and
   * compares it after, synchronously, before `inFlight.add` (`flushOne`): a change means a move
   * committed in between, whatever order the store answered in. The proof, by cases on which
   * continuation runs first after the commit: the move's (the counter is bumped, the lane sees it and
   * answers `moved`) or the lane's (it claims, and the move's own check right after finds the id in
   * `inFlight` and keeps the re-key owed). A read that preceded the commit cannot dodge both.
   */
  const rekeyGeneration = new Map<string, number>();
  /**
   * Per old group: the moved entries a lane had ALREADY claimed (on the wire for the old group) when the
   * move committed. Carried to the redo, which must not close the re-key while any is still in flight.
   */
  const rekeyRacing = new Map<string, Set<string>>();
  /** The claims the mirror adoption keeps here ({@link adoptOrphanedMirrorEntries}). */
  const claims: MirrorClaims = {
    hold: (id) => unclaimed.add(id),
    release: (id) => unclaimed.delete(id),
  };
  /**
   * The controller's START PASS, run once before its first flush: the native lines are read back
   * (adopted, or held when the queue already has them) and the mirror is written, so nothing a
   * background drain may send is flushed from here unclaimed. Reset when it fails, so the next flush
   * runs it again.
   */
  let startPass: Promise<void> | null = null;
  /** The last claim pass queued ({@link claimNativeEntries}): every pass runs after it settles. */
  let claimChain: Promise<unknown> = Promise.resolve();
  /** Whether the member was told of the current run of failed start passes (once per run). */
  let unreachableTold = false;
  /**
   * Consecutive upload attempts per entry that ended with NO ANSWER (typed: a stall, an unanswered
   * body, a rejected `fetch`). At {@link UPLOAD_NO_ANSWER_ATTEMPTS} the entry is parked as `failed`.
   * In memory by design, like `parked`: a reload earns one more bounded round, and a manual retry,
   * a success or a cancel starts the count again.
   */
  const noAnswer = new Map<string, number>();
  /** The furthest an attempt of this entry has got, so only a NO-FURTHER attempt is counted. */
  const bestLoaded = new Map<string, number>();
  /**
   * The resumable session (RC-5) each entry's upload opened in THIS page life, by entry id - what a
   * withdrawal releases when the row's own record is missing (its write failed). The row's
   * `media.upload.uploadId` is the durable copy, read for an entry this page life never uploaded.
   */
  const openSessions = new Map<string, string>();
  /**
   * Consecutive ONLINE failures per attachment that are not a typed no-answer upload (see
   * {@link MAX_UNEXPECTED_ATTEMPTS}). In memory by design, like `noAnswer`: a reload, a manual retry
   * or a success starts the count again.
   */
  const unexpected = new Map<string, number>();
  /**
   * Texts parked on {@link MAX_CONSECUTIVE_SERVER_ERRORS}, so the accusing line is written once per
   * page life and a retry knows to reset the durable count. NOT the decision: that is the durable
   * `serverErrors`, so a retry taken in another tab un-parks the entry here too.
   */
  const serverFailed = new Set<string>();
  /** Parked entries met already terminal this page life, said in ONE line (`tellCarriedParked`). */
  const carriedParked = new Set<string>();
  let carriedTold = 0;
  const lanes = new Map<string, Promise<void>>();
  /** The callers of {@link OutboxController.awaitSettled}, by message id. */
  const settleWaiters = new Map<string, Array<(s: OutboxSettlement) => void>>();
  /** `runFlush` calls in progress, from their first line (before any lane is claimed). */
  let flushesRunning = 0;
  /** Conversations whose running lane must look at the queue once more (an enqueue or wake-up arrived). */
  const laneRerun = new Set<string>();
  let activeSends = 0;
  const sendWaiters: Array<() => void> = [];
  /**
   * THE UPLOAD OF AN ATTACHMENT RUNS OUTSIDE ITS LANE (WP-OFF-9). The lane used to await the whole
   * transfer inside `flushOne`, holding the conversation AND a send slot: a text written behind a
   * 13 MB file on a weak link waited minutes for it. Now the lane STARTS the transfer and moves on;
   * only the small MLS send of the media message, once the upload has ended, takes the lane. One task
   * per entry id (checked and set with no await between them), so a file is never on the wire twice.
   */
  const uploadTasks = new Map<string, UploadTask>();
  /**
   * Attachments known to still owe their upload. Read at the backoff skip, where the light queue read
   * cannot say it: an attachment backing off on its UPLOAD does not hold its successors, one backing
   * off on its MLS send does. In memory: after a reload an unknown entry holds them until it is due
   * (60 s at most), once.
   */
  const uploadOwed = new Set<string>();
  let activeUploads = 0;
  const uploadWaiters: Array<() => void> = [];
  /** Attachments queued for an upload slot, not yet on the wire: a retry has nothing to restart. */
  const slotWaiting = new Set<string>();
  /** The wake-up of a lane that waits for its conversation's uploads to end (deferred, no clock). */
  const laneWake = new Map<string, () => void>();
  let disposed = false;
  let backoffTimer: ReturnType<typeof setTimeout> | null = null;
  /** Set by `handOff`, lifted by `takeBack`: this process encrypts nothing meanwhile. */
  let handedOff = false;
  /** A flush or a lane was held by the hand-off: `takeBack` owes the queue a flush. */
  let heldByHandOff = false;
  /** The hold is said once per hand-off - every trigger meanwhile would repeat the same fact. */
  let saidHandOffHold = false;

  /** Whether the hand-off holds `what` now; said once per hand-off, and remembered for `takeBack`. */
  function heldForHandOff(what: string): boolean {
    if (!handedOff) return false;
    heldByHandOff = true;
    if (!saidHandOffHold) {
      saidHandOffHold = true;
      log(
        `[OUTBOX] ${what} held - the MLS state is handed to the background engines until the return reloads it; the queue is kept (said once per hand-off).`
      );
    }
    return true;
  }

  /**
   * The ONE wait on the tab election, shared by every flush that arrives while it is undecided.
   *
   * BOOT REQUESTS MANY FLUSHES AND THERE IS ONLY ONE ELECTION. Each recovering conversation, each
   * enqueue and each wake-up calls `runFlush`, so on a device coming up with twenty-odd groups,
   * twenty of them landed on `getTabLeadership() === 'undecided'` and each awaited the election on
   * its own. Measured on HEAL-REVOKE-5, 2026-08-29: ONE `Flush deferred` line (identical, so the
   * dedup key folded it) and TWENTY `Leadership decided as leader after N ms` lines inside one
   * second, each carrying its own start offset - 6017 ms down to 3871 ms. The flush itself already
   * coalesces through the per-conversation lanes, but only AFTER this gate, so the coalescing could not
   * reach the waiting.
   *
   * NOT A CORRECTNESS FIX AND THAT IS THE POINT. Every waiter resumed and no message was lost; what
   * twenty lines cost is the reader, and a line its reader learns to skip is the one that hides the
   * next defect. One election is one event, so it is logged once and waited on once.
   *
   * IT IS NEVER RESET, BECAUSE THE ELECTION DOES NOT REOPEN. Once decided, the guard below returns
   * before this is read at all, so a stale promise cannot be awaited by a later flush.
   */
  let theElection: Promise<void> | null = null;

  /**
   * Whether this controller already said it hands its flushes to the leader. A follower asks on
   * every trigger (each enqueue, wake-up, reconnect), and the line said so on each one - twenty
   * identical lines in three minutes in the owner's log of 2026-11-10, hiding the one that mattered
   * (no `Flush requested by a follower tab` answered any of them). The fact is the ROLE, which
   * changes only through a reload, so it is said once per controller; each queued entry has its own
   * `Queued` line.
   */
  let saidFollowerHandsOver = false;

  /**
   * Ids withdrawn by `cancelPending` that a flush already running may still be holding.
   *
   * The durable row is deleted by the cancellation itself, which is what stops every FUTURE flush -
   * this set stops the CURRENT one, whose loop is walking a snapshot of the queue read before the
   * user pressed delete. Entries leave it as they are dropped, and it is bounded by the queue.
   *
   * Keyed to WHY it was withdrawn, because a send that then fails means a different thing for each:
   * see {@link WithdrawReason} and the failure branch at the top of `settleFailure`.
   */
  const cancelled = new Map<string, WithdrawReason>();

  /**
   * Conversations whose exit is draining them right now ({@link OutboxController.drainForExit}). A
   * lane of one of these does not wait for an upload to end: the exit is waiting on the lane, and an
   * attachment still uploading is what the drain then reports as lost.
   */
  const exiting = new Set<string>();

  /**
   * The ids inside `mlsService.sendMessage` right now.
   *
   * A cancellation is only a cancellation if it arrives before the frame does; past this point the
   * peers are getting the message whatever the queue says, and saying so is what lets the caller
   * fall back to a `delete_message` event instead of silently losing the delete.
   *
   * A SET, BECAUSE UP TO {@link MAX_CONCURRENT_SENDS} LANES SEND AT ONCE. It was one id, which the
   * last lane to start overwrote: a message deleted while it was on the wire in ANOTHER lane was
   * answered "never sent", and no `delete_message` went out - the peers kept it (review of #1887).
   */
  const inFlight = new Set<string>();

  /**
   * The transfer of each queued attachment that is being uploaded right now, by message id. It is
   * what lets a bubble's cancel and retry reach a request already on the wire: withdrawing the row
   * alone would leave a 13 MB body leaving a weak uplink for a message nobody wants any more.
   * Reasons: `'cancel'` (the member withdrew it) and `'retry'` (try again now, skip the backoff).
   */
  const uploads = new Map<string, AbortController>();

  /**
   * THE CHAT-REEL TAKES (RC-13), in memory - every one a VIEW of durable rows, rebuilt from them by
   * `noteTake` on each flush, never a fact of its own: what a take's liveness reads is the queue.
   * - `sendsOfTake`: a take's sends still queued, so the take's progress is drawn on every bubble
   *   that carries its file (`viewIdsOf`);
   * - `takeOfSend`: the reverse, so a send's Retry reaches its take while the file is not there;
   * - `takeUploads`: the file a take's upload produced in this page life, with its description;
   * - `takeWithdrawn`: takes withdrawn in this page life, so a transfer that ends afterwards gives
   *   its file back instead of handing it on (never pruned: bounded by the takes of one session).
   */
  const sendsOfTake = new Map<string, Set<string>>();
  const takeOfSend = new Map<string, string>();
  /** A take's send -> the conversation it was queued for, so its status lands on that thread's row only. */
  const sendConversation = new Map<string, string>();
  /**
   * Takes whose failure the member was told of in this page life: a take's own verdict ends each of
   * its sends, and is said ONCE (`tellReelSendFailed`). A toast lives as long as the page, and so
   * does this.
   */
  const takeFailureSaid = new Set<string>();
  const takeUploads = new Map<string, NonNullable<OutboxEntry['media']>>();
  const takeWithdrawn = new Set<string>();
  /**
   * Takes whose CanaReels publish step is alive in THIS page life (15.5): each waits for it to adopt
   * the post's upload or to end. In memory ON PURPOSE - after a relaunch nothing will adopt anything,
   * and the take uploads its own.
   */
  const publishing = new Set<string>();
  /**
   * Takes whose chat hold on an adopted upload is IN FLIGHT: like a running transfer, it may yet
   * produce a file, so a withdrawal meanwhile keeps the row (`releasing`) for that file's release.
   */
  const adopting = new Set<string>();
  /**
   * The `releasing` write of a take withdrawn while its transfer ran, when that write FAILED (L1): the
   * patch is kept so the take drive writes it again, under the lock, from the row re-read there.
   */
  const releasingOwed = new Map<string, Partial<OutboxEntry>>();
  /**
   * Publish-step uploads this FOLLOWER tab forwarded to the leader and the leader has not yet
   * acknowledged (L2). Read when the publish step ends: still here, the leader never took it.
   */
  const adoptionsForwarded = new Set<string>();
  /**
   * Ends of a publish wait this FOLLOWER owes the leader, held until the leader acknowledged the
   * adoption it forwarded first: forwarded before it, the leader could end the wait while the
   * adoption is still being written, and the take would upload a second file.
   */
  const endWaitsOwed = new Set<string>();
  /** The leader kept its take records in this page life (`maintainTakeRecords`, once). */
  let takeRecordsMaintained = false;
  /** The one writer per take row at a time: its sends settle, are marked sent or deleted, in turn. */
  const takeLocks = new Map<string, Promise<void>>();
  /** A take drive is running; `takesRerun` asks it for one more pass (an event arrived meanwhile). */
  let takesDriving = false;
  let takesRerun = false;

  /** The bubbles a progress or a status of `id` is drawn on: a take's live sends, or `id` itself. */
  function viewIdsOf(id: string): string[] {
    const sends = sendsOfTake.get(id);
    return sends ? [...sends] : [id];
  }

  /** {@link patchUploadView} on every bubble of `id` ({@link viewIdsOf}). */
  function patchUpload(id: string, patch: Parameters<typeof patchUploadView>[1]): void {
    for (const view of viewIdsOf(id)) patchUploadView(view, patch);
  }

  /**
   * WHAT THE BUBBLE SAYS HAS GONE (2026-11-16): the iPhone's 13 MB send read 50 %, then 6 %, because
   * every attempt reported from zero.
   * - A RESUMABLE SESSION (the report carries `committed`) never goes backwards: the figure is the
   *   furthest point any attempt of this page life reached for the same body, and the next attempt
   *   reports from the server's committed bytes. What it may show above them is only the part(s)
   *   that were in flight when an attempt ended, until the next attempt passes them - a pause of the
   *   bar, never a drop. After a reload there is no view, and the first figure is the server's.
   * - A ONE-SHOT REQUEST (no `committed`) keeps nothing on a failure, so its figure is the current
   *   attempt's bytes and a restart shows from zero: the bar never claims bytes no server kept.
   * A different `total` (another body) starts again.
   */
  function advanceUpload(id: string, progress: UploadProgress): void {
    const { loaded, total, committed } = progress;
    for (const view of viewIdsOf(id)) {
      const prev = viewOfUpload(view);
      const floor = committed !== undefined && prev && prev.total === total ? prev.loaded : 0;
      patchUploadView(view, { phase: 'uploading', loaded: Math.max(floor, loaded), total });
    }
  }

  /** {@link clearUploadView} on every bubble of `id` ({@link viewIdsOf}). */
  function clearUpload(id: string): void {
    for (const view of viewIdsOf(id)) clearUploadView(view);
  }

  /**
   * Read the queue. A failure here is indistinguishable from an empty queue to every caller, so
   * it is the one place a queued message can vanish without a trace - hence the log.
   */
  async function readQueue(where: string): Promise<OutboxEntry[]> {
    if (!storage) return [];
    return storage.getOutboxQueue(deviceKey()).catch((e) => {
      log(`[OUTBOX] ${where}: reading the queue failed, treating it as empty: ${String(e)}`);
      return [] as OutboxEntry[];
    });
  }

  /**
   * Writes the page's lines of the native mirror from `queue` ({@link syncOutboxMirror}, which logs
   * its own failure and never rejects). A write that lands CLAIMS every unclaimed entry it holds,
   * and the flusher is raised for them.
   */
  async function writeMirror(queue: OutboxEntry[]): Promise<boolean> {
    const landed = await syncOutboxMirror(queue);
    // A WRITE THAT LANDS MAKES EVERY LINE IT HOLDS THE PAGE'S: an adopted entry is no longer one a
    // background drain may send, so its durable mark goes - before the claim raises a flush, so a
    // start pass failing meanwhile never holds it again ({@link holdAdoptedEntries}).
    if (landed && storage) {
      for (const entry of queue.filter((e) => e.adoptedFromMirror)) {
        await storage
          .updateOutboxEntry(entry.id, { adoptedFromMirror: undefined }, deviceKey())
          .catch((e) =>
            log(
              `[OUTBOX] ${entry.id.slice(0, 8)}… claimed, its adopted mark not cleared (held again only by a failed start pass): ${String(e)}`
            )
          );
      }
    }
    if (landed && unclaimed.size > 0) {
      const claimed = queue.filter((e) => unclaimed.delete(e.id));
      if (claimed.length > 0) {
        log(
          `[OUTBOX] ${claimed.length} adopted native entr${claimed.length === 1 ? 'y' : 'ies'} claimed - pending again, flushing`
        );
        // Drawn failed while unclaimed ({@link applyPendingStatuses}); a text the native drain
        // marked unsendable keeps its own failure, which its durable count says.
        for (const entry of claimed) {
          if (isServerFailureTerminal(entry)) continue;
          clearUpload(entry.id);
          patchStatus(entry.id, 'pending', entry.conversationId);
        }
        runFlush();
      }
    }
    return landed;
  }

  /**
   * Claims native mirror lines on the active queue: adopts what the queue lacks, holds what it has
   * while the mirror still names it native, and writes the mirror (`always`) or only when a hold or
   * a line found already sent asks for one. Unclaimed entries are drawn failed, with their Retry.
   */
  function claimNativeEntries(always: boolean): Promise<string[]> {
    // ONE PASS AT A TIME (review of #3969, P1). Two passes that both read the mirror and the queue
    // before either wrote would both adopt the same line - the second re-inserting an entry the
    // flush had sent and deleted in between, so it went twice. Chained, each pass reads what the
    // one before it wrote: the queue it filled and the mirror it claimed. A failed pass releases
    // the chain, and its caller still sees the failure.
    const run = claimChain.then(
      () => claimNativeEntriesNow(always),
      () => claimNativeEntriesNow(always)
    );
    claimChain = run.catch(() => undefined);
    return run;
  }

  async function claimNativeEntriesNow(always: boolean): Promise<string[]> {
    if (!storage) return [];
    const adopted = await adoptOrphanedMirrorEntries(storage, deviceKey(), deps.userId, claims);
    // A claim an earlier pass failed is tried again here, adoption or not - and a line found
    // already sent is dropped from the mirror now, before the page leaves the front.
    if (!always && unclaimed.size === 0 && !mirrorHoldsSentLines()) return adopted;
    // THE CLAIM: the mirror's next lines name them as the page's, so the background drain no longer
    // reads them as its own. Until it lands they are NOT sent from here (`unclaimed`): a failed
    // claim leaves them native lines a drain may send, and the server's dedup must never be what
    // prevents the second send. The write that lands raises the flush (`writeMirror`).
    if (!(await refreshMirror()) && unclaimed.size > 0) {
      console.error(
        `[OUTBOX] ${unclaimed.size} native entr${unclaimed.size === 1 ? 'y' : 'ies'} NOT claimed in the mirror - shown failed, Retry claims again`
      );
    }
    // On screen, pending - or failed with its Retry: unclaimed, or marked unsendable natively.
    await controller.applyPendingStatuses();
    return adopted;
  }

  /**
   * After a failed start pass: holds every queued entry adopted from the mirror ({@link unclaimed}),
   * draws it failed with its Retry, and tells the member once per run of failures.
   */
  async function holdAdoptedEntries(side: MirrorAdoptionSide): Promise<void> {
    const adopted = (await readQueue('start pass failed')).filter((e) => e.adoptedFromMirror);
    for (const entry of adopted) unclaimed.add(entry.id);
    if (!unreachableTold) {
      unreachableTold = true;
      reportNativeQueueUnreachable(adopted.length, side);
    }
    if (adopted.length > 0) await controller.applyPendingStatuses();
  }

  /** {@link startPass}, started by the first flush and awaited by every flush until it settles. */
  function claimAtStart(): Promise<void> {
    if (!startPass) {
      if (!isTauriRuntime()) startPass = Promise.resolve();
      else {
        log('[OUTBOX] start pass: the native mirror is read back and claimed before any flush');
        startPass = claimNativeEntries(true).then((adopted) => {
          log(`[OUTBOX] start pass done: ${adopted.length} adopted, ${unclaimed.size} unclaimed`);
        });
      }
    }
    return startPass;
  }

  /** Rewrite the native background-send mirror from the current queue (Tauri only; best-effort). */
  async function refreshMirror(): Promise<boolean> {
    if (!storage) return true;
    return writeMirror(await readQueue('mirror refresh'));
  }

  /**
   * Forgets the `cancelled` ids whose row is gone, once NO lane is running. A lane walks a snapshot
   * of the queue, so an id may only be dropped when no snapshot can still hold it - and with no lane
   * running there is none. Without this the set kept one id per withdrawal for the session (every
   * superseded read watermark), copied into every tab by `outbox_entry_cancelled`.
   */
  function pruneCancelled(queued: OutboxEntry[]): void {
    if (lanes.size > 0 || cancelled.size === 0) return;
    const present = new Set(queued.map((e) => e.id));
    let forgotten = 0;
    for (const id of cancelled.keys()) {
      if (!present.has(id) && !inFlight.has(id)) {
        cancelled.delete(id);
        forgotten++;
      }
    }
    if (forgotten > 0) {
      log(`[OUTBOX] forgot ${forgotten} withdrawn id(s) whose row is gone and no lane holds`);
    }
  }

  /**
   * THE RETRY IS BOUND TO THE CONDITION THAT BLOCKED IT, not to an event that merely precedes it.
   *
   * `runFlush` refuses on `connectivity.isOffline`, which is `!isOnline || !serverReachable` - two
   * facts, restored by two different events at two different times. This used to retry on the raw
   * `window.online` event, which restores only the FIRST of them: `serverReachable` is deliberately
   * left alone there, because a browser regaining a link says nothing about the backend, and only
   * the next successful call can say. So the retry fired while the guard was still shut, was
   * refused, and the event that actually opened the guard - `notifyServerReachable` - reached
   * nobody here.
   *
   * Measured on production 2026-08-14 (MSG-10, WP-OUTBOX-1). A message queued offline at 14:25:38;
   * the browser reported online at 14:25:41.295 and this listener ran and was refused, because
   * `serverReachable` did not come back until 14:25:51.233 - ten seconds later, on a different
   * event. Nothing retried after that. The message left at **14:28:49**, three minutes and eleven
   * seconds after the link returned, and only because an unrelated socket close forced a reconnect
   * that happened to flush. The socket had been alive and delivering the whole time, which is what
   * makes this the outbox's fault and nobody else's.
   *
   * `connectivity.onReconnect` is the seam that means exactly "the condition that blocked you has
   * cleared". It fires once per episode, from `notifyServerReachable`, on the first answer after
   * an unreachable spell or an `online` hint (the hint itself emits nothing) - so it strictly supersedes the listener it replaces rather than adding
   * a second one. Listeners here must stay idempotent and cheap: a flapping link fires it often,
   * and `runFlush` already collapses re-entry through the per-conversation lanes.
   */
  const onVisible = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') runFlush();
  };
  const unsubscribeReconnect = connectivity.onReconnect(() => {
    // THE RESUME IS PROMPT, AND IDEMPOTENT BECAUSE OF DURABLE STATE, NEVER A CLOCK (WP-OFF-6): an
    // entry leaves the queue only after the server answered 2xx, and one lane per conversation means
    // no entry is ever on the wire twice at once, so skipping a backoff can at worst re-send a frame
    // whose answer was lost - which the receiver deduplicates on the inner `messageId`, exactly as
    // for any retry. Nothing here waits for a timer to expire.
    for (const id of transportHeld) {
      resuming.add(id);
      // The link is back: the stale "waiting for the connection" (or, on a text, "for the server",
      // an entry answered "not now", held here too) is false from now on, the entry is simply next
      // in line until its attempt starts and says `preparing`.
      if (viewOfUpload(id)?.phase === 'waiting') patchUpload(id, { phase: 'queued' });
      clearTextWait(id);
    }
    transportHeld.clear();
    runFlush();
  });
  if (typeof window !== 'undefined') {
    document.addEventListener('visibilitychange', onVisible);
  }
  const unsubscribeView = onAppViewChange((inView) => {
    if (inView) resumeViewHeld();
  });

  // A NATIVE LINE LEFT FOR WANT OF ITS CONVERSATION'S ROW IS ADOPTED BY THAT ROW'S WRITE (review of
  // #3969, S2) - a Welcome, a discovery, a restore - not at the next return to the front, which may
  // be hours away. Chained behind any pass running (`claimNativeEntries`); a map scan per row
  // written otherwise.
  const unsubscribeConversationStored = onConversationStored((conversationId) => {
    if (disposed || !nativeLinesWaitFor(conversationId)) return;
    log(
      `[OUTBOX] ${conversationId.slice(0, 8)}… is stored now - the native line(s) waiting for it are adopted`
    );
    void claimNativeEntries(false).catch((e: unknown) =>
      log(
        `[OUTBOX] adoption on the row of ${conversationId.slice(0, 8)}… failed - the next pass adopts: ${String(e)}`
      )
    );
  });

  // THE GROUP'S IDENTITY CHANGING IS ANNOUNCED BY ITS WRITER (`groupFollowers.ts`): a DM re-keyed
  // moves its entries, a conversation removed withdraws them - never inferred from an absence.
  const unsubscribeGroupFollower = registerGroupFollower({
    rekeyed: followRekey,
    removed: withdrawQueuedGroup,
  });

  // Cross-tab half of the leader gate: the leader drains on a follower's behalf, and the follower
  // settles the echo it is still showing as `pending` once the leader reports the send.
  const onTabOutboxEvent = (event: TabOutboxEvent): void => {
    if (event.type === 'outbox_flush_request') {
      if (!getIsTabLeader()) return;
      log('[OUTBOX] Flush requested by a follower tab.');
      runFlush();
      return;
    }
    // A FOLLOWER'S WRITE TO A TAKE ROW (RC-13), done here: only the leader writes take rows.
    if (event.type === 'outbox_reel_send_deleted' || event.type === 'outbox_reel_take_adopt') {
      if (!getIsTabLeader()) return;
      log(`[OUTBOX] ${event.type} forwarded by a follower tab - written here`);
      void (
        event.type === 'outbox_reel_send_deleted'
          ? reelSendDeletedHere(event.messageId)
          : adoptPublishedUploadHere(event.takeId, event.uploaded)
              .catch((e: unknown) =>
                // ACKNOWLEDGED ANYWAY: the follower holds the end of the wait behind this ack, and
                // the take, told its wait ended, uploads its own file - never a wait for ever.
                console.error(
                  `[OUTBOX] take ${event.takeId.slice(0, 8)}… a forwarded adoption FAILED - acknowledged, the take uploads its own:`,
                  e
                )
              )
              .then(() => acknowledgeReelTakeAdoption(event.takeId))
      ).catch((e: unknown) =>
        log(`[OUTBOX] ${event.type} forwarded by a follower tab FAILED: ${String(e)}`)
      );
      return;
    }
    // THE LEADER TOOK THIS TAB'S FORWARDED ADOPTION (L2): nothing is owed any more.
    if (event.type === 'outbox_reel_take_adopt_ack') {
      if (adoptionsForwarded.delete(event.takeId)) {
        log(
          `[OUTBOX] take ${event.takeId.slice(0, 8)}… its forwarded adoption was taken by the leader`
        );
      }
      // THE END OF THE WAIT HELD BEHIND THAT ADOPTION goes now, in the order the leader needs.
      if (endWaitsOwed.delete(event.takeId)) forwardEndPublishWait(event.takeId);
      return;
    }
    // A FOLLOWER'S END OF A PUBLISH WAIT: the wait lives here, in the leader.
    if (event.type === 'outbox_reel_take_end_wait') {
      if (!getIsTabLeader()) return;
      log(`[OUTBOX] take ${event.takeId.slice(0, 8)}… its publish wait ended by a follower tab`);
      endPublishWaitHere(event.takeId);
      return;
    }
    // Not leader-gated, and deliberately ahead of the one that is: the tab that must forget a
    // withdrawn entry is whichever one is draining, which is exactly the leader.
    if (event.type === 'outbox_entry_cancelled') {
      // A FOLLOWER NEVER FLUSHES, so it holds no snapshot to keep the id out of, and an id kept
      // here would only grow the set for the session. An undecided tab keeps it: it may be the
      // leader, and it reads its first snapshot only once the election is over.
      if (getTabLeadership() === 'follower') return;
      cancelled.set(event.messageId, 'other-tab');
      log(
        `[OUTBOX] ${event.messageId.slice(0, 8)}… cancelled by another tab - it will not be sent.`
      );
      return;
    }
    if (getIsTabLeader()) return;
    if (event.type === 'outbox_entry_retired') {
      // ONLY A MESSAGE THIS TAB HOLDS: a reason for any other would sit in the map for the session,
      // and the row, when it loads, reads its own reason from the store anyway.
      if (!findMessage(event.messageId, event.conversationId)) {
        log(
          `[OUTBOX] ${event.messageId.slice(0, 8)}… retired unsent in the leader tab (${event.reason}) - not held here, nothing to draw`
        );
        return;
      }
      log(
        `[OUTBOX] ${event.messageId.slice(0, 8)}… retired unsent in the leader tab (${event.reason}) - shown failed here`
      );
      setUnsentReason(event.messageId, event.reason);
      patchStatus(event.messageId, 'error', event.conversationId);
      return;
    }
    if (event.type === 'outbox_entry_failed') {
      log(
        `[OUTBOX] ${event.messageId.slice(0, 8)}… failed on 5xx in the leader tab - shown failed here`
      );
      showServerFailure(event.messageId, event.serverErrors, event.conversationId);
      return;
    }
    // The server time FIRST, then the status: a row that left the "awaiting its server time" tier
    // with no time would be placed at its `sentAt` for the length of one render.
    if (typeof event.receivedAt === 'number')
      patchServerTimestamp(event.messageId, event.receivedAt, event.conversationId);
    patchStatus(event.messageId, 'sent', event.conversationId);
    // A text this tab showed failed (and then retried elsewhere) keeps no `failed` view once sent.
    clearUpload(event.messageId);
    if (event.content) updateMessageContent(event.messageId, event.content, event.conversationId);
  };
  const unsubscribeTabOutbox = subscribeTabOutboxEvents(onTabOutboxEvent);

  /**
   * Locates a message in ITS OWN conversation: the one it was queued for, followed through a re-key
   * ({@link movedKeyOf}) - never by id across all of them. A message id travels to peers, so a peer
   * can post the same id in another conversation that comes first in the map, and a status, a
   * server time or a content written there would land on THEIR row while ours stayed pending.
   *
   * `requireOwn` (default): only a row this account authored is ours to patch; the quote preview
   * passes `false`, a quoted message being anyone's. With no conversation the lookup answers `null`
   * and says so at the level that accuses: the caller failed to carry the key, and a global search
   * would hide that.
   */
  function findMessage(
    messageId: string,
    conversationId: string | undefined,
    requireOwn = true
  ): { key: string; convo: Conversation; idx: number } | null {
    if (!conversationId) {
      console.warn(
        `[OUTBOX] ${messageId.slice(0, 8)}… looked up with no conversation key - nothing is patched (no search across conversations)`
      );
      return null;
    }
    // THE MAP KEY IS THE ROW'S `id` (chat.md, "One key per conversation"): the key the thread was
    // queued under, or the one a re-key moved it to - no other form of it exists to try.
    // An EXISTING own row wins over a recorded move (as `homeOfRows` does): a move is only for a key
    // that no longer has a row.
    const key = conversations.has(conversationId)
      ? conversationId
      : (movedKeyOf(conversationId) ?? conversationId);
    const convo = conversations.get(key);
    if (!convo) return null;
    const idx = convo.messages.findIndex((m) => m.id === messageId && (!requireOwn || m.isOwn));
    return idx === -1 ? null : { key, convo, idx };
  }

  /**
   * Patch a message's status in the reactive map (in-memory; status is derived, not persisted).
   *
   * MOVED, NOT ONLY PATCHED: an own row without a server time is ordered BELOW every dated row while
   * it is unsent (`awaitsServerTime`), so a status change can change its place (`messageOrder.ts`).
   */
  function patchStatus(
    messageId: string,
    status: ChatMessage['status'],
    conversationId: string | undefined
  ): void {
    // A take (RC-13) is no message: its status is its live sends'.
    const sends = sendsOfTake.get(messageId);
    if (sends) {
      for (const send of sends) patchStatus(send, status, sendConversation.get(send));
      return;
    }
    const found = findMessage(messageId, conversationId);
    if (!found) return;
    if (found.convo.messages[found.idx].status === status) return;
    const messages = replaceMessageOrdered(found.convo.messages, found.idx, {
      ...found.convo.messages[found.idx],
      status,
    });
    conversations.set(found.key, { ...found.convo, messages });
  }

  /**
   * Writes `reason` on the stored row of `messageId` and READS IT BACK. `updateMessage` writes
   * nothing, and says nothing, for a row that is absent or undecryptable - so "it did not throw" is
   * not "it is on disk", and only the read-back answers that (re-review of #2874). Every way it can
   * fail is logged: a reload will then draw the file as never completed.
   */
  async function persistUnsentReason(
    conversationId: string,
    messageId: string,
    reason: UnsentReason
  ): Promise<void> {
    const lost = (why: string) =>
      log(
        `[OUTBOX] ${messageId.slice(0, 8)}… unsent reason ${reason} NOT persisted (${why}) - a reload will show the file as never completed`
      );
    if (!storage) {
      lost('no storage');
      return;
    }
    try {
      await storage.updateMessage(conversationId, messageId, { unsentReason: reason }, deviceKey());
      const back = await storage.getMessage(conversationId, messageId, deviceKey());
      if (!back) lost('its row is absent or undecryptable');
      else if (back.unsentReason !== reason) lost('the row read back does not carry it');
    } catch (e) {
      lost(String(e).slice(0, 120));
    }
  }

  /**
   * See {@link OutboxController.storedUnsentReason}. The bubble knows only its own message's id, so
   * the row is the one THIS ACCOUNT authored under it (`ownStoredMessage`).
   */
  async function storedUnsentReason(messageId: string): Promise<UnsentReason | null> {
    if (!storage) return null;
    try {
      return (
        (await ownStoredMessage(storage, messageId, deps.userId, deviceKey()))?.unsentReason ?? null
      );
    } catch (e) {
      log(
        `[OUTBOX] storedUnsentReason ${messageId.slice(0, 8)}…: reading the row failed: ${String(e)}`
      );
      return null;
    }
  }

  /** See {@link OutboxController.hasEntry}. */
  async function hasEntry(messageId: string): Promise<boolean | null> {
    if (!storage) return null;
    try {
      return (await storage.getOutboxQueue(deviceKey())).some((e) => e.id === messageId);
    } catch (e) {
      log(`[OUTBOX] hasEntry ${messageId.slice(0, 8)}…: reading the queue failed: ${String(e)}`);
      return null;
    }
  }

  /** Resolves every caller waiting on `messageId` with `settlement`; a second settle is a no-op. */
  function settle(messageId: string, settlement: OutboxSettlement): void {
    const waiters = settleWaiters.get(messageId);
    if (!waiters) return;
    settleWaiters.delete(messageId);
    log(`[OUTBOX] ${messageId.slice(0, 8)}… settled for its waiter(s): ${settlement}`);
    for (const resolve of waiters) resolve(settlement);
  }

  /** What one attempt's outcome means to a waiter. */
  function settlementOf(outcome: FlushOutcome): OutboxSettlement {
    if (outcome === 'sent') return 'sent';
    // Out of the queue for good (failed, withdrawn) or parked for the member: a row the page shows.
    if (outcome === 'error' || outcome === 'gone' || outcome === 'parked') return 'failed';
    return 'pending';
  }

  /**
   * NOTHING LEFT RUNNING CAN MOVE THEM: every waiter still unsettled is answered `pending`. Called
   * when a flush ends and when a waiter arrives - never on a timer - and a no-op while any flush or
   * lane still runs, since that one may yet settle them.
   */
  function releaseUnsettled(why: string): void {
    if (flushesRunning > 0 || lanes.size > 0 || settleWaiters.size === 0) return;
    for (const messageId of settleWaiters.keys()) {
      log(`[OUTBOX] ${messageId.slice(0, 8)}… still queued and ${why} - answered pending`);
      settle(messageId, 'pending');
    }
  }

  /** What a message out of the queue became, read from its row: sent, else failed. */
  function settlementOfRow(messageId: string, conversationId: string): OutboxSettlement {
    const found = findMessage(messageId, conversationId);
    const status = found ? found.convo.messages[found.idx].status : undefined;
    return status === 'pending' || status === 'sending'
      ? 'pending'
      : status === 'error' || !found
        ? 'failed'
        : 'sent';
  }

  /**
   * Record the server's receive time on a sent message in the reactive map; `persistSent` writes it.
   *
   * THE ROW TAKES ITS PLACE HERE: until now it sat below every dated row, and from now it is ordered
   * by this time on every device - above a peer's message the server accepted after it, below one it
   * accepted before (`messageOrder.ts`, owner 2026-10-31).
   */
  function patchServerTimestamp(
    messageId: string,
    serverTimestamp: number,
    conversationId: string | undefined
  ): void {
    noteServerTime(deps.userId, serverTimestamp);
    const found = findMessage(messageId, conversationId);
    if (!found) return;
    const messages = replaceMessageOrdered(found.convo.messages, found.idx, {
      ...found.convo.messages[found.idx],
      serverTimestamp,
    });
    conversations.set(found.key, { ...found.convo, messages });
  }

  /**
   * Persist the sent message to the encrypted messages store under the live conversation key, with
   * THIS DEVICE'S OWN SIGNATURE on what it just sent (`own`): the message's proof for a message, the
   * edit's or the deletion's for a control frame, the reaction's on the reaction it set - so a
   * history bundle this device writes later proves its own words too. The send is addressed to the
   * conversation its entry names (`terminalId` is `entry.conversationId`), which is where its row
   * was written at the tap: a thread re-keyed since is the Welcome's and the boot merge's move
   * (`moveMessages`), never this one's.
   */
  async function persistSent(
    liveConvId: string,
    messageId: string,
    own?: { body: Uint8Array; proof: Uint8Array; control: boolean }
  ): Promise<void> {
    if (!storage) return;
    const found = findMessage(messageId, liveConvId);
    if (!found) return;
    const m = found.convo.messages[found.idx];
    // What THIS send adds to the row: this device's own signature, in the field the frame proves.
    const own_: StoredMessagePatch = {};
    let reactionSigned: ((list: StoredMessage['reactions']) => StoredMessage['reactions']) | null =
      null;
    if (own) {
      const mine = recordOwnAuthorship(own.body, own.proof, liveConvId);
      if (!own.control) {
        own_.authorship = mine;
      } else {
        const frame = decodeAppMessage(own.body);
        const event = frame?.system?.event;
        if (event === 'edit_message') own_.editProof = mine;
        else if (event === 'delete_message') {
          // The original bytes go with the message; only the author's signed tombstone stays.
          own_.deleteProof = mine;
          own_.authorship = null;
          own_.editProof = null;
        } else if (frame?.reaction) {
          const r = frame.reaction;
          reactionSigned = (list) =>
            list?.map((x) =>
              canonicalUserId(x.userId) === canonicalUserId(deps.userId) &&
              x.emoji === r.emoji &&
              (x.at ?? 0) === Number(r.at ?? 0)
                ? { ...x, proof: mine }
                : x
            );
        }
      }
    }
    // THE ROW UNDER `liveConvId` TAKES THIS SEND BY COMPARE-AND-SET: the content the send settled
    // (a queued attachment's real envelope) unless the row is a tombstone, the server's time, and
    // the signature above - folded onto the row as it stands, so a reaction or a deletion stored
    // since the send began is kept, never written over from the copy on screen.
    const foldSend = () =>
      storage.mergeMessages(
        liveConvId,
        [messageId],
        (current) =>
          mergeStoredMessage(current, {
            ...(current.isDeleted ? {} : { content: sentRowContent(m, current) }),
            ...(m.serverTimestamp !== undefined ? { serverTimestamp: m.serverTimestamp } : {}),
            ...own_,
            ...(reactionSigned ? { reactions: reactionSigned(current.reactions) } : {}),
          }),
        deviceKey()
      );
    try {
      if ((await foldSend()).has(messageId)) return;
    } catch (e) {
      log(`[OUTBOX] Persist sent ${messageId.slice(0, 8)}… failed: ${String(e)}`);
      return;
    }
    // NO ROW UNDER `liveConvId`: the one whole-row write left here, built from the copy on screen and this send's own signature - all the sending device
    // holds of its own message; said, because it is rare.
    log(
      `[OUTBOX] ${messageId.slice(0, 8)}… has no stored row under ${liveConvId.slice(0, 8)}… - written there whole`
    );
    const proofs = { ...own_ };
    const reactions = reactionSigned ? reactionSigned(m.reactions) : m.reactions;
    // ASKED AND REGISTERED IN ONE STEP, after the awaits above (`conversationRowWrites.ts`, review
    // of #3992): a whole-row write is an INSERT where no row stands, and a removal of the group's
    // conversation since then must not get the row back after its clear.
    const holderKey = findConversationKeyByGroupId(conversations, liveConvId);
    if (!holderKey) {
      console.warn(
        `[OUTBOX] ${messageId.slice(0, 8)}… sent, its row NOT written under ${liveConvId.slice(0, 8)}…: no conversation in the map holds that group any more - nothing written into a removed conversation`
      );
      return;
    }
    const releaseRowWrite = beginConversationRowWrite(holderKey);
    // AN INSERT, NEVER A REPLACE: a row another writer stored since the fold above (a reaction's
    // held catch-up write, a re-delivery) is folded onto instead, so its reactions are kept - the
    // copy on screen may be older than the store (`history-reconciliation.md`, "joined, never
    // assigned").
    await storage
      .saveMessagesIfAbsent(
        [
          {
            id: m.id,
            conversationId: liveConvId,
            senderId: m.senderId,
            content: m.content,
            timestamp: m.timestamp instanceof Date ? m.timestamp.getTime() : Number(m.timestamp),
            reactions,
            serverTimestamp: m.serverTimestamp,
            isDeleted: m.isDeleted,
            isEdited: m.isEdited,
            ...(m.editedAt ? { editedAt: m.editedAt.getTime() } : {}),
            ...(proofs.authorship ? { authorship: proofs.authorship } : {}),
            ...(proofs.editProof ? { editProof: proofs.editProof } : {}),
            ...(proofs.deleteProof ? { deleteProof: proofs.deleteProof } : {}),
            ...(proofs.restoredUnverified ? { restoredUnverified: true } : {}),
          },
        ],
        deviceKey()
      )
      .then(async (written) => {
        if (written.has(messageId)) return;
        log(
          `[OUTBOX] ${messageId.slice(0, 8)}… a row was stored under ${liveConvId.slice(0, 8)}… since the fold - this send is folded onto it`
        );
        await foldSend();
      })
      .catch((e) => log(`[OUTBOX] Persist sent ${messageId.slice(0, 8)}… failed: ${String(e)}`))
      .finally(releaseRowWrite);
  }

  /**
   * Replace a message's rendered content in memory (queued media -> real attachment on send).
   *
   * A CAPTION EDITED WHILE THE FILE WAS QUEUED IS KEPT (owner, 2026-11-11): the real envelope is
   * built from the queue entry, which holds the caption typed at the tap, and writing it whole put
   * the old caption back on the author's screen. This is the SCREEN's half; what is written at rest
   * is decided from the stored row in `persistSent` (`sentRowContent`), which also covers an edit
   * made in another tab. The peers are not concerned: the edit's control frame names this message, so it waits behind it in the queue
   * (`dependsOnAny`) and reaches them after it.
   */
  function updateMessageContent(
    messageId: string,
    content: string,
    conversationId: string | undefined
  ): void {
    const found = findMessage(messageId, conversationId);
    if (!found) return;
    const held = found.convo.messages[found.idx];
    // A tombstone is final: the attachment it replaced must not come back under it.
    if (held.isDeleted) {
      log(`[OUTBOX] ${messageId.slice(0, 8)}… is deleted - its uploaded envelope is not shown`);
      return;
    }
    const kept = held.isEdited ? applyEditToBody(content, envelopeBodyText(held.content)) : content;
    if (kept !== content) {
      log(`[OUTBOX] ${messageId.slice(0, 8)}… keeps the caption edited while it was queued`);
    }
    const messages = [...found.convo.messages];
    messages[found.idx] = { ...held, content: kept };
    conversations.set(found.key, { ...found.convo, messages });
  }

  /**
   * This device's copy of the quoted message - in memory, else the store, read in the reply's own
   * conversation (a quote names a message of the conversation it is sent in) - or `null` if it holds
   * none.
   */
  async function quotedCopy(
    conversationId: string,
    messageId: string
  ): Promise<PlaceableMessage | null> {
    const found = findMessage(messageId, conversationId, false);
    if (found) return found.convo.messages[found.idx];
    if (!storage) return null;
    return storage.getMessage(conversationId, messageId, deviceKey()).catch((e: unknown) => {
      // Unreadable is not absent: rethrown so the reply waits rather than losing its quote.
      log(`[OUTBOX] quoted ${messageId.slice(0, 8)}… unreadable from the store: ${String(e)}`);
      throw e;
    });
  }

  /**
   * The reply as it may leave: its quote text kept, or blanked when the quoted message falls inside
   * a current member's exclusion window (a Remove holds against a later re-add, user 2026-10-14) - a
   * reply reaches every current member live and its stored copy rides every later history bundle.
   *
   * Decided HERE, at the send, against the windows in force now - never when the reply is composed,
   * which would cost a round trip per reply and blank the quote for good when composed offline.
   * **A failed read THROWS** into the send's own catch, an ordinary transient failure: the reply
   * waits for the next attempt and is never blanked on a failure.
   *
   * **THE SERVER REFUSING THE READ (`ExclusionsRefusedError`, off the roster) IS NOT A VERDICT ON
   * THIS DEVICE.** The route refuses on the roster alone, the send on this device's row - a device
   * `active` but roster-less sends freely. So the read's refusal repairs nothing (the roster repair
   * forgets the tree, and a destructive repair waits for proof the state is broken): the frame
   * quotes by id only - what a reader of no window may safely carry - and the SEND decides. Accepted,
   * the reply went out id-only; refused `sender-not-active`, the send's own arm repairs on its own
   * proof (fourth review of #1878).
   *
   * A blank is permanent, so it is written to the entry and the echo - the stored copy is what a
   * later bundle carries - but only by `commit`, once the frame carrying it has been ACCEPTED: a
   * send that fails keeps the quote, and the next attempt decides again.
   */
  async function decideQuote(
    entry: OutboxEntry
  ): Promise<{ entry: OutboxEntry; commit: () => Promise<void> }> {
    const kept = { entry, commit: async () => {} };
    // A reply is a text reply OR a file sent as one (a `media` entry carrying its quote).
    if ((entry.kind !== 'reply' && entry.kind !== 'media') || !entry.replyTo?.preview) return kept;
    const quoted = await quotedCopy(entry.conversationId, entry.replyTo.id);
    let entitled: boolean;
    try {
      entitled = await quotePreviewEntitled(entry.conversationId, quoted, { mlsService, log });
    } catch (e) {
      if (!(e instanceof ExclusionsRefusedError)) throw e;
      log(
        `[OUTBOX] ${entry.id.slice(0, 8)}… the server refused the exclusion windows of ${entry.conversationId.slice(0, 8)}… (not on its roster) - the reply quotes by id only, and the send decides whether this device is a member`
      );
      entitled = false;
    }
    if (entitled) return kept;
    const blanked: OutboxEntry = { ...entry, replyTo: { ...entry.replyTo, preview: '' } };
    return { entry: blanked, commit: () => persistBlankedQuote(blanked) };
  }

  /** Writes an accepted reply's blanked quote to its queue entry and its echo - see `decideQuote`. */
  async function persistBlankedQuote(blanked: OutboxEntry): Promise<void> {
    const entry = blanked;
    // A row withdrawn while its frame was on the wire is gone for good: saving it would put a
    // deleted message back in the queue (#1887's withdrawal).
    if (!cancelled.has(entry.id)) {
      await storage
        ?.saveOutboxEntry(blanked, deviceKey())
        .catch((e: unknown) =>
          log(
            `[OUTBOX] ${entry.id.slice(0, 8)}… blanked quote not saved to the queue: ${String(e)}`
          )
        );
    }
    const found = findMessage(entry.id, entry.conversationId);
    if (found) {
      const echo = found.convo.messages[found.idx];
      const env = parseEnvelope(echo.content);
      const content =
        env.kind === 'text' && env.replyTo
          ? serializeEnvelope(mkTextEnvelope(env.text, { ...env.replyTo, content: '' }))
          : env.kind === 'media' && env.replyTo
            ? serializeEnvelope(
                mkMediaEnvelope(env.media, env.caption, { ...env.replyTo, content: '' })
              )
            : echo.content;
      const messages = [...found.convo.messages];
      messages[found.idx] = {
        ...echo,
        content,
        ...(echo.replyTo ? { replyTo: { ...echo.replyTo, content: '' } } : {}),
      };
      conversations.set(found.key, { ...found.convo, messages });
    }
  }

  /** Runs `fn` while holding one of {@link MAX_CONCURRENT_UPLOADS} slots, handed on like a send slot. */
  async function withUploadSlot<T>(
    id: string,
    signal: AbortSignal,
    fn: () => Promise<T>
  ): Promise<T> {
    if (activeUploads < MAX_CONCURRENT_UPLOADS) activeUploads++;
    else {
      // A CANCEL REACHES A TRANSFER STILL WAITING FOR ITS SLOT AT ONCE: the waiter leaves the queue
      // and the task settles now, not when an unrelated upload frees a slot (review of #2061).
      slotWaiting.add(id);
      log(`[OUTBOX] ${id.slice(0, 8)}… waits for an upload slot (${MAX_CONCURRENT_UPLOADS} busy)`);
      try {
        await new Promise<void>((resolve, reject) => {
          const waiter = (): void => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          };
          const onAbort = (): void => {
            const at = uploadWaiters.indexOf(waiter);
            if (at !== -1) uploadWaiters.splice(at, 1);
            reject(new UploadAbortedError(signal.reason));
          };
          if (signal.aborted) return onAbort();
          signal.addEventListener('abort', onAbort, { once: true });
          uploadWaiters.push(waiter);
        });
      } finally {
        slotWaiting.delete(id);
      }
    }
    try {
      return await fn();
    } finally {
      const next = uploadWaiters.shift();
      if (next) next();
      else activeUploads--;
    }
  }

  /** True while an attachment of `conversationId` is on the wire (or waiting for an upload slot). */
  function hasRunningUpload(conversationId: string): boolean {
    for (const task of uploadTasks.values()) {
      if (task.settled === null && task.conversationIds.includes(conversationId)) return true;
    }
    return false;
  }

  /** Makes the lane of `conversationId` look at its queue again - started by a flush if none runs. */
  function wakeLane(conversationId: string): void {
    if (disposed) return;
    laneRerun.add(conversationId);
    const wake = laneWake.get(conversationId);
    if (wake) wake();
    else if (!lanes.has(conversationId)) void runFlush();
  }

  /**
   * Starts the transfer of a queued attachment OUTSIDE its lane and returns at once. When it ends -
   * whatever the outcome - the lane is woken, and THE LANE classifies the result, so a failure takes
   * exactly the dispositions it took when the lane awaited the upload itself. A withdrawal is the one
   * outcome settled here: the row is already gone, so no lane pass will ever meet the entry again.
   */
  function startUpload(
    queued: OutboxEntry,
    media: NonNullable<OutboxEntry['media']>,
    conversationIds: string[] = [queued.conversationId]
  ): void {
    // THE BYTES TRAVEL IN A HOLDER THE TASK EMPTIES, never in a closure that keeps them for the
    // whole transfer: a raw take replaced by its prepared file must not stay alive beside it (two
    // copies of a 90 s video through a weak-link upload, on a phone). Every closure below lives in
    // `launchUpload`'s scope, which sees the entry WITHOUT its payload.
    launchUpload({ ...queued, media: undefined }, { media }, conversationIds);
  }

  /** {@link startUpload}'s body, over an entry stripped of its payload (see there). */
  function launchUpload(
    entry: OutboxEntry,
    payload: { media?: NonNullable<OutboxEntry['media']> },
    conversationIds: string[]
  ): void {
    const isTake = entry.kind === 'reel-take';
    const task: UploadTask = {
      conversationIds,
      settled: null,
      sendDue: false,
      ...(entry.replyTo ? { replyTo: entry.replyTo } : {}),
    };
    uploadTasks.set(entry.id, task);
    const control = new AbortController();
    uploads.set(entry.id, control);
    uploadOwed.add(entry.id);
    log(
      isTake
        ? `[OUTBOX] take ${entry.id.slice(0, 8)}… upload started for its ${conversationIds.length} send(s)`
        : `[OUTBOX] ${entry.id.slice(0, 8)}… upload started outside the lane of ${entry.conversationId.slice(0, 8)}…`
    );
    void prepareOutsideSlot(entry, payload, control)
      .then(() =>
        withUploadSlot(entry.id, control.signal, () => uploadAttachment(entry, payload, control))
      )
      .then(
        // The payload WITHOUT its bytes: nothing keeps a 13 MB file alive once it has left. It is
        // the payload as UPLOADED - a prepared reel's type, size and dimensions, not the raw take's.
        ({ ref, media: sent }): SettledUpload => ({
          ok: true,
          media: { ...sent, uploadedRef: ref, fileBytes: undefined, upload: undefined },
        }),
        (error: unknown): SettledUpload => ({ ok: false, error })
      )
      .then((settled) => {
        task.settled = settled;
        task.sendDue = settled.ok;
        // Uploaded: from now on its MLS send keeps lane order like any message's.
        if (settled.ok) uploadOwed.delete(entry.id);
        if (disposed) return;
        // A TAKE'S FILE (RC-13) is what its sends carry: kept here, so a send finds it even when the
        // row write of its ref failed (that loss costs a second upload only after a kill).
        if (isTake && settled.ok && !takeWithdrawn.has(entry.id))
          takeUploads.set(entry.id, settled.media);
        const abortedByCancel =
          !settled.ok &&
          settled.error instanceof UploadAbortedError &&
          settled.error.reason === 'cancel';
        // WITHDRAWN, whether the abort reached the transfer or the withdrawal landed after the body
        // left (during the ref write, with nothing left to abort): the row is gone, no lane pass will
        // meet it again, so the task forgets itself here or never (review of #2061).
        if (abortedByCancel || cancelled.has(entry.id) || takeWithdrawn.has(entry.id)) {
          uploadTasks.delete(entry.id);
          uploadOwed.delete(entry.id);
          clearUpload(entry.id);
          // A session this transfer opened AFTER the withdrawal released what it knew (its init was
          // in flight then): released here, the one place that learns of it. A TAKE'S FILE that landed
          // after its withdrawal is on its `releasing` row (`writeUploadState`): the take drive that
          // `runFlush` starts below gives it back, durably.
          if (!settled.ok) releaseSessionOf(entry.id, undefined, 'opened during its withdrawal');
          log(
            abortedByCancel
              ? `[OUTBOX] ${entry.id.slice(0, 8)}… upload cancelled - the transfer was aborted`
              : `[OUTBOX] ${entry.id.slice(0, 8)}… upload ended after its message was withdrawn - nothing will be sent`
          );
        } else {
          log(
            `[OUTBOX] ${entry.id.slice(0, 8)}… upload ${settled.ok ? 'ended' : 'failed'} - its lane is woken to ${settled.ok ? 'send the message' : 'classify the failure'}`
          );
        }
        // A take wakes every lane waiting on it, and the flush that classifies its failure (no lane
        // holds a take): `runFlush` does both, waking a lane that runs and starting one that does not.
        if (isTake) void runFlush();
        else for (const id of task.conversationIds) wakeLane(id);
      });
  }

  /**
   * A RAW TAKE IS PREPARED BEFORE ITS UPLOAD SLOT IS TAKEN (RC-5, RC-13): its preparation waits for
   * the encoder lease, which a publish step may hold for a minute, and a slot held through that wait
   * would stall every other attachment behind an encode that has not even started. A cancel still
   * reaches the encoder (the same signal). The prepared file replaces the raw take in the holder.
   */
  async function prepareOutsideSlot(
    entry: OutboxEntry,
    payload: { media?: NonNullable<OutboxEntry['media']> },
    control: AbortController
  ): Promise<void> {
    const raw = payload.media;
    if (!raw?.prepare) return;
    try {
      if (control.signal.aborted) throw new UploadAbortedError(control.signal.reason);
      patchUpload(entry.id, {
        phase: 'preparing',
        loaded: 0,
        total: 0,
        attempt: entry.attempts + 1,
        prepared: 0,
      });
      payload.media = undefined;
      payload.media = await prepareQueued(entry, raw, control.signal);
    } catch (e) {
      // `uploadAttachment` never runs, so its `finally` never forgets the transfer: done here.
      uploads.delete(entry.id);
      throw e;
    }
  }

  /**
   * The upload task's own writes to its row: its resumable session, then its file's ref. A TAKE'S go
   * through {@link writeTakeRow} - they still land on a `releasing` take, whose release owes exactly
   * them (a session to give back, a file to release), and never on a sent record or a deleted row.
   * Throws what the store throws.
   */
  async function writeUploadState(entry: OutboxEntry, patch: Partial<OutboxEntry>): Promise<void> {
    if (!storage) return;
    if (entry.kind !== 'reel-take') {
      await storage.updateOutboxEntry(entry.id, patch, deviceKey());
      return;
    }
    const written = await writeTakeRow(entry.id, (row) =>
      row.take?.state === 'sent' ? null : patch
    );
    if (!written) {
      log(`[OUTBOX] take ${entry.id.slice(0, 8)}… gone or recorded - its upload state not written`);
    }
  }

  /**
   * Uploads a queued attachment and persists its server ref to the row BEFORE returning: a kill
   * after the upload must never upload the same file again. Runs inside an upload slot, its raw take
   * (if any) already prepared by {@link prepareOutsideSlot}.
   */
  async function uploadAttachment(
    entry: OutboxEntry,
    payload: { media?: NonNullable<OutboxEntry['media']> },
    control: AbortController
  ): Promise<{
    ref: NonNullable<NonNullable<OutboxEntry['media']>['uploadedRef']>;
    media: NonNullable<OutboxEntry['media']>;
  }> {
    // Taken out of the holder: from here the local is the ONLY reference this task keeps (a raw take
    // was prepared before the slot, `prepareOutsideSlot`, and this is its prepared file).
    const media = payload.media!;
    payload.media = undefined;
    const uploadMedia = deps.uploadMedia;
    let uploaded: MediaRef;
    let attemptLoaded = 0;
    let hint: ReturnType<typeof setInterval> | null = null;
    try {
      if (!uploadMedia) {
        throw new LocalAttachmentError('the queued attachment has no uploader');
      }
      // Withdrawn (or retried) while it waited for a slot: nothing left the device.
      if (control.signal.aborted) throw new UploadAbortedError(control.signal.reason);
      logMlsMetric({ kind: 'outbox_upload_attempt', conversationId: entry.conversationId });
      // `loaded`/`total` are KEPT: the figure of the previous attempt stays until this one passes it.
      patchUpload(entry.id, { phase: 'preparing', attempt: entry.attempts + 1 });
      // The hint only: the transport abandons a dead transfer on its own, this says so earlier.
      // Started after the preparation, which moves no byte and is not a stall.
      let lastMoved = Date.now();
      const stallHint = setInterval(() => {
        if (Date.now() - lastMoved > UPLOAD_STALL_HINT_MS)
          patchUpload(entry.id, { phase: 'stalled' });
      }, 2_000);
      hint = stallHint;
      // A WITHDRAWN OR DISPOSED TRANSFER SHOWS NOTHING MORE, even while its request has not yet
      // answered the abort: the `finally` below clears the timer only once the upload SETTLES, and a
      // transfer stuck behind a dead storage or socket never does - its timer then wrote `stalled`
      // into the view of whatever took the id next (the intermittent 'WHILE THE DRIVE READS THE TAKE').
      control.signal.addEventListener('abort', () => clearInterval(stallHint), { once: true });
      const described = media;
      uploaded = await uploadMedia(
        media,
        {
          signal: control.signal,
          onProgress: (progress) => {
            // A WITHDRAWN TRANSFER REPORTS NOTHING: a late progress event of a request that has not
            // yet answered its abort would recreate the view `clearUpload` just removed, for an entry
            // that is gone. (`persist` below is NOT guarded the same way: a session opened after the
            // abort must still be remembered in `openSessions`, because that is what releases it.)
            if (control.signal.aborted) return;
            lastMoved = Date.now();
            attemptLoaded = Math.max(attemptLoaded, progress.loaded);
            advanceUpload(entry.id, progress);
          },
        },
        {
          // BEFORE THE FIRST PART LEAVES: a kill from here on resumes the same session.
          persist: async (state) => {
            log(
              `[OUTBOX] ${entry.id.slice(0, 8)}… resumable session ${state.uploadId?.slice(0, 8) ?? '(none)'}… recorded`
            );
            // Known in memory even when the row write below fails, so a withdrawal in this page life
            // still releases it.
            if (state.uploadId) openSessions.set(entry.id, state.uploadId);
            await writeUploadState(entry, mediaDescriptionPatch(described, { upload: state }))
              // Not fatal: losing it costs a re-upload after a kill, never a wrong byte (the digest
              // in the state refuses to resume other bytes).
              .catch((e) =>
                log(
                  `[OUTBOX] ${entry.id.slice(0, 8)}… resumable session NOT recorded (a kill re-uploads): ${String(e)}`
                )
              );
          },
        }
      );
    } catch (e) {
      // NO ANSWER, read from the TYPE the TRANSPORT threw - `UploadStalledError` (no byte moved)
      // or `UploadNetworkError` (the connection broke) - never from a message and never from a
      // bare `TypeError`, which preparation and encryption can throw too. A status is an answer
      // (`uploadRefusalCause` reads it in the flush), a cancel is the member's act, and an
      // `UploadAnswerTimeoutError` means the BODY WAS DELIVERED and the server is slow: not this.
      if (e instanceof UploadStalledError || e instanceof UploadNetworkError) {
        // AN ATTEMPT THAT MOVED MORE BYTES THAN ANY BEFORE IS PROGRESS, NOT A VERDICT: a slow
        // link advances a little each time and must never be given up on. Only an attempt that
        // fails no further than the best so far counts - the signature of a refusal at a fixed
        // point (a relay's body limit), which is what the count exists to end.
        const best = bestLoaded.get(entry.id) ?? 0;
        let count: number;
        if (attemptLoaded > best + UPLOAD_PROGRESS_MARGIN_BYTES) {
          bestLoaded.set(entry.id, attemptLoaded);
          count = 0;
        } else {
          count = (noAnswer.get(entry.id) ?? 0) + 1;
        }
        noAnswer.set(entry.id, count);
        if (count >= UPLOAD_NO_ANSWER_ATTEMPTS) throw new UploadGaveUpError(count, e);
      }
      throw e;
    } finally {
      if (hint) clearInterval(hint);
      uploads.delete(entry.id);
    }
    noAnswer.delete(entry.id);
    bestLoaded.delete(entry.id);
    unexpected.delete(entry.id);
    // Completed: nothing left on the server to release.
    openSessions.delete(entry.id);
    clearUpload(entry.id);
    const ref = {
      mediaId: uploaded.mediaId,
      key: uploaded.key,
      iv: uploaded.iv,
      ...(uploaded.encoding ? { encoding: uploaded.encoding } : {}),
    };
    // Persist the ref + drop the raw bytes BEFORE sending: a crash after upload must not re-upload.
    // (A resumable reel's session would answer a re-ask from its memo anyway; the ref is what saves
    // even that round trip.)
    await writeUploadState(
      entry,
      // `fileBytes: undefined` explicitly: a row of the pre-blob format holds its bytes inline,
      // and the merge would otherwise carry them over.
      mediaDescriptionPatch(media, { uploadedRef: ref, upload: undefined, fileBytes: undefined })
    )
      // Losing this write means a crash before the send re-uploads the same file; the ref is kept
      // in memory by the task, so THIS page life still sends it without a second upload.
      .catch((e) => log(`[OUTBOX] ${entry.id.slice(0, 8)}… media ref not persisted: ${String(e)}`));
    return { ref, media };
  }

  /**
   * Prepares a queued RAW take (RC-5) and stores the prepared file in its place, returning the
   * payload to upload. THE TAKE IS NEVER LOST: the prepared bytes go to the blob slot the committed
   * row does not name, and only the row's rewrite makes them the entry's - a kill before that
   * prepares the take again, a kill after it uploads what was prepared.
   *
   * Throws `UploadAbortedError` on a cancel or a retry; passes the preparer's
   * {@link OutboxPrepareRefusedError} through unchanged (a refusal for good, which `settleFailure`
   * retires with its sentence); and throws {@link OutboxPrepareError} when this attempt could not
   * prepare the take or store the result - the take stays, parked with a retry.
   */
  async function prepareQueued(
    entry: OutboxEntry,
    raw: NonNullable<OutboxEntry['media']>,
    signal: AbortSignal
  ): Promise<NonNullable<OutboxEntry['media']>> {
    const id = entry.id.slice(0, 8);
    if (!deps.prepareMedia) throw new OutboxPrepareError('no preparer for a raw take');
    if (!raw.fileBytes?.length) {
      throw new LocalAttachmentError('the queued take holds no bytes to prepare');
    }
    log(`[OUTBOX] ${id}… preparing its ${raw.prepare} take (${raw.fileBytes.length} raw bytes)`);
    let prepared: PreparedOutboxMedia;
    try {
      prepared = await deps.prepareMedia(raw, {
        signal,
        onProgress: (fraction) => patchUpload(entry.id, { phase: 'preparing', prepared: fraction }),
      });
    } catch (e) {
      if (e instanceof UploadAbortedError) throw e;
      if (signal.aborted) throw new UploadAbortedError(signal.reason);
      // Interrupted by the app leaving the view: passed through, kept by `holdForView`.
      if (e instanceof OutboxPrepareInterruptedError) {
        log(`[OUTBOX] ${id}… its take's preparation was interrupted out of view`);
        throw e;
      }
      // Refused for good: the preparer's own type, passed through for `settleFailure` to retire.
      if (e instanceof OutboxPrepareRefusedError) {
        log(
          `[OUTBOX] ${id}… its take was REFUSED by the preparer: ${String(e.cause).slice(0, 160)}`
        );
        throw e;
      }
      log(`[OUTBOX] ${id}… its take could NOT be prepared: ${String(e).slice(0, 160)}`);
      throw new OutboxPrepareError('the take could not be prepared', e);
    }
    if (signal.aborted) throw new UploadAbortedError(signal.reason);
    const next: NonNullable<OutboxEntry['media']> = {
      ...raw,
      prepare: undefined,
      upload: undefined,
      fileBytes: prepared.bytes,
      mimeType: prepared.mimeType,
      size: prepared.bytes.length,
      ...(prepared.fileName ? { fileName: prepared.fileName } : {}),
      ...(prepared.width ? { width: prepared.width } : {}),
      ...(prepared.height ? { height: prepared.height } : {}),
      ...(prepared.durationMs ? { durationMs: prepared.durationMs } : {}),
      ...(prepared.loudness ? { loudness: prepared.loudness } : {}),
    };
    if (storage) {
      const { blob: _blob, ...withBytes } = next;
      try {
        // The bytes ARE in this patch: the store writes them to the other blob slot, then the row.
        if (entry.kind !== 'reel-take') {
          await storage.updateOutboxEntry(entry.id, { media: withBytes }, deviceKey());
        } else if (
          !(await writeTakeRow(entry.id, (row) => (row.take?.state ? null : { media: withBytes })))
        ) {
          // WITHDRAWN DURING THE PREPARATION: nothing is uploaded that no send will cite.
          log(`[OUTBOX] ${id}… its take was withdrawn while it was prepared - not uploaded`);
          throw new UploadAbortedError('cancel');
        }
      } catch (e) {
        if (e instanceof UploadAbortedError) throw e;
        // NEVER UPLOAD BYTES THE ROW DOES NOT NAME: a kill after such an upload would prepare the
        // take again and send a second file under the same message.
        log(`[OUTBOX] ${id}… the prepared file could NOT be stored: ${String(e).slice(0, 160)}`);
        throw new OutboxPrepareError('the prepared file could not be stored', e);
      }
    }
    log(
      `[OUTBOX] ${id}… take prepared: ${raw.fileBytes.length} -> ${prepared.bytes.length} bytes (${prepared.mimeType}), stored in its place`
    );
    return next;
  }

  /**
   * Retires an entry that can never be sent, whatever is retried and however long is waited.
   *
   * There are exactly two such causes: the group was deleted server-side, or this device was
   * removed from it. Both leave the message undeliverable for good, so both take the same three
   * steps - error status, the banner (never raised by a reaction or a read receipt, only by a
   * user-visible send), and the row gone from the queue.
   *
   * THEY STOPPED BEING INDISTINGUISHABLE AT THE POINT THEY STOPPED BEING RECORDED THE SAME WAY. An
   * eviction is a fact about THIS DEVICE's membership and it has one disposition wherever it is
   * learnt ({@link recordEviction}) - including the notice in the thread, which is what tells the
   * user why the message they wrote will never go. A deletion is a fact about the GROUP, learnt by
   * everyone, and its own handler owns it; the hook here is the backstop for the race the outbox
   * alone can see.
   */
  async function failPermanently(
    entry: OutboxEntry,
    terminalId: string,
    cause:
      | 'group-deleted'
      | 'evicted'
      | 'evicted-late'
      | 'too-large'
      | 'refused'
      | 'unpreparable'
      | 'empty-attachment'
      | 'removed'
      | 'expired'
      | 'take-lost'
      | 'over-budget'
      | 'over-daily-limit',
    /** The thread line for `unpreparable`: the preparer's own Paraglide sentence. */
    notice?: string,
    /** The take's verdict tells the member once for all its sends (`failTakeSends`): none here. */
    takeNoticeSaid = false
  ): Promise<FlushOutcome> {
    // THE KIND IS THE SEVERITY, and this line used to omit the one thing that decides it. A
    // `control` entry dying with its group is a read receipt or a reaction that lost a race to a
    // deletion - expected, harmless, and the reason the very next line exempts it from marking the
    // conversation deleted. A `text`, `reply` or `media` entry dying is a message the user WROTE
    // and will never see sent. Both printed the same sentence, so a reader meeting one had to go
    // and find the entry by hand to learn which had happened. GRP-7 did exactly that on 2026-08-24.
    log(
      `[OUTBOX] ${entry.id.slice(0, 8)}… ${entry.kind} entry in ${terminalId.slice(0, 8)}…, ${cause} - permanent failure` +
        (entry.kind === 'control' ? ' (control: nothing the user wrote is lost)' : '')
    );
    patchStatus(entry.id, 'error', entry.conversationId);
    clearUpload(entry.id);
    // AN ATTACHMENT RETIRED FOR THE GROUP'S SAKE SAYS SO IN ITS BUBBLE, not "refused by the server"
    // (review of #2874, M4): its bytes go with the row below, and the bubble is all that is left.
    // DURABLE, ON THE MESSAGE ROW, BEFORE THE ENTRY GOES: the in-memory reason serves this tab only
    // while it lives, and a reload - or a follower tab, which never runs this - drew the orphan's
    // "never completed" instead (re-review of #2874). The follower is told live as well.
    const unsentReason: UnsentReason | undefined =
      entry.kind !== 'media'
        ? undefined
        : cause === 'group-deleted'
          ? 'group-deleted'
          : cause === 'evicted' || cause === 'evicted-late' || cause === 'removed'
            ? 'not-a-member'
            : undefined;
    if (unsentReason) {
      setUnsentReason(entry.id, unsentReason);
      await persistUnsentReason(entry.conversationId, entry.id, unsentReason);
      publishOutboxEntryRetired(entry.id, unsentReason, entry.conversationId);
    }
    // AN UPLOADED FILE RETIRED UNSENT IS AN OBJECT NOBODY WILL CITE. There is no client route that
    // deletes an ordinary chat upload (`DELETE /media/:id` is server-to-server), so it is said here,
    // with its id, and left to the server's retention sweep of its class (review of #2874, L2).
    const orphanedUpload = entry.kind === 'media' ? entry.media?.uploadedRef?.mediaId : undefined;
    if (orphanedUpload) {
      const line = `[OUTBOX] ${entry.id.slice(0, 8)}… retired UNSENT after its upload (${cause}): media ${orphanedUpload} stays on the server until its retention sweep`;
      console.warn(line);
      log(line);
    }
    uploadTasks.delete(entry.id);
    uploadOwed.delete(entry.id);
    repairHeld.delete(entry.id);
    // THE ROW GOES, SO ITS SESSION GOES: nothing will resume it. A refusal for good (`too-large`,
    // `refused`) was already released by the uploader that met it.
    if (
      cause === 'too-large' ||
      cause === 'refused' ||
      cause === 'over-budget' ||
      cause === 'over-daily-limit'
    )
      openSessions.delete(entry.id);
    else releaseSessionOf(entry.id, entry.media?.upload?.uploadId, cause);
    if (entry.kind !== 'control') {
      if (
        cause === 'too-large' ||
        cause === 'refused' ||
        cause === 'unpreparable' ||
        cause === 'empty-attachment' ||
        cause === 'expired' ||
        cause === 'take-lost' ||
        cause === 'over-budget' ||
        cause === 'over-daily-limit'
      ) {
        // THE PERMANENT FAILURES THAT ARE ABOUT THE OBJECT, NOT THE GROUP: nothing about the
        // conversation changed, so no banner and no eviction - only a line in the thread that tells
        // the author which message will never go and what to do about it. Best-effort, and logged.
        const line =
          cause === 'too-large'
            ? m.outbox_upload_too_large()
            : cause === 'expired'
              ? m.outbox_reel_send_expired()
              : cause === 'take-lost'
                ? m.outbox_reel_take_lost()
                : cause === 'over-budget'
                  ? m.outbox_reel_over_budget()
                  : cause === 'over-daily-limit'
                    ? m.upload_over_daily_limit()
                    : cause === 'empty-attachment'
                      ? m.outbox_attachment_empty()
                      : cause === 'unpreparable' && notice
                        ? notice
                        : m.outbox_upload_refused();
        await deps
          .addMessageToChat?.('system', line, entry.conversationId, {
            isSystem: true,
            deviceLocal: true,
          })
          .catch((e: unknown) =>
            log(`[OUTBOX] ${entry.id.slice(0, 8)}… ${cause} notice not posted: ${String(e)}`)
          );
      } else if (cause === 'group-deleted') {
        deps.markDeletedRemotely?.(terminalId);
      } else if (cause === 'removed') {
        // THE ROW ALREADY SAYS IT, written by the recovery from the server's proof: its banner is what
        // tells the member, and this entry's `error` bubble is the message that will never go. Nothing
        // is re-recorded - the evidence was not this send's, and naming it here would be a guess.
      } else {
        // `evicted` was read from `isGroupActive` before the wire was touched; `evicted-late` from
        // the server's own refusal, which means the commit never arrived. One disposition, and the
        // evidence is what separates them in the log.
        await recordEviction({
          conversations: deps.conversations,
          groupId: terminalId,
          evidence: cause === 'evicted' ? 'membership-check' : 'outbound-refusal',
          askRemovedAt: () => mlsService.ownRemovalAt(terminalId),
          ownerId: deps.userId,
          saveConversation: deps.saveConversation,
          addMessageToChat: deps.addMessageToChat,
          log,
        });
      }
    }
    // A SEND OF A TAKE: its row names the take, or - a LIGHT queue row, read without its payload by
    // the take's own verdict (`failTakeSends`) - the take's in-memory view of its live sends does.
    const takeId =
      (entry.kind === 'media' ? entry.media?.takeId : undefined) ?? takeOfSend.get(entry.id);
    if (takeId && !takeNoticeSaid) await tellReelSendFailed(takeId, entry, cause);
    await storage
      ?.deleteOutboxEntry(entry.id)
      .catch((e: unknown) =>
        log(
          `[OUTBOX] ${entry.id.slice(0, 8)}… permanently failed row NOT deleted: ${String(e).slice(0, 120)}`
        )
      );
    logMlsMetric({
      kind: 'outbox_permanent_error',
      conversationId: terminalId,
      entryKind: entry.kind,
      cause,
    });
    // A SEND OF A TAKE (RC-13) is gone: the take is settled - kept for its other sends, or released.
    await settleTakeOfSend(entry, 'a send failed for good');
    return 'error';
  }

  /**
   * Keep an entry pending and back it off DURABLY - the one writer of a retry disposition.
   *
   * **Two arms reach a retry and only one of them wrote anything.** The catch arm below incremented
   * `attempts` and wrote `nextAttemptAt`; the health gate above returned `'retry'` and wrote
   * neither. Those two fields are not bookkeeping, and losing them is not a smaller version of the
   * same behaviour:
   *
   * - **`nextAttemptAt` is the entry's OWN clock.** `scheduleBackoff` wakes the flush at the
   *   earliest one pending, and an entry that never writes one contributes nothing to that list -
   *   so it was never retried on its own account, only when something unrelated happened to flush.
   *   A message held on an unhealthy group was therefore waiting on an event nobody owed it.
   * - **`attempts` is the only durable record of how long this has been going on.** A ceiling, a
   *   report, or a user-visible "this is not getting through" all have to read it, and it stayed at
   *   zero for exactly the entries that would need one. The held case has no terminal disposition
   *   yet - `group-deleted` and `evicted` are the only two, and a group nobody can repair is
   *   neither - and it cannot grow one on top of a counter that does not count.
   *
   * **The happy path does not pay for the backoff.** A group becoming sendable is not something
   * this module can observe, so it has its own trigger: `sessionAuth`'s `onGroupReady` calls
   * `resumeOutboxGroup` the moment a Welcome or an external join completes, and every entry held
   * for that group (`repairHeld`, written here) skips the backoff written below ONCE. It used to call
   * `flushOutbox()`, which this docblock claimed was enough and was not: a flush respects
   * `nextAttemptAt`, so the held entry waited for its own timer, up to a minute (review,
   * 2026-10-31). The backoff below is what happens when the repair does NOT land, which is the only
   * case that was unbounded.
   */
  async function holdForRetry(
    entry: OutboxEntry,
    describe: (attempts: number) => string,
    opts: {
      transport?: boolean;
      /**
       * Answered "not now" (`SendUnavailableError`): held like a transport failure (`transport` is
       * passed with it, so a reconnect resumes it), and the bubble says it waits for the SERVER.
       */
      unavailable?: boolean;
      repair?: boolean;
      local?: boolean;
      quiet?: boolean;
      /** The run of consecutive 5xx to record with the backoff (the 5xx arm only). */
      serverErrors?: number;
      /** The count of "not now" answers to record with the backoff (the "not now" arm only). */
      unavailableAnswers?: number;
      /** The hold, when it is not the plain ladder's (`serverErrorHoldMs`, the 5xx arm only). */
      delayMs?: number;
    } = {}
  ): Promise<FlushOutcome> {
    if (opts.transport) transportHeld.add(entry.id);
    else transportHeld.delete(entry.id);
    if (opts.repair) repairHeld.set(entry.id, entry.conversationId);
    else repairHeld.delete(entry.id);
    // The count is of CONSECUTIVE local failures: any other kind of hold breaks the run.
    if (!opts.local) unexpected.delete(entry.id);
    patchStatus(entry.id, 'pending', entry.conversationId);
    // An attachment still to upload shows that its next attempt is queued. Its bytes so far are kept
    // in the view: a file over one request body resumes at the parts the server holds.
    // `quiet` when the payload was not read, so whether the upload already happened is not known.
    // THE LABEL IS THE HOLD'S TYPED REASON, never a guess: only a transport failure accuses the
    // network, only a "not now" answer the server; a group repair and any other failure each say
    // what they are.
    // An attachment's "not now" is its MLS post, made after the upload (`uploadedRef` is set), so
    // no upload view is written for it: `unavailable` only ever names a TEXT's wait.
    const phase = opts.transport ? 'waiting' : opts.repair ? 'repairing' : 'retrying';
    if (!opts.quiet && outboxKindHoldsBlob(entry.kind) && !entry.media?.uploadedRef) {
      patchUpload(entry.id, { phase, attempt: entry.attempts + 1 });
    } else if (isTypedEntry(entry)) {
      // A TYPED MESSAGE has no upload, so it says only what it waits for, and only when that is
      // the link or the server (R05, 2026-11-09): "en attente" alone read the same during a deploy
      // as during a group repair. Any other hold takes a stale one away.
      if (opts.unavailable) setTextWait(entry.id, 'server');
      else if (opts.transport) setTextWait(entry.id, 'network');
      else clearTextWait(entry.id);
    }
    const attempts = entry.attempts + 1;
    await storage
      ?.updateOutboxEntry(
        entry.id,
        {
          status: 'pending',
          attempts,
          lastAttemptAt: Date.now(),
          nextAttemptAt: Date.now() + (opts.delayMs ?? backoffFor(attempts)),
          ...(opts.serverErrors !== undefined ? { serverErrors: opts.serverErrors } : {}),
          ...(opts.unavailableAnswers !== undefined
            ? { unavailableAnswers: opts.unavailableAnswers }
            : {}),
        },
        deviceKey()
      )
      // Losing this write loses the backoff with it, so the entry is retried at full speed.
      .catch((err) =>
        log(`[OUTBOX] ${entry.id.slice(0, 8)}… backoff not persisted: ${String(err)}`)
      );
    // ONE LINE PER HELD ENTRY, and the caller writes it because only the caller knows what is
    // being waited on. A second line here would be the one its reader learns to skip.
    log(describe(attempts));
    return 'retry';
  }

  /**
   * Holds an entry for its GROUP - not sendable yet, or awaiting the Welcome of a re-admission - so
   * that the group becoming ready resumes it ({@link OutboxController.resumeGroup}).
   *
   * `readySeen` is the group's ready count read at the gate. When it moved before the hold was
   * written, the announcement already ran and found this entry in no set: the hold is resumed here,
   * and the lane re-runs, so the entry goes in the same drain rather than at the end of its backoff.
   */
  async function holdForGroup(
    entry: OutboxEntry,
    readySeen: number,
    describe: (attempts: number) => string
  ): Promise<FlushOutcome> {
    const outcome = await holdForRetry(entry, describe, { repair: true });
    if ((readyAnnouncements.get(entry.conversationId) ?? 0) !== readySeen) {
      repairHeld.delete(entry.id);
      resuming.add(entry.id);
      laneRerun.add(entry.conversationId);
      log(
        `[OUTBOX] ${entry.id.slice(0, 8)}… group ${entry.conversationId.slice(0, 8)}… became ready during this attempt - resumed at once`
      );
    }
    return outcome;
  }

  /**
   * Keeps an entry or a take whose preparation the app leaving the view stopped: NOT A FAILURE, so it
   * is said at info and drawn `queued`, never `error`. Out of view, it is parked in `viewHeld` until
   * the back-in-view edge ({@link resumeViewHeld}); already back in view when the outcome lands (read
   * with no await before the mark), that edge has passed, so it is prepared again at once.
   * TERMINATION: the next preparation runs in view, where an encoder failure is `encode` - a failure
   * parked by {@link parkAsError} - and only another leave of the view can interrupt it again.
   */
  function holdForView(entry: OutboxEntry, take: boolean): FlushOutcome {
    const id = entry.id;
    const short = id.slice(0, 8);
    transportHeld.delete(id);
    repairHeld.delete(id);
    unexpected.delete(id);
    patchStatus(id, 'pending', entry.conversationId);
    patchUpload(id, { phase: 'queued' });
    if (isAppInView()) {
      console.info(
        `[OUTBOX] ${short}… its take's preparation was interrupted out of view, and the app is back: preparing it again`
      );
      resuming.add(id);
      if (take) takesRerun = true;
      else void runFlush();
      return 'parked';
    }
    console.info(
      `[OUTBOX] ${short}… its take's preparation was interrupted as the app left the view: kept, prepared again when the app is back in view`
    );
    parked.add(id);
    viewHeld.add(id);
    return 'parked';
  }

  /**
   * Consumes `id`'s resume arming - except for a take {@link holdForView} keeps while the app is
   * still out of view: a reconnect's arming there would only start an encode the system stops again.
   * The arming is dropped, not kept: the back-in-view edge arms it again, and is its only release.
   */
  function takeResume(id: string): boolean {
    const armed = resuming.delete(id);
    if (armed && viewHeld.has(id) && !isAppInView()) {
      log(`[OUTBOX] ${id.slice(0, 8)}… resume skipped: its take waits for the app back in view`);
      return false;
    }
    return armed;
  }

  /** The app is back in view: every take {@link holdForView} kept is prepared again, once. */
  function resumeViewHeld(): void {
    if (viewHeld.size === 0) return;
    log(`[OUTBOX] back in view: preparing ${viewHeld.size} interrupted take(s) again`);
    for (const id of viewHeld) {
      parked.delete(id);
      resuming.add(id);
    }
    viewHeld.clear();
    void runFlush();
  }

  /**
   * Parks an entry that keeps failing for a reason retrying cannot mend, with a state the member can
   * SEE and act on (`error`: retry or delete). Kept, never deleted - nothing the user wrote is lost -
   * and terminal until the member acts: a reconnect resumes only `transportHeld` entries.
   */
  function parkAsError(entry: OutboxEntry, why: string): FlushOutcome {
    const line = `[OUTBOX] ${entry.id.slice(0, 8)}… ${entry.kind} entry FAILED on this device: ${why} - parked for a manual retry, entry kept`;
    console.error(line);
    log(line);
    parked.add(entry.id);
    viewHeld.delete(entry.id);
    transportHeld.delete(entry.id);
    repairHeld.delete(entry.id);
    unexpected.delete(entry.id);
    patchStatus(entry.id, 'pending', entry.conversationId);
    patchUpload(entry.id, { phase: 'error' });
    return 'parked';
  }

  /**
   * Shows a text the server failed {@link MAX_CONSECUTIVE_SERVER_ERRORS} times in a row as FAILED
   * (`error`, the bubble's Retry), and keeps it - nothing the user wrote is lost. Terminal until the
   * member retries: the decision is the durable count, so this runs again after a reload, and the
   * accusing line is written once per page life.
   */
  function parkServerFailure(entry: OutboxEntry, cause: string, carried = false): FlushOutcome {
    // ONCE, WHEN IT IS PARKED. An entry read back already terminal (a reload, another tab, an
    // adoption the mirror already said) is CARRIED FORWARD: nothing happened, so no accusation -
    // only the count in one summary line per page life (`carriedParked`).
    if (!serverFailed.has(entry.id)) {
      if (carried) carriedParked.add(entry.id);
      else {
        const line = `[OUTBOX] ${entry.id.slice(0, 8)}… ${entry.kind} entry FAILED: ${cause} - parked as failed, Retry offered, entry kept`;
        console.error(line);
        log(line);
      }
    }
    const first = !serverFailed.has(entry.id);
    serverFailed.add(entry.id);
    transportHeld.delete(entry.id);
    repairHeld.delete(entry.id);
    showServerFailure(entry.id, entry.serverErrors ?? 0, entry.conversationId);
    // A follower tab draws the same bubble: it never flushes, so it would not know until a reload.
    if (first) publishOutboxEntryFailed(entry.id, entry.serverErrors ?? 0, entry.conversationId);
    return 'parked';
  }

  /**
   * ONE debug-level line for the parked entries this page life found already parked, as many as the
   * pass met since the last line. They were accused when they were parked; saying them again at
   * ERROR on every start is a line its reader learns to skip.
   */
  function tellCarriedParked(): void {
    if (carriedParked.size <= carriedTold) return;
    log(`[OUTBOX] ${carriedParked.size} parked entries carried forward (failed, Retry offered)`);
    carriedTold = carriedParked.size;
  }

  /**
   * Draws a text failed on 5xx: status `error`, and the `failed` view that is how the bubble knows a
   * Retry exists for it (`retryUpload` is the one handler). ONE place for the three tabs' paths.
   */
  /**
   * Puts a queued message the screen does not hold back on it, read by id from the store.
   *
   * A page read holds the newest page only, and an own message still queued is ordered BELOW every
   * dated row while it is unsent (`awaitsServerTime`) - by its `sentAt` on disk, so one older than a
   * page was in no page after a reload: the send went on, or stayed failed, invisibly, until it
   * landed (review of #2824, P2-3). Its conversation must be on screen; one that is not loads it
   * with its page later, and this runs again then. Status is applied by the caller.
   */
  async function restoreQueuedRow(entry: OutboxEntry): Promise<void> {
    // A control entry (reaction, edit, deletion, read mark) is no message of its own: its id is a
    // fresh one, never a row, and what it mutates is restored as that row's own entry.
    if (!storage || entry.kind === 'control') return;
    const holder = [...conversations].find(([, convo]) => convo.id === entry.conversationId);
    if (!holder) return;
    let stored: Awaited<ReturnType<IStorage['getMessage']>>;
    try {
      stored = await storage.getMessage(entry.conversationId, entry.id, deviceKey());
    } catch (e) {
      log(`[OUTBOX] ${entry.id.slice(0, 8)}… queued row not read back: ${String(e)}`);
      return;
    }
    if (!stored) {
      // Reached only through a tear the writer reported (SQLite's `saveMessageWithOutboxEntry` keeps
      // the entry when its row write fails) or an entry an older build left alone: the mirror adoption
      // no longer queues an entry before its row. Without the row the member can neither see what
      // waits nor delete it (principle 2). A text or a reply carries its own text, so
      // its row is written back from it: said once, at the level that accuses, since the next pass
      // finds the row. Any other kind has nothing to rebuild from, and stays accused.
      const rebuilt = ownRowOfQueuedText(entry, deps.userId);
      if (!rebuilt) {
        console.error(
          `[OUTBOX] ${entry.id.slice(0, 8)}… (${entry.kind}) is queued with no stored message - the send has nothing to show`
        );
        return;
      }
      // ASKED AND REGISTERED IN ONE STEP (`conversationRowWrites.ts`): the map was read before the
      // store's await above, and a removal since then must not get this row back after its clear.
      if (!conversations.has(holder[0])) {
        console.warn(
          `[OUTBOX] ${entry.id.slice(0, 8)}… row not written back: its conversation left the map meanwhile - nothing written into a removed conversation`
        );
        return;
      }
      const releaseRowWrite = beginConversationRowWrite(holder[0]);
      try {
        await storage.saveMessagesIfAbsent([rebuilt], deviceKey());
      } catch (e) {
        console.error(
          `[OUTBOX] ${entry.id.slice(0, 8)}… is queued with no stored message, and its row could not be written back: ${String(e)}`
        );
        return;
      } finally {
        releaseRowWrite();
      }
      console.error(
        `[OUTBOX] ${entry.id.slice(0, 8)}… was queued with no stored message (left alone by an earlier writer) - its row is written back from the entry`
      );
      stored = rebuilt;
    }
    // Read again after the await: a page or a live echo may have put the row there meanwhile.
    if (findMessage(entry.id, entry.conversationId)) return;
    const [key] = holder;
    const convo = conversations.get(key);
    if (!convo) return;
    const [row] = mapStoredMessagesToChatMessages([stored], deps.userId);
    conversations.set(key, {
      ...convo,
      messages: insertMessageOrdered(convo.messages, { ...row, status: 'pending' }),
    });
    log(`[OUTBOX] ${entry.id.slice(0, 8)}… queued, older than the page held - put back on screen`);
  }

  function showServerFailure(
    messageId: string,
    serverErrors: number,
    conversationId: string | undefined
  ): void {
    patchStatus(messageId, 'error', conversationId);
    patchUpload(messageId, { phase: 'failed', attempt: serverErrors });
  }

  /**
   * The member's Retry of a text failed on 5xx, decided on the STORED row - not on this tab's
   * memory, which in a follower never saw the failure. The count AND the clock go back to zero
   * BEFORE the flush is raised, so whichever tab drains reads a text that is due and not failed.
   */
  async function resetServerFailure(messageId: string): Promise<void> {
    if (!storage) return;
    const stored = (await readQueue('retry')).find((e) => e.id === messageId);
    if (!stored || !isServerFailureTerminal(stored)) return;
    log(
      `[OUTBOX] ${messageId.slice(0, 8)}… failed text: retry asked, the 5xx count (${stored.serverErrors}) is reset`
    );
    clearUpload(messageId);
    patchStatus(messageId, 'pending', stored.conversationId);
    await storage
      .updateOutboxEntry(
        messageId,
        {
          serverErrors: 0,
          nextAttemptAt: 0,
          unavailableAnswers: unavailableRunStart(stored.unavailableAnswers ?? 0),
          // The verdict was about the attempt the member is retrying: a later failure is said as
          // its own (payload fields, so present only when there is one to clear).
          ...(stored.nativeRefusal ? { nativeRefusal: undefined } : {}),
          ...(stored.parkedCause ? { parkedCause: undefined } : {}),
        },
        deviceKey()
      )
      .catch((err: unknown) =>
        log(`[OUTBOX] ${messageId.slice(0, 8)}… 5xx count reset not persisted: ${String(err)}`)
      );
  }

  /** Writes a new consecutive-5xx count without touching the backoff. Logged when lost. */
  async function writeServerErrors(
    id: string,
    count: number,
    parkedCause?: ParkedCause
  ): Promise<void> {
    await storage
      ?.updateOutboxEntry(
        id,
        { serverErrors: count, ...(parkedCause ? { parkedCause } : {}) },
        deviceKey()
      )
      .catch((err: unknown) =>
        log(`[OUTBOX] ${id.slice(0, 8)}… 5xx count ${count} not persisted: ${String(err)}`)
      );
  }

  /**
   * The generic retry of an ATTACHMENT, bounded ONLY for local failures (see
   * {@link isLocalAttachmentFailure}): the Nth consecutive one parks the entry. Every other failure
   * is held on the ladder without a count and resets the run - the network and the server are
   * waited out, never held against the file. Any other entry kind is held without a count (cheap
   * now that a queue read decodes no file, and the ladder tops at 60 s).
   */
  function countedHold(
    entry: OutboxEntry,
    e: unknown,
    describe?: (attempts: number) => string,
    opts: { transport?: boolean; repair?: boolean; quiet?: boolean } = {}
  ): Promise<FlushOutcome> | FlushOutcome {
    const local = outboxKindHoldsBlob(entry.kind) && isLocalAttachmentFailure(e);
    if (local) {
      const count = (unexpected.get(entry.id) ?? 0) + 1;
      unexpected.set(entry.id, count);
      if (count >= MAX_UNEXPECTED_ATTEMPTS) {
        return parkAsError(entry, `${count} attempts in a row failed (${String(e).slice(0, 120)})`);
      }
    }
    return holdForRetry(
      entry,
      describe ??
        ((attempts) =>
          `[OUTBOX] ${entry.id.slice(0, 8)}… transient failure (attempt ${attempts}): ${String(e).slice(0, 80)}`),
      { ...opts, local }
    );
  }

  /** Flush a single entry. Returns the outcome so the loop can schedule backoff/chaining. */
  async function flushOne(
    entry: OutboxEntry,
    heldBack: ReadonlySet<string> = new Set()
  ): Promise<FlushOutcome> {
    // Withdrawn after this flush read its snapshot of the queue. The row is already gone, so this
    // is the only thing standing between a message the user deleted and the wire.
    // THE MARK IS NOT CONSUMED HERE. The withdrawal's delete may still be pending, and a second
    // pass of this lane would re-read the row, find no mark and send it (review of #1887). The
    // mark is dropped by `pruneCancelled`, once the row is gone and no lane runs.
    if (cancelled.has(entry.id)) {
      clearUpload(entry.id);
      // An ended upload of a withdrawn message has nothing left to do; a running one forgets itself.
      if (uploadTasks.get(entry.id)?.settled) uploadTasks.delete(entry.id);
      log(
        `[OUTBOX] ${entry.id.slice(0, 8)}… cancelled before it was sent - dropped, not delivered`
      );
      return 'gone';
    }

    // ADOPTED BUT NOT CLAIMED: a background drain may still send it from the mirror. Held, with its
    // successors (order), until a mirror write holding it lands - `writeMirror` raises the flush.
    if (unclaimed.has(entry.id)) {
      log(
        `[OUTBOX] ${entry.id.slice(0, 8)}… waits: adopted from the native mirror, not claimed yet`
      );
      return 'skip';
    }
    // Consumed here, whether or not the backoff was still running, so a stale arming cannot outlive
    // the reconnect it came from.
    if (forbiddenParked.has(entry.id)) return 'skip';
    // ITS UPLOAD IS ON THE WIRE, OUTSIDE THE LANE (WP-OFF-9): nothing to do until it ends, and
    // nothing read - not the payload, not the group - on each pass a text enqueued meanwhile causes.
    const task = uploadTasks.get(entry.id);
    if (task && task.settled === null) return 'uploading';
    // ITS UPLOAD FAILED: classified HERE, in the lane, through the very path that classified it when
    // the lane awaited the transfer - a refusal, a give-up, a transport hold, a retry on request.
    if (task?.settled && !task.settled.ok) {
      uploadTasks.delete(entry.id);
      return uploadPhaseOutcome(
        await settleFailure(entry, entry.conversationId, task.settled.error)
      );
    }
    const resumed = takeResume(entry.id);
    // A manual retry (or a reconnect's resume) is a fresh start for the no-answer count.
    if (resumed) {
      noAnswer.delete(entry.id);
      bestLoaded.delete(entry.id);
      unexpected.delete(entry.id);
      // THE MEMBER'S RETRY of a text failed on 5xx: the retry wrote the count back to 0, and this
      // snapshot may predate that write. A reconnect's resume never reaches here (not `serverFailed`).
      if (serverFailed.delete(entry.id)) {
        entry = {
          ...entry,
          serverErrors: 0,
          unavailableAnswers: unavailableRunStart(entry.unavailableAnswers ?? 0),
        };
      }
    }
    // PARKED IS NOT BLOCKING: the entry waits for the member, and what was written after it goes.
    if (!resumed && parked.has(entry.id)) return 'parked';
    parked.delete(entry.id);
    // FAILED ON 5xx, read from the DURABLE count: after a reload as well as in this page life.
    if (!resumed && isServerFailureTerminal(entry)) {
      return parkServerFailure(entry, terminalFailureCause(entry), true);
    }
    // Reset elsewhere (a retry in another tab wrote the count back): it goes again, said once.
    if (serverFailed.delete(entry.id)) {
      clearUpload(entry.id);
      log(`[OUTBOX] ${entry.id.slice(0, 8)}… failed text retried (count reset) - sending again`);
    }
    // AN UPLOAD THAT JUST ENDED makes its message due at once: the backoff on the row belonged to the
    // upload attempts before it, never to a send that has not been tried.
    // ONCE: the first attempt consumes it, so a send that fails after the upload keeps its backoff.
    const uploadEnded = task?.settled?.ok === true && task.sendDue;
    if (!resumed && !uploadEnded && entry.nextAttemptAt && entry.nextAttemptAt > Date.now()) {
      log(
        `[OUTBOX] ${entry.id.slice(0, 8)}… skipped, backing off for ${entry.nextAttemptAt - Date.now()}ms (attempt ${entry.attempts})`
      );
      // Backing off on its UPLOAD, an attachment holds only what depends on it (WP-OFF-9).
      return entry.kind === 'media' && uploadOwed.has(entry.id) ? 'uploading' : 'skip';
    }
    if (task) task.sendDue = false;

    // The MLS outbox is for DMs/groups only. A channel entry (server-authoritative, no MLS group)
    // can only have leaked in through a bug: it would loop forever on requestReAdd 500s. Drop it so
    // a stale entry cannot storm the delivery service.
    if (isChannelConversationId(entry.conversationId)) {
      log(`[OUTBOX] ${entry.id.slice(0, 8)}… channel entry - dropped (channels do not use MLS)`);
      await storage
        ?.deleteOutboxEntry(entry.id)
        .catch(swallowed('OUTBOX', 'deleting a leaked channel entry'));
      return 'error';
    }

    // ITS UPLOAD ENDED IN THIS PAGE LIFE: the task holds the payload, bytes dropped, with the ref to
    // send - so the row is not read a second time, and a ref whose row write failed is still sent
    // (that loss costs a second upload only after a kill).
    // ITS QUOTE COMES BACK WITH IT: the slim row this entry was read as holds no `replyTo`, and a file
    // sent as a reply went out - and was stored - as a plain photo (seen on the iPhone after a cold
    // start, 2026-11-27: the peer never had the quote either).
    if (entry.kind === 'media' && task?.settled?.ok)
      entry = {
        ...entry,
        media: task.settled.media,
        ...(entry.replyTo || !task.replyTo ? {} : { replyTo: task.replyTo }),
      };

    // THE PAYLOAD OF AN ATTACHMENT IS READ HERE AND NOWHERE EARLIER: the queue read returns a media
    // entry as its scheduling columns only, because decoding the file is what froze a Pixel 6a once
    // per backoff (2026-10-10). Every skip above returns before this line, so an entry that is not
    // due costs a row of numbers - and a due one is decoded exactly once.
    if (entry.kind === 'media' && !entry.media) {
      try {
        // TIMED, because this read is where a 13 MB attachment's 'waiting' bubble was spent and no
        // line said how long it took (Mi 9T, alpha.4: ~60 s before the first progress).
        const readFrom = Date.now();
        const full = await storage?.getOutboxEntry(entry.id, deviceKey());
        if (full) {
          log(
            `[OUTBOX] ${entry.id.slice(0, 8)}… payload read in ${Date.now() - readFrom} ms (${full.media?.fileBytes?.length ?? 0} file bytes)`
          );
        }
        if (!full) {
          // Withdrawn between the `cancelled` check above and this read - or between the row read
          // and the blob read inside it, which the storage layer re-asks before calling a missing
          // blob a lost attachment: consume it, like that check.
          cancelled.delete(entry.id);
          clearUpload(entry.id);
          log(`[OUTBOX] ${entry.id.slice(0, 8)}… no longer queued - nothing to send`);
          return 'gone';
        }
        entry = full;
      } catch (e) {
        if (e instanceof OutboxPayloadUnreadableError) {
          // A blob the platform evicted (iOS WKWebView under storage pressure) or that no longer
          // opens is the attachment LOST on this device: said so, because "cannot be decrypted"
          // would send the reader after the PIN.
          const gone =
            e.cause instanceof OutboxBlobMissingError || e.cause instanceof OutboxBlobCorruptError;
          return parkAsError(
            entry,
            gone
              ? `its attachment is no longer readable on this device (${(e.cause as Error).name})`
              : `its payload cannot be decrypted (${String(e.cause).slice(0, 80)})`
          );
        }
        // A row that exists but cannot be loaded is a LOCAL failure, and whether the upload already
        // happened is unknown here, so the bubble is left as it is.
        return countedHold(
          entry,
          new LocalAttachmentError('the queued row could not be read', e),
          undefined,
          {
            quiet: true,
          }
        );
      }
    }
    // A SEND OF A CHAT-REEL TAKE (RC-13) holds no file: it takes its take's once that is uploaded.
    if (entry.kind === 'media' && entry.media?.takeId && !entry.media.uploadedRef) {
      const resolved = await resolveTakeSend(entry);
      if (typeof resolved === 'string') return resolved;
      entry = resolved;
    }
    if (entry.kind === 'media' && entry.media && !entry.media.uploadedRef) uploadOwed.add(entry.id);
    // A FILE SENT AS A REPLY WAITS FOR WHAT IT QUOTES, like a text reply (`dependsOnAny`). Decided
    // HERE because its quote lives in the encrypted payload, which the lane's queue read leaves
    // undecoded for a media row: only the full row, loaded above, names it.
    if (entry.kind === 'media' && entry.replyTo && heldBack.has(entry.replyTo.id)) {
      log(
        `[OUTBOX] ${entry.id.slice(0, 8)}… waits: the file quotes ${entry.replyTo.id.slice(0, 8)}…, which is not sent yet`
      );
      return 'uploading';
    }

    const terminalId = entry.conversationId;
    // THE SEAL BARRIER COMES BEFORE THE GATES, FOR AN UPLOADED FILE. The flush's own barrier is an
    // upload back - minutes on a weak link - and a lane woken by the upload's end does not pass it
    // again, so commits that arrived meanwhile could still be unapplied: the file would be sealed at
    // a stale epoch the up-to-date members cannot open (review of #2874, L1). ORDER, NOT A RE-CHECK:
    // taken after the gates, a drained Remove naming this device (a real eviction, or the Remove half
    // of a re-admission) was invisible to them, and the send then learnt it by FAILING - the file
    // lost as `evicted-late`, a false "the Remove commit never reached it", and a permanent removal
    // notice just before the Welcome. Taken here, the health and membership gates read the drained
    // state and the send follows them with no await between. Free when the queue is idle, which is
    // the steady state.
    // THE QUOTE IS DECIDED BEFORE THE BARRIER, never after the gates: `decideQuote` is a store read and
    // a network round trip, and the promise below is NO AWAIT from the gates to the send.
    let decidedMediaQuote: Awaited<ReturnType<typeof decideQuote>> | undefined;
    if (entry.kind === 'media' && entry.media?.uploadedRef) {
      // A FAILED READ THROWS ON PURPOSE (a reply is never blanked on a failure): it is an ordinary
      // transient failure, settled like the send's own - an attempt, a backoff - and never allowed
      // to escape the flush, which would skip the settle and stop the whole lane.
      try {
        decidedMediaQuote = await decideQuote(entry);
      } catch (e) {
        return settleFailure(entry, terminalId, e);
      }
      await mlsService
        .waitForMessageQueueIdle('outbox media seal', null)
        .catch((e) =>
          log(
            `[OUTBOX] ${entry.id.slice(0, 8)}… incoming-queue barrier before the media seal failed, sealing at a possibly stale epoch: ${String(e)}`
          )
        );
    }
    // Read BEFORE the gate: a ready announcement landing after it finds this entry in no set yet.
    const readySeen = readyAnnouncements.get(terminalId) ?? 0;
    const sendable = deps.isGroupHealthy(terminalId);

    // GROUP DELETED SERVER-SIDE - ASKED ONLY WHERE THE ANSWER CHANGES WHAT HAPPENS NEXT.
    //
    // `GET /api/mls/groups/:id` was asked before EVERY send, and on a text reply it was the largest
    // single step of the flush: 148-245 ms of a ~450 ms flush on the Mi 9T (2026-10-12, dev), one
    // full round trip before the encrypt. For a sendable group the POST asks the same question
    // atomically - the delivery service refuses a deleted group with a typed 410
    // (`GroupDeletedError`, the `group-deleted` arm in the catch below), which reaches the same
    // `failPermanently` with the same cause - and the pre-flight could never be the whole answer
    // anyway, since a deletion can land inside its round trip. So it is asked where the POST is NOT
    // the next step:
    //  - an unsendable group goes to the re-add below, which never reaches the server's refusal: a
    //    deleted group there would be re-added for ever instead of retired;
    //  - a media entry uploads its file before the POST, and a deleted group must not cost that.
    //    Once uploaded, its POST is the next step and answers the question itself.
    if (!sendable || (entry.kind === 'media' && !entry.media?.uploadedRef)) {
      const groupMeta = await mlsService.getGroupMeta(terminalId).catch((e: unknown) => {
        log(
          `[OUTBOX] ${entry.id.slice(0, 8)}… group ${terminalId.slice(0, 8)}… unreadable before the send (${String(e).slice(0, 80)}) - the send path decides`
        );
        return null;
      });
      if (groupMeta?.deletedAt) {
        return failPermanently(entry, terminalId, 'group-deleted');
      }
    }

    // Group not sendable yet: trigger recovery (external join / welcome_request) and retry later.
    // Logged because this branch holds a message back indefinitely while reporting nothing: a
    // conversation stuck here looks, from the outside, exactly like a message that was delivered.
    if (!sendable) {
      await deps
        .requestReAdd(terminalId)
        .catch((e) =>
          log(`[OUTBOX] Re-add request for ${terminalId.slice(0, 8)}… failed: ${String(e)}`)
        );
      // THE RECOVERY'S OWN END IS AN ANSWER FOR THIS ENTRY TOO. `requestReAdd` retires the row when the
      // server proves this device has no seat left (`stopRecovering`) - the end of a re-admission whose
      // Welcome never came, among others - and it returns at once on a row already retired. Holding
      // after that was holding for ever behind a bubble that said `pending`: the row is read AFTER
      // the call, and a retired one fails the entry visibly (review of #2804).
      // WITHDRAWN DURING THE RE-ADD (the recovery's own end purged the row, and a remover withdraws the
      // group's entries): nothing is held, said or written for an entry that is already gone.
      if (cancelled.has(entry.id)) {
        log(
          `[OUTBOX] ${entry.id.slice(0, 8)}... withdrawn during the re-add of ${terminalId.slice(0, 8)}... - not held`
        );
        return 'gone';
      }
      const key = findConversationKeyByGroupId(conversations, terminalId);
      if (key && conversations.get(key)?.lifecycle === 'removed') {
        return failPermanently(entry, terminalId, 'removed');
      }
      // Through `holdForRetry`, which is what this branch did not do: it returned `'retry'` having
      // written nothing, so the entry had neither a clock of its own nor a count of how long it had
      // been held. See that function for what each of the two fields actually decides.
      return holdForGroup(
        entry,
        readySeen,
        (attempts) =>
          `[OUTBOX] ${entry.id.slice(0, 8)}… held: group ${terminalId.slice(0, 8)}… not sendable, re-add requested (attempt ${attempts})`
      );
    }

    // EVICTED: the other permanent failure, and the reason this is a QUESTION rather than a caught
    // refusal. A Remove commit naming this device is authoritative - signed, ordered, and applied
    // identically by every other member - so there is nothing to confirm and nothing to repair.
    // Asked here, one cheap call before the wire is touched, an evicted group never encrypts and
    // never sends; the `EVICTED` arm in the catch below is left as the accusation it should be.
    //
    // The health gate above has already established the group is held locally, which is the only
    // case `isGroupActive` throws for - so a throw here is a genuine read failure, and a read
    // failure is NOT an eviction. Retried rather than guessed: the two are opposite facts and only
    // one of them destroys a queued message.
    let stillMember: boolean;
    try {
      stillMember = await mlsService.isGroupActive(terminalId);
    } catch (e) {
      log(
        `[OUTBOX] ${entry.id.slice(0, 8)}… membership of ${terminalId.slice(0, 8)}… unreadable: ${String(e).slice(0, 80)} - retrying`
      );
      return 'retry';
    }
    if (!stillMember) {
      return failPermanently(entry, terminalId, 'evicted');
    }

    patchStatus(entry.id, 'sending', entry.conversationId);
    logMlsMetric({ kind: 'outbox_flush_attempt', conversationId: terminalId });

    // An attachment that still owes its upload: what fails before the transfer starts is an upload
    // failure too, and holds back only what depends on it.
    let uploadPhase = false;
    try {
      // Media: start the upload OUTSIDE the lane, or - once it ended - build proto + envelope.
      let proto: Uint8Array;
      let mediaContent: string | undefined;
      // What an accepted frame makes permanent (a blanked quote); nothing for any other entry.
      let commitQuote: () => Promise<void>;
      if (entry.kind === 'media') {
        const media = entry.media;
        if (!media) throw new LocalAttachmentError('the queued attachment has no payload');
        if (!media.uploadedRef) {
          uploadPhase = true;
          if (!deps.uploadMedia) throw new Error('uploadMedia callback not provided');
          if (!media.fileBytes || media.fileBytes.length === 0) {
            throw new OutboxAttachmentEmptyError(media.size);
          }
          // CHECK AND CLAIM WITH NO AWAIT BETWEEN THEM (the running-task check at the top is many
          // awaits back): two passes of one lane must never start two transfers of one file.
          if (uploadTasks.get(entry.id)?.settled === null) return 'uploading';
          startUpload(entry, media);
          return 'uploading';
        }
        // NO AWAIT FROM THE GATES ABOVE TO THE SEND BELOW: the inbound-queue barrier this entry owes
        // is taken BEFORE the gates (THE SEAL BARRIER above), so they read the post-drain state.
        // A file sent as a reply quotes under the SAME exclusion-window rule as a text reply, decided
        // before the barrier (above) so nothing is awaited here.
        const decided = decidedMediaQuote ?? { entry, commit: async () => {} };
        commitQuote = decided.commit;
        const prepared = buildMediaMessage(entry, media, media.uploadedRef, decided.entry.replyTo);
        proto = prepared.proto;
        mediaContent = prepared.content;
        // The upload has completed, so the blob is readable before MLS acknowledges the message.
        // Replace the optimistic empty ref now; waiting for sendMessage leaves media at `''` during
        // the whole network race and a renderer that observed that state stays on its skeleton.
        updateMessageContent(entry.id, mediaContent, entry.conversationId);
      } else {
        const decided = await decideQuote(entry);
        commitQuote = decided.commit;
        proto = buildOutboxProto(decided.entry) ?? new Uint8Array(0);
      }

      // THE ENTRY IS RE-READ FROM THE STORE - the last awaits before the claim. A re-key moves queued
      // entries to another group and a removal withdraws them, from any tab and from inside the inbound
      // drain, and neither waits for this lane (a wait is a deadlock): this lane is the one that checks.
      // The decisions below read what these two reads returned and the claim follows them with NO await
      // in between, so what this lane sends is an entry that stood in THIS group when it looked.
      let storedGroup: string | null = null;
      let deletedHere = false;
      // Read BEFORE the store reads below and compared after them (see `rekeyGeneration`).
      const generationBefore = rekeyGeneration.get(terminalId) ?? 0;
      if (storage) {
        try {
          // THE GROUP IS READ LAST: the claim below follows this read with no await, and a move that
          // committed before the read shows in it.
          deletedHere = (await storage.wasConversationDeleted?.(terminalId)) === true;
          storedGroup = await storage.getOutboxEntryGroup(entry.id);
        } catch (err) {
          // A read failure is a retry like any other: the backoff is written, never a hot loop.
          return holdForRetry(
            entry,
            (attempts) =>
              `[OUTBOX] ${entry.id.slice(0, 8)}... its row could not be re-read before the send (${String(err).slice(0, 80)}) - retry ${attempts} later`,
            {}
          );
        }
        if (storedGroup === null) {
          log(
            `[OUTBOX] ${entry.id.slice(0, 8)}... gone from the queue (withdrawn or moved by another path) - not sent from ${terminalId.slice(0, 8)}...`
          );
          return 'gone';
        }
        if (storedGroup !== terminalId) {
          log(
            `[OUTBOX] ${entry.id.slice(0, 8)}... now queued for ${storedGroup.slice(0, 8)}... (its conversation was re-keyed) - not sent from ${terminalId.slice(0, 8)}..., that group's lane sends it`
          );
          return 'moved';
        }
        // A MOVE OF THIS GROUP'S ENTRIES IS IN PROGRESS HERE: the read above may predate its commit
        // (the store answered before the write landed), so it cannot be trusted to say the entry still
        // stands in this group. Checked synchronously and answered `moved` - not settled, and the next
        // flush sends whatever the move left (a failed move leaves its owed record for that flush).
        if (moving.has(terminalId) || (rekeyGeneration.get(terminalId) ?? 0) !== generationBefore) {
          log(
            `[OUTBOX] ${entry.id.slice(0, 8)}... its group ${terminalId.slice(0, 8)}... is being re-keyed right now - not sent from it`
          );
          return 'moved';
        }
        if (deletedHere && !isServerFailureTerminal(entry)) {
          await withdraw(entry.id, 'removed');
          return 'gone';
        }
      }
      // LAST LOOK, WITH NO AWAIT BEFORE THE CLAIM. The check at the top of this function is many
      // awaits back (the health gate, `isGroupActive`, an upload): a withdrawal landing in between
      // was answered "never sent" and the frame went out anyway (review of #1887). From here on the
      // id is in `inFlight`, which every withdrawal reads, so the two can no longer both miss.
      if (cancelled.has(entry.id)) {
        clearUpload(entry.id);
        log(`[OUTBOX] ${entry.id.slice(0, 8)}… withdrawn just before the send - not delivered`);
        return 'gone';
      }
      // THE LEAD MAY HAVE LEFT DURING THE AWAITS ABOVE (an upload, the gates): a page the browser
      // froze released the lock (`tabLeader.ts`, `watchPageLifecycle`) and resumed here. The entry
      // stays queued for the tab that leads now; the service refuses the same thing at the encrypt.
      // The state's fact, as at the top of the flush: a tab promoted in place does not send either.
      if (!mlsGestureHost().runsHere()) throw new FollowerTabSendError(terminalId, 'lead-lost');
      // HELD UNTIL THE SENT ROW IS DELETED, NOT ONLY WHILE THE POST RUNS. A sent row stays queued
      // through `persistSent` and its own delete, and a withdrawal reading it there was answered
      // "never sent" for a frame the peers already had - so no `delete_message` went out.
      // ONE ATTEMPT PER ID: a re-key can have the entry named by two lanes (the old group's, still in its
      // attempt, and the new group's); the one already on the wire is the only one.
      if (inFlight.has(entry.id)) {
        log(
          `[OUTBOX] ${entry.id.slice(0, 8)}... already on the wire from another lane - not sent twice`
        );
        return 'skip';
      }
      inFlight.add(entry.id);
      try {
        const sent: SentFrame = await mlsService.sendMessage(
          terminalId,
          proto,
          entry.id,
          deliveryForOutboxEntry(entry)
        );
        // A KNOWN CRASH WINDOW, AND WHY IT IS ACCEPTED: a kill between the accepted send and this
        // write leaves the local entry and echo with the quote text the frame did not carry. The
        // text is this device's own (it was decrypted here), so nothing reaches anyone who was out;
        // only this device keeps showing it. The window is one storage write wide
        // (history-reconciliation).
        await commitQuote();
        // THE SENDER'S OWN COPY GETS THE SERVER TIME every recipient's copy carries. A sender never
        // receives its frame back, so this answer is the only place it can come from - and an
        // undated copy cannot be placed against an exclusion window (a Remove holds against a later
        // re-add, user 2026-10-14). A control frame is not a message: its entry id is a random id
        // of its own (`queueControlEvent`), naming no row, so there is no copy to date.
        if (entry.kind !== 'control') {
          if (sent.receivedAt !== null)
            patchServerTimestamp(entry.id, sent.receivedAt, entry.conversationId);
          else log(`[OUTBOX] ${entry.id.slice(0, 8)}… sent, the server answered no receive time`);
        }
        // The media envelope was installed immediately after upload, before the MLS send.
        await persistSent(terminalId, entry.id, {
          body: proto,
          proof: sent.authorProof,
          control: entry.kind === 'control',
        });
        patchStatus(entry.id, 'sent', entry.conversationId);
        clearUpload(entry.id);
        transportHeld.delete(entry.id);
        repairHeld.delete(entry.id);
        unexpected.delete(entry.id);
        uploadTasks.delete(entry.id);
        uploadOwed.delete(entry.id);
        // The tab that composed this may be a follower, whose own echo is still showing `pending`.
        publishOutboxEntrySent(
          entry.id,
          mediaContent,
          entry.kind !== 'control' ? sent.receivedAt : null,
          entry.conversationId
        );
        // A SEND OF A TAKE (RC-13) is marked on its take BEFORE its row goes, so the take knows it
        // went even when this row was its last trace.
        const takeId = entry.kind === 'media' ? entry.media?.takeId : undefined;
        if (takeId) await markSendSent(takeId, entry.id);
        // A delete that fails leaves a SENT entry in the queue, so the next flush sends it again.
        // The receiver deduplicates on messageId, but the retry is worth seeing in a log.
        await storage
          ?.deleteOutboxEntry(entry.id)
          .catch((e) =>
            log(
              `[OUTBOX] ${entry.id.slice(0, 8)}… sent but still queued (delete failed): ${String(e)}`
            )
          );
      } finally {
        inFlight.delete(entry.id);
      }
      logMlsMetric({
        kind: 'outbox_flush_success',
        conversationId: terminalId,
        latencyMs: Date.now() - entry.sentAt,
      });
      log(`[OUTBOX] ${entry.id.slice(0, 8)}… sent in ${terminalId.slice(0, 8)}…`);
      await settleTakeOfSend(entry, 'a send went');
      return 'sent';
    } catch (e) {
      const outcome = await settleFailure(entry, terminalId, e);
      return uploadPhase ? uploadPhaseOutcome(outcome) : outcome;
    }
  }

  /**
   * An UPLOAD failure that is held for a retry holds back only what depends on the attachment
   * (WP-OFF-9): nothing of the message has left, so the text written after it may go. Every other
   * outcome - parked, refused, gone - already says what it is.
   */
  function uploadPhaseOutcome(outcome: FlushOutcome): FlushOutcome {
    return outcome === 'retry' ? 'uploading' : outcome;
  }

  /**
   * Classifies a failed attempt of `entry` - its MLS send, or its upload, which the lane receives
   * from the task that ran it outside the lane - and applies its disposition. ONE PATH FOR BOTH, so
   * an upload failure ends exactly as it did when the lane awaited the transfer itself.
   */
  async function settleFailure(
    entry: OutboxEntry,
    terminalId: string,
    e: unknown
  ): Promise<FlushOutcome> {
    // EVICTED: permanent, and the second place it can be learnt rather than the first. The Remove
    // commit named this device when it merged, and `retireIfEvicted` acts on it there - so
    // reaching here means the commit never arrived (a device offline across the whole removal,
    // then sending before it drains). The fallback is a SIGNAL: it is logged as the miss it is,
    // and it must never become the path eviction is normally discovered on.
    // NOT A DEFERRAL, and the retry below is not what lifts it: the server says this device holds
    // no leaf in the group, which only a Welcome or an external commit changes. The entry STAYS -
    // the message is never lost, and it goes out intact once the device is a member - but the line
    // has to accuse, because reaching here means `isGroupActive` answered YES one call earlier and
    // the two views of this device's membership disagree. That is the Welcome-livelock signature
    // in `docs/wiki/backlog.md`, and it is the only place a sender can observe it.
    // ONE READ OF THE DISCRIMINATOR, used by all three branches below. It was classified three
    // times for the same error, which is three chances for the arms to drift apart on what they
    // think happened.
    // A TRANSFER THE MEMBER ENDED ON PURPOSE, read from the TYPE the transport threw. Cancel: the
    // row is already withdrawn (`cancelPending` deleted it before aborting), so this is only the
    // flush learning of it. Retry: not a failure at all - the member asked for another attempt
    // now, so the backoff is skipped and the lane re-runs at once.
    // THIS DOCUMENT STOPPED LEADING MID-SEND: nothing was posted (a frame sealed before the lead left
    // is counted and dropped, `BaseMlsService.emitFrame`), so the entry is the leader's to send.
    // No attempt is counted and nothing is written - a follower never flushes, so nothing here would
    // ever read it.
    if (e instanceof FollowerTabSendError) {
      log(
        `[OUTBOX] ${entry.id.slice(0, 8)}… not sent here: this tab stopped leading during the send - it stays queued for the leader`
      );
      return 'skip';
    }
    if (e instanceof UploadAbortedError) {
      if (e.reason === 'retry') {
        log(`[OUTBOX] ${entry.id.slice(0, 8)}… upload restarted on request`);
        resuming.add(entry.id);
        laneRerun.add(entry.conversationId);
        return 'retry';
      }
      cancelled.delete(entry.id);
      clearUpload(entry.id);
      log(`[OUTBOX] ${entry.id.slice(0, 8)}… upload cancelled - the transfer was aborted`);
      return 'gone';
    }
    // WITHDRAWN WHILE IT WAS ON THE WIRE: its row is already deleted, so no disposition below can
    // apply - there is nothing left to park, count or retry. Whatever the server answered, the entry
    // is over; the line says what that means for the reason it was withdrawn.
    const withdrawnAs = cancelled.get(entry.id);
    if (withdrawnAs) {
      clearUpload(entry.id);
      const answer = refusalStatus(e) ?? (e instanceof Error ? e.name : 'unknown');
      const meaning: Record<WithdrawReason, string> = {
        // The author's delete already went as an event (the withdrawal answered "maybe sent"), and
        // it is harmless now: the members never got the frame it deletes.
        user: 'deleted by its author while on the wire, and the send failed - the members never got it',
        superseded:
          'superseded while on the wire, and the send failed - the newer entry carries it',
        exit: 'withdrawn by the group exit while on the wire, and the send failed - the group is being left',
        removed:
          'withdrawn with its removed conversation while on the wire, and the send failed - the conversation is gone from this device',
        'other-tab': 'withdrawn by another tab while on the wire, and the send failed',
      };
      log(`[OUTBOX] ${entry.id.slice(0, 8)}… ${meaning[withdrawnAs]} (${answer}) - dropped`);
      return 'gone';
    }
    // ANY OTHER ANSWER BREAKS A RUN OF 5xx, so the count is truly consecutive. A transport failure is
    // not an answer and leaves it as it is.
    if (!(e instanceof SendServerError) && isSendAnswer(e) && (entry.serverErrors ?? 0) > 0) {
      log(
        `[OUTBOX] ${entry.id.slice(0, 8)}… answered ${refusalStatus(e) ?? (e as Error).name} after ${entry.serverErrors} 5xx in a row - the run is reset`
      );
      await writeServerErrors(entry.id, 0);
      entry = { ...entry, serverErrors: 0 };
    }
    const kind = classifyOutgoingSendError(e);
    if (kind === 'sender-not-active') {
      log(
        `[OUTBOX] ${entry.id.slice(0, 8)}… REFUSED by the server: this device holds no leaf in ${terminalId.slice(0, 8)}… while the local MLS state says it is a member - the roster and the tree disagree, and only a Welcome or an external commit lifts it`
      );
      // AND THE REPAIR IS DRIVEN FROM HERE, because this is the only place that holds the proof.
      //
      // Observing the livelock and doing nothing about it is what made it permanent. The entry
      // stayed, the backoff ladder ran to its 60 s ceiling and re-posted for ever, and every
      // mechanism that could have repaired the group declined to look at it: the connection sync
      // and the SYNC_WATCHDOG both skip a group the WASM holds, and the watchdog additionally
      // called `cancelReAdd` on it every 5 s, so the one bit of recovery bookkeeping that might
      // have survived was cleared on a cadence. Measured 2026-09-04 with eight messages at
      // attempt 18-23 against a `pending` roster seat two and a half hours old.
      //
      // A RETRY IS NOT A REPAIR, AND THIS FRAME PROVES WHICH IS OWED. The server has just stated
      // that this device holds no leaf; re-posting the same frame cannot change that, so the
      // ladder below is only what keeps the MESSAGE (it is never lost, and goes out intact once
      // the device is a member again). The seam is what makes that "once" arrive. It is throttled
      // on the shared recovery cooldown, so calling it from a flush that runs every 2 s is safe.
      await deps
        .recoverRosterDisagreement(terminalId)
        .catch((err) =>
          log(
            `[OUTBOX] roster repair for ${terminalId.slice(0, 8)}… failed: ${String(err).slice(0, 120)}`
          )
        );
    }
    // THE SERVER SAYS THE GROUP IS GONE. For a sendable text or control entry this is where a
    // deletion is learnt at all (no pre-flight is asked, see above); for a media entry it is a
    // deletion that landed after the pre-flight read the group as alive. The same permanent
    // disposition either way - one `cause`, so a reader cannot tell the seams apart and does not
    // have to.
    if (kind === 'group-deleted') {
      log(
        `[OUTBOX] ${entry.id.slice(0, 8)}… send REFUSED: ${terminalId.slice(0, 8)}… is deleted on the server (410 on this frame)`
      );
      return failPermanently(entry, terminalId, 'group-deleted');
    }
    // AN ANSWER IS NEVER TRANSIENT. A refusal the media service (or the gateway in front of it)
    // gave to THIS upload is read from the TYPE the throw carried (status and origin, never the
    // message), and no retry changes it: the ladder used to re-post the same body once a minute for
    // ever (attempt 806 on a 413, 2026-10-07; a 403 CrowdSec ban page on every 10 MiB+ body,
    // 2026-10-10, which spun the bubble for ever). It accuses: each is the visible end of an upload
    // path that shipped something the other side cannot take.
    const refusal = uploadRefusalCause(e);
    if (refusal === 'blocked') {
      log(
        `[OUTBOX] ${entry.id.slice(0, 8)}… upload BLOCKED by the gateway (${String(e).slice(0, 120)}) - parked for a manual retry, entry kept`
      );
      console.error(`[OUTBOX] upload blocked by the gateway: ${String(e).slice(0, 120)}`);
      parked.add(entry.id);
      patchStatus(entry.id, 'pending', entry.conversationId);
      patchUpload(entry.id, { phase: 'blocked' });
      return 'parked';
    }
    // THE UPLOAD NEVER GOT AN ANSWER, THREE TIMES RUNNING, ONLINE: not a link to wait out but a
    // path that does not work (a relay refusing early and closing mid-body delivers no status).
    // Terminal and member-visible - kept, parked, retry and delete offered - never an endless
    // "sending". It accuses, because it is the visible end of something upstream.
    if (e instanceof UploadGaveUpError) {
      const line = `[OUTBOX] ${entry.id.slice(0, 8)}… upload FAILED: no answer on ${e.attempts} attempts in a row (${String(e.cause).slice(0, 120)}) - parked for a manual retry, entry kept`;
      console.error(line);
      log(line);
      parked.add(entry.id);
      // TERMINAL UNTIL THE MEMBER ACTS: a reconnect resumes every `transportHeld` entry, and the
      // attempt that gave up was held as a transport failure - leaving it there would restart it
      // behind a bubble still saying `failed`.
      transportHeld.delete(entry.id);
      repairHeld.delete(entry.id);
      patchStatus(entry.id, 'pending', entry.conversationId);
      patchUpload(entry.id, { phase: 'failed' });
      return 'parked';
    }
    // THE TAKE COULD NOT BE PREPARED (RC-5): the encoder refused it, or its result could not be
    // stored. About this device and this file, never the link - so no ladder; the take is KEPT and
    // the member retries (a new preparation) or deletes.
    if (e instanceof OutboxPrepareInterruptedError) return holdForView(entry, false);
    if (e instanceof OutboxPrepareError) {
      return parkAsError(entry, `${e.message} (${String(e.cause).slice(0, 120)})`);
    }
    // REFUSED BY THE PREPARER, a fact of the file or the engine (too long, unreadable, a codec it
    // cannot encode): another preparation answers the same, so a retry button would be a lie. Failed
    // for good, with the preparer's own sentence in the thread.
    if (e instanceof OutboxPrepareRefusedError) {
      return failPermanently(entry, terminalId, 'unpreparable', e.notice);
    }
    // AN ATTACHMENT WITH NO BYTE CANNOT BE SENT, BY ANYONE, EVER: failed for good at its first
    // meeting, with its line in the thread - never the ladder, which retried one six times (P1,
    // 1.8.1). It accuses: an entry is never queued without its bytes, so reaching this is an
    // enqueue path that skipped the proof (`ownPickedFile`).
    if (e instanceof OutboxAttachmentEmptyError) {
      const line = `[OUTBOX] ${entry.id.slice(0, 8)}… media entry in ${terminalId.slice(0, 8)}… holds NO BYTES (declared ${e.declaredSize}) - it was queued without its file; failed for good`;
      console.error(line);
      log(line);
      return failPermanently(entry, terminalId, 'empty-attachment');
    }
    if (refusal) {
      const detail = `${entry.kind} entry${entry.media ? ` (${entry.media.size} bytes)` : ''}`;
      const line = `[OUTBOX] ${entry.id.slice(0, 8)}… upload REFUSED (${refusal}: ${String(e).slice(0, 120)}) - ${detail} in ${terminalId.slice(0, 8)}…: no retry can succeed, giving up`;
      console.error(line);
      log(line);
      return failPermanently(entry, terminalId, refusal);
    }
    // A 403 IS AN ANSWER ABOUT THE CALLER, read from the TYPE (`SendForbiddenError` is an
    // `ApiRefusalError`), and re-posting the same frame cannot change who the caller is. The
    // ladder re-posted six entries 23 times on a bench phone whose token named another account
    // (2026-10-10). The entry is KEPT - nothing the user wrote is lost, and it goes out after a
    // sign-in - but it is PARKED for this controller's life (a new sign-in builds a new one), and
    // the line accuses: the 403 is the visible end of an identity or authorization defect upstream.
    // A 403 FROM THE EDGE (CrowdSec ban page, not the gateway's JSON) is about the NETWORK PATH,
    // so it is not parked: a sign-in cannot lift it, the ban expiring does. It climbs the ladder
    // on the backoff ladder (a reconnect does not lift it, so it is not `transport`), accuses, and tells the user ONCE per conversation.
    if (e instanceof SendEdgeRefusedError) {
      const line = `[OUTBOX] ${entry.id.slice(0, 8)}… REFUSED with ${e.status} by the EDGE (not the gateway) in ${terminalId.slice(0, 8)}… - a WAF/proxy block on this network path; retrying on the ladder`;
      console.error(line);
      if (edgeNoticed.add(terminalId) && entry.kind !== 'control') {
        await deps
          .addMessageToChat?.('system', m.outbox_edge_blocked(), entry.conversationId, {
            isSystem: true,
            deviceLocal: true,
          })
          .catch((err: unknown) => log(`[OUTBOX] edge notice not posted: ${String(err)}`));
      }
      return holdForRetry(
        entry,
        (attempts) =>
          `[OUTBOX] ${entry.id.slice(0, 8)}… held on an edge refusal (attempt ${attempts})`
      );
    }
    if (refusalStatus(e) === 403) {
      forbiddenParked.add(entry.id);
      const line = `[OUTBOX] ${entry.id.slice(0, 8)}… REFUSED with 403 in ${terminalId.slice(0, 8)}… - the caller is not allowed to send this; parked, no retry until the next sign-in`;
      console.error(line);
      log(line);
      patchStatus(entry.id, 'pending', entry.conversationId);
      // A view an earlier hold drew ("waiting for the server" after a 502) is not what this entry
      // waits for now: it waits for a sign-in, which no label here claims.
      clearUpload(entry.id);
      return 'skip';
    }
    if (kind === 'evicted') {
      log(
        `[OUTBOX] ${entry.id.slice(0, 8)}… send REFUSED as evicted, after isGroupActive answered that this device is still a member of ${terminalId.slice(0, 8)}… - the two disagree, and OpenMLS is the one that is right`
      );
      return failPermanently(entry, terminalId, 'evicted-late');
    }
    // "NOT NOW" IS NOT A REFUSAL (R05, 2026-11-09): a 502, 503 or 504, typed at the throw
    // (`SendUnavailableError`), is a service that is not serving - a deploy rotating a container
    // answers them for its few seconds. Every kind is held on the PLAIN ladder (no one-minute
    // floor), resumed by a reconnect, shown as waiting for the server, and the 5xx run below is
    // neither counted nor reset: it was what failed every text sent during a long deploy. What
    // ends the wait is an answer - the send, or a refusal - never a count of these.
    //
    // BOUNDED BY ANSWERS, NOT BY A CLOCK (review of #3189): a text answered "not now"
    // {@link MAX_UNAVAILABLE_ANSWERS} times with no 2xx between leaves the waiting state for the
    // failed one. The count is written on every kind - it is also what a withdrawal reads.
    if (e instanceof SendUnavailableError) {
      const answers = (entry.unavailableAnswers ?? 0) + 1;
      if (boundedOnServerErrors(entry) && answers % MAX_UNAVAILABLE_ANSWERS === 0) {
        await storage
          ?.updateOutboxEntry(
            entry.id,
            {
              unavailableAnswers: answers,
              serverErrors: MAX_CONSECUTIVE_SERVER_ERRORS,
              parkedCause: 'not_now',
            },
            deviceKey()
          )
          .catch((err: unknown) =>
            log(`[OUTBOX] ${entry.id.slice(0, 8)}… "not now" park not persisted: ${String(err)}`)
          );
        return parkServerFailure(
          {
            ...entry,
            unavailableAnswers: answers,
            serverErrors: MAX_CONSECUTIVE_SERVER_ERRORS,
            parkedCause: 'not_now',
          },
          `the server answered "not now" (${e.status}, ${e.origin}) in ${terminalId.slice(0, 8)}… ${MAX_UNAVAILABLE_ANSWERS} times with no success between - the route is not coming back by itself`
        );
      }
      const delayMs = unavailableHoldMs(entry.attempts + 1, e.retryAfterMs);
      return holdForRetry(
        entry,
        (attempts) =>
          `[OUTBOX] ${entry.id.slice(0, 8)}… held: the server is not serving (${e.status}, ${e.origin}) in ${terminalId.slice(0, 8)}… - not a refusal, "not now" ${answers}${boundedOnServerErrors(entry) ? `/${MAX_UNAVAILABLE_ANSWERS}` : ''} (attempt ${attempts}), next in ${delayMs} ms or at the reconnect${e.retryAfterMs !== null ? ` (Retry-After ${e.retryAfterMs} ms)` : ''}`,
        { transport: true, unavailable: true, delayMs, unavailableAnswers: answers }
      );
    }
    // A 5xx ON A TEXT IS COUNTED, read from the TYPE (`SendServerError`, typed at the throw): the
    // Nth in a row parks it as failed (user, 2026-10-18). The count is written BEFORE the park, so a
    // reload finds the same terminal state. Media and controls keep the uncounted ladder below.
    if (e instanceof SendServerError && boundedOnServerErrors(entry)) {
      const count = (entry.serverErrors ?? 0) + 1;
      if (count >= MAX_CONSECUTIVE_SERVER_ERRORS) {
        await writeServerErrors(entry.id, count, 'server_error');
        return parkServerFailure(
          { ...entry, serverErrors: count, parkedCause: 'server_error' },
          `the server answered ${e.status} (${e.origin}) in ${terminalId.slice(0, 8)}…, the ${count}th 5xx in a row`
        );
      }
      const held = entry;
      const delayMs = serverErrorHoldMs(held.attempts + 1, e.retryAfterMs);
      return holdForRetry(
        held,
        (attempts) =>
          `[OUTBOX] ${held.id.slice(0, 8)}… server error ${e.status} (${e.origin}), ${count}/${MAX_CONSECUTIVE_SERVER_ERRORS} in a row (attempt ${attempts}), next in ${delayMs} ms${e.retryAfterMs !== null ? ` (Retry-After ${e.retryAfterMs} ms)` : ''}`,
        { serverErrors: count, delayMs }
      );
    }
    // Keep pending, back off. The message is never lost - that is true of both arms that reach
    // here, and it is the only thing they share.
    //
    // A LINE ITS READER LEARNS TO SKIP HIDES THE NEXT DEFECT, so the two arms do not share a
    // sentence. `sender-not-active` is not transient by any reading - the server has refused this
    // device's leaf and will refuse it identically until the repair above lands - and reporting it
    // as "transient failure (attempt 23)" is what let eight stuck messages read as ordinary
    // network noise for two and a half hours. What is retried here is the MESSAGE; what is being
    // waited on is the REPAIR, and the line says which.
    return countedHold(
      entry,
      e,
      (attempts) =>
        kind === 'sender-not-active'
          ? `[OUTBOX] ${entry.id.slice(0, 8)}… held for the roster repair of ${terminalId.slice(0, 8)}… (attempt ${attempts}) - not a transient failure: the server refuses this device's leaf until it is re-admitted`
          : `[OUTBOX] ${entry.id.slice(0, 8)}… transient failure (attempt ${attempts}): ${String(e).slice(0, 80)}`,
      // Classified by TYPE: the delivery API raises `DeliveryUnreachableError` for a POST that got
      // no answer (a deadline expiry included) - a `TransportFailureError`, which the one predicate
      // reads - never a sentence to match.
      {
        transport: kind === 'unknown' && isTransportFailure(e),
        repair: kind === 'sender-not-active',
      }
    );
  }

  /** Schedule a single backoff re-flush at the earliest pending `nextAttemptAt`. */
  function scheduleBackoff(entries: OutboxEntry[]): void {
    // A controller disposed (sign-out, a new session) during the queue read that fed this must arm
    // nothing: the timer would raise a flush on a dead controller.
    if (disposed) {
      log('[OUTBOX] backoff not armed - the controller was disposed during the queue read');
      return;
    }
    const now = Date.now();
    const next = entries
      .map((e) => e.nextAttemptAt ?? 0)
      .filter((t) => t > now)
      .sort((a, b) => a - b)[0];
    if (next === undefined) return;
    if (backoffTimer) clearTimeout(backoffTimer);
    backoffTimer = setTimeout(
      () => {
        backoffTimer = null;
        runFlush();
      },
      Math.max(1_000, next - now)
    );
  }

  /** {@link runFlushOnce}, counted, so a waiter is answered once nothing running can settle it. */
  async function runFlush(): Promise<void> {
    flushesRunning++;
    try {
      await runFlushOnce();
    } finally {
      flushesRunning--;
      tellCarriedParked();
      releaseUnsettled('no flush left running');
    }
  }

  async function runFlushOnce(): Promise<void> {
    if (!storage) return;
    try {
      await claimAtStart();
      unreachableTold = false;
    } catch (e) {
      // A BROKEN SIDE FILE NEVER DECIDES WHETHER A MESSAGE LEAVES. What the pass would have held is
      // what may still be native in the mirror - the entries ADOPTED from it, which say so durably
      // (`adoptedFromMirror`): those are held, drawn failed with their Retry, and the member is told.
      // Everything the page queued itself is its own, and this flush sends it. NO TIMER runs the
      // pass again: the next real trigger does (an enqueue, a resume, a reconnect, a mirror write
      // that lands, a Retry tap).
      startPass = null;
      // ERROR ONCE PER RUN OF FAILURES (reset by the pass that succeeds, as the toast is): every
      // later flush of the same run repeats a fact already accused, so it is debug.
      const side: MirrorAdoptionSide = e instanceof MirrorAdoptionError ? e.side : 'mirror';
      const line = `[OUTBOX] start pass failed (${e instanceof MirrorAdoptionError ? side : 'unclassified'}) - the adopted entries are held, the page's own still go: ${String(e)}`;
      if (unreachableTold) log(line);
      else console.error(line);
      await holdAdoptedEntries(side);
    }
    // LEADERSHIP HAS THREE STATES AND THIS USED TO READ TWO. `getIsTabLeader()` answers false while
    // the election is still running, and the follower branch below took that as "another tab will
    // do it" - on a single-tab client, a broadcast to nobody. It then returned before
    // `scheduleBackoff`, which would have armed nothing anyway: a never-attempted entry has no
    // `nextAttemptAt`. So a message enqueued inside the boot gap waited for an unrelated wake-up
    // (WP-OUTBOX-2, observed twice, no message lost).
    //
    // Awaiting the decision is the fix, and it is not a retry: the election always terminates, so
    // this resolves rather than expires. The wait is logged with what it cost, because a gap nobody
    // can see is how this defect survived two sightings.
    if (getTabLeadership() === 'undecided') {
      if (!theElection) {
        const waitedFrom = Date.now();
        log('[OUTBOX] Flush deferred - tab leadership undecided; waiting for the election.');
        theElection = whenTabLeadershipDecided().then((side) => {
          log(`[OUTBOX] Leadership decided as ${side} after ${Date.now() - waitedFrom} ms.`);
        });
      }
      await theElection;
    }
    // Encryption belongs to the leader tab, and to it alone. Both tabs of one account hold their
    // own MLS client loaded from a single snapshot, so a send from the tab whose in-memory ratchet
    // is behind is encrypted at a generation the peer has already consumed: the peer logs
    // `Ciphertext generation out of bounds` and drops it as a duplicate, and the message is gone
    // (WP-MULTITAB-1). Leadership already gated the WebSocket and `initializeConnection`; this is
    // the write path it never covered - the follower was observed flushing the LEADER's entry.
    // The entry itself needs no transfer: the queue is in IndexedDB, which both tabs share.
    //
    // THE GATE IS THE STATE'S, NOT THE ELECTION'S (review of #3371): a leader promoted in place
    // leads on a copy it loaded as a follower, and sends nothing until its promotion reload - the
    // queue waits for the reloaded page, whose own first flush drains it. Asking "the leader" from
    // there would ask this very tab.
    if (!mlsGestureHost().runsHere()) {
      if (promotedSinceLoad()) {
        log(
          '[OUTBOX] Flush skipped - this tab has just become the leader and reloads; the reloaded page drains the shared queue.'
        );
        return;
      }
      if (!saidFollowerHandsOver) {
        saidFollowerHandsOver = true;
        log(
          '[OUTBOX] Follower tab - every flush is asked of the leader tab, which drains the shared queue (said once).'
        );
      }
      requestLeaderOutboxFlush();
      // AND THE LEAD GOES WHERE THE MEMBER IS when something waits on it (owner, Firefox, 2026-11-10:
      // a photo queued here stayed unsent until the HIDDEN leader tab was brought forward). A hidden
      // leader hands the lead over, a visible one ignores the ask (`tabLeader.ts`, `watchHandover`).
      // Asked only while the shared queue holds an entry that is due - never for a text failed on
      // 5xx, which waits for the member's Retry, not for a leader. And NEVER WHILE THIS TAB IS
      // OFFLINE: the entry then waits on the link, not on the leader - a lead taken would not send it
      // (the leader's own flush refuses offline, below), and both tabs would RELOAD with no network
      // to load from, leaving two browser error pages where the app was (review of #3321).
      if (connectivity.isOffline) return;
      void readQueue('handover ask').then((entries) => {
        if (entries.some((e) => e.kind !== 'reel-take' && !isServerFailureTerminal(e))) {
          requestLeaderHandover(log);
        }
      });
      return;
    }
    // THE TAKE RECORDS ARE THE LEADER'S, kept once per page life at its first flush (L2, L3).
    if (!takeRecordsMaintained) {
      takeRecordsMaintained = true;
      void maintainTakeRecords().catch((e: unknown) =>
        log(`[OUTBOX] take record maintenance failed: ${String(e)}`)
      );
    }
    // A flush needs a session that can actually send. Two different reasons it may not be able to:
    // there is no network at all, or the session was unlocked offline and holds no token yet
    // (promoteOfflineSession calls back here the moment it does). Attempting anyway is not merely
    // wasted - every entry takes a failed attempt and a longer backoff for a send that never had a
    // chance, so the queue is slowest exactly when connectivity returns.
    if (heldForHandOff('Flush')) return;
    // THE RE-KEYS STILL OWED are redone here, by the leader alone and never while the native drain owns
    // the queue (a storage error, a follower's hand-off, a kill in between): the queue below is then
    // read under the groups it belongs to. Local storage only, so no network is needed.
    await redoOwedRekeys();
    if (connectivity.isOffline) {
      log('[OUTBOX] Flush skipped - offline; the queue is kept intact for the next reconnect.');
      return;
    }
    if (canFlush && !canFlush()) {
      log('[OUTBOX] Flush skipped - session not ready to send yet.');
      return;
    }
    const queued = await readQueue('flush');
    pruneCancelled(queued);
    if (queued.length === 0) return;
    // THE TAKES (RC-13) ARE DRIVEN BESIDE THE LANES, never in one: a take belongs to no conversation,
    // and its sends wait in theirs for the file it makes. Started first, awaited with the lanes.
    const hasTakes = queued.some((e) => e.kind === 'reel-take');
    const takesDriven = hasTakes ? driveTakes(queued) : Promise.resolve();
    // CHECK AND CLAIM WITH NO AWAIT BETWEEN THEM: two wake-ups landing together must not both start
    // a lane for one conversation, because two lanes would send one entry twice.
    const started: Promise<void>[] = [];
    const laneQueue = queued.filter((e) => e.kind !== 'reel-take');
    for (const conversationId of new Set(laneQueue.map((e) => e.conversationId))) {
      if (lanes.has(conversationId)) {
        laneRerun.add(conversationId);
        // A lane waiting for its uploads must look at what was just queued behind them.
        laneWake.get(conversationId)?.();
        continue;
      }
      const lane = drainLane(conversationId).finally(() => {
        lanes.delete(conversationId);
        // A lane may outlive the flush that started it (a sibling lane threw first, and
        // `Promise.all` rejected): its own end answers the waiters too.
        releaseUnsettled('a lane ended');
      });
      lanes.set(conversationId, lane);
      started.push(lane);
    }
    if (started.length === 0 && !hasTakes) return;
    try {
      await Promise.all([...started, takesDriven]);
      // Re-read for backoff scheduling (statuses/attempts changed during the lanes).
      const remaining = await readQueue('backoff scheduling');
      if (remaining.length > 0) {
        log(
          `[OUTBOX] ${remaining.length} entr${remaining.length === 1 ? 'y' : 'ies'} still queued`
        );
        scheduleBackoff(remaining);
      }
    } finally {
      void refreshMirror();
    }
  }

  /** Runs `fn` while holding one of {@link MAX_CONCURRENT_SENDS} slots; a released slot is handed on, never freed and re-raced. */
  async function withSendSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (activeSends < MAX_CONCURRENT_SENDS) activeSends++;
    else await new Promise<void>((resolve) => sendWaiters.push(resolve));
    try {
      return await fn();
    } finally {
      const next = sendWaiters.shift();
      if (next) next();
      else activeSends--;
    }
  }

  /** Drains ONE conversation, oldest entry first, until nothing more can be sent now. */
  async function drainLane(conversationId: string): Promise<void> {
    // Before any send: let the INCOMING message queue drain. fetchPendingMessages
    // (on reconnect/resume) only enqueues the pending frames - their processing (commits
    // that advance the epoch) is asynchronous. Without this barrier, a flush triggered by
    // online/visibilitychange can go out BEFORE the missed commits are applied:
    // the message would be encrypted at a stale epoch, hence undecryptable by up-to-date peers
    // (silent loss - the "cold send on resume" race). Waiting for idle guarantees the local
    // epoch is up to date. In steady state the queue is already idle -> immediate resolution,
    // no added latency. [[DF1c]]
    // `null`: a flush is raised by a reconnect, a visibility change or a session promotion, never
    // from inside a decrypt session - and it is about whatever the queue happens to hold.
    await mlsService.waitForMessageQueueIdle('outbox flush', null).catch((e) =>
      // The barrier failing does NOT stop the flush - a queue that cannot drain must not block
      // sending forever. But it means exactly the condition the barrier exists to prevent, so it
      // is the first thing to look for when a message is accepted locally and never arrives.
      log(`[OUTBOX] Incoming-queue barrier failed, sending at a possibly stale epoch: ${String(e)}`)
    );
    for (;;) {
      if (disposed) return;
      if (heldForHandOff(`lane ${conversationId.slice(0, 8)}…`)) return;
      laneRerun.delete(conversationId);
      const queue = await readQueue('flush');
      const entries = queue.filter((e) => e.conversationId === conversationId);
      if (entries.length === 0) return;
      // A GROUP WHOSE EXIT IS OWED SENDS NOTHING FROM AN ORDINARY FLUSH: its rows are withdrawn, under
      // this lane's claim, before any of them reaches the wire. The exit's own drain is the one lane
      // that may still send them (`exiting`), while the membership exists. This is what covers a kill
      // between `recordPendingGroupExit` and that drain: on relaunch the replay of the owed exit may
      // end the membership before or after this flush, and either way no row of the group is posted
      // into the 403 (review of #2259). Read from DURABLE state, once per pass: a lane is claimed
      // before it runs, and an exit recorded during the pass awaits the lane before it withdraws.
      if (!exiting.has(conversationId) && (await withdrawForOwedExit(conversationId, queue))) {
        return;
      }
      if (
        !exiting.has(conversationId) &&
        (await withdrawForRemovedConversation(conversationId, queue))
      ) {
        return;
      }
      logMlsMetric({ kind: 'outbox_pending_count', count: entries.length });
      log(
        `[OUTBOX] Flushing ${entries.length} queued entr${entries.length === 1 ? 'y' : 'ies'} for ${conversationId.slice(0, 8)}…`
      );
      let anySent = false;
      // Ids parked or held back in THIS pass: what depends on one of them (a reply to it, a control
      // naming it) is not attempted - it would reference a message the peers never received.
      const heldBack = new Set<string>();
      for (const entry of entries) {
        // The hand-off stops the lane BETWEEN attempts: the one in flight ends, no other starts.
        if (heldForHandOff(`lane ${conversationId.slice(0, 8)}…`)) return;
        if (dependsOnAny(entry, heldBack)) {
          heldBack.add(entry.id);
          log(`[OUTBOX] ${entry.id.slice(0, 8)}… waits: it depends on a parked message`);
          continue;
        }
        const outcome = await withSendSlot(() => flushOne(entry, heldBack));
        // A MOVED entry is still on its way, from another group's lane: its waiters are kept for it.
        if (outcome !== 'moved') settle(entry.id, settlementOf(outcome));
        // An attachment whose upload runs or is owed is unsent like a parked one: a reply quoting it
        // waits, an independent text goes (WP-OFF-9).
        if (outcome === 'parked' || outcome === 'uploading') heldBack.add(entry.id);
        if (outcome === 'sent') anySent = true;
        // Withdrawn or permanently failed: the entry is out of the queue, so what follows it may go.
        else if (outcome === 'gone' || outcome === 'error' || outcome === 'moved') continue;
        // Parked for the member (blocked, failed): waiting on a human, not on the network, so what
        // was written after it must not wait too. Only an entry that RETRIES holds its successors.
        else if (outcome === 'parked') continue;
        // Uploading: the transfer runs outside the lane; only the media message's own send, once
        // it ended, takes its turn here. What was written after it goes now (WP-OFF-9).
        else if (outcome === 'uploading') continue;
        // Retry or backing off: the successors wait, which is what keeps the conversation in order.
        else break;
      }
      // Chain another pass if a send unblocked dependents, or a concurrent enqueue arrived.
      if (anySent) continue;
      // AN EXIT IS WAITING ON THIS LANE: one pass that sent nothing is its answer, and what is left
      // (an upload still running, a held entry) is what the exit withdraws and reports as lost.
      if (exiting.has(conversationId)) return;
      if (laneRerun.has(conversationId)) continue;
      if (disposed || !hasRunningUpload(conversationId)) return;
      // THE BACKOFF IS ARMED BEFORE THE WAIT: `runFlush` arms it only once every lane it started has
      // returned, and this one may wait minutes for a file - a text held behind it on a 5xx would wait
      // for the whole upload (review of #2061). The ladder's own timer is the event: it raises a flush,
      // which finds this lane claimed and wakes it.
      scheduleBackoff(await readQueue('backoff before an upload wait'));
      if (disposed) return;
      if (laneRerun.has(conversationId)) continue;
      if (!hasRunningUpload(conversationId)) return;
      // AN UPLOAD OF THIS CONVERSATION IS STILL ON THE WIRE: the lane stays claimed and waits for an
      // EVENT - the upload ending, or a flush raised meanwhile (an enqueue) - never a clock. The wait
      // holds no send slot, so other conversations and this one's next text are not held by it.
      // Checked and armed with no await between them: a task that settles first set `laneRerun`.
      log(`[OUTBOX] lane ${conversationId.slice(0, 8)}… waits for its upload(s) to end`);
      await new Promise<void>((resolve) => laneWake.set(conversationId, resolve));
      laneWake.delete(conversationId);
    }
  }

  /**
   * Whether this device owes the exit of `entry`'s conversation - a DURABLE fact (`pendingGroupExits`),
   * written before the exit acts and read on every enqueue - and, when it does, the line saying so.
   * An unreadable store answers `false`: it proves nothing, the entry is queued, and that is logged.
   */
  async function owedExitRefuses(entry: OutboxEntry, what: string): Promise<boolean> {
    const exit = await owedExitOf(entry.conversationId, `${entry.id.slice(0, 8)}…`, 'queued');
    if (!exit) return false;
    const line = `[OUTBOX] ${entry.id.slice(0, 8)}… (${entry.kind}) ${what}: this device owes the ${exit.kind} of ${entry.conversationId.slice(0, 8)}… (owed for ${owedFor(exit.requestedAt)}), so nothing of it can be delivered`;
    // SOMETHING THE MEMBER WROTE, DROPPED, ACCUSES. A control refused here is the late read-mark
    // writer this gate exists for; a text or a file is not, and the one way to reach this with one is
    // an exit the server keeps refusing (kept for ever, by design) on a group the member is in again
    // - and the enqueue resolves, so this line is all that says it (backlog, P3).
    if (entry.kind !== 'control') console.warn(line);
    log(line);
    return true;
  }

  /**
   * The exit this device owes for `conversationId`, read from DURABLE state, or `null`. An unreadable
   * store answers `null`: it proves nothing, and the line says what goes ahead without the check.
   */
  async function owedExitOf(
    conversationId: string,
    subject: string,
    without: string
  ): Promise<PendingGroupExit | null> {
    if (!storage) return null;
    try {
      return (
        (await storage.getPendingGroupExits()).find((x) => x.groupId === conversationId) ?? null
      );
    } catch (e) {
      log(
        `[OUTBOX] ${subject} owed group exits unreadable (${String(e).slice(0, 80)}) - ${without} without that check`
      );
      return null;
    }
  }

  /**
   * Awaits the lane running for `conversationId` (woken first, so one waiting for an upload ends its
   * wait) and CLAIMS it: from the return no other flush can start a send for the group, and what the
   * claimant reads or rewrites is known not to be on the wire. The check and the claim have no await
   * between them, so two claimants never both win. The returned function releases the claim.
   */
  async function claimLane(conversationId: string): Promise<() => void> {
    for (let running = lanes.get(conversationId); running; running = lanes.get(conversationId)) {
      laneWake.get(conversationId)?.();
      await running;
    }
    let release!: () => void;
    lanes.set(
      conversationId,
      new Promise<void>((resolve) => {
        release = resolve;
      })
    );
    return () => {
      lanes.delete(conversationId);
      release();
    };
  }

  /**
   * A DM RE-KEYED ONTO ANOTHER GROUP, ANNOUNCED BY ITS WRITER. ONLY THE LEADER TAB MOVES OUTBOX ROWS
   * AND REWRITES TAKE SENDS: the lane re-reads its entry and claims it with no await between
   * (`flushOne`), and a move by another tab would interleave with that claim - the leader could send
   * once on the old group, which the merge then deletes (the sender's own message vanishing from the
   * thread), and a follower's take rewrite could overwrite a `sent` mark the leader just wrote (the
   * take settling as "none went" while a send left). So the re-key is first WRITTEN as an owed record
   * in the outbox's own store (`IStorage.recordOwedRekey`, one record per old group, so tabs cannot
   * lose each other's), resolved to its final target through the records already owed (A -> B then
   * B -> C owes C for A); a follower then asks the leader for a flush and answers `forwarded`, the
   * leader moves at once ({@link performRekey}) and the flush's start redoes any record still owed
   * ({@link redoOwedRekeys}). No Web Lock, no wait on a lane.
   */
  async function followRekey(fromId: string, toId: string): Promise<RekeyOutcome> {
    if (disposed || fromId === toId) return 'followed';
    if (!storage) return 'unfollowed';
    const tag = `[OUTBOX] re-key ${fromId.slice(0, 8)}... -> ${toId.slice(0, 8)}...`;
    let target = toId;
    let recorded = true;
    try {
      const plan = planRekeyRecord(await storage.getOwedRekeys(), fromId, toId);
      target = plan.target;
      // THE NEWEST RE-KEY WINS: a record whose chain ended at this old group is rewritten to the new
      // target, or dropped when it would loop back (A -> B owed, then B -> A: A's entries stay on A).
      for (const r of plan.rewrite) await storage.recordOwedRekey(r.fromId, r.toId);
      for (const r of plan.drop) await storage.settleOwedRekey(r.fromId, r.toId);
      await storage.recordOwedRekey(fromId, target);
    } catch (e) {
      recorded = false;
      console.error(`${tag}: the re-key could not be recorded durably: ${String(e)}`);
    }
    if (!(await writesTakesHere())) {
      // A follower that could not even record the hand-off has handed nothing over.
      if (!recorded) return 'storage-failed';
      log(`${tag}: this tab does not lead - owed, the leader tab moves the entries`);
      requestLeaderOutboxFlush();
      return 'forwarded';
    }
    return performRekey(fromId, target, target, tag);
  }

  /**
   * The LEADER's move: one atomic storage move of the group's entries (`IStorage.moveOutboxEntries`,
   * idempotent, so a redo finds nothing left), then {@link followMoved}. The group is in `moving` from
   * before the write until everything after it landed, so a lane that read its entry from a store
   * answer older than the commit does not claim it (`flushOne`). The owed record is dropped only when
   * both landed AND no moved entry was already on the wire for the old group; a storage failure and a
   * failed follow-up are told apart in the outcome (`storage-failed`: the entries did NOT move;
   * `follow-failed`: they DID).
   */
  async function performRekey(
    fromId: string,
    toId: string,
    recordedTo: string,
    tag: string,
    redo = false
  ): Promise<RekeyOutcome> {
    if (!storage || disposed) return 'unfollowed';
    // A COUNT, not a mark: two moves of one group really overlap (concurrent flushes each redo the
    // owed re-keys, a boot merge can land during a redo), and the first to finish must not clear the
    // mark while the second still runs.
    moving.set(fromId, (moving.get(fromId) ?? 0) + 1);
    try {
      let movedIds: string[];
      try {
        movedIds = await storage.moveOutboxEntries(fromId, toId);
      } catch (e) {
        console.error(
          `${tag}: the queued entries were NOT moved (the storage refused) - they stay under the old group, owed: ${String(e)}`
        );
        return 'storage-failed';
      }
      // THE COMMIT, observed: bumped first, before any other await (see `rekeyGeneration`) - and only
      // when the move changed something: a commit that moved nothing (a redo finding the group already
      // empty) leaves every entry where a lane read it, so refusing that lane would accuse a move that
      // did not touch it.
      if (movedIds.length > 0) {
        rekeyGeneration.set(fromId, (rekeyGeneration.get(fromId) ?? 0) + 1);
      }
      // An entry a lane had already claimed is on the wire for the old group: it cannot be called
      // back. The record and the old group are KEPT (follow-failed) until that send settles - the
      // next flush finds nothing left to move and finishes - and the line accuses it.
      const racingNow = new Set([...(rekeyRacing.get(fromId) ?? []), ...movedIds]);
      const racing = [...racingNow].filter((id) => inFlight.has(id));
      if (racing.length > 0) rekeyRacing.set(fromId, new Set(racing));
      else rekeyRacing.delete(fromId);
      if (racing.length > 0) {
        console.warn(
          `${tag}: ${racing.length} moved entr${racing.length === 1 ? 'y was' : 'ies were'} already in flight for the old group - the old group is KEPT and the re-key stays owed until that send settles`
        );
      }
      const followed = await followMoved(fromId, toId, movedIds, tag, redo);
      if (!followed || racing.length > 0) return 'follow-failed';
      // COMPARE-AND-DELETE on the target this pass was given: a newer record for the same group
      // (recorded while this ran) is not erased.
      await storage.settleOwedRekey(fromId, recordedTo).catch((e: unknown) => {
        log(
          `${tag}: the owed record could not be dropped (the next flush redoes a no-op): ${String(e)}`
        );
      });
      return 'followed';
    } finally {
      const left = (moving.get(fromId) ?? 1) - 1;
      if (left > 0) moving.set(fromId, left);
      else moving.delete(fromId);
    }
  }

  /**
   * Every re-key still owed, redone by the leader at the start of a flush: a storage error, a
   * follower's hand-off and a kill all leave the record, and this is the one place that reads it. Each
   * is moved to its FINAL target (a chain A -> B, B -> C moves A's entries to C). A record that a pass
   * did not finish counts it, durably, and is reported once at {@link OWED_REKEY_WARN_AT} passes - from
   * the stored count, never a clock. Never throws into the flush.
   */
  async function redoOwedRekeys(): Promise<void> {
    if (!storage) return;
    let owed: OwedRekey[];
    try {
      owed = await storage.getOwedRekeys();
    } catch (e) {
      log(`[OUTBOX] the owed re-keys could not be read - none redone this flush: ${String(e)}`);
      return;
    }
    for (const record of owed) {
      const target = finalRekeyTarget(owed, record.fromId);
      const tag = `[OUTBOX] owed re-key ${record.fromId.slice(0, 8)}... -> ${target.slice(0, 8)}...`;
      try {
        if (target === record.fromId) {
          await storage.settleOwedRekey(record.fromId, record.toId);
          continue;
        }
        const outcome = await performRekey(record.fromId, target, record.toId, tag, true);
        log(`${tag}: redone by the flush - ${outcome}`);
        if (outcome === 'followed') continue;
        const attempts = await storage.bumpOwedRekeyAttempts(record.fromId);
        if (attempts === OWED_REKEY_WARN_AT) {
          console.warn(
            `${tag}: still owed after ${attempts} flushes (${outcome}) - queued messages of the old group are not all under the new one`
          );
        }
      } catch (e) {
        log(`${tag}: redo failed - stays owed: ${String(e)}`);
      }
    }
  }

  /**
   * What only this page keeps for the moved entries: a reel take's `sends[].conversationId` (under
   * the take's lock, so the readers of a take - "Supprimer partout", the failure notice, the bubble
   * statuses - address the new group), an upload task's lane list (so a finished upload wakes the
   * group the entry is NOW queued for), the in-memory holds, and the native mirror, rewritten BEFORE
   * the moved entries are sent: they are held `unclaimed` until a mirror write that holds them lands,
   * so the Android background drain can never send the stale line under the old group. A write that
   * fails leaves them held - shown failed with their Retry - and answers `false` (owed, redone).
   *
   * @returns whether everything this page keeps for the group followed
   */
  async function followMoved(
    fromId: string,
    toId: string,
    movedIds: readonly string[],
    tag: string,
    redo: boolean
  ): Promise<boolean> {
    const takesFollowed = await rewriteTakeSends(fromId, toId, tag);
    for (const [sendId, conversationId] of sendConversation) {
      if (conversationId === fromId) sendConversation.set(sendId, toId);
    }
    for (const task of uploadTasks.values()) {
      if (task.conversationIds.includes(fromId)) {
        task.conversationIds = task.conversationIds.map((id) => (id === fromId ? toId : id));
      }
    }
    if (movedIds.length === 0 && !redo) return takesFollowed;
    for (const id of movedIds) {
      repairHeld.delete(id);
      resuming.add(id);
      unclaimed.add(id);
      rekeyHeld.add(id);
    }
    if (movedIds.length === 0 && rekeyHeld.size === 0) return takesFollowed;
    const landed = await refreshMirror();
    if (landed) {
      // Claimed by the write itself when it still holds them; one sent or withdrawn meanwhile is not.
      for (const id of rekeyHeld) unclaimed.delete(id);
      rekeyHeld.clear();
      log(
        `${tag}: ${movedIds.length} queued entr${movedIds.length === 1 ? 'y' : 'ies'} followed the conversation, the mirror rewritten`
      );
      // Called from a flush's own start (`redo`), the flush that is running sends them.
      if (!redo) runFlush();
    } else {
      const line = `${tag}: ${movedIds.length} queued entr${movedIds.length === 1 ? 'y' : 'ies'} followed the conversation but the MIRROR WRITE FAILED - held, shown failed with their Retry, until a mirror write lands (a background drain could send the stale line)`;
      console.warn(line);
      log(line);
    }
    return takesFollowed && landed;
  }

  /**
   * Rewrites `sends[].conversationId` from `fromId` to `toId` on every reel-take row (a live take and
   * a sent-take record alike), each under its take's lock and from the row re-read there. A take the
   * store cannot rewrite is said and answers `false`: its readers would address the old group.
   */
  async function rewriteTakeSends(fromId: string, toId: string, tag: string): Promise<boolean> {
    const queue = await queueOrNull('re-key, reel takes');
    if (!queue) return false;
    let followed = true;
    for (const queued of queue.filter((e) => e.kind === 'reel-take')) {
      await withTakeLock(queued.id, async () => {
        try {
          const row = await readTake(queued.id);
          if (!row?.take || !row.take.sends.some((s) => s.conversationId === fromId)) return;
          const sends = row.take.sends.map((s) =>
            s.conversationId === fromId ? { ...s, conversationId: toId } : s
          );
          await storage?.updateOutboxEntry(
            queued.id,
            { take: { ...row.take, sends } },
            deviceKey()
          );
          log(`${tag}: take ${queued.id.slice(0, 8)}... now names the joined group for its sends`);
        } catch (e) {
          followed = false;
          log(
            `${tag}: take ${queued.id.slice(0, 8)}... sends NOT re-addressed, they still name the old group: ${String(e)}`
          );
        }
      });
    }
    return followed;
  }

  /**
   * A CONVERSATION REMOVED FROM THIS DEVICE (every remover of a row: `purgeConversation`,
   * `purgeLocalConversationRecord`): its queued entries are withdrawn, on the remover's own evidence
   * - the group id it is removing - through the exit's own withdrawal (`withdrawGroupForExit`), with
   * its own cause (`removed`). Left held, each would ask for a re-add at every flush and every start,
   * and an external join, with the account's seat still held, would build the conversation back.
   *
   * THE LANE IS NOT CLAIMED, unlike the exit, and never waited for: nothing is sent first (the group
   * is gone), and a remover can be CALLED FROM the lane (an attempt's `requestReAdd` ends a
   * never-admitted ask by purging its row) or from the inbound drain a lane waits on. The withdrawal is
   * the member's own cancel's, built to land while a lane runs: the lane's snapshot skips what is
   * marked cancelled, an attempt checks the mark after its re-add, and a send is only ever claimed
   * after the lane re-read its row from the store.
   *
   * THIS SWEEP IS ONLY THE FIRST HALF. The durable half is the store's "deleted here" mark
   * (`wasConversationDeleted`, written by `deleteConversation`): every lane pass reads it and withdraws
   * the group's entries ({@link withdrawForRemovedConversation}), so an entry enqueued after this
   * sweep, one adopted from the native mirror, and a group that was never a row are all settled.
   */
  async function withdrawQueuedGroup(conversationId: string): Promise<void> {
    if (!storage || disposed) return;
    const tag = `[OUTBOX] removal of ${conversationId.slice(0, 8)}...`;
    const queue = await readQueue('removal');
    if (!queue.some((e) => e.conversationId === conversationId)) return;
    const { left, kinds } = await withdrawGroupForExit(conversationId, queue, 'removed');
    const line = `${tag}: ${left.length} queued entr${left.length === 1 ? 'y' : 'ies'} withdrawn with the conversation (${kinds})`;
    console.warn(line);
    log(line);
    bumpOutboxQueueVersion();
  }

  /**
   * The lane pass's own read of the durable removal fact: this device DELETED `conversationId` and has
   * not been in it since (`wasConversationDeleted`, cleared by any row written for the group while it
   * is not `removed`). Withdraws the group's entries - except, while a `removed` stub row stays, those
   * already parked failed for the member, whose bubble and Delete it shows - and answers whether it
   * did, so the lane stops. A store that cannot say (a test double) answers `false`.
   */
  async function withdrawForRemovedConversation(
    conversationId: string,
    queue: OutboxEntry[]
  ): Promise<boolean> {
    if (!storage?.wasConversationDeleted) return false;
    let deleted: boolean;
    try {
      deleted = await storage.wasConversationDeleted(conversationId);
    } catch (e) {
      log(
        `[OUTBOX] lane ${conversationId.slice(0, 8)}... deletion mark unreadable (${String(e).slice(0, 80)}) - flushed without that check`
      );
      return false;
    }
    if (!deleted) return false;
    // A failed reply is KEPT only where a row really stays to show it: the `removed` stub the mirror
    // recreates for a reply to a deleted conversation (the mark outlives the stub). With no row at
    // all, nothing shows it - it is withdrawn like the rest.
    let rowStays = false;
    try {
      rowStays = (await storage.getConversation(conversationId)) !== null;
    } catch (e) {
      rowStays = true;
      log(
        `[OUTBOX] lane ${conversationId.slice(0, 8)}... row unreadable (${String(e).slice(0, 80)}) - failed entries kept`
      );
    }
    const { left, kinds } = await withdrawGroupForExit(
      conversationId,
      queue,
      'removed',
      rowStays ? isServerFailureTerminal : undefined
    );
    if (left.length === 0) return false;
    const line = `[OUTBOX] lane ${conversationId.slice(0, 8)}...: this device deleted the conversation - ${left.length} queued entr${left.length === 1 ? 'y' : 'ies'} withdrawn, never sent (${kinds})`;
    console.warn(line);
    log(line);
    bumpOutboxQueueVersion();
    return true;
  }

  /**
   * Withdraws every queued row of `conversationId` when its exit is owed, and says so by kind.
   * `queue` is the snapshot the lane just read. Returns whether the exit was owed (the lane stops).
   */
  async function withdrawForOwedExit(
    conversationId: string,
    queue: OutboxEntry[]
  ): Promise<boolean> {
    const short = conversationId.slice(0, 8);
    const exit = await owedExitOf(conversationId, `lane ${short}…`, 'flushed');
    if (!exit) return false;
    const { left, kinds } = await withdrawGroupForExit(conversationId, queue);
    // A WARNING: rows reaching a flush with their group's exit owed means the exit's own drain never
    // ran - a kill inside the leave - and what the member queued there is lost.
    const line = `[OUTBOX] lane ${short}…: this device owes the ${exit.kind} of the group (owed for ${owedFor(exit.requestedAt)}) - ${left.length} queued entr${left.length === 1 ? 'y' : 'ies'} withdrawn, never sent into the refusal (${kinds})`;
    console.warn(line);
    log(line);
    return true;
  }

  /**
   * Withdraws every row of `conversationId` in `snapshot` for a group exit, rewrites the mirror once,
   * and returns how many there were and what they were, by kind - the two exit paths word it alike.
   */
  async function withdrawGroupForExit(
    conversationId: string,
    snapshot: OutboxEntry[],
    reason: 'exit' | 'removed' = 'exit',
    keep?: (entry: OutboxEntry) => boolean
  ): Promise<{ left: OutboxEntry[]; kinds: string }> {
    const left = snapshot.filter((e) => e.conversationId === conversationId && !keep?.(e));
    const gone = new Set<string>();
    const lostByKind = new Map<OutboxEntry['kind'], number>();
    for (const entry of left) {
      const { rowDeleted } = await withdraw(entry.id, reason, snapshot);
      if (rowDeleted) gone.add(entry.id);
      lostByKind.set(entry.kind, (lostByKind.get(entry.kind) ?? 0) + 1);
    }
    if (gone.size > 0) await writeMirror(snapshot.filter((e) => !gone.has(e.id)));
    return { left, kinds: [...lostByKind].map(([k, n]) => `${n} ${k}`).join(', ') };
  }

  /**
   * Releases the resumable upload session (RC-5) of an entry whose row is going away, so the server
   * does not hold its staged parts, its slot among the owner's open sessions and its budget for 24 h.
   * The id is this page life's (`openSessions`, which a failed row write cannot lose) or the row's.
   * Fire and forget: `deps.releaseUpload` resolves either way and logs its own outcome.
   */
  function releaseSessionOf(entryId: string, rowUploadId: string | undefined, why: string): void {
    const uploadId = openSessions.get(entryId) ?? rowUploadId;
    openSessions.delete(entryId);
    if (!uploadId) return;
    if (!deps.releaseUpload) {
      log(
        `[OUTBOX] ${entryId.slice(0, 8)}… session ${uploadId.slice(0, 8)}… left to the server's sweep - no releaser`
      );
      return;
    }
    log(`[OUTBOX] ${entryId.slice(0, 8)}… releasing its upload session (${why})`);
    void deps
      .releaseUpload(uploadId, why)
      // The contract says it never rejects; a releaser that does is said, never swallowed.
      .catch((e: unknown) =>
        log(`[OUTBOX] ${entryId.slice(0, 8)}… session release threw: ${String(e).slice(0, 120)}`)
      );
  }

  // ── Chat-reel takes (RC-13, reels-in-chat 15.2) ─────────────────────────────────────────────
  //
  // A TAKE IS ONE FILE FOR N CONVERSATIONS. Its `reel-take` row holds the file (raw, then prepared,
  // then only its ref) and names its sends, FIXED at the press; each send is a `media` row of its
  // conversation naming the take (`media.takeId`) and holding no bytes. The take is prepared and
  // uploaded ONCE, outside every lane (it belongs to none), and each send goes into its conversation
  // through its own lane once the file is there - failing, retrying and withdrawn on its own.
  //
  // THE TAKE LIVES WHILE ONE OF ITS SENDS IS QUEUED, READ FROM THE ROWS - never a counter. When the
  // last send row goes (sent, failed for good, withdrawn), `settleTake` reads which went: if one did,
  // the take becomes the small SENT-TAKE RECORD (kept to the expiry, for "Supprimer partout"); if none
  // did, the take is withdrawn and its file given back.

  /** The sends of `take` still queued and not yet marked sent - its liveness, read from the rows. */
  function liveSendsOf(take: OutboxEntry, present: Set<string>): OutboxReelTakeSend[] {
    return (take.take?.sends ?? []).filter((s) => !s.sent && present.has(s.id));
  }

  /** Rebuilds the in-memory views of `take` from its row and the queue (see `sendsOfTake`). */
  function noteTake(take: OutboxEntry, present: Set<string>): void {
    // A TAKE WITHDRAWN IN THIS PAGE LIFE is never re-noted from an older snapshot: its views went
    // with it (`forgetTake`), and putting its sends back would draw a transfer that will not happen.
    if (takeWithdrawn.has(take.id)) return;
    const live = new Set(liveSendsOf(take, present).map((s) => s.id));
    sendsOfTake.set(take.id, live);
    for (const id of live) takeOfSend.set(id, take.id);
    for (const s of liveSendsOf(take, present)) sendConversation.set(s.id, s.conversationId);
  }

  /** Forgets every in-memory view of a take that settled (a record, or withdrawn). */
  function forgetTake(takeId: string): void {
    for (const id of sendsOfTake.get(takeId) ?? []) {
      takeOfSend.delete(id);
      sendConversation.delete(id);
    }
    sendsOfTake.delete(takeId);
    takeUploads.delete(takeId);
    publishing.delete(takeId);
  }

  /** Runs `fn` as the one writer of take row `takeId` (its sends settle, are marked, in turn). */
  async function withTakeLock<T>(takeId: string, fn: () => Promise<T>): Promise<T> {
    const before = takeLocks.get(takeId) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = before.then(() => mine);
    takeLocks.set(takeId, chained);
    await before;
    try {
      return await fn();
    } finally {
      release();
      if (takeLocks.get(takeId) === chained) takeLocks.delete(takeId);
    }
  }

  /**
   * The queue, or `null` when it cannot be read. A take's fate is decided on what is queued, and an
   * unreadable queue is NOT an empty one - `readQueue` answers `[]` there, which here would withdraw
   * a take whose sends are all still waiting.
   */
  async function queueOrNull(where: string): Promise<OutboxEntry[] | null> {
    if (!storage) return null;
    try {
      return await storage.getOutboxQueue(deviceKey());
    } catch (e) {
      log(`[OUTBOX] ${where}: the queue could not be read, nothing decided: ${String(e)}`);
      return null;
    }
  }

  /** A take row WITHOUT its file, `null` when absent. Throws when it cannot be read. */
  async function readTake(takeId: string): Promise<OutboxEntry | null> {
    if (!storage) return null;
    const row = await storage.getOutboxEntry(takeId, deviceKey(), { withFile: false });
    return row?.kind === 'reel-take' ? row : null;
  }

  /**
   * WRITES A TAKE ROW from a path that is not a settle - its preparation, its upload session, its
   * file, its adopted upload - under the take's lock and from the row RE-READ there: a write that was
   * in flight when the take was withdrawn never puts back a row the withdrawal deleted (the store's
   * merge is conditional on the row too), nor overwrites the `releasing` state it wrote. `decide`
   * sees the row and returns the patch, or `null` to write nothing. Answers whether it wrote; throws
   * what the store throws.
   */
  async function writeTakeRow(
    takeId: string,
    decide: (row: OutboxEntry) => Partial<OutboxEntry> | null
  ): Promise<boolean> {
    return withTakeLock(takeId, async () => {
      const row = await readTake(takeId);
      const patch = row ? decide(row) : null;
      if (!patch || !storage) return false;
      await storage.updateOutboxEntry(takeId, patch, deviceKey());
      return true;
    });
  }

  /**
   * Whether THIS tab writes take rows (RC-13): the leader only. The lock that orders a take's writes
   * (`withTakeLock`) lives in one tab's memory and the rows are shared (IndexedDB), so a follower
   * writing a take would overwrite a `sent` mark the leader just made - it forwards instead
   * (`forwardReelTakeWrite`). Waits out an undecided election; the app (one webview) is its own leader.
   */
  async function writesTakesHere(): Promise<boolean> {
    return (await whenTabLeadershipDecided()) === 'leader';
  }

  /**
   * A send of a take left the queue (sent, failed for good, withdrawn): its take is settled. `queue`
   * finds the take of a send this page life never met (a light entry carries no `takeId`).
   */
  async function settleTakeOfSend(
    entry: OutboxEntry,
    why: string,
    queue?: OutboxEntry[]
  ): Promise<void> {
    if (entry.kind !== 'media') return;
    const takeId =
      entry.media?.takeId ??
      takeOfSend.get(entry.id) ??
      queue?.find((e) => e.kind === 'reel-take' && e.take?.sends.some((s) => s.id === entry.id))
        ?.id;
    if (!takeId) return;
    takeOfSend.delete(entry.id);
    sendConversation.delete(entry.id);
    sendsOfTake.get(takeId)?.delete(entry.id);
    if (!(await writesTakesHere())) {
      // A FOLLOWER (a withdrawal pressed here) never settles a take: the leader's take drive does,
      // from the rows - asked now rather than at its next flush.
      log(`[OUTBOX] take ${takeId.slice(0, 8)}… ${why} - settled by the leader tab`);
      requestLeaderOutboxFlush();
      return;
    }
    // NEVER THROWS INTO ITS CALLER: a send that went must not be classified as a failure because
    // its take could not be settled - the next drive settles it from the rows.
    await settleTake(takeId, why).catch((e: unknown) =>
      log(`[OUTBOX] take ${takeId.slice(0, 8)}… not settled (${why}): ${String(e)}`)
    );
  }

  /**
   * Decides a take whose send just went, from its ROW and the QUEUE: a send still queued keeps it;
   * otherwise it becomes the sent-take record when a send went and still stands, and is withdrawn
   * (its file given back) when none does. Under the take's lock, so two sends ending together are
   * read one after the other and only the last decides.
   */
  async function settleTake(takeId: string, why: string): Promise<void> {
    const short = takeId.slice(0, 8);
    await withTakeLock(takeId, async () => {
      let take: OutboxEntry | null;
      try {
        take = await readTake(takeId);
      } catch (e) {
        log(`[OUTBOX] take ${short}… unreadable when its send ended (${why}): ${String(e)}`);
        return;
      }
      if (!take?.take || take.take.state) return;
      const queue = await queueOrNull(`take ${short}… settle`);
      if (!queue) return;
      const live = liveSendsOf(take, new Set(queue.map((e) => e.id)));
      if (live.length > 0) {
        log(`[OUTBOX] take ${short}… ${why} - ${live.length} send(s) still queued, the take stays`);
        return;
      }
      const standing = take.take.sends.filter((s) => s.sent && !s.deleted);
      if (standing.length > 0) {
        await storage
          ?.updateOutboxEntry(
            takeId,
            // OUT OF THE QUEUE: a record is no queued work, so no flush reads, drives or counts it.
            { conversationId: REEL_TAKE_RECORDS, take: { sends: take.take.sends, state: 'sent' } },
            deviceKey()
          )
          .catch((e: unknown) =>
            log(`[OUTBOX] take ${short}… its sent record NOT written: ${String(e)}`)
          );
        forgetTake(takeId);
        log(
          `[OUTBOX] take ${short}… ${why} - every send settled, ${standing.length} of ${take.take.sends.length} went; kept as its sent record`
        );
        return;
      }
      await withdrawTake(take, `${why}, and no send of it went`);
    });
  }

  /**
   * Withdraws a take no send names any more: its transfer aborted, its upload session released, and
   * its file given back through a DURABLE `releasing` state, the row deleted only once the server
   * answered. A transfer or a chat hold STILL UNDER WAY may yet produce a file: the row is kept
   * `releasing` for it, that file is written onto it when it lands (`writeUploadState`,
   * `holdAdopted`), and the take drive releases it - or deletes the row when none came. Under the
   * take's lock.
   */
  async function withdrawTake(take: OutboxEntry, why: string): Promise<void> {
    const id = take.id;
    const short = id.slice(0, 8);
    takeWithdrawn.add(id);
    for (const set of [parked, viewHeld, uploadOwed, resuming, transportHeld] as Set<string>[])
      set.delete(id);
    noAnswer.delete(id);
    bestLoaded.delete(id);
    unexpected.delete(id);
    uploads.get(id)?.abort('cancel');
    if (uploadTasks.get(id)?.settled) uploadTasks.delete(id);
    releaseSessionOf(id, take.media?.upload?.uploadId, 'its take was withdrawn');
    const ref = take.media?.uploadedRef ?? takeUploads.get(id)?.uploadedRef;
    const underWay = uploadTasks.get(id)?.settled === null || adopting.has(id);
    clearUpload(id);
    forgetTake(id);
    if (!ref && !underWay) {
      await storage
        ?.deleteOutboxEntry(id)
        .catch((e: unknown) => log(`[OUTBOX] take ${short}… NOT deleted: ${String(e)}`));
      log(`[OUTBOX] take ${short}… withdrawn (${why}) - it held no uploaded file`);
      return;
    }
    const patch: Partial<OutboxEntry> = {
      // BACK IN THE QUEUE when it was a sent record: the release is queued work, driven and retried.
      conversationId: REEL_TAKE_QUEUE,
      take: { sends: take.take?.sends ?? [], state: 'releasing' },
      // A FILE KNOWN IN MEMORY ONLY (its ref write failed) is written with the state: the release
      // it owes must outlive a kill.
      ...(ref && take.media && !take.media.uploadedRef
        ? mediaDescriptionPatch(take.media, {
            uploadedRef: ref,
            upload: undefined,
            fileBytes: undefined,
          })
        : {}),
    };
    const recorded = await storage
      ?.updateOutboxEntry(id, patch, deviceKey())
      .then(() => true)
      .catch((e: unknown) => {
        // OWED, NEVER DROPPED (L1): the drive meets this take in its no-state form and writes the
        // state again (`writeReleasingOwed`); a relaunch would otherwise be the only way back.
        console.warn(`[OUTBOX] take ${short}… its release NOT recorded, owed: ${String(e)}`);
        log(`[OUTBOX] take ${short}… its release NOT recorded, owed: ${String(e)}`);
        releasingOwed.set(id, patch);
        return false;
      });
    if (recorded === false) {
      void runFlush();
      return;
    }
    if (!ref) {
      log(
        `[OUTBOX] take ${short}… withdrawn (${why}) - its transfer is still under way; what it produces is released`
      );
      // DRIVEN ONCE THE STATE IS ON DISK: a transfer that ended while it was written (its own drive
      // read the row before the state) is released by this drive; one still running is waited for
      // by it, and its end drives the takes again - after this write, so it reads `releasing`.
      void runFlush();
      return;
    }
    log(`[OUTBOX] take ${short}… withdrawn (${why}) - its file ${ref.mediaId} is released`);
    await releaseTakeFile({ ...take, ...patch } as OutboxEntry, ref.mediaId);
  }

  /**
   * Writes a take's owed `releasing` state again (L1), under its lock and from its row re-read there:
   * a row already `releasing` or gone owes nothing more. Written, the takes are driven again, which
   * releases it (or waits for its transfer, whose end drives them again).
   */
  async function writeReleasingOwed(id: string): Promise<void> {
    const short = id.slice(0, 8);
    const patch = releasingOwed.get(id);
    if (!patch) return;
    try {
      const written = await writeTakeRow(id, (row) => (row.take?.state ? null : patch));
      releasingOwed.delete(id);
      log(`[OUTBOX] take ${short}… its owed release ${written ? 'recorded' : 'no longer owed'}`);
      if (written) takesRerun = true;
    } catch (e) {
      log(`[OUTBOX] take ${short}… its owed release still NOT recorded: ${String(e)}`);
    }
  }

  /**
   * Gives back the chat hold of a take's file (`deps.releaseChatReel`) and deletes the row once the
   * server ANSWERED; an unanswered release keeps the `releasing` row on the ladder, asked again.
   * Under the take's lock, from a row read there.
   */
  async function releaseTakeFile(take: OutboxEntry, mediaId: string): Promise<void> {
    const short = take.id.slice(0, 8);
    if (!deps.releaseChatReel) {
      log(`[OUTBOX] take ${short}… file ${mediaId} left to the server's sweep - no releaser`);
    } else if ((await deps.releaseChatReel(mediaId)) !== 'answered') {
      await holdForRetry(
        take,
        (attempts) =>
          `[OUTBOX] take ${short}… the release of ${mediaId} got no answer (attempt ${attempts}) - still owed`,
        { transport: true, quiet: true }
      );
      return;
    }
    await storage
      ?.deleteOutboxEntry(take.id)
      .catch((e: unknown) =>
        log(`[OUTBOX] take ${short}… released, row NOT deleted: ${String(e)}`)
      );
  }

  /**
   * A `releasing` take, driven: under its lock and from its row RE-READ there (a drive over an older
   * snapshot must never ask a second release, nor delete twice), its file is released; with no file,
   * the session its row names is given back - unless this page life withdrew it and so already did -
   * and the row deleted. A transfer or a chat hold still under way is waited for: its end drives the
   * takes again.
   */
  async function driveReleasing(id: string): Promise<void> {
    const short = id.slice(0, 8);
    if (uploadTasks.get(id)?.settled === null || adopting.has(id)) return;
    await withTakeLock(id, async () => {
      let row: OutboxEntry | null;
      try {
        row = await readTake(id);
      } catch (e) {
        log(`[OUTBOX] take ${short}… releasing, its row unreadable - asked again: ${String(e)}`);
        return;
      }
      if (row?.take?.state !== 'releasing') return;
      const ref = row.media?.uploadedRef;
      if (ref) {
        await releaseTakeFile(row, ref.mediaId);
        return;
      }
      if (!takeWithdrawn.has(id)) {
        releaseSessionOf(
          id,
          row.media?.upload?.uploadId,
          'its take was withdrawn before a restart'
        );
      }
      await storage
        ?.deleteOutboxEntry(id)
        .catch((e: unknown) =>
          log(`[OUTBOX] take ${short}… with no file, NOT deleted: ${String(e)}`)
        );
      log(`[OUTBOX] take ${short}… withdrawn - no file came of it, row deleted`);
    });
  }

  /**
   * Marks send `sendId` as SENT on its take, BEFORE its row is deleted: the take then knows it went
   * even when the row is the last trace. Losing this write costs a second send of the same message
   * after a kill (deduplicated by id), never a lost one - so it is logged, not thrown.
   */
  async function markSendSent(takeId: string, sendId: string): Promise<void> {
    await withTakeLock(takeId, async () => {
      try {
        const take = await readTake(takeId);
        if (!take?.take) return;
        const sends = take.take.sends.map((s) =>
          s.id === sendId ? { ...s, sent: true as const } : s
        );
        await storage?.updateOutboxEntry(takeId, { take: { ...take.take, sends } }, deviceKey());
      } catch (e) {
        log(
          `[OUTBOX] take ${takeId.slice(0, 8)}… send ${sendId.slice(0, 8)}… NOT marked sent: ${String(e)}`
        );
      }
    });
  }

  /** Drives every take of `queue` (see {@link driveTake}); one drive at a time, re-run on request. */
  async function driveTakes(queue: OutboxEntry[]): Promise<void> {
    if (takesDriving) {
      takesRerun = true;
      return;
    }
    takesDriving = true;
    try {
      let snapshot: OutboxEntry[] | null = queue;
      do {
        takesRerun = false;
        const present = new Set(snapshot.map((e) => e.id));
        for (const take of snapshot.filter((e) => e.kind === 'reel-take')) {
          if (disposed) return;
          await driveTake(take, snapshot, present).catch((e: unknown) =>
            log(`[OUTBOX] take ${take.id.slice(0, 8)}… drive failed: ${String(e)}`)
          );
        }
        snapshot = takesRerun && !disposed ? await queueOrNull('takes, again') : null;
      } while (snapshot);
    } finally {
      takesDriving = false;
    }
  }

  /**
   * Moves one take along: a record is kept to its expiry, a `releasing` take asks its release again,
   * a take no send names is settled, and a take whose file is not there yet ADOPTS the publish
   * step's upload (15.5) or prepares and uploads its own - once, outside every lane.
   */
  async function driveTake(
    take: OutboxEntry,
    queue: OutboxEntry[],
    present: Set<string>
  ): Promise<void> {
    const id = take.id;
    const short = id.slice(0, 8);
    const state = take.take?.state;
    if (!take.take) {
      console.error(`[OUTBOX] take ${short}… has no sends recorded - a malformed row, left as is`);
      return;
    }
    const resumed = takeResume(id);
    if (!resumed && take.nextAttemptAt && take.nextAttemptAt > Date.now()) return;
    if (state === 'releasing') {
      await driveReleasing(id);
      return;
    }
    // WITHDRAWN IN THIS PAGE LIFE: nothing is left to move - but a `releasing` write that failed is
    // written again here (L1), so the take is driven to its release in this page life.
    if (takeWithdrawn.has(id)) {
      if (releasingOwed.has(id)) await writeReleasingOwed(id);
      return;
    }
    noteTake(take, present);
    if (liveSendsOf(take, present).length === 0) {
      await settleTake(id, 'no queued send names it');
      return;
    }
    if (take.media?.uploadedRef || takeUploads.has(id)) return;
    const task = uploadTasks.get(id);
    if (task && task.settled === null) return;
    if (task?.settled && !task.settled.ok) {
      uploadTasks.delete(id);
      await settleTakeFailure(take, queue, task.settled.error);
      return;
    }
    const adopted = take.media?.adoptedRef;
    if (!adopted && take.take.awaitsPublish && publishing.has(id)) {
      log(`[OUTBOX] take ${short}… waits for its publish step's upload`);
      return;
    }
    if (resumed) {
      noAnswer.delete(id);
      bestLoaded.delete(id);
      unexpected.delete(id);
    } else if (parked.has(id)) return;
    parked.delete(id);
    if (adopted) {
      await holdAdopted(take, adopted, queue);
      return;
    }
    let full: OutboxEntry | null;
    try {
      full = (await storage?.getOutboxEntry(id, deviceKey())) ?? null;
    } catch (e) {
      if (e instanceof OutboxPayloadUnreadableError) {
        parkAsError(take, `its file is no longer readable on this device (${String(e.cause)})`);
        return;
      }
      await countedHold(take, new LocalAttachmentError('the take could not be read', e));
      return;
    }
    if (!full?.media) return;
    if (!full.media.fileBytes?.length) {
      parkAsError(take, 'its row holds no file');
      return;
    }
    // CHECK AND CLAIM WITH NO AWAIT BETWEEN THEM: one file is never on the wire twice, and a take
    // withdrawn while its row was read above never starts one (the withdrawal is synchronous).
    if (uploadTasks.get(id)?.settled === null || takeUploads.has(id)) return;
    if (takeWithdrawn.has(id) || disposed || full.take?.state) return;
    startUpload(
      full,
      full.media,
      take.take.sends.map((s) => s.conversationId)
    );
  }

  /**
   * Classifies a failed upload of a TAKE through the dispositions an attachment's upload takes - but
   * a refusal for good fails EACH send still queued for good (its sentence in each thread), and the
   * last one withdraws the take.
   */
  async function settleTakeFailure(
    take: OutboxEntry,
    queue: OutboxEntry[],
    e: unknown
  ): Promise<void> {
    const id = take.id;
    const short = id.slice(0, 8);
    if (e instanceof UploadAbortedError) {
      if (e.reason === 'retry') {
        log(`[OUTBOX] take ${short}… upload restarted on request`);
        resuming.add(id);
        takesRerun = true;
      }
      return;
    }
    const refusal = uploadRefusalCause(e);
    if (refusal === 'blocked' || e instanceof UploadGaveUpError) {
      const line = `[OUTBOX] take ${short}… upload ${refusal === 'blocked' ? 'BLOCKED by the gateway' : `FAILED: no answer on ${(e as UploadGaveUpError).attempts} attempts`} (${String(e).slice(0, 120)}) - parked for a manual retry, take kept`;
      console.error(line);
      log(line);
      parked.add(id);
      transportHeld.delete(id);
      patchStatus(id, 'pending', take.conversationId);
      patchUpload(id, { phase: refusal === 'blocked' ? 'blocked' : 'failed' });
      return;
    }
    if (e instanceof OutboxPrepareInterruptedError) {
      holdForView(take, true);
      return;
    }
    if (e instanceof OutboxPrepareError) {
      parkAsError(take, `${e.message} (${String(e.cause).slice(0, 120)})`);
      return;
    }
    if (e instanceof OutboxPrepareRefusedError || refusal) {
      await failTakeSends(
        take,
        queue,
        e instanceof OutboxPrepareRefusedError ? 'unpreparable' : refusal!,
        String(e).slice(0, 120),
        e instanceof OutboxPrepareRefusedError ? e.notice : undefined
      );
      return;
    }
    await countedHold(take, e, undefined, { transport: isTransportFailure(e) });
  }

  /**
   * A VERDICT ON THE TAKE'S FILE (a refusal for good, today's budget spent): each send still queued
   * fails for good, its sentence in its own thread, and the last one withdraws the take - the ONE
   * disposition both the take's upload and its chat hold reach.
   */
  /**
   * Tells the member about a take's send that failed for good, ONCE PER CAUSE: a refusal of THIS send
   * (its group gone, the member removed) names its conversation; a cause that is the TAKE's (its
   * hint passed, its file lost) ends every send of the take one lane after another, so it is said
   * once per take in this page life, with the conversations its unsent sends name.
   */
  async function tellReelSendFailed(
    takeId: string,
    entry: OutboxEntry,
    cause: string
  ): Promise<void> {
    const short = `${entry.id.slice(0, 8)}… of take ${takeId.slice(0, 8)}…`;
    if (cause !== 'expired' && cause !== 'take-lost') {
      log(`[OUTBOX] ${short} failed for good (${cause}) - the member is told which conversation`);
      deps.onReelSendFailed?.({ kind: 'send', conversationId: entry.conversationId });
      return;
    }
    if (takeFailureSaid.has(takeId)) {
      log(`[OUTBOX] ${short} failed for good (${cause}) - the take's notice was already said`);
      return;
    }
    takeFailureSaid.add(takeId);
    let conversationIds: string[] = [];
    try {
      conversationIds = ((await readTake(takeId))?.take?.sends ?? [])
        .filter((s) => !s.sent)
        .map((s) => s.conversationId);
    } catch (e) {
      log(`[OUTBOX] ${short}: the take could not be read for its notice: ${String(e)}`);
    }
    log(
      `[OUTBOX] ${short} failed for good (${cause}) - the member is told once for the take (${conversationIds.length} conversation(s) known)`
    );
    deps.onReelSendFailed?.({ kind: 'take', conversationIds });
  }

  async function failTakeSends(
    take: OutboxEntry,
    queue: OutboxEntry[],
    cause: 'too-large' | 'refused' | 'unpreparable' | 'over-budget' | 'over-daily-limit',
    detail: string,
    notice?: string
  ): Promise<void> {
    const sendIds = new Set(liveSendsOf(take, new Set(queue.map((q) => q.id))).map((s) => s.id));
    const sends = queue.filter((q) => sendIds.has(q.id));
    const line = `[OUTBOX] take ${take.id.slice(0, 8)}… ${cause} (${detail}) - each of its ${sends.length} queued send(s) fails for good`;
    console.error(line);
    log(line);
    for (const send of sends) await failPermanently(send, send.conversationId, cause, notice, true);
    // ONE notice for the take's verdict, never one per send (up to `chatReelMaxTargets` toasts).
    if (sends.length > 0 && !takeFailureSaid.has(take.id)) {
      takeFailureSaid.add(take.id);
      deps.onReelSendFailed?.({
        kind: 'take',
        conversationIds: sends.map((q) => q.conversationId),
      });
    }
  }

  /**
   * Places the chat hold on the publish step's upload the take adopted (15.5): held, it becomes the
   * take's file and the raw take is let go; refused, the take forgets it and uploads its own; over
   * today's budget, each queued send fails for good; no answer, the take waits on the ladder and asks
   * again. The hold is IN FLIGHT for a withdrawal (`adopting`): a file held after it is written onto
   * the `releasing` row, which then gives it back.
   */
  async function holdAdopted(
    take: OutboxEntry,
    adopted: OutboxAdoptedUpload,
    queue: OutboxEntry[]
  ): Promise<void> {
    adopting.add(take.id);
    try {
      await holdAdoptedFile(take, adopted, queue);
    } finally {
      adopting.delete(take.id);
      // Withdrawn meanwhile: its `releasing` row waited for this hold - driven again now.
      if (takeWithdrawn.has(take.id)) takesRerun = true;
    }
  }

  /** {@link holdAdopted}'s body, the hold marked in flight. */
  async function holdAdoptedFile(
    take: OutboxEntry,
    adopted: OutboxAdoptedUpload,
    queue: OutboxEntry[]
  ): Promise<void> {
    const id = take.id;
    const short = id.slice(0, 8);
    if (!deps.holdChatReel) log(`[OUTBOX] take ${short}… no chat-hold placer - it uploads its own`);
    const answer: ChatReelHoldAnswer = deps.holdChatReel
      ? await deps.holdChatReel(adopted.mediaId)
      : 'refused';
    if (answer === 'unanswered') {
      await holdForRetry(
        take,
        (attempts) =>
          `[OUTBOX] take ${short}… the chat hold on ${adopted.mediaId} got no answer (attempt ${attempts})`,
        { transport: true }
      );
      return;
    }
    if (answer === 'over-budget') {
      if (takeWithdrawn.has(id)) return;
      await failTakeSends(take, queue, 'over-budget', `the chat hold on ${adopted.mediaId}`);
      return;
    }
    if (answer === 'refused') {
      console.warn(
        `[OUTBOX] take ${short}… the chat hold on the published file ${adopted.mediaId} was REFUSED - the take uploads its own`
      );
      await writeTakeRow(id, (row) =>
        row.take?.state || !row.media
          ? null
          : mediaDescriptionPatch(row.media, { adoptedRef: undefined })
      ).catch((e: unknown) =>
        log(`[OUTBOX] take ${short}… the refused adoption NOT forgotten: ${String(e)}`)
      );
      takesRerun = true;
      return;
    }
    const { mimeType, size, fileName, width, height, durationMs, loudness, ...ref } = adopted;
    const media: NonNullable<OutboxEntry['media']> = {
      ...take.media!,
      mimeType,
      size,
      fileName,
      width,
      height,
      durationMs,
      loudness,
      uploadedRef: ref,
      adoptedRef: undefined,
      prepare: undefined,
      upload: undefined,
      fileBytes: undefined,
    };
    // THE RAW TAKE GOES WITH THIS WRITE (the row now names an uploaded file, `outboxBlobReleased`).
    // It lands on a `releasing` row too: the hold placed is then the file its release gives back.
    await writeTakeRow(id, (row) =>
      row.take?.state === 'sent' ? null : mediaDescriptionPatch(media, {})
    ).catch((e: unknown) =>
      log(`[OUTBOX] take ${short}… the held file NOT recorded (kept in memory): ${String(e)}`)
    );
    if (takeWithdrawn.has(id)) {
      log(`[OUTBOX] take ${short}… held ${ref.mediaId} after its withdrawal - released with it`);
      return;
    }
    takeUploads.set(id, media);
    uploadOwed.delete(id);
    clearUpload(id);
    log(`[OUTBOX] take ${short}… adopted the published file ${ref.mediaId}, chat hold placed`);
    for (const send of take.take?.sends ?? []) wakeLane(send.conversationId);
  }

  /**
   * A SEND of a take (RC-13), its payload read: expired sends fail for good; one whose take holds
   * its file gets that file as its own (`uploadedRef` and the file's description); one whose take is
   * still making it waits ('uploading'), holding only what depends on it.
   */
  async function resolveTakeSend(entry: OutboxEntry): Promise<OutboxEntry | FlushOutcome> {
    const media = entry.media!;
    const takeId = media.takeId!;
    if (!takeWithdrawn.has(takeId)) {
      takeOfSend.set(entry.id, takeId);
      sendConversation.set(entry.id, entry.conversationId);
      if (!sendsOfTake.has(takeId)) sendsOfTake.set(takeId, new Set());
      sendsOfTake.get(takeId)!.add(entry.id);
    }
    if (media.expiresAtMs !== undefined && media.expiresAtMs <= Date.now()) {
      return failPermanently(entry, entry.conversationId, 'expired');
    }
    let file = takeUploads.get(takeId);
    if (!file) {
      let take: OutboxEntry | null;
      try {
        take = await readTake(takeId);
      } catch (e) {
        return countedHold(
          entry,
          new LocalAttachmentError('its take could not be read', e),
          undefined,
          {
            quiet: true,
          }
        );
      }
      // A TAKE BEING RELEASED hands its file to nobody: that file is on its way back to the server.
      if (!take || take.take?.state === 'releasing') {
        return failPermanently(entry, entry.conversationId, 'take-lost');
      }
      if (take.media?.uploadedRef) file = take.media;
    }
    if (!file?.uploadedRef) {
      uploadOwed.add(entry.id);
      return 'uploading';
    }
    return {
      ...entry,
      media: {
        ...media,
        mimeType: file.mimeType,
        size: file.size,
        fileName: file.fileName,
        width: file.width,
        height: file.height,
        ...(file.durationMs ? { durationMs: file.durationMs } : {}),
        ...(file.loudness ? { loudness: file.loudness } : {}),
        uploadedRef: file.uploadedRef,
      },
    };
  }

  /**
   * The take naming send `messageId` (RC-13): its SENT-TAKE RECORD (an expired one is no record), or
   * a take still queued. `null` when none does, or when the takes cannot be read - said.
   */
  async function takeNaming(messageId: string, why: string): Promise<OutboxEntry | null> {
    if (!storage) return null;
    let records: OutboxEntry[];
    try {
      records = await storage.getReelTakeRecords(deviceKey());
    } catch (e) {
      log(`[OUTBOX] ${why}: the sent-take records could not be read: ${String(e)}`);
      return null;
    }
    const now = Date.now();
    const names = (e: OutboxEntry): boolean =>
      e.kind === 'reel-take' && (e.take?.sends.some((s) => s.id === messageId) ?? false);
    const record = records.find(names);
    if (record) {
      const until = record.media?.expiresAtMs;
      return until !== undefined && until <= now ? null : record;
    }
    return (await readQueue(why)).find(names) ?? null;
  }

  /**
   * Once per page life, at the LEADER's first flush (L3: never in a follower): the SENT-TAKE RECORDS are kept in step with what the
   * device holds. A record past its expiry is deleted; a send it still counts as standing whose
   * message is TOMBSTONED on this device (deleted for everyone, `isDeleted` on the stored message) is
   * marked deleted - so a deletion pressed in a follower tab whose forwarded event no leader received
   * (L2) is re-derived here, from durable state, and the last one releases the file. Each record under
   * its take's lock; best effort, and every failure logged.
   */
  async function maintainTakeRecords(): Promise<void> {
    if (!storage) return;
    let records: OutboxEntry[];
    try {
      records = await storage.getReelTakeRecords(deviceKey());
    } catch (e) {
      log(`[OUTBOX] take records unreadable, not maintained: ${String(e)}`);
      return;
    }
    const now = Date.now();
    let expired = 0;
    let rederived = 0;
    for (const record of records) {
      const until = record.media?.expiresAtMs;
      try {
        if (until !== undefined && until <= now) {
          await withTakeLock(record.id, async () => {
            const row = await readTake(record.id);
            if (row?.take?.state === 'sent') await storage.deleteOutboxEntry(record.id);
          });
          expired++;
          continue;
        }
        for (const send of record.take?.sends ?? []) {
          if (!send.sent || send.deleted) continue;
          // THE ROW WHERE IT STANDS NOW, not where the press queued it: a 1:1 re-key (the Welcome)
          // or a thread merged since (the boot merge) moved its row to another conversation. It is
          // this account's own message under an id this device minted (`ownStoredMessage`).
          const message = await ownStoredMessage(storage, send.id, deps.userId, deviceKey());
          if (!message?.isDeleted) continue;
          await reelSendDeletedHere(send.id);
          rederived++;
        }
      } catch (e) {
        log(`[OUTBOX] take record ${record.id.slice(0, 8)}… not maintained: ${String(e)}`);
      }
    }
    if (expired > 0) log(`[OUTBOX] ${expired} expired take record(s) swept`);
    if (rederived > 0) {
      log(`[OUTBOX] ${rederived} reel deletion(s) re-derived from their tombstones`);
    }
  }

  /**
   * The publish step's upload, written on its take (15.5) - THE LEADER'S half of
   * {@link OutboxController.adoptPublishedUpload}, a follower's forwarded here.
   */
  async function adoptPublishedUploadHere(
    takeId: string,
    uploaded: PublishedReelUpload
  ): Promise<ReelTakeAdoption> {
    const short = takeId.slice(0, 8);
    const { ref, durationMs } = uploaded;
    const adopted: OutboxAdoptedUpload = {
      mediaId: ref.mediaId,
      key: ref.key,
      iv: ref.iv,
      ...(ref.encoding ? { encoding: ref.encoding } : {}),
      mimeType: ref.mimeType,
      size: ref.size,
      ...(ref.fileName ? { fileName: ref.fileName } : {}),
      ...(ref.width ? { width: ref.width } : {}),
      ...(ref.height ? { height: ref.height } : {}),
      durationMs,
      ...(ref.loudness ? { loudness: ref.loudness } : {}),
    };
    const written = await writeTakeRow(takeId, (take) => {
      if (!take.take || take.take.state || takeWithdrawn.has(takeId)) {
        log(`[OUTBOX] take ${short}… gone before the publish step's upload - the post keeps it`);
        return null;
      }
      if (take.media?.uploadedRef || takeUploads.has(takeId)) {
        log(`[OUTBOX] take ${short}… already holds its own file - the post keeps its upload`);
        return null;
      }
      return take.media ? mediaDescriptionPatch(take.media, { adoptedRef: adopted }) : null;
    });
    if (written) log(`[OUTBOX] take ${short}… adopts the published file ${ref.mediaId}`);
    runFlush();
    return written ? 'adopted' : 'declined';
  }

  /** The leader's half of {@link OutboxController.endPublishWait}: the take stops waiting. */
  function endPublishWaitHere(takeId: string): void {
    if (!publishing.delete(takeId)) return;
    log(`[OUTBOX] take ${takeId.slice(0, 8)}… its publish step ended`);
    runFlush();
  }

  /** {@link OutboxController.endPublishWait}: where the wait lives, in the order the leader needs. */
  function endPublishWait(takeId: string): void {
    const side = getTabLeadership();
    if (side === 'undecided') {
      // Decided as the adoption is (`writesTakesHere`): the election always terminates.
      void whenTabLeadershipDecided()
        .then(() => endPublishWait(takeId))
        .catch((e: unknown) =>
          console.error(
            `[OUTBOX] take ${takeId.slice(0, 8)}… the end of its publish wait was lost with the election:`,
            e
          )
        );
      return;
    }
    if (side === 'leader') {
      endPublishWaitHere(takeId);
      return;
    }
    // THE WAIT IS THE LEADER'S (L2). An adoption this tab forwarded and the leader has not yet
    // acknowledged goes FIRST: the end is held until its acknowledgement (an event, never a clock).
    if (adoptionsForwarded.has(takeId)) {
      endWaitsOwed.add(takeId);
      log(
        `[OUTBOX] take ${takeId.slice(0, 8)}… the end of its publish wait held until the leader takes the forwarded adoption`
      );
      return;
    }
    forwardEndPublishWait(takeId);
  }

  /** A follower hands the end of a publish wait to the leader, which holds the wait. */
  function forwardEndPublishWait(takeId: string): void {
    log(
      `[OUTBOX] take ${takeId.slice(0, 8)}… the end of its publish wait forwarded to the leader tab`
    );
    forwardReelTakeWrite({ type: 'outbox_reel_take_end_wait', takeId });
  }

  /**
   * D-delete-one, THE LEADER'S half of {@link OutboxController.reelSendDeleted} (a follower's is
   * forwarded here): the take's record marks the send deleted, and when no message citing the file
   * is left, the file is released.
   */
  async function reelSendDeletedHere(messageId: string): Promise<void> {
    const take = await takeNaming(messageId, 'reel deleted');
    if (!take) return;
    const short = take.id.slice(0, 8);
    await withTakeLock(take.id, async () => {
      const row = await readTake(take.id);
      if (!row?.take || row.take.state === 'releasing') return;
      const sends = row.take.sends.map((s) =>
        s.id === messageId ? { ...s, deleted: true as const } : s
      );
      const marked: OutboxEntry = { ...row, take: { ...row.take, sends } };
      // A TAKE STILL SENDING keeps its file for the sends still queued; it settles when they do.
      if (row.take.state !== 'sent' || sends.some((s) => s.sent && !s.deleted)) {
        await storage?.updateOutboxEntry(take.id, { take: marked.take }, deviceKey());
        log(`[OUTBOX] take ${short}… send ${messageId.slice(0, 8)}… deleted for everyone`);
        return;
      }
      await withdrawTake(marked, 'its last standing message was deleted for everyone');
    });
  }

  /**
   * The upload session id a queued row records, read WITHOUT its file (a withdrawal must not decrypt
   * a 90 s video to learn an id). `undefined` for a row with none, or one that cannot be read - said.
   */
  async function rowUploadId(entry: OutboxEntry): Promise<string | undefined> {
    if (entry.kind !== 'media' || !storage) return undefined;
    if (entry.media) return entry.media.upload?.uploadId;
    try {
      const described = await storage.getOutboxEntry(entry.id, deviceKey(), { withFile: false });
      return described?.media?.upload?.uploadId;
    } catch (e) {
      log(
        `[OUTBOX] ${entry.id.slice(0, 8)}… its upload session could not be read before the withdrawal (left to the server's sweep): ${String(e).slice(0, 120)}`
      );
      return undefined;
    }
  }

  /**
   * Withdraw a queued entry that has not left this device. The body of `cancelPending`, shared with
   * the latest-wins supersede so both settle the same three copies (the durable row, a running
   * flush's snapshot, the other tabs) and the native mirror. See {@link OutboxController.cancelPending}.
   *
   * A row ON THE WIRE in this tab is still deleted and marked cancelled - it is not retried if that
   * send fails - but `withdrawn` is `false`, because the peers may already have it.
   *
   * KNOWN LIMIT OF THE `snapshot` FORM (the latest-wins supersede): a row the leader sent AND deleted
   * between the caller's read and this call is answered `withdrawn: true`. Only the supersede passes
   * a snapshot, its answer feeds a log line, and the receiver's `max` makes the extra frame
   * harmless; re-reading the queue per row to close it is the cost the single read removed.
   *
   * @param reason who withdrew it - it decides what each line says, since "the delete has to travel as
   *               an event" is true of an author's delete and false of a group exit.
   * @param snapshot the queue as the caller already read it, so a supersede reads it once per enqueue;
   *                 and then the mirror is left to the caller, which rewrites it once for the batch.
   * @returns `withdrawn`: guaranteed never sent by this tab; `rowDeleted`: the durable row is gone.
   */
  async function withdraw(
    messageId: string,
    reason: Exclude<WithdrawReason, 'other-tab'>,
    snapshot?: OutboxEntry[]
  ): Promise<{ withdrawn: boolean; rowDeleted: boolean }> {
    if (!storage) return { withdrawn: false, rowDeleted: false };
    const queue = snapshot ?? (await readQueue('cancel'));
    const result = await withdrawRow(messageId, reason, queue, snapshot !== undefined);
    // A SEND OF A TAKE (RC-13) withdrawn: its take is settled - kept for its other sends, or released
    // when this was the last (a cancel of the only send gives back the session and the file).
    const queued = queue.find((e) => e.id === messageId);
    if (result.rowDeleted && queued) {
      await settleTakeOfSend(queued, `a send was withdrawn (${reason})`, queue);
    }
    // WHAT NAMES A MESSAGE THAT WILL NEVER LEAVE IS RETIRED WITH IT. An edit, a reaction or a pin
    // queued behind an unsent message is held by `dependsOnAny` only while the message is unsent; once
    // it is withdrawn the hold lifted and the frame went out naming a message nobody receives, which
    // every peer then kept as a parked mutation for ever. Only a withdrawal that is GUARANTEED (never
    // on the wire, `withdrawn`) retires them: a frame that may be stored still needs its edits.
    if (result.withdrawn && queued && queued.kind !== 'control') {
      await retireDependentControls(messageId, reason, queue);
    }
    return result;
  }

  /** Withdraws the queued control frames whose proto names `messageId` (byte match, as `dependsOnAny`). */
  async function retireDependentControls(
    messageId: string,
    reason: Exclude<WithdrawReason, 'other-tab'>,
    queue: OutboxEntry[]
  ): Promise<void> {
    const named = new Set([messageId]);
    const dependents = queue.filter(
      // CONTROL FRAMES ONLY: an unsent reply quoting the withdrawn message is the member's own text,
      // never lost with it (charter principle 2); it stays and is sent with its quote as text.
      (e) => e.id !== messageId && e.kind === 'control' && dependsOnAny(e, named)
    );
    if (dependents.length === 0) return;
    log(
      `[OUTBOX] ${messageId.slice(0, 8)}... withdrawn: retiring ${dependents.length} queued frame(s) that name it`
    );
    for (const dependent of dependents) {
      try {
        await withdrawRow(dependent.id, reason, queue, true);
      } catch (e) {
        log(
          `[OUTBOX] ${dependent.id.slice(0, 8)}... could not be retired with its message: ${String(e)}`
        );
      }
    }
  }

  /** {@link withdraw}'s body over the queue it read: the row, the snapshots, the mirror, the session. */
  async function withdrawRow(
    messageId: string,
    reason: Exclude<WithdrawReason, 'other-tab'>,
    queue: OutboxEntry[],
    snapshotGiven: boolean
  ): Promise<{ withdrawn: boolean; rowDeleted: boolean }> {
    if (!storage) return { withdrawn: false, rowDeleted: false };
    const queued = queue.find((e) => e.id === messageId);
    if (!queued) return { withdrawn: false, rowDeleted: false };
    const onWireAtStart = inFlight.has(messageId);
    // A 5xx IS NOT PROOF THAT NOTHING WAS STORED: a gateway may answer 502 after the delivery service
    // queued the frame. So a text that was ever answered 5xx in this run is withdrawn here AND
    // answered "maybe sent", and the delete also goes out as an event (peers that have it drop it).
    // AND SO IS A "NOT NOW": a 502 after an upstream reset, or a 504, may come after the frame was
    // queued. Read from the DURABLE row (`unavailableAnswers`, review of #3189), so a reload and a
    // follower tab that never sent it decide the same.
    const maybeStored = (queued.serverErrors ?? 0) > 0 || (queued.unavailableAnswers ?? 0) > 0;
    // READ BEFORE THE ROW GOES: the reel's open upload session, which nothing could name afterwards.
    // An entry waiting in backoff, parked as failed, or not restarted since a relaunch has no
    // transfer running to abort - the row is the only thing that knows its session.
    const sessionInRow = openSessions.has(messageId) ? undefined : await rowUploadId(queued);

    // Three things, and the order between them does not matter because none can undo another:
    // the durable row (every future flush), this tab's snapshot (a flush already walking), and
    // the other tabs' snapshots (a leader draining on our behalf).
    cancelled.set(messageId, reason);
    parked.delete(messageId);
    viewHeld.delete(messageId);
    unclaimed.delete(messageId);
    serverFailed.delete(messageId);
    noAnswer.delete(messageId);
    bestLoaded.delete(messageId);
    unexpected.delete(messageId);
    uploadOwed.delete(messageId);
    // An upload that already ENDED leaves nothing to abort; one still running is aborted below and
    // forgets itself when it settles.
    if (uploadTasks.get(messageId)?.settled) uploadTasks.delete(messageId);
    publishOutboxEntryCancelled(messageId);
    let rowDeleted = true;
    await storage
      .deleteOutboxEntry(messageId)
      // A row that survives is a message that will be sent after the user deleted it, which is
      // the whole defect - so this is reported rather than swallowed, and the caller is told the
      // cancellation did not hold so the `delete_message` event goes out instead.
      .catch((e) => {
        log(`[OUTBOX] ${messageId.slice(0, 8)}… cancel could not delete the row: ${String(e)}`);
        cancelled.delete(messageId);
        rowDeleted = false;
      });
    // A FOLLOWER RUNS NO LANE, so nothing here will ever read its mark, and `pruneCancelled` only
    // runs in the leader: kept, it would stay for the session. The leader has its own copy from
    // `outbox_entry_cancelled`.
    if (getTabLeadership() === 'follower') cancelled.delete(messageId);
    // The mirror is the native background sender's own copy of the queue: leaving the entry in it
    // sends the message from Android after it was withdrawn here.
    if (rowDeleted && !snapshotGiven) await refreshMirror();
    // The row is gone, so nothing will resume its session: give it back now. A transfer still
    // running is aborted below and keeps it no longer (an abort never releases by itself).
    if (rowDeleted) releaseSessionOf(messageId, sessionInRow, 'withdrawn');
    // ON THE WIRE, NOW OR AT THE START. A send cannot START after the mark was set (the flush
    // re-checks it with no await before claiming `inFlight`), and `inFlight` holds a sent id until
    // its row is deleted, so these two reads see every frame this tab let out.
    if (!rowDeleted || onWireAtStart || inFlight.has(messageId)) {
      if (rowDeleted) {
        log(
          GROUP_ENDINGS[reason]
            ? // THE EXIT'S WITHDRAWAL IS NOT REACHED BY THIS TAB'S OWN LANE (it withdraws under its
              // claim, after the lane drained); a removal's can be, and says the same of the frame.
              `[OUTBOX] ${messageId.slice(0, 8)}… withdrawn by ${GROUP_ENDINGS[reason]} while it was being sent - the members may have it; it is not retried`
            : `[OUTBOX] ${messageId.slice(0, 8)}… withdrawn while it was already being sent - the peers` +
                ' will have it, so the delete has to travel as an event'
        );
      }
      return { withdrawn: false, rowDeleted };
    }
    if (maybeStored) {
      const unavailableNote =
        (queued.unavailableAnswers ?? 0) > 0
          ? ` and ${queued.unavailableAnswers} "not now" (502/503/504)`
          : '';
      log(
        GROUP_ENDINGS[reason]
          ? `[OUTBOX] ${messageId.slice(0, 8)}… withdrawn by ${GROUP_ENDINGS[reason]} after ${queued.serverErrors ?? 0} counted 5xx answer(s)${unavailableNote} - a gateway may have stored it, so the members may have it`
          : `[OUTBOX] ${messageId.slice(0, 8)}… withdrawn after ${queued.serverErrors ?? 0} counted 5xx answer(s)${unavailableNote} - a gateway may have stored it, so the delete travels as an event too`
      );
      return { withdrawn: false, rowDeleted };
    }
    // A body already on the wire is stopped too, not only forgotten. AFTER the check above: the
    // abort wakes the flush that owns the transfer, which consumes `cancelled`.
    uploads.get(messageId)?.abort('cancel');
    // "By this tab": only this tab's sends are known here. A leader tab draining on a follower's
    // behalf learns of the withdrawal from `outbox_entry_cancelled`, and may already be sending it.
    log(
      reason === 'exit'
        ? `[OUTBOX] ${messageId.slice(0, 8)}… (${queued.kind}) withdrawn by the group exit - it could not be sent before the membership ended, and is lost`
        : reason === 'removed'
          ? `[OUTBOX] ${messageId.slice(0, 8)}… (${queued.kind}) withdrawn with its removed conversation - the conversation is gone from this device, so it was never sent and is lost`
          : `[OUTBOX] ${messageId.slice(0, 8)}… withdrawn from the queue before this tab sent it`
    );
    return { withdrawn: true, rowDeleted };
  }

  /**
   * The unsent entries a latest-wins `entry` supersedes, or `'covered'` when one already queued
   * carries as much - the new one then says nothing and is not queued, which is also what keeps a
   * mark from moving backwards on the wire. A queue that cannot be read reads as "nothing queued":
   * the entry is queued normally, which costs a frame and never loses one.
   */
  function supersededBy(
    entry: OutboxEntry,
    latestWins: LatestWins,
    snapshot: OutboxEntry[]
  ): OutboxEntry[] | 'covered' {
    const siblings: OutboxEntry[] = [];
    for (const queued of snapshot) {
      if (queued.conversationId !== entry.conversationId || queued.id === entry.id) continue;
      if (cancelled.has(queued.id)) continue;
      if ('always' in latestWins) {
        if (latestWins.matches(queued)) siblings.push(queued);
        continue;
      }
      const value = latestWins.valueOf(queued);
      if (value === null) continue;
      if (value >= latestWins.value) return 'covered';
      siblings.push(queued);
    }
    return siblings;
  }

  const controller: OutboxController = {
    async enqueue(entry: OutboxEntry, opts: EnqueueOptions = {}): Promise<void> {
      // REJECTS RATHER THAN RETURNS: a no-op here told the caller its message was queued when
      // nothing would ever send it.
      if (!storage) {
        log(`[OUTBOX] Enqueue refused for ${entry.id.slice(0, 8)}…: no storage layer`);
        const refused = new OutboxEnqueueError('no storage layer');
        // A row the caller already wrote beside its echo EXISTS: saying "nothing was written" would
        // have it withdrawn and given back for a second send (review of #2874, L5).
        throw opts.alreadyDurable ? new MessageWrittenError(entry.id, refused) : refused;
      }
      // CLASSIFIED AT THE THROW (review of #2843, M1): a failure once the row is on disk - written
      // here, or beside its echo by the caller (`alreadyDurable`) - is about a message that EXISTS
      // and that this queue will send, so it is a `MessageWrittenError`, and nobody sends it again.
      // A refusal before that point (`OutboxEnqueueError`) wrote nothing.
      let durable = opts.alreadyDurable === true;
      try {
        // A GROUP THIS DEVICE IS LEAVING OR DELETING TAKES NOTHING NEW, read from the DURABLE owed
        // exit (`pendingGroupExits`), which is written before the exit acts and outlives a reload. A
        // frame queued from here on could only be refused once the membership ends - this is what
        // closes the late read-mark writers (the debounce cleanup, the owed-mark drain) without a
        // clock. RESOLVES, not rejects: the owed-mark ledger then drops the mark, which is the point,
        // and there is no member-visible send to fail - the conversation is already retired.
        // A read that fails proves nothing, so the entry is queued as before and the line says so.
        if (await owedExitRefuses(entry, 'not queued')) {
          // A send path that wrote the row beside its echo has ALREADY queued it: the row goes too,
          // or the next flush would post it into the refusal this gate exists to prevent.
          if (opts.alreadyDurable) await withdraw(entry.id, 'exit');
          return;
        }
        let superseded: OutboxEntry[] = [];
        // ONE READ OF THE QUEUE PER LATEST-WINS ENQUEUE: it decides the supersede, settles each
        // withdrawal and rewrites the mirror. Reading it per step decrypted the whole queue 2 + 2n
        // times for one read receipt (review of #1887).
        let snapshot: OutboxEntry[] | null = null;
        if (opts.latestWins) {
          snapshot = await readQueue('supersede');
          const found = supersededBy(entry, opts.latestWins, snapshot);
          if (found === 'covered') {
            log(
              `[OUTBOX] ${entry.id.slice(0, 8)}… (${entry.kind}) not queued: an unsent entry for ${entry.conversationId.slice(0, 8)}… already carries as much`
            );
            return;
          }
          superseded = found;
        }
        // The first trace of a message on this device: without it there is no way to tell a send that
        // never reached the queue from one the queue accepted and lost.
        log(
          `[OUTBOX] Queued ${entry.id.slice(0, 8)}… (${entry.kind}) for ${entry.conversationId.slice(0, 8)}…`
        );
        // Already on disk beside its message when the send path wrote the pair atomically. Repeating
        // the put would be idempotent but not free: a second encryption on the hot path, and a second
        // way to fail AFTER the fact is durable - which is the state this argument exists to make
        // impossible to reach.
        if (!opts.alreadyDurable) {
          try {
            const writeFrom = Date.now();
            await storage.saveOutboxEntry(entry, deviceKey());
            durable = true;
            log(
              `[OUTBOX] ${entry.id.slice(0, 8)}… durable write took ${Date.now() - writeFrom} ms (${entry.media?.fileBytes?.length ?? 0} file bytes)`
            );
          } catch (e) {
            log(`[OUTBOX] Enqueue failed for ${entry.id.slice(0, 8)}…: ${String(e)}`);
            throw new OutboxEnqueueError('the durable write failed', e);
          }
        }
        // AND ASKED AGAIN ONCE THE ROW IS ON DISK. An exit recorded while this write ran may already
        // have taken its last look at the queue, and would never see this row; so the writer looks
        // instead. Whichever comes second sees the other, so no row of an exited group outlives both.
        if (await owedExitRefuses(entry, 'withdrawn right after its write')) {
          await withdraw(entry.id, 'exit');
          return;
        }
        // WITHDRAWN ONLY NOW, AFTER THE NEW ROW IS ON DISK: a crash between the two leaves both rows,
        // which send in order and merge as `max` - one spare frame. The other order loses both.
        if (snapshot) {
          const gone = new Set<string>();
          for (const old of superseded) {
            const { withdrawn, rowDeleted } = await withdraw(old.id, 'superseded', snapshot);
            if (rowDeleted) gone.add(old.id);
            log(
              !rowDeleted
                ? `[OUTBOX] ${old.id.slice(0, 8)}… NOT superseded: its row could not be deleted, so both go - the newer one after it`
                : withdrawn
                  ? `[OUTBOX] ${old.id.slice(0, 8)}… superseded by ${entry.id.slice(0, 8)}… before this tab sent it (a leader tab may already be sending it; the newer one follows)`
                  : `[OUTBOX] ${old.id.slice(0, 8)}… superseded by ${entry.id.slice(0, 8)}… while on the wire here - not retried, the newer one follows it`
            );
          }
          runFlush();
          // THE SEND DOES NOT WAIT FOR THE MIRROR: its write takes the native writers' lock, which a
          // background drain holds through its POSTs (`outbox_mirror.rs`). Nothing is lost by the
          // order - the writes land in the order asked, so the one after this send's own settlement
          // lands last, and the native drain cannot encrypt while the page holds the MLS state.
          void writeMirror(
            [...snapshot.filter((e) => !gone.has(e.id)), entry].sort(
              (a, b) => a.sentAt - b.sentAt || a.id.localeCompare(b.id)
            )
          );
        } else {
          // The queue is read here, the write is not awaited (above): a failure to read is still this
          // enqueue's, after its durable write - a MessageWrittenError.
          const queue = await readQueue('mirror refresh');
          runFlush();
          void writeMirror(queue);
        }
      } catch (e) {
        if (durable && !(e instanceof MessageWrittenError))
          throw new MessageWrittenError(entry.id, e);
        throw e;
      }
    },

    async awaitSettled(messageId: string, conversationId: string): Promise<OutboxSettlement> {
      if (disposed) return 'pending';
      const settled = new Promise<OutboxSettlement>((resolve) => {
        settleWaiters.set(messageId, [...(settleWaiters.get(messageId) ?? []), resolve]);
      });
      // REGISTERED FIRST, THEN THE FACTS: an attempt that ends from here on settles the waiter, and
      // one that ended before left its trace in the queue and the row, read now.
      const queued = await hasEntry(messageId);
      if (queued === false) settle(messageId, settlementOfRow(messageId, conversationId));
      else releaseUnsettled('no flush is running');
      return settled;
    },

    hasEntry,
    storedUnsentReason,

    async cancelPending(messageId: string): Promise<boolean> {
      return (await withdraw(messageId, 'user')).withdrawn;
    },

    async drainForExit(conversationId: string, exitKind: 'leave' | 'delete'): Promise<number> {
      if (!storage) return 0;
      const tag = `[OUTBOX] ${exitKind} of ${conversationId.slice(0, 8)}…`;
      exiting.add(conversationId);
      try {
        // 1. A LANE ALREADY RUNNING IS AWAITED, NOT RACED: its send in flight settles before the
        // membership ends. Woken first, so one waiting for an upload sees `exiting` and returns.
        // 2. THE LANE IS CLAIMED BY THE EXIT, with no await since the check. Until it is
        // released no other flush can start a send for this group, so what is withdrawn below is
        // known not to be on the wire - the withdrawal ends the race instead of healing it.
        const release = await claimLane(conversationId);
        try {
          const before = (await readQueue('exit drain')).filter(
            (e) => e.conversationId === conversationId
          );
          if (before.length === 0) return 0;
          // 3. WHAT CAN STILL GO, GOES - the membership and the MLS state both exist until the server
          // step. In queue order, so a text written before a reaction to it still precedes it, and
          // each skips its backoff once: an exit is the last chance it has.
          const canSend =
            getIsTabLeader() && !connectivity.isOffline && (canFlush ? canFlush() : true);
          if (canSend) {
            for (const e of before) resuming.add(e.id);
            await drainLane(conversationId);
          } else {
            log(
              `${tag}: ${before.length} queued entr${before.length === 1 ? 'y' : 'ies'} cannot be sent from here (${!getIsTabLeader() ? 'not the leader tab' : connectivity.isOffline ? 'offline' : 'session not ready to send'})`
            );
          }
          // 4. WHAT COULD NOT GO IS WITHDRAWN, under the same claim, and said by kind: a text lost
          // here is something the member wrote, a control is a receipt or a reaction.
          const { left, kinds } = await withdrawGroupForExit(
            conversationId,
            await readQueue('exit withdraw')
          );
          const line = `${tag}: ${before.length - left.length} of ${before.length} queued entr${before.length === 1 ? 'y' : 'ies'} sent before the server step, ${left.length} lost${left.length > 0 ? ` (${kinds})` : ''}`;
          if (left.length > 0) console.warn(line);
          log(line);
          return left.length;
        } finally {
          release();
          // The exit's lane was the last thing that could settle a waiter: answer them now.
          releaseUnsettled('the exit drain ended');
        }
      } finally {
        exiting.delete(conversationId);
      }
    },

    flush(): Promise<void> {
      return runFlush();
    },

    async handOff(): Promise<void> {
      handedOff = true;
      saidHandOffHold = false;
      // A lane waiting for an upload would otherwise send once it ends: woken now, it stops.
      for (const wake of laneWake.values()) wake();
      if (lanes.size > 0) {
        log(
          `[OUTBOX] Handing the MLS state off - ${lanes.size} lane(s) end their attempt in flight first.`
        );
      }
      // Re-read each round: a flush that passed its gate before the hand-off may still claim a
      // lane, which stops at its first check - so this ends.
      for (let running = [...lanes.values()]; running.length > 0; running = [...lanes.values()]) {
        await Promise.allSettled(running);
      }
      // THEN THE MLS SEAM: the outbox is only one of the paths that advance the ratchet. Every other
      // one - a group action's send, a history answer, a commit, a frame's decrypt - is parked there
      // until the return's reload (`BaseMlsService.holdForHandOff`).
      await mlsService.holdForHandOff();
    },

    takeBack(): void {
      // The reload has already ended the MLS hold; ended here too, so no path leaves it held.
      mlsService.releaseHandOff('the outbox is taken back');
      if (!handedOff) return;
      handedOff = false;
      const owed = heldByHandOff;
      heldByHandOff = false;
      log(
        `[OUTBOX] The MLS state is back in this process - ${owed ? 'the flush held meanwhile runs now' : 'nothing was held'}.`
      );
      if (owed) void runFlush();
    },

    resumeGroup(conversationId: string): Promise<void> {
      readyAnnouncements.set(conversationId, (readyAnnouncements.get(conversationId) ?? 0) + 1);
      let resumed = 0;
      for (const [id, heldIn] of repairHeld) {
        if (heldIn !== conversationId) continue;
        repairHeld.delete(id);
        resuming.add(id);
        resumed++;
      }
      // Said only when something was waiting: a redelivered Welcome announces a group already ready on
      // every cold start, and a line per group there would be one its reader learns to skip.
      if (resumed > 0) {
        log(
          `[OUTBOX] group ${conversationId.slice(0, 8)}… ready - ${resumed} held entr${resumed === 1 ? 'y' : 'ies'} resumed`
        );
      }
      return runFlush();
    },

    retryUpload(bubbleId: string): void {
      // A SEND WHOSE TAKE HAS NO FILE YET (RC-13) retries the TAKE: that is what is failing, and the
      // one transfer every send of it waits on. Once the file is there, the send retries itself.
      const takeId = takeOfSend.get(bubbleId);
      const messageId = takeId && !takeUploads.has(takeId) ? takeId : bubbleId;
      if (messageId !== bubbleId) {
        log(
          `[OUTBOX] ${bubbleId.slice(0, 8)}… retry: its take ${messageId.slice(0, 8)}… is retried`
        );
      }
      // NOT CLAIMED YET: what fails is the claim, so the Retry tries the claim again; the write that
      // lands draws it pending and raises the flush ({@link writeMirror}).
      if (unclaimed.has(messageId)) {
        log(`[OUTBOX] ${messageId.slice(0, 8)}… retry: not claimed in the mirror - claiming again`);
        void refreshMirror();
        return;
      }
      // Still waiting for an upload slot: nothing has left, so there is nothing to restart, and
      // aborting would only send it to the back of the queue (review of #2061). Answered BEFORE any
      // arming: a `resuming` mark left here would outlive this attempt and let a later failure of
      // it skip its fresh backoff and reset its no-answer count.
      if (slotWaiting.has(messageId)) {
        log(
          `[OUTBOX] ${messageId.slice(0, 8)}… retry: not started yet, it keeps its place in line`
        );
        return;
      }
      // Skip the backoff for this entry (the one `resuming` already exists for) and, when its
      // transfer is on the wire and stalled, abandon it: the flush then restarts it at once.
      resuming.add(messageId);
      parked.delete(messageId);
      viewHeld.delete(messageId);
      // A 403-parked entry used to ignore this button for the controller's whole life.
      forbiddenParked.delete(messageId);
      const running = uploads.get(messageId);
      if (running) {
        running.abort('retry');
        return;
      }
      // A TEXT FAILED ON 5xx starts a new run, DURABLY and read from the ROW (a follower tab holds
      // none of the leader's memory): written before the flush, so no tab parks it again.
      void resetServerFailure(messageId).then(() => runFlush());
    },

    async applyPendingStatuses(): Promise<void> {
      if (!storage) return;
      const entries = await readQueue('pending statuses');
      const present = new Set(entries.map((e) => e.id));
      for (const entry of entries) {
        // A take (RC-13) is no message: its sends are, and its views are rebuilt for them.
        if (entry.kind === 'reel-take') {
          if (!entry.take?.state) noteTake(entry, present);
          continue;
        }
        if (!findMessage(entry.id, entry.conversationId)) await restoreQueuedRow(entry);
        const found = findMessage(entry.id, entry.conversationId);
        // A text failed on 5xx stays FAILED across a reload: its durable count says so. One NOT
        // CLAIMED from the native mirror is failed too - never sent from here until a claim lands,
        // so never drawn as if it were on its way; its Retry claims again.
        if (found && (isServerFailureTerminal(entry) || unclaimed.has(entry.id))) {
          showServerFailure(entry.id, entry.serverErrors ?? 0, entry.conversationId);
          continue;
        }
        // Only (re)apply 'pending'; do not clobber a live 'sending' transition.
        if (found && found.convo.messages[found.idx].status !== 'sending') {
          patchStatus(entry.id, 'pending', entry.conversationId);
        }
      }
    },

    async adoptNativeEntries(): Promise<number> {
      if (!storage) return 0;
      // Behind the start pass and any pass running (`claimNativeEntries` chains them).
      const adopted = await claimNativeEntries(false);
      if (adopted.length > 0) {
        log(
          `[OUTBOX] ${adopted.length} native entr${adopted.length === 1 ? 'y' : 'ies'} adopted on the return to the front`
        );
      }
      return adopted.length;
    },

    async enqueueTake(
      take: OutboxEntry,
      sends: Array<{ entry: OutboxEntry; message: StoredMessage }>,
      opts: { awaitsPublish?: boolean } = {}
    ): Promise<void> {
      const short = take.id.slice(0, 8);
      if (!storage) {
        log(`[OUTBOX] take ${short}… refused: no storage layer`);
        throw new OutboxEnqueueError('no storage layer');
      }
      // THE TAKE NAMES EXACTLY ITS SENDS AND EACH SEND NAMES IT: one fact written from both ends, or
      // a liveness read from the rows would be wrong from the first flush.
      const named = new Set(take.take?.sends.map((s) => s.id));
      if (
        take.kind !== 'reel-take' ||
        !take.media?.fileBytes?.length ||
        sends.length === 0 ||
        named.size !== sends.length ||
        sends.some((s) => s.entry.media?.takeId !== take.id || !named.has(s.entry.id))
      ) {
        console.error(`[OUTBOX] take ${short}… refused: its sends and its rows do not match`);
        throw new OutboxEnqueueError('a take whose sends do not match it');
      }
      if (sends.length > REEL_TAKE_MAX_SENDS) {
        console.error(
          `[OUTBOX] take ${short}… refused: ${sends.length} sends, at most ${REEL_TAKE_MAX_SENDS}`
        );
        throw new ReelTakeTooManySendsError(sends.length);
      }
      // THE PUBLISH STEP IS WAITED FOR ONLY IN THE TAB THAT DRIVES THE TAKE. Composed in a follower,
      // the leader uploads the take's own file: a wait on another tab's publish step would hang on a
      // tab that may close, and no message tells the leader it did. The publish step's upload is
      // still forwarded, and adopted if it lands before the leader's own transfer starts.
      const awaitsPublish = opts.awaitsPublish === true && (await writesTakesHere());
      if (opts.awaitsPublish && !awaitsPublish) {
        log(`[OUTBOX] take ${short}… composed in a follower tab - the leader uploads its own file`);
      }
      if (awaitsPublish) publishing.add(take.id);
      const row: OutboxEntry = {
        ...take,
        take: { sends: take.take!.sends, ...(awaitsPublish ? { awaitsPublish: true } : {}) },
      };
      try {
        const writeFrom = Date.now();
        await storage.saveReelTake(row, sends, deviceKey());
        log(
          `[OUTBOX] Queued take ${short}… (${take.media.fileBytes.length} bytes) for ${sends.length} conversation(s) in ${Date.now() - writeFrom} ms${awaitsPublish ? ', awaiting its publish step' : ''}`
        );
      } catch (e) {
        if (e instanceof OutboxEntryWrittenAloneError) {
          // THE ROWS ARE ON DISK, their messages are not: the queue owns them and sends them.
          runFlush();
          throw new MessageWrittenError(take.id, e);
        }
        publishing.delete(take.id);
        log(`[OUTBOX] take ${short}… NOT queued: ${String(e)}`);
        throw new OutboxEnqueueError('the durable write failed', e);
      }
      try {
        noteTake(row, new Set(sends.map((s) => s.entry.id)));
        // A GROUP THIS DEVICE IS LEAVING TAKES NOTHING NEW, asked once the rows are on disk (as for
        // `enqueue`): such a send is withdrawn, and its take settled with it.
        for (const { entry } of sends) {
          if (await owedExitRefuses(entry, 'withdrawn right after its write')) {
            await withdraw(entry.id, 'exit');
          }
        }
        // Read here, written unawaited: the send never waits on the native writers' lock (`enqueue`).
        const queue = await readQueue('mirror refresh');
        runFlush();
        void writeMirror(queue);
      } catch (e) {
        throw new MessageWrittenError(take.id, e);
      }
    },

    async adoptPublishedUpload(
      takeId: string,
      uploaded: PublishedReelUpload
    ): Promise<ReelTakeAdoption> {
      if (await writesTakesHere()) return adoptPublishedUploadHere(takeId, uploaded);
      log(`[OUTBOX] take ${takeId.slice(0, 8)}… its publish upload forwarded to the leader tab`);
      adoptionsForwarded.add(takeId);
      forwardReelTakeWrite({ type: 'outbox_reel_take_adopt', takeId, uploaded });
      return 'forwarded';
    },

    endPublishWait(takeId: string): void {
      endPublishWait(takeId);
    },

    async reelTakeReachOf(messageId: string): Promise<ReelTakeReach | null> {
      const take = await takeNaming(messageId, 'take reach');
      if (!take?.take) return null;
      const queue = await queueOrNull('take reach');
      if (queue === null) return null;
      const queued = liveSendsOf(take, new Set(queue.map((e) => e.id)));
      const standing = take.take.sends.filter((s) => s.sent && !s.deleted);
      log(
        `[OUTBOX] take ${take.id.slice(0, 8)}… reach of ${messageId.slice(0, 8)}…: ${queued.length} queued, ${standing.length} standing`
      );
      return { takeId: take.id, queued, standing };
    },

    async reelSendDeleted(messageId: string): Promise<void> {
      if (await writesTakesHere()) return reelSendDeletedHere(messageId);
      log(`[OUTBOX] ${messageId.slice(0, 8)}… deleted for everyone - forwarded to the leader tab`);
      forwardReelTakeWrite({ type: 'outbox_reel_send_deleted', messageId });
    },

    dispose(): void {
      disposed = true;
      for (const running of uploads.values()) running.abort('cancel');
      uploads.clear();
      uploadTasks.clear();
      // A lane waiting for its uploads ends now instead of waiting on a controller that is gone.
      for (const wake of laneWake.values()) wake();
      clearAllUploads();
      if (backoffTimer) clearTimeout(backoffTimer);
      backoffTimer = null;
      unsubscribeTabOutbox();
      unsubscribeReconnect();
      unsubscribeView();
      unsubscribeConversationStored();
      unsubscribeGroupFollower();
      if (typeof window !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
      // NOTHING OF THIS CONTROLLER WILL SETTLE ANYTHING AGAIN (a sign-out, a session swap): every
      // waiter is answered now. Still queued, the row waits for the next session's queue.
      for (const messageId of settleWaiters.keys()) {
        log(`[OUTBOX] ${messageId.slice(0, 8)}… still queued at dispose - answered pending`);
        settle(messageId, 'pending');
      }
    },
  };
  return controller;
}

// ── Registry (module singleton, mirrors mlsStatePersisterRegistry) ────────────

let active: OutboxController | null = null;

/** Register the session's outbox controller, replacing and disposing any previous one. */
export function registerOutbox(deps: OutboxDeps): OutboxController {
  active?.dispose();
  // The prompt resume needs the store to be able to ask the server whether it is back (WP-OFF-6).
  installReachabilityProbe();
  active = createOutbox(deps);
  const controller = active;
  sweepOrphanBlobs(deps);
  setUploadRetry((messageId) => controller.retryUpload(messageId));
  for (const listener of registrationListeners) {
    try {
      listener(deps.userId);
    } catch (e) {
      console.error('[OUTBOX] a registration listener threw:', e);
    }
  }
  return active;
}

const registrationListeners = new Set<(userId: string) => void>();

/**
 * Calls `listener` each time a controller is registered, with its user: the event that makes a
 * write owed to the outbox before it existed (a boot, a sign-in) deliverable. The listener runs after
 * the controller is active, so an enqueue inside it is taken.
 *
 * @returns the unsubscribe.
 */
export function onOutboxRegistered(listener: (userId: string) => void): () => void {
  registrationListeners.add(listener);
  return () => registrationListeners.delete(listener);
}

/**
 * Once per session, delete the attachment blobs no queued row owns - what a kill between a blob
 * write and its row write leaves. Best-effort and logged: garbage is a cost, never a failure.
 *
 * THE KEPT SALON TAKES ARE RESTORED FIRST: this runs on any route, before anything reads the salon
 * ledger, and a take the ledger lost to a kill is owned by nothing until it is back in it. Not
 * established means nothing is swept.
 */
function sweepOrphanBlobs(deps: OutboxDeps): void {
  const storage = deps.storage;
  if (!storage) return;
  // Called INSIDE the chain: a synchronous throw (a storage handle not open yet) must land in the
  // `.catch` below, never in `registerOutbox`, which would then return no controller at all.
  Promise.resolve()
    .then(() => restoreSalonTakesFromBlobStore(deps.userId, deps.log))
    .then((restored) => {
      if (restored !== null) return storage.sweepOutboxBlobs();
      deps.log('[OUTBOX] orphan blob sweep skipped: the kept salon takes could not be restored');
      return 0;
    })
    .then((n) => {
      if (n > 0) deps.log(`[OUTBOX] swept ${n} orphan attachment blob(s) (no row owns them)`);
    })
    .catch((e) => deps.log(`[OUTBOX] orphan blob sweep failed: ${String(e)}`));
}

/** Tear down the active controller (logout). */
export function unregisterOutbox(): void {
  active?.dispose();
  setUploadRetry(null);
  active = null;
}

/** The active controller, or null when logged out. */
export function getOutbox(): OutboxController | null {
  return active;
}

/**
 * Trigger a flush on the active controller (no-op when none).
 *
 * **EIGHT SITES RAISE A FLUSH AND THERE IS ONE FLUSHER - A SWEEP COUNTING SITES WILL FLAG THIS
 * AGAIN.** It was flagged once, as a duplicate path ("6 triggers, 8 sites"), and REFUTED on
 * 2026-09-13 on every axis. The refutation is written here rather than deleted with the row,
 * because the count that raised it is accurate and says nothing.
 *
 * Every one of them funnels into `runFlush`, which is where all the gates live and the only place
 * they live: the tab election, the leader gate, `connectivity.isOffline`, `canFlush`, and the
 * the per-conversation lanes coalescer. There is no second flusher to fuse this with. FIVE sites are
 * internal wake-ups, each bound to the one condition it is the seam for - `connectivity.onReconnect`,
 * `visibilitychange`, a follower tab's `outbox_flush_request`, the backoff timer, and `enqueue`.
 * FOUR are external moments nothing inside this module can observe:
 *
 * | Site | The moment, and why nothing in here sees it |
 * | --- | --- |
 * | `promoteOfflineSession` step 4 | a session unlocked offline now has a token AND a socket |
 * | `sessionAuth`'s `onGroupReady`, through {@link resumeOutboxGroup} | one GROUP became sendable; the network never changed |
 * | `sessionAuth` after `initializeConnection` | login finished, which is not a reconnection |
 * | `MainChatPage`'s leaving delivery, run by the leave sequence before the hand-off, under `holdWhileLeaving` | the iOS background task must last until the owed read marks' send SETTLES; the enqueue hands nobody its end, and this coalesces with it |
 *
 * **THE FUSION THAT LOOKS OBVIOUS IS A REGRESSION, AND IT IS THE FIRST THING ANYONE WILL REACH
 * FOR.** `connectivity.onReconnect` binds a flush to `isOffline` clearing, so binding one to
 * `canFlush` opening reads as the same move - and it would fire at `promoteOfflineSession`'s step 1,
 * where the token is set, THREE steps before `initializeConnection` gives it a socket. Every entry
 * would burn an attempt and a longer backoff on a send that never had a chance, which is the exact
 * defect `canFlush` was added to prevent. **A gate answers "may I send", a trigger answers "now",
 * and only the promotion knows the second.**
 *
 * `outbox.test.ts` drives all five internal triggers plus this one over a single table, and a
 * source check pins the four external sites, so a fifth has to be argued for rather than added.
 */
export function flushOutbox(): void {
  void active?.flush();
}

/**
 * One group became sendable - a Welcome installed, an external join landed: resume the entries held
 * for it and drain, on the active controller (no-op when none). See
 * {@link OutboxController.resumeGroup}.
 *
 * NOT A PLAIN {@link flushOutbox}, and that was the defect: a held entry carries the backoff its hold
 * wrote, and a flush skips an entry whose `nextAttemptAt` is in the future unless it is resumed - so
 * a message held before a Welcome waited up to the ladder's top step, a minute, after the group was
 * ready (review, 2026-10-31). The event that ends the hold is the one that resumes it.
 */
export function resumeOutboxGroup(conversationId: string): void {
  void active?.resumeGroup(conversationId);
}

/** Enqueue a message on the active controller. Rejects with {@link OutboxEnqueueError} when it cannot. */
export function enqueueOutboxMessage(entry: OutboxEntry, opts?: EnqueueOptions): Promise<void> {
  if (!active) {
    const refused = new OutboxEnqueueError('no active outbox controller');
    // A row the caller already wrote beside its echo EXISTS, and the next session's queue sends it.
    return Promise.reject(
      opts?.alreadyDurable ? new MessageWrittenError(entry.id, refused) : refused
    );
  }
  return active.enqueue(entry, opts);
}

/**
 * {@link OutboxController.awaitSettled} on the active controller; `pending` with none - the row,
 * if written, waits for the next session's queue.
 */
export function awaitOutboxSettled(
  messageId: string,
  conversationId: string
): Promise<OutboxSettlement> {
  return active ? active.awaitSettled(messageId, conversationId) : Promise.resolve('pending');
}

/**
 * Whether the durable queue still holds `messageId`. `null` when that cannot be known (no controller,
 * unreadable queue) - an unknown is never reported as an absence.
 */
export function isOutboxEntryQueued(messageId: string): Promise<boolean | null> {
  return active ? active.hasEntry(messageId) : Promise.resolve(null);
}

/** {@link OutboxController.storedUnsentReason} on the active controller; `null` with none. */
export function storedUnsentReasonOf(messageId: string): Promise<UnsentReason | null> {
  return active ? active.storedUnsentReason(messageId) : Promise.resolve(null);
}

/**
 * Withdraw a queued message on the active controller. `false` when there is no controller, which
 * reads as "not cancelled" - the safe answer, since it sends the delete as an event instead.
 */
export function cancelOutboxMessage(messageId: string): Promise<boolean> {
  if (!active) return Promise.resolve(false);
  return active.cancelPending(messageId).finally(bumpOutboxQueueVersion);
}

/**
 * Settle the queue of a conversation this device is leaving or deleting, on the active controller -
 * see {@link OutboxController.drainForExit}. Rejects with {@link OutboxEnqueueError} when no
 * controller is registered: a group exit is only reachable from a signed-in session, so reaching
 * here without one is a defect to report, never "nothing queued".
 */
export function drainOutboxForExit(
  conversationId: string,
  exitKind: 'leave' | 'delete'
): Promise<number> {
  if (!active) {
    return Promise.reject(new OutboxEnqueueError('no active outbox controller'));
  }
  return active.drainForExit(conversationId, exitKind).finally(bumpOutboxQueueVersion);
}

/** Mark loaded messages still queued as `pending` (no-op when none). */
export function applyOutboxPendingStatuses(): Promise<void> {
  return active ? active.applyPendingStatuses() : Promise.resolve();
}

/**
 * {@link OutboxController.adoptNativeEntries} on the active controller; `0` with none.
 *
 * **THE PAGE RETURNING TO THE FRONT IS THE SECOND MOMENT OF ADOPTION**, after the login: a warm page
 * never logs in again, so a reply typed in the shade while it slept, or an entry the native drain
 * gave up on, waited in the mirror until the next cold start - with no bubble, and, until
 * 2026-11-21, erased by the page's next mirror write. Run by the resume sequence AFTER
 * `reconcileOutboxSent`, so an entry the background already delivered is gone before it is looked
 * for, and while the page holds the MLS state, so the native drain can no longer encrypt.
 */
export function adoptNativeOutboxEntries(): Promise<number> {
  return active ? active.adoptNativeEntries() : Promise.resolve(0);
}

/**
 * Queue a chat-reel take and its sends on the active controller (RC-13) - see
 * {@link OutboxController.enqueueTake}. Rejects with {@link OutboxEnqueueError} when there is none.
 */
export function enqueueOutboxTake(
  take: OutboxEntry,
  sends: Array<{ entry: OutboxEntry; message: StoredMessage }>,
  opts?: { awaitsPublish?: boolean }
): Promise<void> {
  if (!active) return Promise.reject(new OutboxEnqueueError('no active outbox controller'));
  return active.enqueueTake(take, sends, opts).finally(bumpOutboxQueueVersion);
}

/**
 * The publish step's upload, adopted by take `takeId` (15.5) - see
 * {@link OutboxController.adoptPublishedUpload}. Rejects when there is no controller: the publish
 * step logs it, and the take uploads its own at the next sign-in.
 */
export function adoptOutboxPublishedUpload(
  takeId: string,
  uploaded: PublishedReelUpload
): Promise<ReelTakeAdoption> {
  if (!active) return Promise.reject(new OutboxEnqueueError('no active outbox controller'));
  return active.adoptPublishedUpload(takeId, uploaded);
}

/** The publish step of take `takeId` ended - see {@link OutboxController.endPublishWait}. */
export function endOutboxPublishWait(takeId: string): void {
  active?.endPublishWait(takeId);
}

/** The reach of the take naming `messageId` (`null` with no controller) - see {@link OutboxController.reelTakeReachOf}. */
export function outboxReelTakeReachOf(messageId: string): Promise<ReelTakeReach | null> {
  return active ? active.reelTakeReachOf(messageId) : Promise.resolve(null);
}

/**
 * D-delete-one on the active controller - see {@link OutboxController.reelSendDeleted}. With no
 * controller the record stays as it is: the file is then kept to its retention, never lost early.
 */
export function outboxReelSendDeleted(messageId: string): Promise<void> {
  return active ? active.reelSendDeleted(messageId) : Promise.resolve();
}
