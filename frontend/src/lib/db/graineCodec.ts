/**
 * Shared (de)serialisation for persisted Graine session rows, so IndexedDB and SQLite cannot
 * disagree about what a row is - the same split the outbox already uses.
 *
 * A row is:
 *  - clear columns (`sessionId`, `workspaceId`, `channelId`, `senderId`, `firstIndex`,
 *    `createdAt`, `sentCount`): everything needed to LIST, order, count and purge sessions without
 *    the device key, which is what makes a purge on leaving a community possible at all;
 *  - an encrypted blob holding the seed - the only secret in the row, so encrypting it with the
 *    device key puts it in exactly the same posture as a stored message - and, on a session this
 *    device minted, the frame that distributed it. The frame is not secret (an MLS ciphertext), it
 *    rides in the blob because that needs no column in either store and a backup carries it as is.
 *    A v2 session's endorsement and keys ride there too, for the same reason - and the session
 *    SECRET, on a session this device minted, is the one v2 field that has to be encrypted. So does
 *    a minted session's rotation anchor, whose epoch fingerprint is derived from an MLS secret.
 */

import { toBase64 } from '$lib/utils/hex';
import type {
  EncryptedGraineRow,
  GraineDistributionFrame,
  GraineWriteExpectation,
  GraineRotationAnchor,
  StoredGraineSession,
  StoredGraineV2,
} from './types';

/** Non-encrypted columns of a persisted Graine row. */
export interface GraineClearColumns {
  sessionId: string;
  workspaceId: string;
  channelId: string;
  senderId: string;
  firstIndex: number;
  createdAt: number;
  sentCount?: number;
  distributionEpoch?: number;
}

/** The clear columns of a session, ready to be written beside its encrypted seed. */
export function graineClearColumns(session: StoredGraineSession): GraineClearColumns {
  return {
    sessionId: session.sessionId,
    workspaceId: session.workspaceId,
    channelId: session.channelId,
    senderId: session.senderId,
    firstIndex: session.firstIndex,
    createdAt: session.createdAt,
    sentCount: session.sentCount,
    distributionEpoch: session.distributionEpoch,
  };
}

/**
 * A stored Graine row's IV as base64 - the identity of one seal, which a replacement of an
 * unreadable row is compared on (`GraineWriteExpectation`'s `unreadable`) - or null for a row that
 * carries none. ONE coercion for both backends and both sides of the comparison (the read that
 * names the seal, the write that checks it), so one row never reads as two seals: SQLite keeps the
 * base64 string, IndexedDB the bytes (or a string, on an imported row).
 */
export function sealedIvB64(iv: unknown): string | null {
  if (typeof iv === 'string') return iv.length > 0 ? iv : null;
  if (iv instanceof Uint8Array) return iv.length > 0 ? toBase64(iv) : null;
  if (iv instanceof ArrayBuffer) return iv.byteLength > 0 ? toBase64(new Uint8Array(iv)) : null;
  return null;
}

/**
 * A stored floor as a number, whatever the backend handed back: SQLite may answer a string or a
 * null, and `Number(null)` would be 0 by luck while `Number(undefined)` is NaN - a floor no
 * comparison ever matches. ONE coercion, used by the decoder and the write's judgement alike, so the
 * two cannot read one row as two floors.
 */
export function storedFirstIndex(value: unknown): number {
  return Number(value) || 0;
}

/**
 * Why a first save may not land on the row it met: always a reason, never null, since a row met IS
 * the refusal - typed so, for the SQLite statement that proves the conflict by returning that row.
 */
export function alreadyHeldRefusal(held: { firstIndex?: unknown }): string {
  return `the session is already held (floor ${storedFirstIndex(held.firstIndex)}) - another writer stored it since it was read`;
}

/**
 * Why a write of a received session may NOT land on the row the store holds now, or null when it
 * may - the one judgement both backends make inside the write's own transaction
 * ({@link GraineWriteExpectation}).
 *
 * A received session is written by read-modify-writes (`storeIncomingSeed`): its first save after a
 * read that found nothing, the replacement of a row it could not open, and each lower floor after a
 * read of the row. Another writer landing in between would be overwritten - a higher floor put back
 * over a lower one, or a purged row brought back - so the write lands only while the row is what the
 * caller read. `held` is the row's clear columns and IV as the backend returned them
 * (undefined: no row), coerced here so the two backends cannot disagree.
 */
export function graineWriteRefusal(
  expect: GraineWriteExpectation,
  held: { firstIndex?: unknown; sentCount?: unknown; iv?: unknown } | undefined
): string | null {
  if (expect.kind === 'absent') return held === undefined ? null : alreadyHeldRefusal(held);
  if (held === undefined) return 'the row is gone since it was read';
  if (expect.kind === 'unreadable') {
    return sealedIvB64(held.iv) === expect.ivWas ? null : 'the row was rewritten since it was read';
  }
  if (held.sentCount != null) return `the row now carries a sent count (${held.sentCount})`;
  const floor = storedFirstIndex(held.firstIndex);
  if (floor !== expect.floorWas) {
    return `its floor moved from ${expect.floorWas} to ${floor} since it was read`;
  }
  return null;
}

/** The payload that gets encrypted: the seed, the distribution frame when this device minted it, and v2's half. */
export function encodeGraineSensitive(session: StoredGraineSession): Record<string, unknown> {
  return {
    seedB64: session.seedB64,
    ...(session.distributionFrame ? { distributionFrame: session.distributionFrame } : {}),
    ...(session.v2 ? { v2: session.v2 } : {}),
    ...(session.rotationAnchor ? { rotationAnchor: session.rotationAnchor } : {}),
  };
}

/**
 * The rotation anchor out of a decrypted payload, or undefined for anything that is not a whole one
 * - an older row, which then rotates once. Half an anchor is no anchor: reuse rests on all of it.
 */
function anchorOf(payload: unknown): GraineRotationAnchor | undefined {
  const a = (payload as { rotationAnchor?: Partial<Record<keyof GraineRotationAnchor, unknown>> })
    ?.rotationAnchor;
  if (
    !a ||
    typeof a.runId !== 'string' ||
    typeof a.epochFingerprint !== 'string' ||
    typeof a.redistributed !== 'boolean'
  ) {
    return undefined;
  }
  return {
    runId: a.runId,
    epochFingerprint: a.epochFingerprint,
    redistributed: a.redistributed,
  };
}

/** The frame out of a decrypted payload, or undefined for anything that is not one - an older row. */
function frameOf(payload: unknown): GraineDistributionFrame | undefined {
  const f = (payload as { distributionFrame?: { groupId?: unknown; protoB64?: unknown } } | null)
    ?.distributionFrame;
  return f && typeof f.groupId === 'string' && typeof f.protoB64 === 'string'
    ? { groupId: f.groupId, protoB64: f.protoB64 }
    : undefined;
}

/**
 * The v2 half out of a decrypted payload, or undefined for a v1 row. All three public fields or none:
 * a half-read v2 block would be a session the reader treats as v2 with nothing to verify against.
 */
function v2Of(payload: unknown): StoredGraineV2 | undefined {
  const v = (payload as { v2?: Partial<Record<keyof StoredGraineV2, unknown>> } | null)?.v2;
  if (
    !v ||
    typeof v.minterDeviceId !== 'string' ||
    typeof v.signingPublicKeyB64 !== 'string' ||
    typeof v.endorsementB64 !== 'string'
  ) {
    return undefined;
  }
  return {
    minterDeviceId: v.minterDeviceId,
    signingPublicKeyB64: v.signingPublicKeyB64,
    endorsementB64: v.endorsementB64,
    ...(typeof v.signingSecretKeyB64 === 'string'
      ? { signingSecretKeyB64: v.signingSecretKeyB64 }
      : {}),
  };
}

/**
 * Rebuilds a session from its clear columns and its decrypted payload.
 *
 * Every numeric field is coerced, because SQLite hands back whatever the driver decided and a
 * `firstIndex` arriving as the string "0" would be truthy in one comparison and zero in the next.
 */
export function decodeGraineSession(
  row: GraineClearColumns,
  payload: unknown
): StoredGraineSession {
  const seed = (payload as { seedB64?: unknown } | null)?.seedB64;
  const sentCount = Number(row.sentCount);
  // A row written before the column existed has no epoch, and `Number(null)` is 0 - an epoch a
  // real group genuinely has. Absent has to stay absent, because "minted before we recorded the
  // roster" and "minted at epoch 0" are the same row only if this coercion says so.
  const distributionEpoch = row.distributionEpoch == null ? NaN : Number(row.distributionEpoch);
  return {
    sessionId: String(row.sessionId),
    workspaceId: String(row.workspaceId),
    channelId: String(row.channelId),
    senderId: String(row.senderId),
    firstIndex: storedFirstIndex(row.firstIndex),
    createdAt: Number(row.createdAt) || 0,
    sentCount: Number.isFinite(sentCount) ? sentCount : undefined,
    distributionEpoch: Number.isFinite(distributionEpoch) ? distributionEpoch : undefined,
    seedB64: typeof seed === 'string' ? seed : '',
    distributionFrame: frameOf(payload),
    v2: v2Of(payload),
    rotationAnchor: anchorOf(payload),
  };
}

/**
 * Newest session first, ties broken by id.
 *
 * Deterministic on purpose: two devices reading the same set must agree on which sessions the
 * bounded native mirror keeps, or the same push would decrypt on one phone and not on another.
 */
export function byNewestSession(a: StoredGraineSession, b: StoredGraineSession): number {
  return b.createdAt - a.createdAt || a.sessionId.localeCompare(b.sessionId);
}

/**
 * The backup row for a session whose seed is already encrypted.
 *
 * `iv` and `cipherText` stay binary here, exactly as a message row's do: the backup file is the
 * only place that serialises them, and it does it in ONE way for every kind of row.
 */
export function toEncryptedGraineRow(
  clear: GraineClearColumns,
  encrypted: { iv: Uint8Array; cipherText: Uint8Array }
): EncryptedGraineRow {
  return { ...clear, iv: encrypted.iv, cipherText: encrypted.cipherText };
}
