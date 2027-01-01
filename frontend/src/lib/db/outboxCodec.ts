import { fromBase64, toBase64 } from '$lib/utils/hex';
import { parseLinkPreviewRef } from '$lib/linkPreview/linkPreviewRef';
import type { NativeRefusal, OutboxBlobRef, OutboxEntry, ParkedCause } from './types';

// ---------------------------------------------------------------------------
// Shared (de)serialization for persisted outbox rows.
//
// An outbox row splits into:
//  - clear columns (id, conversationId, sentAt, kind, status, attempts, lastAttemptAt,
//    nextAttemptAt, serverErrors, unavailableAnswers, createdAt): authoritative for querying/sorting/re-keying without the PIN,
//    mirroring the StoredMessage convention (timestamp/conversationId stored in the clear).
//  - an encrypted blob: the sensitive payload { text, replyTo, media }. Binary media bytes are
//    base64-encoded so they survive JSON serialization inside encryptData/decryptData.
// ---------------------------------------------------------------------------

/**
 * The `conversation_id` of every `reel-take` row (reels-in-chat RC-13): a take belongs to no
 * conversation and no lane - its sends do. Never a group id (a UUID), so no lane, exit or owed-exit
 * read ever matches it.
 */
export const REEL_TAKE_QUEUE = 'reel-take';

/**
 * The `conversation_id` of a SENT-TAKE RECORD (RC-13): a take every send of which settled and one of
 * which went, kept to its expiry for "Supprimer partout". It is NOT queued work, so the queue read
 * ({@link IStorage.getOutboxQueue}) leaves it out - no flush decrypts it, drives it or counts it - and
 * `getReelTakeRecords` is its one reader.
 */
export const REEL_TAKE_RECORDS = 'reel-take-sent';

/**
 * Whether rows of `kind` may own an attachment blob: a `media` row (an ordinary attachment) and a
 * `reel-take` (the take's raw then prepared file). The ONE list both stores read when they delete a
 * row, so a take's slots go with it.
 */
export function outboxKindHoldsBlob(kind: string | undefined): boolean {
  return kind === 'media' || kind === 'reel-take';
}

/** Non-encrypted columns of a persisted outbox row. */
export interface OutboxClearColumns {
  id: string;
  conversationId: string;
  sentAt: number;
  kind: OutboxEntry['kind'];
  status: OutboxEntry['status'];
  attempts: number;
  lastAttemptAt?: number;
  nextAttemptAt?: number;
  serverErrors?: number;
  unavailableAnswers?: number;
  createdAt: number;
}

/**
 * The payload of a queued row could not be decrypted or parsed. Typed so the outbox can tell a row
 * this device will NEVER read (a key that no longer matches, a damaged blob) from an absent one,
 * without matching a message.
 */
export class OutboxPayloadUnreadableError extends Error {
  readonly entryId: string;
  constructor(entryId: string, cause: unknown) {
    super(`outbox payload of ${entryId} is unreadable`, { cause });
    this.name = 'OutboxPayloadUnreadableError';
    this.entryId = entryId;
  }
}

/** Decode a base64 string back to a Uint8Array; returns an empty array on failure. */
function base64ToUint8(val: unknown): Uint8Array {
  if (typeof val !== 'string') return new Uint8Array(0);
  try {
    return fromBase64(val);
  } catch {
    return new Uint8Array(0);
  }
}

/** Extract the clear (non-encrypted) columns from an entry. */
export function outboxClearColumns(entry: OutboxEntry): OutboxClearColumns {
  return {
    id: entry.id,
    conversationId: entry.conversationId,
    sentAt: entry.sentAt,
    kind: entry.kind,
    status: entry.status,
    attempts: entry.attempts,
    lastAttemptAt: entry.lastAttemptAt,
    nextAttemptAt: entry.nextAttemptAt,
    serverErrors: entry.serverErrors,
    unavailableAnswers: entry.unavailableAnswers,
    createdAt: entry.createdAt,
  };
}

/**
 * Build the sensitive payload object to encrypt. THE FILE BYTES ARE NEVER IN IT: a queued attachment
 * lives in the blob store ({@link ./outboxBlob}), and the payload keeps only `media.blob.keyB64`, so
 * a row stays under ~1 KB however large the file is.
 *
 * `written` names the blob (key and slot) the storage layer has JUST committed for this entry. Without
 * one, an existing `media.blob` reference is carried over unless the file has been uploaded
 * (`uploadedRef`): from then on nothing reads the bytes, and the reference is dropped so the
 * caller can delete the blob. Rows written before this format held the bytes inline as
 * `fileBytesB64`; they are still READ ({@link decodeOutboxEntry}) and never written again.
 */
export function encodeOutboxSensitive(
  entry: OutboxEntry,
  written?: OutboxBlobRef
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (entry.text !== undefined) payload.text = entry.text;
  if (entry.replyTo) payload.replyTo = entry.replyTo;
  if (entry.forwarded) payload.forwarded = true;
  if (entry.linkPreview) payload.linkPreview = entry.linkPreview;
  if (entry.media) {
    const { fileBytes: _bytes, blob, ...rest } = entry.media;
    const keep = written ? { blob: written } : blob && !rest.uploadedRef ? { blob } : {};
    payload.media = { ...rest, ...keep };
  }
  if (entry.controlProto && entry.controlProto.length > 0) {
    payload.controlProtoB64 = toBase64(entry.controlProto);
  }
  if (entry.take) payload.take = entry.take;
  if (entry.adoptedFromMirror) payload.adoptedFromMirror = true;
  if (entry.nativeRefusal) payload.nativeRefusal = entry.nativeRefusal;
  if (entry.parkedCause) payload.parkedCause = entry.parkedCause;
  return payload;
}

const NATIVE_REFUSALS: ReadonlySet<unknown> = new Set<NativeRefusal>([
  'refused',
  'not_encryptable',
  'unrecorded',
  'conversation_deleted',
]);

/**
 * The value read as a {@link NativeRefusal} when it is one of the causes, `undefined` otherwise - the
 * ONE allowlist both the payload decoder and the mirror adoption read a cause through.
 */
export function asNativeRefusal(value: unknown): NativeRefusal | undefined {
  return NATIVE_REFUSALS.has(value) ? (value as NativeRefusal) : undefined;
}

/** `{ nativeRefusal }` when `value` is a cause, `{}` otherwise: an absent field stays absent. */
function nativeRefusalField(value: unknown): { nativeRefusal?: NativeRefusal } {
  const cause = asNativeRefusal(value);
  return cause ? { nativeRefusal: cause } : {};
}

/** `{ parkedCause }` when `value` is one of the causes, `{}` otherwise: an absent field stays absent. */
function parkedCauseField(value: unknown): { parkedCause?: ParkedCause } {
  return value === 'server_error' || value === 'not_now' ? { parkedCause: value } : {};
}

/**
 * Reconstruct an {@link OutboxEntry} from its clear columns and decrypted payload. With no payload
 * (`undefined`) the entry carries its scheduling columns only: that is what a queue READ returns for
 * a media row, whose payload is the whole file.
 */
export function decodeOutboxEntry(clear: OutboxClearColumns, payload?: any): OutboxEntry {
  let media: OutboxEntry['media'];
  if (payload?.media) {
    // `fileBytesB64` is the pre-blob inline format, read lazily here so a row queued by an older
    // build is still sent; a `blob` reference is left for the storage layer to resolve.
    const { fileBytesB64, ...rest } = payload.media;
    media = {
      ...rest,
      ...(typeof fileBytesB64 === 'string' ? { fileBytes: base64ToUint8(fileBytesB64) } : {}),
    };
  }
  return {
    id: clear.id,
    conversationId: clear.conversationId,
    sentAt: clear.sentAt,
    kind: clear.kind,
    status: clear.status,
    attempts: clear.attempts,
    lastAttemptAt: clear.lastAttemptAt,
    nextAttemptAt: clear.nextAttemptAt,
    serverErrors: clear.serverErrors,
    unavailableAnswers: clear.unavailableAnswers,
    createdAt: clear.createdAt,
    text: typeof payload?.text === 'string' ? payload.text : undefined,
    replyTo: payload?.replyTo,
    ...(payload?.forwarded === true ? { forwarded: true as const } : {}),
    ...(parseLinkPreviewRef(payload?.linkPreview)
      ? { linkPreview: parseLinkPreviewRef(payload?.linkPreview) }
      : {}),
    media,
    controlProto:
      typeof payload?.controlProtoB64 === 'string'
        ? base64ToUint8(payload.controlProtoB64)
        : undefined,
    ...(payload?.take && Array.isArray(payload.take.sends) ? { take: payload.take } : {}),
    ...(payload?.adoptedFromMirror === true ? { adoptedFromMirror: true as const } : {}),
    ...nativeRefusalField(payload?.nativeRefusal),
    ...parkedCauseField(payload?.parkedCause),
  };
}

/**
 * The clear scheduling columns a store may update in place. ONE list, read by both stores, so a
 * column added here cannot be written by one and silently dropped by the other.
 */
export const OUTBOX_CLEAR_PATCH_KEYS = [
  'status',
  'attempts',
  'lastAttemptAt',
  'nextAttemptAt',
  'serverErrors',
  'unavailableAnswers',
] as const;

/**
 * True when a patch touches ONLY the clear scheduling columns ({@link OUTBOX_CLEAR_PATCH_KEYS}), so a
 * store can update them in place without decoding or re-encrypting the payload - which for a media
 * entry holds the whole file.
 *
 * An `undefined` CLEAR column is no change (the in-place update keeps it); an `undefined` PAYLOAD
 * field is a removal (`{ nativeRefusal: undefined }` beside a count reset), which only the
 * rewrite can make - so it makes the patch a payload one.
 */
export function isOutboxClearPatch(patch: Partial<OutboxEntry>): boolean {
  const clear = OUTBOX_CLEAR_PATCH_KEYS as readonly string[];
  const keys = Object.keys(patch).filter(
    (k) => (patch as Record<string, unknown>)[k] !== undefined || !clear.includes(k)
  );
  return (
    keys.length > 0 && keys.every((k) => (OUTBOX_CLEAR_PATCH_KEYS as readonly string[]).includes(k))
  );
}

/** Apply a partial patch to an entry, returning a new merged entry. */
export function mergeOutboxEntry(entry: OutboxEntry, patch: Partial<OutboxEntry>): OutboxEntry {
  const merged = { ...entry, ...patch };
  if (patch.media) merged.media = { ...entry.media, ...patch.media } as OutboxEntry['media'];
  return merged;
}
