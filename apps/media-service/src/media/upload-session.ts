/**
 * Pure helpers of the resumable upload SESSION (docs/wiki/services/media-streaming-upload.md): the
 * geometry of a blob cut into parts, and the keyless structural check of the `segmented-v1` header a
 * session declares at init. Nothing here touches the disk or the store.
 */
import { BadRequestException } from '@nestjs/common';

/**
 * THE HARD INVARIANT: no request body over 8 MiB, enforced here and not only by the client. The
 * school host's WAF drops bodies over 10 MiB; 8 MiB leaves room for the framing a proxy adds.
 */
export const PART_MAX_BYTES = 8 * 1024 * 1024;
/** A part below this is a client bug or an attempt to inflate the part count. */
export const PART_MIN_BYTES = 1024;
/** Bounds the sidecar and the per-session bookkeeping whatever `partBytes` is declared. */
export const MAX_PARTS = 4096;

/**
 * How long a session may be addressed after it is opened: `MEDIA_UPLOAD_SESSION_TTL_MS`, 24 h by
 * default, absolute. ONE reader, because two things depend on it agreeing: the session's own window
 * and how long media-service keeps the record that an owner was erased (`erased-owners.ts`).
 */
export function uploadSessionTtlMs(): number {
  const parsed = Number.parseInt(process.env.MEDIA_UPLOAD_SESSION_TTL_MS ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 24 * 60 * 60 * 1000;
}

/** The public, keyless prefix of a `segmented-v1` blob (frontend `mediaSegmented.ts`). */
export const SEGMENTED_HEADER_BYTES = 20;
const SEGMENTED_MAGIC = Buffer.from('CANARIM', 'ascii');
const SEGMENTED_VERSION = 1;
const SEGMENT_TAG_BYTES = 16;
/** A segment size no writer produces; refusing the absurd keeps `segmentCount` arithmetic honest. */
const SEGMENT_PLAINTEXT_MAX = 64 * 1024 * 1024;

/** What a session needs from the declared header: the size the blob must have. */
export interface DeclaredHeader {
  segmentPlaintextBytes: number;
  plaintextLength: number;
  /** The stored length implied by the header: header + plaintext + one tag per segment. */
  ciphertextLength: number;
}

/**
 * Parses the 20 header bytes (40 hex digits) a client declares at init. Keyless: it checks the shape
 * and derives the length, so a session cannot be opened for a blob the readers would refuse.
 */
export function parseDeclaredHeader(headerHex: unknown): { raw: Buffer; header: DeclaredHeader } {
  if (typeof headerHex !== 'string' || !/^[0-9a-f]{40}$/i.test(headerHex)) {
    throw new BadRequestException('header must be the 20 public header bytes as 40 hex digits');
  }
  const raw = Buffer.from(headerHex, 'hex');
  if (!raw.subarray(0, 7).equals(SEGMENTED_MAGIC)) {
    throw new BadRequestException('header: not a segmented-v1 blob (magic)');
  }
  if (raw[7] !== SEGMENTED_VERSION) {
    throw new BadRequestException('header: unsupported segmented version');
  }
  const segmentPlaintextBytes = raw.readUInt32BE(8);
  if (segmentPlaintextBytes < 1 || segmentPlaintextBytes > SEGMENT_PLAINTEXT_MAX) {
    throw new BadRequestException('header: implausible segment size');
  }
  const plaintextBig = raw.readBigUInt64BE(12);
  if (plaintextBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new BadRequestException('header: implausible plaintext length');
  }
  const plaintextLength = Number(plaintextBig);
  const segmentCount = Math.max(1, Math.ceil(plaintextLength / segmentPlaintextBytes));
  return {
    raw,
    header: {
      segmentPlaintextBytes,
      plaintextLength,
      ciphertextLength: SEGMENTED_HEADER_BYTES + plaintextLength + segmentCount * SEGMENT_TAG_BYTES,
    },
  };
}

/**
 * The encoding a session declares for a blob sealed as ONE AES-GCM block (frontend `mediaCrypto.ts`
 * `encryptMediaBuffer`): what a post PHOTO is, because the link preview (`post-preview.service.ts`)
 * and every reader before the segmented one read a photo that way. Absent means `segmented-v1`.
 */
export const SINGLE_BLOCK_ENCODING = 'single-block';

/** The AES-GCM tag a single-block blob ends with: its smallest possible size. */
const SINGLE_BLOCK_TAG_BYTES = 16;

/**
 * The keyless structural check of a session's declared blob, by its declared ENCODING - never by
 * guessing from the bytes:
 *  - absent or `segmented-v1`: the 20 header bytes must parse and imply exactly `totalBytes`;
 *  - `single-block`: no header may be sent (there is no public prefix to check at `complete`), and
 *    the blob must be longer than its tag.
 *
 * @returns the lowercase header to re-check at `complete`, or `null` for a single-block blob.
 */
export function declaredBlobShape(
  encoding: unknown,
  headerHex: unknown,
  totalBytes: number
): { headerHex: string | null } {
  if (encoding === SINGLE_BLOCK_ENCODING) {
    if (headerHex !== undefined && headerHex !== null) {
      throw new BadRequestException('a single-block session declares no header');
    }
    if (totalBytes <= SINGLE_BLOCK_TAG_BYTES) {
      throw new BadRequestException(
        `a single-block blob is longer than its ${SINGLE_BLOCK_TAG_BYTES}-byte tag`
      );
    }
    return { headerHex: null };
  }
  if (encoding !== undefined && encoding !== null && encoding !== 'segmented-v1') {
    throw new BadRequestException(`encoding must be segmented-v1 or ${SINGLE_BLOCK_ENCODING}`);
  }
  const { header } = parseDeclaredHeader(headerHex);
  if (header.ciphertextLength !== totalBytes) {
    throw new BadRequestException(
      `header declares ${header.ciphertextLength} stored bytes, totalBytes is ${totalBytes}`
    );
  }
  return { headerHex: (headerHex as string).toLowerCase() };
}

/** How many parts a blob of `totalBytes` is cut into. */
export function partCount(totalBytes: number, partBytes: number): number {
  return Math.ceil(totalBytes / partBytes);
}

/** The exact body length part `index` must carry: `partBytes`, or the remainder for the last. */
export function expectedPartLength(totalBytes: number, partBytes: number, index: number): number {
  const parts = partCount(totalBytes, partBytes);
  return index === parts - 1 ? totalBytes - (parts - 1) * partBytes : partBytes;
}

/**
 * When a session stops being served: its absolute window, or - while it is UNTOUCHED, no part ever
 * started and no `complete` - the short one, so an opener who never sends a byte holds neither a
 * daily-budget reservation nor staging room for a day. ONE function, read by the service and by
 * both session stores (and mirrored in SQL by the Postgres store's `expiredIds`).
 */
export function effectiveSessionExpiry(
  session: { completed?: unknown; touched: boolean; expiresAt: number; createdAt: number },
  emptyTtlMs: number
): number {
  if (session.completed || session.touched) return session.expiresAt;
  return Math.min(session.expiresAt, session.createdAt + emptyTtlMs);
}

/**
 * The `code` of the 409 that says ANOTHER replica is completing the session now: an answer the
 * client reads by this field, never by the message. It is retried later with the session kept (a
 * completion in flight on THIS replica is awaited instead and answers the memo's `mediaId`).
 * `UPLOAD_COMPLETING` in `frontend/src/lib/utils/mediaErrors.ts` is the other copy of this string.
 */
export const UPLOAD_COMPLETING = 'upload-completing';
