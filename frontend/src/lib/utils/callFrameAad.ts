/**
 * What every encrypted call frame is BOUND to, shared by the page and the E2E worker (2026-10-21).
 *
 * This module imports nothing: `workers/encryption.worker.ts` loads it, and a worker bundle must not
 * pull the page's modules (IndexedDB, MLS) behind it.
 *
 * WHY THE KIND IS AUTHENTICATED. Each direction of a call has its own key (`utils/callKeys.ts`), so
 * a frame cannot be reflected to its sender or read under another call. Within one direction both
 * kinds share that key, so the frame's kind is bound too: an audio frame offered to the video
 * receiver (or the reverse) does not authenticate. The VP8 clear header of a video frame
 * (`utils/callVideoFrame.ts`) stays bound as before, after the kind.
 *
 * WHY THE PAGE NAMES THE KIND. The worker used to read a frame's kind from its class NAME
 * (`RTCEncodedVideoFrame`), an engine detail. Now that the kind decides authentication, it comes
 * from the page, which knows the track, in each transform's options; a transform without one
 * forwards nothing.
 */

import type { CallMediaKind } from './callE2eReport';

/** Prefix of every frame's additional data: the wire format's version, then the frame's kind. */
export const CALL_FRAME_AAD_PREFIX = 'canari-call-v2|';

/**
 * The AES-GCM additional data of a frame: `canari-call-v2|<kind>` followed by the bytes the frame
 * keeps in clear (none for audio, the VP8 payload header for video). Unambiguous without a length:
 * both kinds are five characters, and the header's length is read from its own first byte.
 */
export function frameAad(kind: CallMediaKind, clearHeader: Uint8Array): Uint8Array<ArrayBuffer> {
  const label = new TextEncoder().encode(`${CALL_FRAME_AAD_PREFIX}${kind}`);
  const aad = new Uint8Array(label.byteLength + clearHeader.byteLength);
  aad.set(label, 0);
  aad.set(clearHeader, label.byteLength);
  return aad;
}

/** Bytes of a frame's IV that carry the KEY ID in a group call; the other 10 stay random. */
export const CALL_KEY_ID_BYTES = 2;

/** The largest key id: 16 bits, the width {@link CALL_KEY_ID_BYTES} gives it. */
export const CALL_KEY_ID_MAX = 0xffff;

/**
 * The key id of the call key derived at MLS epoch `epoch`: its low 16 bits. Every participant at
 * that epoch computes the same id, so a frame names its key by a fact all ends already hold and no
 * extra message is needed. The worker holds at most two keys per sender, so two epochs 65 536 apart
 * (never held together) are the only way for ids to meet, and a rollover onto the id already current
 * is refused loudly by the worker.
 */
export function callKeyId(epoch: number): number {
  return Number(BigInt.asUintN(16, BigInt(epoch)));
}

/**
 * Writes `keyId` into the first {@link CALL_KEY_ID_BYTES} bytes of a freshly drawn `iv` (big endian),
 * leaving the other 10 random. WHY THE IV: it is the one per-frame field that is already authenticated
 * (AES-GCM fails on any other IV), so a flipped id cannot select another key and open a frame, and
 * the frame keeps its length and layout - a client that does not read the id opens the frame
 * exactly as before when the keys agree. The nonce space stays 80 random bits per key and per sender.
 */
export function writeKeyId(iv: Uint8Array, keyId: number): void {
  iv[0] = (keyId >> 8) & 0xff;
  iv[1] = keyId & 0xff;
}

/** The key id a frame's IV names ({@link writeKeyId}). */
export function readKeyId(iv: Uint8Array): number {
  return (iv[0] << 8) | iv[1];
}

/** Narrows a track's `kind` to a call media kind, or `null` for anything else. */
export function callMediaKind(kind: unknown): CallMediaKind | null {
  return kind === 'audio' || kind === 'video' ? kind : null;
}

/** What the page hands each `RTCRtpScriptTransform`, read back by the worker. */
export interface CallTransformOptions {
  side: 'sender' | 'receiver';
  /** The track's kind, authenticated in every frame (see the module comment). */
  kind: CallMediaKind;
  /** The peer connection the transform belongs to (`CallService.transformEpoch`). */
  epoch: number;
  /**
   * A VIDEO transform's codec, set only when its transceiver was held to it (`preferVp8` succeeded
   * before the transform was made): the worker frames the transform's video on THIS, never on the
   * engine's frame metadata, which WebKit leaves empty (`utils/callVideoFrame.ts`, `framesAsVp8`).
   * Absent = not known: the worker fails closed and frames whole.
   */
  videoCodec?: string;
  /**
   * A GROUP call's RECEIVER transform: the user id (lowercased) of the participant whose frames it
   * carries, so the worker opens them with that sender's key (`utils/callKeys.ts`,
   * `deriveGroupCallKeys`). Absent on a 1:1 call and on every sender transform: the worker then uses
   * its one 1:1 receive key, or its one send key.
   */
  peer?: string;
}

/**
 * How many decrypt FAILURES of one receiver transform, with not one frame it decrypted, the worker
 * reports as `undecryptable`. A matching key opens the very first frame, and a receiver with the
 * wrong key fails every one (50 audio frames a second), so a working call never reaches this count
 * and a mismatched one reaches it in about two seconds. A count, not a clock.
 */
export const DECRYPT_MISMATCH_FAILURES = 100;
