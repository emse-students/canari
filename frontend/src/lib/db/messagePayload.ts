/**
 * The at-rest shape of a stored message's encrypted payload, shared by both storage backends.
 *
 * `SqliteStorage` and `IndexedDbStorage` encrypt the exact same object and decode it back the exact
 * same way; keeping that projection in one place is what stops a new field from being written by one
 * backend and silently dropped by the other - or, as happened with `editedAt`, added to the type and
 * to neither. Every optional field must survive the round trip below or it does not survive a reload.
 *
 * Compatibility: rows written before a field existed simply lack the key, and the decode treats a
 * missing or malformed value as `undefined`. That is the reader for the previous format - there is
 * no version tag and none is needed, because the payload only ever grows optional keys.
 */

import type { PageKey, StoredMessage, StoredMessagePatch, UnsentReason } from './types';
import type { RecordedAuthorship } from '$lib/crypto/messageAuthorship';
import { messageTime } from '$lib/utils/chat/messageTime';

/** Identity fields stored in plaintext columns rather than inside the encrypted payload. */
export interface StoredMessageRowKeys {
  id: string;
  conversationId: string;
  /** Creation time as Unix ms, already normalised by the caller. */
  timestamp: number;
}

/**
 * The key a stored row is PAGED on: {@link messageTime}, the very key the timeline sorts on - the
 * server's receive time when the row knows it, its stamped `sentAt` otherwise (owner 2026-10-31).
 *
 * Written in the clear next to the ciphertext (`order_at` in SQLite, `orderAt` in IndexedDB) because
 * `serverTimestamp` lives INSIDE the encrypted payload, and a page boundary drawn on `sentAt` while
 * the screen sorts on server time loses a late message: one whose `sentAt` is older than the first
 * page's oldest row but whose server time places it among the newest is in neither page.
 */
export function storedOrderAt(msg: Pick<StoredMessage, 'timestamp' | 'serverTimestamp'>): number {
  return messageTime(msg);
}

/** Oldest first on {@link storedOrderAt}, ties by id - the order a page is handed back in. */
export function compareStoredOrder(a: StoredMessage, b: StoredMessage): number {
  return storedOrderAt(a) - storedOrderAt(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Orders two positions on the store's order key: `orderAt`, then id - the pair a page is read on. */
export function comparePageKeys(
  a: Omit<PageKey, 'provisional'>,
  b: Omit<PageKey, 'provisional'>
): number {
  return a.orderAt - b.orderAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * The position "load older" pages below: the LOWEST page key among `rows`, counting only the rows a
 * store page read returned - a row that reached memory another way (live, from a bundle, an own
 * pending send) says nothing about where the store's pages stop, and paging below it skipped every
 * stored row between the two (review of #2824, P2-4). Provisional when any of those rows was read
 * while the conversation still held a provisional key. `undefined` when no row came from the store.
 */
export function oldestPageKey(rows: ReadonlyArray<{ pageKey?: PageKey }>): PageKey | undefined {
  let oldest: PageKey | undefined;
  let provisional = false;
  for (const row of rows) {
    const key = row.pageKey;
    if (!key) continue;
    provisional ||= key.provisional;
    if (!oldest || comparePageKeys(key, oldest) < 0) oldest = key;
  }
  return oldest ? { ...oldest, provisional } : undefined;
}

/**
 * Project a message to the object that gets encrypted.
 * Empty/falsy optionals are omitted so the ciphertext stays as small as it was before they existed.
 */
export function toMessagePayload(msg: StoredMessage): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    senderId: msg.senderId.trim().toLowerCase(),
    content: msg.content,
  };
  if (msg.reactions && msg.reactions.length > 0) payload.reactions = msg.reactions;
  if (msg.serverTimestamp) payload.serverTimestamp = msg.serverTimestamp;
  if (msg.isDeleted) payload.isDeleted = true;
  if (msg.isEdited) payload.isEdited = true;
  if (msg.editedAt) payload.editedAt = msg.editedAt;
  if (msg.authorship) payload.authorship = msg.authorship;
  if (msg.editProof) payload.editProof = msg.editProof;
  if (msg.deleteProof) payload.deleteProof = msg.deleteProof;
  if (msg.restoredUnverified) payload.restoredUnverified = true;
  if (msg.deviceLocal) payload.deviceLocal = true;
  if (msg.unsentReason) payload.unsentReason = msg.unsentReason;
  if (msg.mediaPurgedAt) payload.mediaPurgedAt = msg.mediaPurgedAt;
  if (msg.everyoneVouched) payload.everyoneVouched = true;
  // Sealed with the row since #2936: a mutation must know a preview from a body at rest (an edit of
  // a caption waits for the body - `settleableNow`). A row an older build wrote reads as unflagged.
  if (msg.isFcmPreview) payload.isFcmPreview = true;
  return payload;
}

/** Read a recorded author proof out of an untrusted decrypted payload, or `undefined`. */
function recordedAuthorship(value: unknown): RecordedAuthorship | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { body, proof, group } = value as Record<string, unknown>;
  return typeof body === 'string' && typeof proof === 'string' && typeof group === 'string'
    ? { body, proof, group }
    : undefined;
}

/**
 * Apply a patch to a stored message, returning a new message.
 *
 * A key the patch does not carry - absent, or present as `undefined` - leaves the stored value
 * alone. That is the whole point. Persisting a mutation used to mean rebuilding the WHOLE row out
 * of what the handler happened to know, and since `saveMessage` is a full-row replace, every field
 * the handler did not know about was erased: a reaction landing on a deleted message cleared the
 * tombstone, a read receipt on an edited one cleared `isEdited`. Each handler carried a different
 * subset, so the row's contents depended on which mutation touched it last.
 *
 * Clearing a field is still expressible, but only on purpose: pass `false`, `[]` or `0`.
 */
export function mergeStoredMessage(msg: StoredMessage, patch: StoredMessagePatch): StoredMessage {
  const defined = Object.entries(patch).filter(
    ([key, value]) => value !== undefined && key !== 'id' && key !== 'conversationId'
  );
  return Object.assign({ ...msg }, Object.fromEntries(defined));
}

/** Read an {@link UnsentReason} out of an untrusted decrypted payload, or `undefined`. */
function unsentReason(value: unknown): UnsentReason | undefined {
  return value === 'group-deleted' || value === 'not-a-member' ? value : undefined;
}

/** Read a positive number out of an untrusted decrypted payload, or `undefined`. */
function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && value > 0 ? value : undefined;
}

/**
 * Rebuild a StoredMessage from its plaintext row keys and its decrypted payload.
 * The payload comes back from `decryptData` as `unknown` - every field is validated, never trusted.
 */
export function fromMessagePayload(
  keys: StoredMessageRowKeys,
  payload: Record<string, unknown>
): StoredMessage {
  return {
    id: keys.id,
    conversationId: keys.conversationId,
    timestamp: keys.timestamp,
    senderId: payload.senderId as string,
    content: payload.content as string,
    reactions: Array.isArray(payload.reactions)
      ? (payload.reactions as StoredMessage['reactions'])
      : undefined,
    serverTimestamp: positiveNumber(payload.serverTimestamp),
    isDeleted: payload.isDeleted === true ? true : undefined,
    isEdited: payload.isEdited === true ? true : undefined,
    editedAt: positiveNumber(payload.editedAt),
    authorship: recordedAuthorship(payload.authorship),
    editProof: recordedAuthorship(payload.editProof),
    deleteProof: recordedAuthorship(payload.deleteProof),
    restoredUnverified: payload.restoredUnverified === true ? true : undefined,
    deviceLocal: payload.deviceLocal === true ? true : undefined,
    unsentReason: unsentReason(payload.unsentReason),
    mediaPurgedAt: positiveNumber(payload.mediaPurgedAt),
    everyoneVouched: payload.everyoneVouched === true ? true : undefined,
    isFcmPreview: payload.isFcmPreview === true ? true : undefined,
  };
}

/**
 * The one conversation of a batch handed to `saveMessagesIfAbsent`, which answers in message ids and
 * so is asked about ONE conversation per call: the same id may stand in two.
 */
export function singleConversationOf(msgs: readonly StoredMessage[]): string {
  const ids = new Set(msgs.map((m) => m.conversationId));
  if (ids.size !== 1) {
    throw new Error(`saveMessagesIfAbsent takes one conversation per call, got ${ids.size}`);
  }
  return msgs[0].conversationId;
}
