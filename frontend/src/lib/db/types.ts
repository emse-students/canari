import type { NameSync } from '$lib/utils/chat/groupName';
import type { GroupImageRef } from '$lib/utils/chat/groupImage';
// ---------------------------------------------------------------------------
// Shared types and the IStorage interface for Canari's local message store.
// ---------------------------------------------------------------------------

import type { MediaIntent } from '$lib/media';
import type { LinkPreviewRef } from '$lib/linkPreview/linkPreviewRef';
import type { MediaLoudness } from '$lib/video/loudnessMeter';
import type { ConversationLifecycle, MessageReaction, ReadWatermarks } from '$lib/types';
import type { RecordedAuthorship } from '$lib/crypto/messageAuthorship';

/** Lightweight metadata row for a conversation stored in the local DB (no message payload). */
export interface ConversationMeta {
  /** Primary key - equals the MLS groupId UUID (e.g. "g-abc123", "channel_xyz", "dm_uuid"). */
  id: string;
  /** Human-readable name shown in the conversation list. */
  name: string;
  /**
   * Persisted lifecycle state (see {@link ConversationLifecycle}). Replaces the old `isReady`
   * boolean and now also persists the `removed` state -> a deleted/excluded conversation survives
   * a reload without depending on a server re-sync (rules 2 & 4).
   */
  lifecycle: ConversationLifecycle;
  /** Unix milliseconds - used for ordering conversations by recency. */
  updatedAt: number;
  /**
   * Read state for the whole conversation, one monotone instant per participant. It lives here
   * rather than on each message so that OUR OWN read state survives a reload without waiting for a
   * peer to hand it back (D2), and so that marking a thousand messages read is one write.
   */
  readWatermarks?: ReadWatermarks;
  /**
   * The same read state on the SERVER's clock - compared against a message's server time, the key
   * the conversation is sorted by. Next to `readWatermarks`, never instead of it: see
   * `$lib/utils/chat/readState` for which map a mark belongs to.
   */
  serverReadWatermarks?: ReadWatermarks;
  /**
   * Where the shared history of this conversation begins, merged as `max` across members. Stored
   * next to the read state because both are properties of the conversation rather than of any
   * message, and both travel in the same reconciliation frames.
   */
  historyFloor?: number;
  /**
   * The instant the group was created server-side. Persisted so the first scroll after a reload
   * does not have to wait for a group sweep to learn that nothing older can exist.
   */
  startedAt?: number;
  /**
   * The server's receive time of the conversation's newest visible frame
   * (`Conversation.serverLastMessageAt`), persisted so it stays a floor under the sidebar key after a
   * reload, whatever page of the history is loaded (`conversationRecency`). Absent: never stated.
   */
  serverLastMessageAt?: number;
  /**
   * Whether a real message (not a notice) was ever held, `Conversation.hasRealMessage` persisted so a
   * cold-start stub keeps its tier before its page loads (`conversationHasActivity`). Absent: a row
   * written before the field, which keeps its stored position until its page settles it.
   */
  hasRealMessage?: boolean;
  /**
   * The SERVER time (Unix ms) of the Welcome that admitted this account to the group: the instant the
   * group became this account's, written once by the Welcome path and never moved by the group sweep.
   * With `startedAt` it keys a group that holds no real message (`conversationRecency`): the later of
   * the two, so a group created weeks ago and joined today sits at the top of the list, on every device.
   * Absent: not admitted by a Welcome here (created by this account, or a row from before the field).
   */
  admittedAt?: number;
  /**
   * THE DURABLE FACT "this row was created as a neutral placeholder" (the Welcome's early row, a push
   * placeholder for a held group): written only where such a row is created, cleared the moment any
   * group evidence lands (the Welcome resolving it, a name statement, a member notice). Promotion of a
   * row to a DM from the server's flag is allowed ONLY for a row carrying it (`lacksEvidenceOfGroup`).
   * A row from before the field has none, so it is never promoted - the safe direction.
   */
  neutralPlaceholder?: true;
  /**
   * The server time of the MLS statement that set `name` (`Conversation.nameAt`, `groupName.ts`).
   * Persisted beside the name so both are written by one save; absent reads as "never stated".
   */
  nameAt?: number;
  /** `Conversation.nameFromStatement`: the dated name's rank, persisted with it. Absent: a rename's. */
  nameFromStatement?: true;
  /** `Conversation.nameRenameAt`: an answer's rename date, beside a statement's rank only. */
  nameRenameAt?: number;
  /** `Conversation.nameRenamedBy`: the renaming user, beside a rename's rank only. */
  nameRenamedBy?: string;
  /** `Conversation.nameSync`: what this device still owes about a rename it made. Absent: none. */
  nameSync?: NameSync;
  /**
   * `self` for "Mes notes", the account's conversation with itself (server `dm_groups.kind`,
   * migration 056). Persisted because nothing else on the row can say it: a notes conversation has
   * no peer and no name, and a legacy 1:1 with a malformed self-only name looks the same. Absent:
   * an ordinary conversation, identified from its name as before.
   */
  kind?: 'self';
  /**
   * The group photo's media id. Persisted so the sidebar draws the photo from the local row at first
   * render: it used to be learned only from the server's group list, after the connection came up,
   * so group photos appeared seconds after people's (which need no id). `null` = no photo.
   */
  imageMediaId?: string | null;
  /** `Conversation.imageRef`: the key material of an encrypted group picture. Absent: none or public. */
  imageRef?: GroupImageRef;
  /** `Conversation.imageAt`: the server time of the statement that set the picture. Absent: undated. */
  imageAt?: number;
  /**
   * This account's seat in the group is an invitation-link ask no member has answered yet, as the
   * server's conversation list last said (`deviceMembership.awaitingAdmission`). A NEVER-ADMITTED
   * conversation: nothing in it was ever readable here, so it reads as waiting rather than as an
   * established channel, and its row leaves when the server stops listing it (a member declined,
   * or the ask expired). Absent on rows written before it existed, which reads as `false`.
   */
  awaitingAdmission?: boolean;
  /**
   * THE UPGRADE'S LOCAL READ SEED (2026-11-11), on the server clock: the newest server-dated message
   * THIS conversation held when the store migration that added the field ran (SQLite v20, IndexedDB
   * 14) - inside the migration, so before this build could store anything. Max'ed with any saved
   * read mark, on THIS device only - never a read mark, never a receipt, never
   * in a bundle (`countingReadPoint`).
   *
   * Written by the migration and nowhere else: `0` when the conversation held nothing dated (and for
   * a row this build creates, `saveConversation`), the newest time otherwise. A save that does not
   * state it keeps the stored value. `null` / absent - a row a downgraded build re-created - covers
   * nothing.
   */
  localReadSeed?: number | null;
}

/**
 * Why an own attachment was retired unsent for the GROUP's sake - the conversation was deleted, or
 * this device is no longer in it - rather than refused by the server (review of #2874, M4).
 */
export type UnsentReason = 'group-deleted' | 'not-a-member';

/** A decrypted message as stored in and read from the local database. */
export interface StoredMessage {
  /** Stable message UUID shared across all devices in the group. */
  id: string;
  /** Foreign key matching ConversationMeta.id (= MLS groupId). */
  conversationId: string;
  /** Lowercase user ID of the author. */
  senderId: string;
  /** Serialized MessageEnvelope (JSON string produced by serializeEnvelope). */
  content: string;
  /** Creation time as Unix milliseconds. */
  timestamp: number;
  /**
   * One entry per `(user, emoji)` pair, INCLUDING the ones taken back - a removal is an entry with
   * `removed: true`, which is what lets it reach a device still holding the placement. See
   * `$lib/utils/chat/messageReactions`.
   */
  reactions?: MessageReaction[];
  /**
   * Server queue creation time (Unix ms) - stable secondary sort key when two messages share
   * the same client `sentAt` timestamp.  Set from `queuedCreatedAt` in the delivery envelope.
   */
  serverTimestamp?: number;
  /** Set to true when the message has been deleted (content replaced server-side). */
  isDeleted?: boolean;
  /** Set to true when the message body has been edited by the sender. */
  isEdited?: boolean;
  /**
   * Unix ms of the last edit, carried by the `edit_message` event. Optional and absent from rows
   * written before it existed: `isEdited` alone still renders the "edited" marker, and the info
   * tooltip simply omits the time rather than inventing one. `null` clears it (a restored row whose
   * unproven edit state an upgrade drops).
   */
  editedAt?: number | null;
  /** True when stored from FCM notification preview (plain text). */
  isFcmPreview?: boolean;
  /**
   * The author's signed frame of this message (`$lib/crypto/messageAuthorship`), relayed in history
   * bundles. `null` clears it on purpose: a deletion purges the original bytes at rest.
   */
  authorship?: RecordedAuthorship | null;
  /** The author's signed `edit_message` that produced the current body; `null` clears it. */
  editProof?: RecordedAuthorship | null;
  /** The author's signed `delete_message` behind the tombstone. */
  deleteProof?: RecordedAuthorship;
  /** Restored from a bundle with no author proof: see `AddMessageToChatOptions.restoredUnverified`. */
  restoredUnverified?: boolean;
  /** A row only this device holds, never described or relayed (`AddMessageToChatOptions.deviceLocal`). */
  deviceLocal?: boolean;
  /**
   * A salon row whose `@tous` the SERVER vouched for (`ChatMessage.everyoneVouched`). Sealed with the
   * row, never a clear column, so a page drawn from this copy already knows it and the chip does not
   * flip when the server page arrives.
   */
  everyoneVouched?: boolean;
  /**
   * Why this own attachment was retired UNSENT, when the reason was the group's (see
   * {@link UnsentReason}). Written by the outbox as it retires the entry - the entry and its bytes go,
   * and this is what lets the bubble still say why after a reload or in another tab.
   */
  unsentReason?: UnsentReason;
  /**
   * When THIS device met the `410` of the conversation reel this message carries (Unix ms, its own
   * clock), RC-6. A LOCAL fact - never relayed, never a peer's - read by the tile to draw "CanaReel
   * supprime" (before the sender's expiry hint) or "expire" (after) across reloads, so the `410` is
   * asked once per message per device, never once per scroll. It is the viewer's FIRST-TAP clock
   * after the loss, compared with the sender's hint on the sender's clock: an imprecision that only
   * moves the label between the two words, never whether the tile is a tombstone.
   */
  mediaPurgedAt?: number;
  /**
   * Where the page read that returned this row found it on the store's order key. Set by
   * `getMessagesPage` only, never persisted (the payload projection names its fields), and carried
   * onto the screen row so "load older" pages below what the STORE handed back - never below a row
   * that reached memory another way.
   */
  pageKey?: PageKey;
}

/**
 * A position on the store's order key: the pair a page is read on, ties broken by id. `provisional`
 * is true when the conversation still held a row keyed provisionally on its `sentAt` at the read
 * (`$lib/db/orderKeyDerivation`): such a row may rise above this position once keyed, so a page read
 * below a provisional position re-reads what lies above it as well.
 */
export interface PageKey {
  orderAt: number;
  id: string;
  provisional: boolean;
}

/**
 * Where ONE message row of one conversation stands - the answer of
 * {@link IStorage.getMessageStanding}. `unreadable` is a row this device's key does not open (sealed
 * under another key), which `getMessage` reports as `null` like an absent one.
 */
export type MessageRowStanding = { kind: 'absent' } | { kind: 'unreadable' } | { kind: 'readable' };

/**
 * The answer of {@link IStorage.moveMessages}: the ids whose row now stands under the destination,
 * moved there (`moved`); those whose destination already held a row under the same id, the source
 * UNITED onto it and then removed (`alreadyThere`, `messageMove.ts`); and those both sides hold where
 * one side does not open on this device, left untouched under the source (`kept`). An id the source
 * did not hold is in none.
 */
export interface MessageMove {
  moved: string[];
  alreadyThere: string[];
  kept: string[];
}

/** The answer of {@link IStorage.getMessagesByIds}. */
export interface StoredRowsById {
  /** The rows found and opened, by id - only rows of the conversation asked about. */
  rows: Map<string, StoredMessage>;
  /** The ids a row of that conversation stands under that this device cannot open - never written over. */
  unreadable: Set<string>;
}

/**
 * How {@link IStorage.mergeMessages} rewrites a row: given the row as the store holds it NOW, the
 * row to write, or `null` to leave it as it is. Called again with the fresher row whenever another
 * writer committed in between, so it must be a pure function of its argument.
 */
export type StoredMessageMerge = (current: StoredMessage) => StoredMessage | null;

/**
 * The fields of a stored message a mutation is allowed to change.
 *
 * `id` and `conversationId` are the row's identity, never patchable: a reaction may not move a
 * message to another conversation. Applied by `mergeStoredMessage`.
 */
export type StoredMessagePatch = Partial<Omit<StoredMessage, 'id' | 'conversationId'>>;

/** What a {@link PendingMutation} does to its message once the message is here. */
export type PendingMutationKind = 'delete' | 'edit' | 'reaction';

/**
 * How many entries the store of {@link PendingMutation}s keeps: per sender within a conversation, and
 * per conversation (`putPendingMutation`, which evicts within these bounds).
 */
export interface PendingMutationLimits {
  perSender: number;
  perConversation: number;
}

/**
 * A mutation whose target message is NOT on this device yet - a deletion, an edit or a reaction
 * that arrived before its message (2026-11-02, the owner's deleted-message report).
 *
 * Kept in its own local store, never as a message row: it is never shown, never put in memory as a
 * message, never counted by the reconciliation (the digest manifest, the state key) and never relayed
 * in a bundle. When the message arrives it is settled against the message's AUTHOR
 * (`settleAgainstPending`, `pendingMutations.ts`): only the author's deletion and edit apply, and
 * everyone's reactions do.
 *
 * Keyed by (`conversationId`, `messageId`, `sender`, `kind`, `slot`): one entry per sender and kind,
 * and per emoji for a reaction. Two entries under one key keep the larger `rank`, the first on a tie,
 * decided by the store in the write itself - there is no read-then-write. At rest the message id, the
 * sender and the slot are stored only as TAGS under the device key (`pendingMutationCodec.ts`), and
 * in full only inside the sealed payload.
 */
export interface PendingMutation {
  conversationId: string;
  messageId: string;
  /** The frame's MLS-authenticated sender, canonical (`canonicalUserId`). */
  sender: string;
  kind: PendingMutationKind;
  /** `''` for a deletion or an edit; the emoji for a reaction - a reactor holds one state per emoji. */
  slot: string;
  /**
   * What decides between two entries under one key, larger winning: the edit's `editedAt`, the
   * reaction's `at` (the same last-write-wins as `applyReaction`), 0 for a deletion (all alike).
   */
  rank: number;
  /** The frame's SERVER time (Unix ms) - the order the store evicts in within a tier, oldest first. */
  at: number;
  /** An edit's replacement text. Sealed. */
  text?: string;
  /** A reaction taken back. */
  removed?: boolean;
  /** The frame's own author proof, when it carried one. Sealed. */
  proof?: RecordedAuthorship;
}

/** What {@link IStorage.putPendingMutation} did. */
export interface PendingMutationWrite {
  /** False when an entry under the same key already ranked at least as high. */
  written: boolean;
  /**
   * Whether the entry written is still there once the bounds were applied - false when the same
   * write evicted it (its sender was the one over the bound, and it was that sender's lowest).
   */
  kept: boolean;
  /** How many entries the bounds evicted in this write. */
  evicted: number;
}

/** What {@link IStorage.getPendingMutations} found. */
export interface PendingMutationRead {
  entries: PendingMutation[];
  /**
   * Entries found under this device key's tags that did not open under it (corrupted bytes): removed
   * in the same read, since nothing could ever apply them. Counted so the caller can say so once.
   */
  removedUnreadable: number;
}

/** What {@link IStorage.resealPendingMutations} did. */
export interface PendingMutationReseal {
  resealed: number;
  alreadyNew: number;
  /** Entries open under neither key - left as they are, like every other sealed store. */
  unreadable: number;
}

/**
 * Raw encrypted message row as persisted on disk (IndexedDB or SQLite).
 * The content field of StoredMessage is never stored in plaintext - only this encrypted form exists on disk.
 */
export interface EncryptedMessageRow {
  /** Same UUID as StoredMessage.id. */
  id: string;
  /** Foreign key matching ConversationMeta.id. */
  conversationId: string;
  /** Creation time as Unix milliseconds (stored in plaintext for pagination / GC). */
  timestamp: number;
  /** 12-byte AES-GCM initialization vector, unique per encrypted blob. */
  iv: Uint8Array;
  /** AES-256-GCM ciphertext of the JSON-serialized message payload (includes 16-byte auth tag). */
  cipherText: Uint8Array;
}

/** Encrypted-blob reference for a media file already uploaded to the media-service. */
export interface OutboxMediaUploadedRef {
  mediaId: string;
  /** Hex-encoded AES-256-GCM content-encryption key (CEK). */
  key: string;
  /** Hex-encoded IV for the media blob. */
  iv: string;
  /** How the blob is sealed - see `MediaRef.encoding`. Absent: the single block. */
  encoding?: string;
}

/**
 * A file a chat-reel take ADOPTED from the CanaReels publish step (reels-in-chat 15.5): the post's
 * upload, with the description of THAT file - the raw take beside it keeps its own until the chat
 * hold is placed and the adopted file becomes the take's `uploadedRef`.
 */
export interface OutboxAdoptedUpload extends OutboxMediaUploadedRef {
  mimeType: string;
  size: number;
  fileName?: string;
  width?: number;
  height?: number;
  /** The declared duration of the published reel (whole ms). */
  durationMs?: number;
  /** The published file's measured sound - see `MediaRef.loudness`. */
  loudness?: MediaLoudness;
}

/** Sensitive media descriptor for a queued media message. */
export interface OutboxMediaPayload {
  /** MediaKind enum value (image/video/audio/file). */
  kind: number;
  mimeType: string;
  size: number;
  fileName?: string;
  caption?: string;
  width?: number;
  height?: number;
  /** The sender's ThumbHash, base64 - see `MediaRef.placeholder`. */
  placeholder?: string;
  /** Recorded by the composer rather than picked from disk - see `MediaRef.voiceNote`. */
  voiceNote?: boolean;
  /** Declared by the sender - see `MediaRef.intent`, `durationMs` and `expiresAtMs`. */
  intent?: MediaIntent;
  durationMs?: number;
  expiresAtMs?: number;
  /** A prepared video's measured sound - see `MediaRef.loudness`. */
  loudness?: MediaLoudness;
  /** The send this media belongs to - see `MediaRef.batchId` and `batchCount`. */
  batchId?: string;
  batchCount?: number;
  /**
   * Raw (already client-compressed) file bytes, kept until the blob is uploaded.
   * Cleared once `uploadedRef` is set so the queue does not hold the file twice.
   *
   * IN MEMORY ONLY: the storage layer moves them into the outbox blob store on write and puts them
   * back on {@link IStorage.getOutboxEntry}; they are never part of the persisted row.
   */
  fileBytes?: Uint8Array;
  /**
   * Where the bytes of a queued attachment live: the key of the per-entry AES-GCM blob in the
   * outbox blob store (the blob id is the entry id). Persisted in the encrypted row; set by the
   * storage layer, absent on a row written before blobs existed (its bytes are inline) and once the
   * file is uploaded.
   */
  blob?: OutboxBlobRef;
  /**
   * The bytes in the blob are the RAW take and still owe a preparation before upload (reels-in-chat
   * RC-5): the outbox runs it inside the upload task, then replaces the blob with the prepared file.
   * Absent: the bytes are what is uploaded. Only a `reel-take` row carries it (RC-13).
   */
  prepare?: 'chat-reel';
  /**
   * A SEND of a chat reel (RC-13): the `reel-take` row whose file this message carries. The send
   * holds no bytes and never uploads; it is sendable once its take holds an `uploadedRef`.
   */
  takeId?: string;
  /**
   * A take's file ADOPTED from the CanaReels publish step (reels-in-chat 15.5): the post's upload,
   * written here BEFORE the post is created. Not yet `uploadedRef`, because the chat hold is not
   * placed yet - and until it is, the raw take is kept, so a hold the server refuses leaves the take
   * its own file to prepare and upload.
   */
  adoptedRef?: OutboxAdoptedUpload;
  /**
   * The resumable upload session this entry's bytes are going through (RC-5). Persisted BEFORE the
   * first part leaves, so a relaunch asks the server which parts it holds instead of re-sending them.
   * Holds the CEK: it lives only in this encrypted payload, like the file it seals.
   */
  upload?: OutboxResumableUpload;
  /** Set after a successful encryptAndUpload; makes the flush idempotent (no re-upload). */
  uploadedRef?: OutboxMediaUploadedRef;
}

/**
 * Where a queued attachment's bytes are in the outbox blob store. `slot` alternates on every
 * re-write of an entry that already has a blob (`entryId` / `entryId#b`), so a new blob never
 * overwrites the one the committed row still names - a kill between the two writes leaves the old
 * pair intact (RC-5: the raw take is replaced by the prepared file).
 */
export interface OutboxBlobRef {
  keyB64: string;
  slot?: 'b';
}

/** One conversation a chat-reel take is sent to (RC-13), as the take row records it. */
export interface OutboxReelTakeSend {
  /** The send's message id: its outbox row while it is queued, its message once sent. */
  id: string;
  /** The conversation (MLS group id) it was queued for at the press. */
  conversationId: string;
  /** Written BEFORE the send's row is deleted: this send reached its conversation. */
  sent?: true;
  /** The sender deleted this message for everyone since ("Supprimer pour tout le monde"). */
  deleted?: true;
}

/**
 * What a `reel-take` row knows beyond its file (reels-in-chat 15.2, 15.7). The sends it names are
 * FIXED at the press, written in the same transaction as their rows: the take lives while one of
 * those rows is still queued - read from the rows, never counted.
 */
export interface OutboxReelTake {
  sends: OutboxReelTakeSend[];
  /**
   * `sending` (absent): the file is being made or sent. `sent`: every send row is gone and at least
   * one went - the small SENT-TAKE RECORD, kept to the take's expiry for "Supprimer partout".
   * `releasing`: the file is owed its owner `DELETE` (no send went, or the last live message was
   * deleted); the row goes once the server answered.
   */
  state?: 'sent' | 'releasing';
  /**
   * The CanaReels publish step of this press may still upload the file (15.5). Honoured only while
   * that step is alive in this page life: after a relaunch the take uploads its own.
   */
  awaitsPublish?: true;
}

/** What survives a kill of a resumable upload: enough to address the same session and re-seal the same bytes. */
export interface OutboxResumableUpload {
  /** Hex CEK the blob is sealed under. Secret: lives only in the encrypted outbox row. */
  keyHex: string;
  /** Hex 12-byte base IV. */
  ivHex: string;
  /** SHA-256 (hex) of the plaintext this state was opened for; another plaintext never reuses it. */
  plaintextSha256: string;
  /** Length of that plaintext. */
  plaintextBytes: number;
  /** The session id the server issued; absent until `init` answered. */
  uploadId?: string;
  /** The part size the session was opened with (the server's answer). */
  partBytes?: number;
  /** The session's upload ticket, for the phone's hand-off (`awayUpload.ts`). Secret, as the CEK. */
  ticket?: string;
  /**
   * `single-block` when the blob is ONE AES-GCM block (a post photo); absent for `segmented-v1`,
   * which every state written before the field existed was.
   */
  encoding?: 'single-block';
}

/**
 * A queued outbound message awaiting delivery. Persisted (payload encrypted with the user
 * PIN) so it survives reload, reconnection, MLS recovery, and app kill. The flusher re-encodes
 * the proto and sends it against the current epoch once the target group is healthy.
 *
 * Clear columns (id, conversationId, sentAt, kind, status, attempts, nextAttemptAt) mirror the
 * StoredMessage convention (timestamp/conversationId clear, content encrypted): they are
 * authoritative for querying/sorting/re-keying without needing the PIN.
 */
export interface OutboxEntry {
  /** Stable message UUID, shared with the optimistic StoredMessage and the proto messageId. */
  id: string;
  /** Logical conversation key (= MLS groupId); re-keyed on a duplicate-group merge. */
  conversationId: string;
  /** Compose time (Unix ms) - IMMUTABLE; the canonical ordering key, sent as proto sentAt. */
  sentAt: number;
  /**
   * `reel-take` (RC-13): the file of a chat reel sent to one or more conversations - no message of its
   * own, no lane, its `conversationId` is {@link REEL_TAKE_QUEUE}. Its sends are `media` rows naming it.
   */
  kind: 'text' | 'reply' | 'media' | 'control' | 'reel-take';
  /** A `reel-take` row's sends and state (encrypted with the payload). */
  take?: OutboxReelTake;
  /** Sensitive payload (encrypted at rest): plain text body for text/reply. */
  text?: string;
  /** Quoted message reference for replies. */
  replyTo?: { id: string; senderId: string; preview: string };
  /** True for a text the author forwarded from another conversation (`TextMsg.forwarded`). */
  forwarded?: true;
  /**
   * The preview of the text's first link, made by the sender's device before the entry was queued
   * (`TextMsg.link_preview`). Kept in the entry so a retry, a reload and the native mirror all send
   * the identical payload; absent when the text has no link or the build predates the field.
   */
  linkPreview?: LinkPreviewRef;
  /** Sensitive media descriptor + (until uploaded) file bytes. */
  media?: OutboxMediaPayload;
  /**
   * Pre-encoded AppMessage proto for a `control` entry (reaction, edit, delete, pin,
   * read receipt). Unlike text/reply, the proto is built once at enqueue time (its content
   * is epoch-independent and fixed), so the flusher sends it verbatim. Routing control
   * events through the durable outbox - instead of a fire-and-forget `sendMessage` that was
   * dropped whenever the group was momentarily unsendable - makes reactions / edits /
   * read-state converge reliably across peers.
   */
  controlProto?: Uint8Array;
  status: 'pending' | 'sending';
  attempts: number;
  lastAttemptAt?: number;
  /** Earliest time (Unix ms) the next flush attempt may run (backoff). */
  nextAttemptAt?: number;
  /**
   * CONSECUTIVE send attempts the server answered with a 5xx (text and reply only). Durable, so a
   * reload neither forgets the run nor restarts it; any other ANSWER, a success or the member's
   * retry resets it, a transport failure (no answer) leaves it as it is. At
   * `MAX_CONSECUTIVE_SERVER_ERRORS` the entry is parked as failed (`outbox.ts`). Absent = 0.
   */
  serverErrors?: number;
  /**
   * "NOT NOW" answers (502, 503, 504 - `unavailableAnswer.ts`) since this entry was queued: a
   * deploy rotating a container answers them, and none refuses the message. Durable and in the
   * clear (SQLite `unavailable_answers`, migration v19) for two readers: the outbox's bound
   * (`MAX_UNAVAILABLE_ANSWERS`: a text answered only "not now" that many times leaves the waiting
   * state, since no answer proves the route alive), and a withdrawal, for which any of them means
   * the frame MAY have been stored (a 502 after an upstream reset, a 504), so the delete travels as
   * an event - after a reload and in a follower tab too. Only the entry's own 2xx ends it (the
   * row is deleted) and the member's Retry of a failed text resets it.
   */
  unavailableAnswers?: number;
  /**
   * Set on an entry ADOPTED from the native mirror (`adoptMirrorEntry`): one the native side queued
   * - a shade reply, a read mark - whose line may still be native in the mirror, where a background
   * drain could send it. Durable (in the encrypted payload), so a page life that cannot read the
   * mirror still knows which entries to hold and which are its own to send (`outbox.ts`, the start
   * pass). Absent on everything the page queued itself.
   */
  adoptedFromMirror?: true;
  /**
   * WHY THE NATIVE DRAIN GAVE UP ON THIS ENTRY, on one adopted failed from a line it marked
   * `unsendable` - the TYPED cause the line carried (`unsendableCause`), never read from a log. The
   * entry is parked at `MAX_CONSECUTIVE_SERVER_ERRORS` like a text failed on 5xx, and this is
   * what tells the two apart when the failure is said. Durable (encrypted payload); the member's
   * Retry clears it.
   */
  nativeRefusal?: NativeRefusal;
  /**
   * WHY THE PAGE'S OWN FLUSHER PARKED THIS ENTRY, written with the count that parks it - the TYPED
   * cause, so a parked entry read back after a reload (or in another tab) says what it failed on
   * instead of inferring it from `serverErrors`, which is the same number for every cause. Absent
   * on a native refusal ({@link nativeRefusal} carries that one) and on an entry parked by a build
   * that recorded none. Durable (encrypted payload); the member's Retry clears it.
   */
  parkedCause?: ParkedCause;
  createdAt: number;
}

/**
 * The native drain's verdict on a mirror line it marked unsendable (`UnsendableCause` in the
 * Android service): `refused`, the server refused the frame for good (a final 4xx);
 * `not_encryptable`, it could not be encrypted from the background for good (its group not held,
 * this device removed, a malformed proto); `unrecorded`, a line marked by a build that wrote no cause;
 * `conversation_deleted`, the PAGE's own verdict on a line naming a conversation this device deleted
 * (never from the native drain).
 */
export type NativeRefusal = 'refused' | 'not_encryptable' | 'unrecorded' | 'conversation_deleted';

/**
 * What the page's own flusher parked an entry on: `server_error`, a run of counted 5xx;
 * `not_now`, a run of "the server is not serving" answers with no success between.
 */
export type ParkedCause = 'server_error' | 'not_now';

/**
 * A group exit this device has DECIDED but not yet had answered by the server.
 *
 * WHY IT IS DURABLE, AND WHY IT IS NOT THE OUTBOX. Deleting or leaving a group is one HTTP call, and
 * a call made with no link fails. Before this store the failure was caught, logged and then followed
 * by the local purge anyway: the server kept the group, the device destroyed its MLS state, and
 * `discoverMissingGroups` handed the group straight back as a placeholder nobody could open. The
 * decision has to outlive the process that took it, and it cannot live in {@link OutboxEntry} - that
 * flusher needs a healthy MLS group to send through, which is exactly what the purge takes away.
 *
 * NOTHING HERE IS SENSITIVE, so nothing here is encrypted: a group UUID this device is a member of,
 * a verb, and a timestamp. The absence of a cipher column is deliberate rather than an omission -
 * the drain has to run at start-up, before any PIN has been entered, and a row it could not read
 * would be a decision it could not honour.
 *
 * ONE ROW PER GROUP, keyed on `groupId`: a second delete of the same group is the same decision, and
 * re-recording it must not queue a second call.
 */
/** A DM re-key whose queued entries are not all moved yet (`IStorage.recordOwedRekey`). */
export interface OwedRekey {
  fromId: string;
  toId: string;
  /** Redo passes that ended without finishing it - the durable fact a long-owed record is reported from. */
  attempts: number;
}

export interface PendingGroupExit {
  /** MLS groupId of the group being left or deleted. Primary key. */
  groupId: string;
  /**
   * Which call is owed. `delete` destroys the group for everyone (owner only); `leave` removes just
   * this user. They are NOT interchangeable, and the drain cannot infer one from the other after the
   * local state that distinguished them is gone - which is why the verb is stored and not derived.
   * `delete-self` is the delete of "Mes notes", which the server accepts only from a request that
   * says it knows the kind (`?kind=self`): the fact is gone with the row too, so it is a verb of its
   * own. A build that does not know it skips the row and keeps it for one that does.
   */
  kind: 'delete' | 'leave' | 'delete-self';
  /** When the user asked (Unix ms). Reported by the drain, never used to decide anything. */
  requestedAt: number;
  /**
   * A `leave` only: the message id of its `memberLeft` notice. The replay names it so the server
   * records the departure and the members draw the line (RM-8). Absent on a row written before it.
   */
  noticeId?: string;
}

/**
 * Whether a stored exit verb is one this build has a call for. Both stores read through it: a row a
 * later build wrote (or a hand) can hold a verb this one does not know, and running the WRONG exit is
 * worse than leaving the row alone for a build that does know it.
 */
export function isPendingGroupExitKind(kind: unknown): kind is PendingGroupExit['kind'] {
  return kind === 'delete' || kind === 'leave' || kind === 'delete-self';
}

/**
 * One Graine key-distribution group this device holds, and whose roster it is.
 *
 * WHY THIS IS STORED AT ALL. "This MLS group carries seeds, not messages" decides how every frame
 * on it is routed, and the drain at start-up routes the backlog BEFORE the community loop has asked
 * social-service a single question. Kept in memory only, the fact arrived hundreds of milliseconds
 * after the frames that needed it: every one of them took the conversation path, found no
 * conversation - a key group never has one - and was refused, on every load, for ever. Measured on
 * production 2026-09-28: 51 frames on one group, a device frozen 8 epochs behind, a salon blank on
 * the PC and full on the phone. See `docs/wiki/protocols/channel-encryption.md` section 22.
 *
 * SAME STORE AS THE SEEDS, ON PURPOSE. The classification is worth exactly as long as the MLS state
 * and the seeds it routes to: a copy that could outlive them, or be evicted without them, would be
 * a second lifetime for one fact. Every column is clear, like conversation metadata - it names a
 * group and a community the local store already names, and it is read before any seed is opened.
 *
 * ONE ROW PER GROUP, keyed on `groupId`. `channelId` is null for a community's group and names the
 * PRIVATE salon otherwise (`DistributionScope`). A group whose scope is not known yet is not stored:
 * a row that cannot route a frame is not worth a start-up read.
 */
export interface StoredDistributionGroup {
  /** MLS groupId of the key-distribution group. Primary key. */
  groupId: string;
  /** The community the group's seeds belong to. */
  workspaceId: string;
  /** The private salon whose roster the group is, or null for the community's own group. */
  channelId: string | null;
}

/**
 * One Graine session as this device holds it.
 *
 * A session belongs to one SENDER in one CHANNEL. `sessionId` is unique across every sender and is
 * the primary key, because no two senders ever write the same session namespace - which is what
 * lets a session be minted with no coordination at all.
 *
 * **These have to be durable, unlike the epoch keys they replace.** An epoch key could live in
 * memory because the server re-served it on every load; after Graine the server has nothing to
 * re-serve, so a lost seed is history a member can only get back by asking a peer.
 */
export interface StoredGraineSession {
  /** Community the channel belongs to - the scope a history bundle and a purge both work at. */
  workspaceId: string;
  channelId: string;
  /** Unique across senders; the primary key. */
  sessionId: string;
  /** Who minted it, and therefore who a repair request is addressed to - they always hold it. */
  senderId: string;
  /** The 32-byte seed, base64. THE secret, and the only field encrypted at rest. */
  seedB64: string;
  /**
   * Lowest index this device may derive. Non-zero when the seed was handed over mid-session, so a
   * member who joined late cannot open messages sent before they were allowed to.
   */
  firstIndex: number;
  createdAt: number;
  /**
   * Messages this device has SEALED with the session, which is what the 100-message rotation
   * counts. Absent on a received session: this device never seals with someone else's.
   */
  sentCount?: number;
  /**
   * Epoch of the community's MLS distribution group when this device last DISTRIBUTED the session
   * (its mint, or a re-distribution after an Add). Kept for the log lines and the clear column; the
   * rotation decision reads {@link rotationAnchor}, because an epoch NUMBER does not identify an
   * epoch of one group instance.
   *
   * Absent on a received session, for the same reason `sentCount` is: rotation is a decision the
   * SENDER makes, and another device's epoch view is not ours to judge.
   */
  distributionEpoch?: number;
  /**
   * Where the session stands against the key group's departure tracker
   * (`docs/wiki/protocols/graine-removal-tracker.md`): the run it was minted in, and the epoch it was
   * last distributed at. Present only on a session this device minted; a minted session without one
   * predates the tracker and rotates once.
   *
   * Encrypted with the seed, never a clear column: the fingerprint is derived from an MLS secret.
   */
  rotationAnchor?: GraineRotationAnchor;
  /**
   * The MLS frame that distributed this session's seed, exactly as it was posted - carried by EVERY
   * message sealed under the session, so a phone opens the seed from the same push as the message
   * (channel-encryption section 19). An MLS private message on the distribution group: nothing on
   * the way can open it, which is why it may travel through social-service at all.
   *
   * Present only on a session this device MINTED, like `sentCount`. A minted session without one
   * predates the field and is rotated (`graineOutboundVerdict`).
   */
  distributionFrame?: GraineDistributionFrame;
  /**
   * What makes this a Graine v2 session (channel-encryption section 21); absent is v1.
   *
   * On a v2 session `senderId` IS the minter the endorsement names, never whoever relayed the seed.
   * Encrypted with the seed rather than in a column: nothing lists or purges by it, and every reader
   * of it has just decrypted the seed anyway - so no store needed a migration, and a backup carries
   * it as it is.
   */
  v2?: StoredGraineV2;
}

/** A minted session's place in its key group's departure tracker ({@link StoredGraineSession}). */
export interface GraineRotationAnchor {
  /** The clean run the session was minted in. A different run means a removal or a new user since. */
  runId: string;
  /** The key group's epoch fingerprint when the session was last distributed. */
  epochFingerprint: string;
  /** True once the session has been re-distributed across an epoch move: the tighter caps apply. */
  redistributed: boolean;
}

/** The Graine v2 half of a stored session, as the minter's endorsement states it. */
export interface StoredGraineV2 {
  /** The device whose MLS credential key signed the endorsement. */
  minterDeviceId: string;
  /** The session's Ed25519 public key, base64: every message under the session is signed by it. */
  signingPublicKeyB64: string;
  /** The minter device's signature over the endorsement descriptor, base64 - relayed untouched. */
  endorsementB64: string;
  /**
   * The session's Ed25519 SECRET, base64 - present only on a session this device minted, like
   * `sentCount`. A backup carries it inside the sealed blob and never uses it: a restored session
   * comes back with no `sentCount` (`importBackup`), so it is a session this device READS and the
   * first send after the restore mints a new one, rather than continuing an index this device may
   * already have written past.
   */
  signingSecretKeyB64?: string;
}

/** A seed frame as a salon message carries it: the key group it was sealed on, and its bytes. */
export interface GraineDistributionFrame {
  groupId: string;
  protoB64: string;
}

/**
 * The stores whose rows carry a payload sealed under the device key (AES-256-GCM). The MLS state is
 * sealed too, but lives outside `IStorage` and is re-sealed by `IMlsService`.
 */
export type SealedStore = 'messages' | 'graine' | 'outbox';

/** One row of a {@link SealedStore}: its primary key and its sealed payload, as on disk. */
export interface SealedPayload {
  /** The row's id (`sessionId` for a Graine row). */
  id: string;
  /** A message row's conversation, the other half of its key; absent for the other stores. */
  conversationId?: string;
  iv: Uint8Array;
  cipherText: Uint8Array;
}

/** A compare-and-swap of one row's sealed payload - see {@link IStorage.swapSealedPayloads}. */
export interface SealedPayloadSwap {
  id: string;
  /** A message row's conversation, as {@link SealedPayload} gave it; absent for the other stores. */
  conversationId?: string;
  /** The ciphertext the row must still hold for the swap to apply. */
  expected: Uint8Array;
  iv: Uint8Array;
  cipherText: Uint8Array;
}

/**
 * A Graine row exactly as stored, for backup export and import.
 *
 * The seed travels still encrypted under the device key, like message rows: a backup is restored
 * onto a device holding the same key, so re-encrypting would buy nothing and would mean decrypting
 * every seed to write a file.
 */
export interface EncryptedGraineRow {
  sessionId: string;
  workspaceId: string;
  channelId: string;
  senderId: string;
  firstIndex: number;
  createdAt: number;
  sentCount?: number;
  distributionEpoch?: number;
  /** 12-byte AES-GCM initialization vector, as for a message row. */
  iv: Uint8Array;
  /** AES-256-GCM ciphertext of the seed payload. */
  cipherText: Uint8Array;
}

/**
 * Storage backend abstraction for Canari's local message store.
 *
 * Two implementations exist: IndexedDbStorage (browser / PWA) and SqliteStorage (Tauri desktop/mobile).
 * Conversation metadata is stored as plaintext; message content is encrypted with the user's
 * device key (32-byte key derived from the PIN via Argon2id once at first login) using AES-256-GCM.
 * No PBKDF2 or per-message salt is needed - the device key is imported directly as a CryptoKey.
 */
/**
 * The local store.
 *
 * **Any method added here that WRITES messages must drop the reconciliation's cached state key**
 * (`invalidateHistoryStateKey`, or `invalidateAllHistoryStateKeys` when it cannot name the
 * conversation). The key stands for "what this device holds", so a write that leaves it in place
 * makes the device claim an agreement it no longer has - and that loses messages silently, where an
 * unnecessary invalidation only costs one walk of the store.
 */
export interface IStorage {
  /** Open the underlying database and run any pending schema migrations. Must be called once before any other method. */
  init(): Promise<void>;

  /**
   * Release the underlying connection. Idempotent, and safe to call on a store that never opened.
   *
   * Exists for one reason: deleting the database while a connection is still open does not fail, it
   * BLOCKS - `indexedDB.deleteDatabase` fires `onblocked` and completes whenever the last connection
   * happens to close. A wipe that "completes eventually" is not a wipe you can assert on, and the
   * one place that needs it is a revoked device, where the point is that nothing survives.
   */
  close(): Promise<void>;

  /**
   * Whether the underlying connection is currently open.
   *
   * Exists so a CACHE of storage handles can tell a live one from a closed one. `close()` is
   * reachable from the wipe path, and a cache that cannot see that would hand a later caller a
   * handle whose connection is gone - every call on it failing for a reason the caller could not
   * name. The fact is one both implementations already hold; this only exposes it.
   */
  readonly isOpen: boolean;

  // Conversations (stored as plaintext metadata)

  /** Upsert a conversation metadata row (create or overwrite). */
  saveConversation(conv: ConversationMeta): Promise<void>;
  /**
   * Empty a conversation's stored name IF AND ONLY IF the row still holds exactly `staleText`
   * (compared trimmed) and no frame dated it (`nameAt` absent) - the check and the write are ONE
   * atomic step inside the store, so a rename, a message or a counter update landing between a
   * caller's read and this write can never be reverted by it (a read-then-`saveConversation` is a
   * lost write). Every other column is left as it is.
   *
   * @returns whether the name was cleared (false: no row, dated, or another name by now)
   */
  clearStaleConversationName(id: string, staleText: string): Promise<boolean>;
  /** Return all stored conversation metadata rows, ordered by recency. */
  getConversations(): Promise<ConversationMeta[]>;
  /**
   * Return one conversation's metadata row, or `null` when there is none.
   *
   * Prefer this over filtering `getConversations()`: a whole-table read inside a per-group loop
   * makes the work grow with the square of the number of conversations.
   */
  getConversation(id: string): Promise<ConversationMeta | null>;
  /** Delete the conversation row and cascade-delete all of its messages and pending mutations. */
  deleteConversation(id: string): Promise<void>;
  /**
   * Whether this device deleted `id` and has not been in it since - the durable fact that tells a
   * native mirror line naming a conversation the member REMOVED from one naming a conversation not
   * stored YET (a Welcome in flight), and that lets the outbox withdraw a deleted conversation's queued
   * entries. Kept by both stores (IndexedDB as a `storeMeta` record); optional only for test doubles,
   * where absent reads as "not deleted".
   */
  wasConversationDeleted?(id: string): Promise<boolean>;
  /** Delete all messages (and the mutations awaiting them) for a conversation, keeping its metadata row. */
  deleteMessagesForConversation(conversationId: string): Promise<void>;

  // Messages (content encrypted with device key)

  /** Encrypt and persist a single message to the local store. */
  saveMessage(msg: StoredMessage, deviceKeyB64: string): Promise<void>;
  /**
   * Persist each of `msgs` ONLY where no row is stored under its key `(conversationId, id)` - an
   * insert, never a replace. ONE conversation per call (it answers in ids, and the same id may stand
   * in two conversations); a batch of several throws.
   *
   * For an ARRIVING message, which must never overwrite a row another writer put there between the
   * caller's read and this write (the archive replay writes outside the inbound drain). The absence
   * is decided by the store's own key constraint, in the write itself; an undecryptable row counts as
   * present, which `getMessage` alone cannot tell.
   *
   * @returns the ids this call wrote - the others were already there
   */
  saveMessagesIfAbsent(msgs: StoredMessage[], deviceKeyB64: string): Promise<Set<string>>;
  /**
   * Encrypt and persist a batch of messages in a single atomic write, each under its key
   * `(conversationId, id)`. Never moves a row between conversations: that is {@link moveMessages}.
   */
  saveMessages(msgs: StoredMessage[], deviceKeyB64: string): Promise<void>;
  /**
   * Persist a message AND the outbox entry that will send it, in ONE transaction.
   *
   * The pair is what the sender's view and the queue must agree on: a message on screen that no
   * entry will send is silent loss, and an entry with no message would deliver to the peer a line
   * the sender cannot see. Two awaits could be cut in half by a reload fired inside the send's own
   * async tail (measured 2026-09-05, TAB-5), so the two writes are one.
   */
  saveMessageWithOutboxEntry(
    msg: StoredMessage,
    entry: OutboxEntry,
    deviceKeyB64: string
  ): Promise<void>;
  /**
   * Merge `patch` into the stored message, re-encrypting the payload. No-op if the row is absent or
   * undecryptable.
   *
   * The way to persist a MUTATION of an existing message: `saveMessage` replaces the whole row, so
   * a handler using it erases every field it did not itself carry. See `mergeStoredMessage`.
   *
   * A COMPARE-AND-SET on the row's revision ({@link mergeMessages}), never a read, an await and a
   * blind write: a patch merged onto a row another writer changed in between is merged again onto
   * what that writer left. Keyed like every lookup: a row another conversation holds under the same
   * id is never read nor written.
   */
  updateMessage(
    conversationId: string,
    id: string,
    patch: StoredMessagePatch,
    deviceKeyB64: string
  ): Promise<void>;
  /**
   * Rewrites the rows of `conversationId` stored under `ids` from their CURRENT state: each row is
   * read with its revision, `merge` gives the row to write, and the write applies only while the
   * revision is still the one read - on IndexedDB a get-compare-put in ONE readwrite transaction
   * (every payload sealed before it opens), on SQLite `UPDATE ... WHERE rev = ?`. A row that moved
   * in between is read again and merged again; each retry means another writer COMMITTED, so the
   * loop ends. A row absent or unreadable is left alone. Resolves with the ids written.
   */
  mergeMessages(
    conversationId: string,
    ids: readonly string[],
    merge: StoredMessageMerge,
    deviceKeyB64: string
  ): Promise<Set<string>>;
  /**
   * MOVES the rows of `fromConversationId` stored under `ids` onto `toConversationId`: each row keeps
   * every field and its ciphertext, under its new key - the old key deleted and the new one written
   * in ONE atomic step (one IndexedDB transaction; one SQLite statement). The one way a row changes
   * conversation: a write never does (`saveMessages` writes under the key it is given).
   *
   * A row `toConversationId` already holds under the same id is the same message seen twice: the
   * source is UNITED onto it - tombstone, edit, proofs, reactions, recorded 410 and unsent reason
   * kept - and only then removed (`messageMove.ts`). A pair one side of which does not open on this
   * device is left as it is. Idempotent - a second call finds nothing left to move.
   */
  moveMessages(
    fromConversationId: string,
    toConversationId: string,
    ids: readonly string[],
    deviceKeyB64: string
  ): Promise<MessageMove>;
  /**
   * Remove one message row outright. No-op when the row is absent.
   *
   * NOT the way to record a deletion the peers know about - that is `updateMessage` with
   * `isDeleted`, which keeps the row so the tombstone survives a reload. This is for a message no
   * other device ever had: one withdrawn from the outbox before it was sent. There is nothing for a
   * tombstone to stand for, and the row left behind is one no peer can ever match.
   *
   * `conversationId` is taken rather than looked up because the caller already knows it and the
   * cached history-state key is per-conversation.
   */
  deleteMessage(conversationId: string, id: string): Promise<void>;
  /**
   * Decrypt and return ONE message by its key `(conversationId, id)`, or `null` when the row is
   * absent or undecryptable.
   *
   * A keyed lookup, so it costs the same in a conversation of ten messages and one of ten thousand.
   * It exists because a write sometimes has to know what it would be replacing - the FCM cache
   * injection may create a row and may replace another push preview, but must never replace a full
   * envelope with one. **That decision cannot live inside the write's own transaction**: an
   * IndexedDB transaction closes on the first `await` of a non-IDB promise, and reading a row means
   * awaiting WebCrypto. So the read is a separate step here, exactly as in `updateMessage`, and a
   * caller that needs the pair to be indivisible must run where nothing else writes.
   */
  getMessage(
    conversationId: string,
    id: string,
    deviceKeyB64: string
  ): Promise<StoredMessage | null>;
  /**
   * Where the row `(conversationId, id)` stands, and whether this device opens it - the one read that
   * tells an absent row from one this key cannot open, which `getMessage` (null for both) cannot.
   * Says nothing itself: the caller knows what the answer means.
   */
  getMessageStanding(
    conversationId: string,
    id: string,
    deviceKeyB64: string
  ): Promise<MessageRowStanding>;
  /**
   * The conversations holding a row under the message id `id`, decrypting nothing - on an index of
   * the id, never a walk of the store. SEVERAL is an ordinary answer: a message id is chosen by the
   * frame that carries it, so two conversations may each hold one. For a caller that knows only an id
   * it minted itself (a quick reply's, an own message's bubble): it reads each row by its key and
   * keeps the one it can tell is its own, never the first one found.
   */
  findMessageConversations(id: string): Promise<string[]>;
  /**
   * The rows of `conversationId` stored under `ids`, read by primary key in one pass - what a seam
   * that is handed a batch of messages asks before it writes, so a row stored but not on screen is
   * never written over. Its cost is the batch's, never the conversation's.
   *
   * KEYED BY THE CONVERSATION: a stored message is `(conversationId, id)` (SQLite v23, IndexedDB
   * v15), so a frame of one conversation naming an id never reaches a row of another - the other
   * conversation's row under the same id is simply another row.
   *
   * `unreadable` names the ids a row stands under that this device key cannot open: `getMessage`
   * reports those as `null` like an absent row, and only an absent one may be written.
   */
  getMessagesByIds(
    conversationId: string,
    ids: readonly string[],
    deviceKeyB64: string
  ): Promise<StoredRowsById>;
  /** Decrypt and return all messages for a conversation, sorted oldest-first. */
  getMessages(conversationId: string, deviceKeyB64: string): Promise<StoredMessage[]>;
  /**
   * The messages of a conversation whose `timestamp` is at or after `since` - and at or before
   * `until` when given - decrypting only those: what a reconciliation reads, whose window is
   * `since`, and what a bounded lookup reads (a rename's notice, `backfillRenameAuthor`). Its cost is
   * the window's, never the whole conversation's. Oldest-first.
   */
  getMessagesSince(
    conversationId: string,
    since: number,
    deviceKeyB64: string,
    until?: number
  ): Promise<StoredMessage[]>;

  // Mutations whose message is not here yet (see PendingMutation)

  /**
   * Keep `entry` until its message arrives: written only where no entry under its key ranks at least
   * as high, then held to `limits` - its sender's entries first (a sender over `perSender` loses its
   * own), then the conversation's (over `perConversation`, the sender holding the most loses one).
   * Within a sender, reactions go before deletions and edits, and older before newer. The rank
   * comparison is atomic with the write on both backends - never a read, an await, then a write.
   *
   * The message id, the sender and the slot are stored only as tags under the device key
   * (`deviceKeyTag`) and sealed with the rest: nothing at rest says who reacted to what.
   */
  putPendingMutation(
    entry: PendingMutation,
    limits: PendingMutationLimits,
    deviceKeyB64: string
  ): Promise<PendingMutationWrite>;
  /**
   * The entries waiting for any of `messageIds` in `conversationId`, read by key prefix - one range
   * per message, never the conversation's whole set. An entry found that does not open under this
   * key is removed in the same read and counted (`removedUnreadable`).
   */
  getPendingMutations(
    conversationId: string,
    messageIds: readonly string[],
    deviceKeyB64: string
  ): Promise<PendingMutationRead>;
  /**
   * EVERY entry kept under `conversationId`, whatever message it waits for - what a move of the
   * conversation's rows onto another conversation carries with them (`moveDirectConversationRows`).
   * Found by conversation and not by this key's tags, an entry that does not open may be under another
   * key (a reseal in flight): it is left as it is, never removed nor returned.
   */
  getPendingMutationsOf(conversationId: string, deviceKeyB64: string): Promise<PendingMutationRead>;
  /**
   * Removes exactly the entries given, each only while it still holds the `rank` read - an entry a
   * later frame raised meanwhile is a different version and stays.
   */
  deletePendingMutations(entries: readonly PendingMutation[], deviceKeyB64: string): Promise<void>;
  /**
   * Moves every entry from the old device key to the new one: its payload re-sealed AND its tags
   * re-derived, since both are under the key. Resumable like the other sealed stores - an entry
   * already under the new key is done, one under neither is left as it is.
   */
  resealPendingMutations(
    oldDeviceKeyB64: string,
    newDeviceKeyB64: string
  ): Promise<PendingMutationReseal>;
  /**
   * How many rows the store holds for a conversation, decrypting NONE of them.
   *
   * It exists for the question "is anything stored here at all", which the history replay asks of
   * every conversation on every cold start. It used to be answered with {@link getMessages}, which
   * decrypts the whole conversation one AES-GCM call per row to read a `length` - every message the
   * device holds, at every cold start. A row that does not decrypt still counts: it is a store that
   * holds something, not a store that was wiped.
   */
  countMessages(conversationId: string): Promise<number>;
  /**
   * The INCARNATION of the message table: a value minted when the table holding this device's
   * messages is created, and kept for as long as that table lives.
   *
   * It answers "is this the store the history records were written against", which neither of them
   * can: the connection record and the audit record (`historyReconcile.ts`) say "have I already
   * asked", live outside the store, and SURVIVED the table loss of 2026-11-25 - so a device whose
   * messages were gone looked whole to both and asked nobody. Each record now carries the incarnation
   * it was written under, and a different one makes the next connection compare every group
   * (`docs/wiki/frontend/local-store-rebuild.md`). `null` when the store cannot say, which the
   * caller treats as a new store.
   */
  messageStoreIncarnation(): Promise<string | null>;
  /**
   * The ids of the conversations that hold at least one stored message and start with `prefix`,
   * decrypting nothing.
   *
   * It exists for the rows NO conversation row names: a salon's stored page (F4 of
   * community-open-budget) is kept without a conversation row, so the sweep of the salons a listing
   * no longer names cannot find it through {@link getConversations}.
   */
  getMessageConversationIds(prefix: string): Promise<string[]>;
  /**
   * Return the most recent `limit` messages on the ORDER key (`storedOrderAt`: the server's receive
   * time when the row knows it, `sentAt` otherwise - the key the timeline sorts on), optionally
   * those strictly below `before` on the pair `(orderAt, id)`, oldest first, each carrying its
   * {@link PageKey}. Paging on any other key loses a late message: older by `sentAt` than the page
   * boundary, newer by the key the screen sorts on. A `before` that is `provisional` also returns
   * every row at or above it, read once the conversation's keys are derived: a row whose real key
   * rose past the boundary is in neither page otherwise.
   *
   * Never waits for the derivation of provisional keys on a first page (`before` absent): it walks
   * the index as it stands and starts the derivation behind it.
   */
  getMessagesPage(
    conversationId: string,
    deviceKeyB64: string,
    limit: number,
    before?: PageKey
  ): Promise<StoredMessage[]>;

  // Garbage collection - delete messages older than this device's retention window.

  /**
   * Delete messages older than `maxAgeMs` milliseconds - by default this device's window,
   * `deviceWindowMs()` (5 years on a phone or desktop app, 90 days in a browser; owner, 2026-11-11)
   * - and return the count of deleted rows. The pending mutations whose FRAME is older than the
   * same cutoff go with them: a frame's time is an upper bound on its target's, so the message such
   * an entry waits for is older still, and would be collected the moment it arrived.
   */
  deleteOldMessages(maxAgeMs?: number): Promise<number>;

  // Backup helpers - expose raw encrypted rows so backups don't require
  // re-encryption and can be imported to a new device with the same device key.

  /** Return all encrypted message rows as-is (no decryption) for use in backup export. */
  getAllEncryptedRows(): Promise<EncryptedMessageRow[]>;

  /**
   * Non-destructive insert: write the conversation metadata only if no row
   * with this id already exists.  Used during import so that a device that
   * has been live since the backup was taken keeps its current state.
   */
  mergeConversation(conv: ConversationMeta): Promise<void>;

  /**
   * Non-destructive insert: write the encrypted message row only if no row
   * stands under its key `(conversationId, id)`.  This ensures messages received after the
   * backup was taken are preserved on the target device.
   */
  importEncryptedRow(row: EncryptedMessageRow): Promise<void>;

  // Outbox (queued outbound messages; sensitive payload encrypted with device key)

  /** Encrypt and upsert a queued outbound message. */
  saveOutboxEntry(entry: OutboxEntry, deviceKeyB64: string): Promise<void>;
  /**
   * A chat-reel TAKE and its N SENDS in ONE outbox transaction (reels-in-chat RC-13, 15.2), with each
   * send's optimistic message: a kill leaves neither a take nobody sends nor a send with no take.
   * The take's bytes go to the blob store first (as for any attachment). On SQLite the N + 1 outbox
   * rows are ONE statement (the largest unit of atomicity the plugin gives, `sqliteBatch.ts`) and the
   * messages a second - the entries first, as for a single send; on IndexedDB all of it is one
   * transaction. Throws `OutboxEntryWrittenAloneError` (named by the take) when the rows landed and
   * their messages did not: the queue owns them, nothing may be written or given back a second time.
   */
  saveReelTake(
    take: OutboxEntry,
    sends: Array<{ entry: OutboxEntry; message: StoredMessage }>,
    deviceKeyB64: string
  ): Promise<void>;
  /**
   * The queue as the flusher polls it: every entry sorted by `sentAt`, but a `media` entry carries
   * its scheduling columns ONLY (`media` undefined) - its payload is the whole file, and reading
   * the queue several times per flush must not decode it. Ask {@link getOutboxEntry} for the one
   * entry about to be sent. A SENT-TAKE RECORD (RC-13, `REEL_TAKE_RECORDS`) is not queued work and
   * is left out - see {@link getReelTakeRecords}.
   */
  getOutboxQueue(deviceKeyB64: string): Promise<OutboxEntry[]>;
  /**
   * The SENT-TAKE RECORDS (RC-13, `conversationId` = `REEL_TAKE_RECORDS`), decoded, which the queue
   * read leaves out: what "Supprimer partout" and a send deleted for everyone look a take up in.
   */
  getReelTakeRecords(deviceKeyB64: string): Promise<OutboxEntry[]>;
  /**
   * One entry with its full payload, or null when it is no longer queued. Throws
   * `OutboxPayloadUnreadableError` when the row exists but cannot be decrypted.
   *
   * `withFile: false` decodes the row's payload WITHOUT reading its attachment blob: what a caller
   * needing only the description (a withdrawal reading the reel's upload session, RC-5) asks for, so
   * it never decrypts a whole file to learn an id.
   */
  getOutboxEntry(
    id: string,
    deviceKeyB64: string,
    opts?: { withFile?: boolean }
  ): Promise<OutboxEntry | null>;
  /**
   * Delete the attachment blobs no outbox row owns (a kill between a blob write and its row write
   * leaves one). Run once per session by the outbox. Resolves with the number removed.
   */
  sweepOutboxBlobs(): Promise<number>;
  /** Decrypt and return queued entries targeting `conversationId`, sorted by `sentAt`. */
  getOutboxEntriesForConversation(
    conversationId: string,
    deviceKeyB64: string
  ): Promise<OutboxEntry[]>;
  /**
   * Merge `patch` into the stored entry (read-modify-write; re-encrypts the payload). No-op if absent,
   * and STILL a no-op when the row is deleted between the read and the write: the write is
   * conditional on the row (an `UPDATE` on SQLite, a get-then-put in one transaction on IndexedDB),
   * so a late patch never resurrects a withdrawn or sent row.
   */
  updateOutboxEntry(id: string, patch: Partial<OutboxEntry>, deviceKeyB64: string): Promise<void>;
  /**
   * The group a queued entry is CURRENTLY addressed to, read from its clear column alone (no payload
   * decode, no decryption): `null` when no such row stands. What a send lane re-checks, with no await
   * after it, before it claims the wire - a re-key moves entries and a removal deletes them from any
   * tab, and neither waits for a lane.
   */
  getOutboxEntryGroup(id: string): Promise<string | null>;
  /**
   * Re-addresses every queued entry of group `fromId` to `toId`, ATOMICALLY (one statement on SQLite,
   * one readwrite transaction on IndexedDB), clearing each one's held clock (`nextAttemptAt: 0`) so
   * the next flush sends it. The clear columns carry the group and the payload names none, so nothing
   * is decrypted and the entries keep their order (`sentAt` is untouched). The sibling of
   * {@link moveMessages} for a DM re-keyed onto another group; idempotent - a second call finds
   * nothing under `fromId`. A reel take's own `sends[].conversationId` is inside its payload and is
   * rewritten by the outbox (`withTakeLock`).
   *
   * @returns the ids of the entries that were under `fromId`, in queue order
   */
  moveOutboxEntries(fromId: string, toId: string): Promise<string[]>;
  /**
   * Notes that the queued entries of group `fromId` are OWED to group `toId` (a DM re-keyed onto it):
   * ONE record per `fromId`, so two writers recording different groups cannot lose each other's
   * (a read-modify-write of a single blob did). Re-recording the same pair keeps its attempt count; a
   * new target resets it. Dropped by {@link settleOwedRekey} once the move landed.
   */
  recordOwedRekey(fromId: string, toId: string): Promise<void>;
  /** Every re-key still owed, with how many redo passes have not finished it. */
  getOwedRekeys(): Promise<OwedRekey[]>;
  /** Counts one redo pass that did not finish `fromId`'s re-key; returns the new count (0 if no record). */
  bumpOwedRekeyAttempts(fromId: string): Promise<number>;
  /**
   * Drops the owed re-key of `fromId` - COMPARE-AND-DELETE: only where the stored target is still
   * `toId`, so a pass that finished `A -> B` never erases a newer `A -> C` recorded meanwhile. Resolves
   * whether it deleted.
   */
  settleOwedRekey(fromId: string, toId: string): Promise<boolean>;
  /** Remove a queued entry (after a confirmed send or a permanent failure). */
  deleteOutboxEntry(id: string): Promise<void>;

  // Pending group exits (a delete/leave decided locally and not yet answered by the server; clear
  // columns - see PendingGroupExit for why nothing here is encrypted)

  /** Record that this device owes the server an exit for `groupId`. Re-recording the same group overwrites. */
  savePendingGroupExit(entry: PendingGroupExit): Promise<void>;
  /** Every exit still owed, oldest first, so a drain replays them in the order they were decided. */
  getPendingGroupExits(): Promise<PendingGroupExit[]>;
  /**
   * Forget the exit owed for `groupId`. Called ONLY when the server has answered - success, or
   * "already gone" - so a transport failure leaves the row where it is. A groupId that names nothing
   * is not an error: the caller is asking for an end state, and no row IS that end state.
   */
  deletePendingGroupExit(groupId: string): Promise<void>;

  // Graine key-distribution groups (every column clear - see StoredDistributionGroup)

  /** Record that `entry.groupId` is the key-distribution group of `entry`'s scope. Re-recording overwrites. */
  saveDistributionGroup(entry: StoredDistributionGroup): Promise<void>;
  /** Every key-distribution group recorded, in no particular order - read once, before the first drain. */
  getDistributionGroups(): Promise<StoredDistributionGroup[]>;
  /** Forget `groupId`'s row. A groupId that names nothing is not an error: no row IS the end state. */
  deleteDistributionGroup(groupId: string): Promise<void>;

  // Graine sessions (seed encrypted with the device key; everything else clear so a session can be
  // listed, ordered and pruned without it)

  /**
   * Encrypt the seed and upsert one session. Re-saving the same `sessionId` overwrites it.
   *
   * `onlyWhile`, when given, is read SYNCHRONOUSLY at the write itself - after the encrypt's await,
   * in the same task that issues the put - and a `false` refuses the write with
   * {@link StoreWriteRefusedError}, nothing written. It is how a read-modify-write begun under a
   * condition (this tab leads) proves the condition held when its write was issued.
   *
   * `sentCountWas`, when given, makes the write a compare-and-swap in its own transaction: it lands
   * only while the stored row still carries exactly that `sentCount` (the count the caller read
   * before it reserved an index), and is otherwise refused with {@link StoreWriteRefusedError},
   * nothing written. It is what makes an outbound index handed out once whatever two documents
   * believe about who leads: a reservation resumed after another writer advanced (or removed) the
   * row cannot write its older count back (channel-encryption, WP-30: the orderings of `reserveOutboundSlot`).
   *
   * `expect`, when given (and `sentCountWas` is not), is the same compare-and-swap for a RECEIVED
   * session ({@link GraineWriteExpectation}): `absent` lands only while no row holds the session
   * id (its first save), `floor` only while the stored row still exists, carries no `sentCount` and
   * still has exactly the `firstIndex` the caller read. Otherwise {@link StoreWriteRefusedError},
   * nothing written. It is what keeps a late copy of a seed - a second admission of it, or a floor
   * read before another writer lowered it - from putting a higher floor back (`storeIncomingSeed`).
   */
  saveGraineSession(
    session: StoredGraineSession,
    deviceKeyB64: string,
    onlyWhile?: () => boolean,
    sentCountWas?: number,
    expect?: GraineWriteExpectation
  ): Promise<void>;
  /**
   * Every session held for one channel, newest first. Undecryptable rows are skipped and reported
   * rather than dropping the whole read - one unreadable seed must not cost the other nineteen.
   */
  getGraineSessions(channelId: string, deviceKeyB64: string): Promise<StoredGraineSession[]>;
  /** One session by id, or null. The lookup a received message makes before it can be opened. */
  getGraineSession(sessionId: string, deviceKeyB64: string): Promise<StoredGraineSession | null>;
  /**
   * One session by id, read for a WRITE: like {@link getGraineSession}, but an unreadable row is
   * answered as such ({@link GraineSessionRead}) rather than as null, with what a write needs to
   * replace exactly that row. Not logged here: the caller decides, and says what it decided.
   */
  readGraineSession(sessionId: string, deviceKeyB64: string): Promise<GraineSessionRead>;
  /**
   * Every session held for one COMMUNITY, newest first - what a joiner's history bundle is built
   * from. Scoped to the community and not to a channel because one bundle answers for all of them:
   * a newcomer joins the community, not a salon at a time.
   */
  getGraineSessionsForWorkspace(
    workspaceId: string,
    deviceKeyB64: string
  ): Promise<StoredGraineSession[]>;
  /**
   * How many session ROWS a community has, sealed or not - read from the clear column, no key.
   *
   * Not {@link getGraineSessionsForWorkspace}'s length: that read skips a row it cannot decrypt (a
   * PIN-change re-seal in progress, a backup row sealed under another key), so an empty list there
   * is "nothing this key opens", never "nothing held". Only a count of 0 here proves the second -
   * which is what an answer of "I hold nothing" (channel-encryption section 24) claims.
   */
  countGraineSessionsForWorkspace(workspaceId: string): Promise<number>;
  /**
   * Drop every session of a community, returning how many went.
   *
   * The scope is deliberately the COMMUNITY and not the channel: leaving takes away every salon at
   * once, and a per-channel purge would leave seeds for salons the device can no longer even list.
   */
  deleteGraineSessionsForWorkspace(workspaceId: string): Promise<number>;
  /**
   * Drop the named sessions, returning how many rows actually went.
   *
   * The scope here is the SESSION and not the community, because this is what the retention sweep
   * needs: the messages a seed opens expire one session at a time, in communities the device is
   * still very much a member of. Ids that name nothing are not an error - the caller is asking for
   * an end state, and a row already gone is that end state.
   */
  deleteGraineSessions(sessionIds: readonly string[]): Promise<number>;

  /** Return all Graine rows as-is (seed still encrypted) for backup export. */
  getAllEncryptedGraineRows(): Promise<EncryptedGraineRow[]>;
  /**
   * Non-destructive insert of a backed-up Graine row: writes only when the device holds no session
   * with that id, so a device live since the backup keeps what it has learned since.
   *
   * The backup path hands it no `sentCount`: a restored session is held to READ, and a count from
   * the file would resume an outbound session at indices already used (`importBackup`).
   */
  importEncryptedGraineRow(row: EncryptedGraineRow): Promise<void>;

  // Device key change (the PIN changed here, or on another device): every store sealed under the
  // device key, through ONE pair of methods so a store added later cannot be missed by one of the
  // two paths that re-seal (see `resealDeviceKeyStores` in `utils/chat/pinChange.ts`).

  /** Every row of a device-key-sealed store as its id and sealed payload, nothing decrypted. */
  getSealedPayloads(store: SealedStore): Promise<SealedPayload[]>;
  /**
   * Replace the sealed payload of each named row, ONLY where the row still exists and still holds
   * `expected` - a compare-and-swap, clear columns untouched. Resolves with how many rows changed.
   *
   * A compare-and-swap and not an upsert, because the in-session PIN change runs with the session
   * live: a row the outbox deleted (sent) must not come back, and a row rewritten since it was read
   * must not be overwritten with the older payload.
   */
  swapSealedPayloads(store: SealedStore, swaps: readonly SealedPayloadSwap[]): Promise<number>;

  // The feed's stored first pages (sealed with the device key; see `$lib/posts/feedStore`)

  /**
   * Seal `payload` (any JSON value) under the device key and keep it as the stored feed page `key`,
   * replacing the previous one. It is a COPY the server's next answer replaces, never a source of
   * truth, and it is not carried by a backup.
   */
  saveFeedPage(key: string, payload: unknown, deviceKeyB64: string): Promise<void>;
  /**
   * The stored feed page `key`, opened, or `null` when there is none. A row that cannot be opened
   * (sealed under another device key, damaged) rejects with {@link FeedPageUnreadableError}, so the
   * caller can tell "nothing stored" from "something stored that must go" and delete it.
   */
  getFeedPage(key: string, deviceKeyB64: string): Promise<unknown>;
  /**
   * Delete every stored page, or only those whose key starts with `keyPrefix`, returning how many
   * went. Needs no key. The feed passes `feed:` so its churn leaves the device copies (`copy:`, the
   * peer names) alone; a key change passes nothing and drops them all.
   */
  deleteFeedPages(keyPrefix?: string): Promise<number>;
  /** Delete the one stored feed page `key`, returning how many went (0 or 1). Needs no key. */
  deleteFeedPage(key: string): Promise<number>;

  /**
   * Wipe all conversations, messages, outbox entries, Graine sessions and stored feed pages (tests /
   * account reset).
   */
  clear(): Promise<void>;
}

/**
 * A stored feed page is there and cannot be opened: sealed under a device key this device no longer
 * uses, or damaged. Typed at the throw so `readStoredFeedPage` deletes it instead of meeting it again
 * at every launch.
 */
export class FeedPageUnreadableError extends Error {
  constructor(
    readonly key: string,
    options?: { cause?: unknown }
  ) {
    super(`stored feed page ${key} cannot be opened`, options);
    this.name = 'FeedPageUnreadableError';
  }
}

/**
 * What the stored row must be for a write of a RECEIVED Graine session to land, judged in the
 * write's own transaction (`IStorage.saveGraineSession`'s `expect`):
 *
 * - `absent`: no row holds the session id - the session's FIRST save. Two documents admitting one
 *   session each read "not held"; only the first insert lands, the second is judged again as a copy.
 * - `floor`: the row is still there, still received (no `sentCount`), still at `floorWas` - the floor
 *   the caller read before lowering it.
 * - `unreadable`: the row this device's key could not open ({@link GraineSessionRead}) is still
 *   there, sealed exactly as it was read (`ivWas`, its IV in base64: a fresh random one per seal,
 *   so any rewrite or purge since the read changes or removes it). Only that row is replaced. A null
 *   `ivWas` names a row with NO IV (corrupt): it lands only while the row still carries none, and the
 *   first writer to replace it gives it one, so a second is refused.
 */
export type GraineWriteExpectation =
  | { kind: 'absent' }
  | { kind: 'floor'; floorWas: number }
  | { kind: 'unreadable'; ivWas: string | null };

/**
 * What the store holds under one session id, told apart where {@link IStorage.getGraineSession}
 * folds them into null. A write must know which, because replacing an unreadable row is not
 * inserting a new one ({@link GraineWriteExpectation}):
 *
 * - `absent`: no row;
 * - `held`: the row, opened;
 * - `unreadable`: a row that will NEVER open under this key, with its seal's IV - `decryptData`'s
 *   `PayloadUnreadableError` and only that (a tag that does not verify, a plaintext that is not
 *   JSON), or a row with no IV at all (`ivB64` null: corrupt, nothing to decrypt). A failure that
 *   may pass (the key import, the engine) is thrown, never answered as this, because this answer
 *   lets a write replace the row.
 */
export type GraineSessionRead =
  | { kind: 'absent' }
  | { kind: 'held'; session: StoredGraineSession }
  | { kind: 'unreadable'; ivB64: string | null };

/**
 * A write the store neither made nor refused. Either the statement gave no answer at all (an
 * insert that returned no row, neither its own nor the one it met: a driver that dropped it), or it
 * changed no row while the row read back still matches the condition it was written under - a driver
 * whose count is not to be trusted, OR a legitimate race the store cannot tell from one: the row was
 * purged under the statement and re-admitted, at exactly the floor it was read at, before the
 * read-back. Nothing re-runs on it (a re-run could meet the same answer for ever); the store says it
 * at `error` where it is met, naming both causes.
 */
export class StoreWriteUnconfirmedError extends Error {
  constructor(readonly what: string) {
    super(`${what}: the write was neither made nor refused`);
    this.name = 'StoreWriteUnconfirmedError';
  }
}

/**
 * A write refused because the condition its caller wrote under no longer held at the write
 * (`IStorage.saveGraineSession`'s `onlyWhile`, `sentCountWas` or `expect`): nothing was written.
 * Typed so the caller tells it from a storage failure without reading a message.
 */
export class StoreWriteRefusedError extends Error {
  /**
   * @param why What the store found instead of the condition, when it can say - carried on the
   *   type so the caller's one line names it, rather than a second line from the store.
   */
  constructor(
    readonly what: string,
    readonly why?: string
  ) {
    super(`${what}: not written - ${why ?? 'the condition it was written under no longer holds'}`);
    this.name = 'StoreWriteRefusedError';
  }
}
