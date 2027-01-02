/**
 * media.ts - Client-side media encryption / upload / download
 *
 * Security model
 * ──────────────
 * The media service stores ONLY opaque ciphertext blobs.  The decryption key
 * is never sent to or stored on the server.  Instead it is embedded inside the
 * MLS-encrypted application message, so:
 *
 *  - Only group members can decrypt the content.
 *  - The key inherits MLS forward secrecy and group membership control.
 *  - Key rotation is handled naturally by MLS epoch changes.
 *  - Works identically for 1-to-1 chats (2-member group) and multi-party groups.
 *
 * Encryption scheme: AES-256-GCM (via SubtleCrypto - no extra dependency)
 *   - 256-bit random CEK (Content Encryption Key) per file
 *   - 96-bit random IV per file
 *   - Authentication tag is appended by SubtleCrypto automatically (16 bytes)
 *
 * Wire format embedded in the MLS message (JSON string):
 * {
 *   "type":     "image" | "video" | "file",
 *   "mediaId":  string,          // opaque server-side id
 *   "key":      string,          // hex-encoded 32-byte CEK
 *   "iv":       string,          // hex-encoded 12-byte IV
 *   "mimeType": string,
 *   "size":     number,          // original (plaintext) file size in bytes
 *   "fileName": string | undefined,
 *   "voiceNote": true | undefined, // recorded here, not picked from disk
 *   "encoding": "segmented-v1" | undefined // absent = ONE AES-GCM block (mediaSegmented.ts)
 * }
 *
 * Messages that do NOT match this shape are treated as plain text (backward compat).
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type MediaType = 'image' | 'video' | 'audio' | 'file';

/**
 * Which retention the media service applies to an uploaded object. The server stores ciphertext
 * and has no way to tell surfaces apart, which is why the caller says so.
 *
 * The media service's idle sweep is an ALLOWLIST: it deletes `'ephemeral'` and nothing else.
 * - `'ephemeral'` - chat and channel media, deleted once nobody has opened them for the window.
 * - `'archive'` - the feed (a post, a post comment, an avatar): a permanent row cites the object.
 * - `'association'` - an association's vault document: kept for ever, and it survives the
 *   uploader's account deletion because it belongs to the association.
 * - `'reel'` - a CanaReels video: kept by the idle sweep, deleted with its reel 30 days after
 *   publication by social-service's reel worker, which claims the blob at publication
 *   ([reels (server)](docs/wiki/services/reels.md)). Set by that claim; this client no longer
 *   uploads it (a client older than `'reel-pending'` still does).
 * - `'reel-pending'` - what a feed reel is UPLOADED as: deleted by AGE a day after upload unless
 *   the post's claim promotes it to `'reel'` first, so a publish that fails after its upload
 *   leaves nothing behind ([media-service](docs/wiki/services/media-service.md)).
 * - `'poster-pending'` - what a booking space's POSTER is UPLOADED as, and nothing else is: deleted by
 *   AGE unless the space's save claims it, which binds it to that one space. So a poster is never an
 *   object another surface shows, and removing it can never send a post's image to the sweep
 *   ([bookings-chantier](docs/wiki/bookings-chantier.md)).
 * - `'calendar-sheet-pending'` - what the month calendar editor UPLOADS (a month's photo, a published
 *   PDF or PNG), and nothing else does: the same rules as a poster - deleted by AGE unless the
 *   month's save or publication claims it, which binds it to that one space
 *   ([calendar](docs/wiki/frontend/modules/calendar.md)).
 * - `'chat-reel'` - a CanaReel sent in a conversation: deleted by AGE, 30 days after upload, and
 *   counted against the member's 500 MB a day. Naming it can only SHORTEN an object's life, which
 *   is why the client may set it ([media-service](docs/wiki/services/media-service.md)).
 *
 * An object with no class is KEPT. It used to be the other way round, and an association vault
 * document - uploaded with no class - was swept on production in 2026-09.
 *
 * `'form-file'` IS DELIBERATELY ABSENT: a form answer's file is PLAINTEXT a manager reads, so only
 * social-service may store one (`POST /media/internal/form-file`), and every client route refuses
 * the class with a 400. A client never names it ([media-service](docs/wiki/services/media-service.md)).
 */
/**
 * How media-service answered a chat hold on an adopted upload (RC-13, {@link MediaService.holdChatReel}):
 * held, refused for good (the take uploads its own), over today's chat-reel budget (a verdict: the
 * take's sends fail for good), or no answer (asked again).
 */
export type ChatReelHoldAnswer = 'held' | 'refused' | 'over-budget' | 'unanswered';

export type MediaRetentionClass =
  | 'ephemeral'
  | 'archive'
  | 'association'
  | 'reel'
  | 'reel-pending'
  | 'poster-pending'
  | 'calendar-sheet-pending'
  | 'chat-reel';

export interface MediaRef {
  type: MediaType;
  /** Opaque identifier returned by the media service upload endpoint. */
  mediaId: string;
  /** Hex-encoded 32-byte AES-256-GCM Content Encryption Key. */
  key: string;
  /** Hex-encoded 12-byte IV / nonce. */
  iv: string;
  mimeType: string;
  /** Plaintext file size in bytes (for progress / display). */
  size: number;
  fileName?: string;
  /** Display width in px (after compression), used to reserve layout before decrypt. */
  width?: number;
  /** Display height in px (after compression), used to reserve layout before decrypt. */
  height?: number;
  /**
   * A ThumbHash of the picture, base64 (`MediaMsg.placeholder`), painted in the reserved box while
   * the blob downloads. Made by the SENDER (`mediaPlaceholder.ts`): the server holds ciphertext and
   * can make no preview. Absent on every ref before 2026-10-02 and on non-visual media.
   */
  placeholder?: string;
  /**
   * Recorded by the composer's microphone rather than picked from disk.
   *
   * **DECLARED BY THE SENDER, BECAUSE NOTHING DOWNSTREAM CAN TELL.** A voice note and an imported
   * `.m4a` are the same bytes with the same mime type; the recorder's `vocal_<ts>` file name is a
   * distinction carried in prose, and `isAudioFile` in `ChatComposer` already refuses to read it
   * for exactly that reason. `type` stays `'audio'` either way - this says how the audio was
   * produced, not what it is.
   *
   * Absent on every message sent before 2026-09-17, and absent is NOT "imported": it is unknown,
   * and those messages keep the behaviour they have always had.
   */
  voiceNote?: boolean;
  /**
   * How the blob is sealed, DECLARED BY THE WRITER because the bytes cannot say it unambiguously.
   *
   * Absent: ONE AES-GCM operation under `iv`, the format of every ref written before CanaReels R2,
   * readable for ever. `'segmented-v1'`: the STREAM construction of `mediaSegmented.ts`, which a
   * reader can decrypt and play segment by segment. The reader is chosen from this field before a
   * byte is read, never by trying one format and then the other. Any OTHER value was written by a
   * newer client and is refused by the reader rather than guessed at, which is why the type is a
   * string and not just the one value this client writes.
   */
  encoding?: string;
  /**
   * What the media is FOR, DECLARED BY THE SENDER (`MediaMsg.intent`): `'reel-message'` is a CanaReel
   * sent in a conversation - drawn as a tile and played in the reel viewer, never as a chat video.
   * Absent is an ordinary attachment, and so is any proto value this client does not know: a newer
   * intent must degrade to "a video", never to an error
   * ([reels-in-chat](docs/wiki/frontend/modules/reels-in-chat.md)).
   */
  intent?: MediaIntent;
  /** Declared length in milliseconds (`MediaMsg.duration_ms`), drawn on the tile before a fetch. */
  durationMs?: number;
  /**
   * When the blob is expected to be gone, epoch milliseconds (`MediaMsg.expires_at_ms`). A DISPLAY
   * HINT that lets the tile draw its tombstone without a request: the server's clock is the
   * authority and a 410 is the truth.
   */
  expiresAtMs?: number;
  /**
   * A video's or a voice note's sound as its AUTHOR'S DEVICE measured it at send (`loudnessMeter.ts`:
   * BS.1770 integrated LUFS and sample peak, `MediaMsg.loudness`, a post's media JSON): what a
   * reader's player normalises to (`loudnessPlayback.ts`, owner 2026-11-11; voice notes through
   * `recordingLoudness.ts`, 2026-11-12). The file itself is never altered. Absent on everything
   * sent before it, on a silent one and on a live replay: those play exactly as they always did. An
   * older client ignores it and plays the media as it is.
   */
  loudness?: MediaLoudness;
  /**
   * The send this media belongs to, when one gesture sent several photos or videos together
   * (`MediaMsg.batch_id`, `batch_count`): the thread draws the members of one batch as ONE stack. Absent
   * is a media sent alone, as is a batch of fewer than 2. An older client ignores it and shows each
   * media as its own item ([media batch stack](docs/wiki/frontend/modules/media-batch-stack.md)).
   */
  batchId?: string;
  /** How many media the send held, with {@link MediaRef.batchId}. */
  batchCount?: number;
}

/** The intents a client can name; see {@link MediaRef.intent}. */
export type MediaIntent = 'reel-message';

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface CompressedImage {
  file: File;
  width: number;
  height: number;
  /** True when the file was re-encoded from the picked one (a pass-through, a GIF, is not). */
  reencoded?: boolean;
}

/** File staged for send with optional display dimensions (images). */
export interface PendingMediaFile {
  file: File;
  width?: number;
  height?: number;
  /** See {@link MediaRef.placeholder}. */
  placeholder?: string;
  /**
   * A photo's picked bytes, kept ONLY when the default chat preset changed them (or HD is on), so
   * the composer HD toggle re-encodes from the original, never from an already shrunk copy.
   */
  source?: File;
  /** The preset `file` was encoded at (true: HD), so a switch change re-encodes only what differs. */
  hd?: boolean;
  /** Set only by the voice recorder's own send path - see {@link MediaRef.voiceNote}. */
  voiceNote?: boolean;
  /**
   * A prepared video's length in whole ms, measured by its preparation and DECLARED with the
   * message (`MediaRef.durationMs`, `MediaMsg.duration_ms`): a reader's player knows it before a
   * byte arrives, and a stream can be sought in before it is whole (owner, 2026-11-10).
   */
  durationMs?: number;
  /** A prepared video's or a recording's measured sound - see {@link MediaRef.loudness}. */
  loudness?: MediaLoudness;
}

/** Per-context presets - higher quality, less aggressive resize. */
export const IMAGE_COMPRESS_PRESETS = {
  // 1600 px at 0.85 by default since 2026-11-29 (owner), like WhatsApp and Signal and like `post`;
  // `chatHd` is what the composer HD toggle keeps (the former `chat`). Sizes: wiki chat-photo-size.
  chat: { maxWidth: 1600, maxHeight: 1600, quality: 0.85 },
  chatHd: { maxWidth: 2560, maxHeight: 2560, quality: 0.92 },
  // 1600 px at 0.85 since 2026-11-06 (owner): a post photo at 2048 px / 0.92 measured 436 KB, about
  // 10 s on slow 3G. The new size is read again on the next pre-release.
  post: { maxWidth: 1600, maxHeight: 1600, quality: 0.85 },
  comment: { maxWidth: 1280, maxHeight: 1280, quality: 0.9 },
} as const;

/** One image preset: the box a photo is fitted in and its WebP quality. */
export interface ImageCompressPreset {
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly quality: number;
}

/** The chat preset for a send: the default, or the large format when its HD toggle is on. */
export function chatPhotoPreset(hd: boolean): ImageCompressPreset {
  return hd ? IMAGE_COMPRESS_PRESETS.chatHd : IMAGE_COMPRESS_PRESETS.chat;
}

/** A WebP at most this fraction of the original is accepted without also trying a JPEG. */
const MIN_SIZE_SAVINGS_RATIO = 0.85;

import { encryptMediaBuffer } from '$lib/mediaCrypto';
import { canvasToBlob } from '$lib/utils/canvasBlob';
import {
  IMAGE_SNIFF_BYTES,
  ImageNotCleanableError,
  isAnimatedWebp,
  scanPng,
  sniffImageFormat,
  webpMayHaveAlpha,
} from '$lib/utils/imageFormat';
import { cleanApng, cleanWebp } from '$lib/utils/animatedImageClean';
import { cleanGif } from '$lib/utils/gifClean';
import {
  SEGMENTED_MEDIA_ENCODING,
  SEGMENT_TAG_BYTES,
  SEGMENTED_MEDIA_WRITER_ENABLED,
  encryptSegmentedMedia,
  segmentedCiphertextLength,
  writesSegmented,
} from '$lib/mediaSegmented';
import { getToken, refresh, SessionExpiredError } from '$lib/stores/auth';
import { sendRenewingOn401 } from '$lib/utils/renewOn401';
import {
  isOverBudgetBody,
  refusalCodeOf,
  UPLOAD_COMPLETING,
  uploadRefusalFrom,
} from '$lib/utils/mediaErrors';
import { responseOrigin } from '$lib/utils/apiRefusal';
import type { ReleaseAnswer } from '$lib/utils/chat/uploadReleaseMarks';
import { assertAnsweredByApi, readApiJson } from '$lib/utils/apiJson';
import {
  assertWithinRequestBudget,
  GATEWAY_MAX_BODY_BYTES,
  MEDIA_REQUEST_BODY_BUDGET_BYTES,
  requestBodyBytes,
} from '$lib/utils/mediaRequestLimits';
import { prepareVideoForUpload, type PrepareVideoOptions } from '$lib/video/prepareVideoForUpload';
import type { MediaLoudness } from '$lib/video/loudnessMeter';
import { reencodedMediaName } from '$lib/utils/reencodedMediaName';
import {
  acquireDecryptedMediaBlobUrl,
  acquireRawMediaBlobUrl,
  isMediaHeldLocally,
} from '$lib/utils/mediaBlobCache';
import { mediaUrl } from '$lib/utils/apiUrl';
import type { GateLane } from '$lib/utils/requestGate';
import {
  DEFAULT_UPLOAD_IDLE_MS,
  UploadAbortedError,
  xhrUpload,
  type XhrUploadOptions,
  type UploadProgress,
} from '$lib/utils/uploadXhr';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { fetchWithAnswerDeadline } from '$lib/utils/uploadDeadline';
import { trackRequestOutcome } from '$lib/utils/trackedFetch';
import {
  releaseUploadSession,
  uploadResumable,
  type ResumableBlobEncoding,
  type ResumableUploadPort,
  type ResumableUploadState,
} from '$lib/utils/resumableUpload';
import { awayUpload } from '$lib/utils/awayUpload';
import { appendLog } from '$lib/utils/sessionLog';

/** The ref's `type`, from the MIME type the file was uploaded under. */
export function mediaTypeOf(mimeType: string): MediaType {
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('audio/')) return 'audio';
  return 'file';
}

/**
 * HOW A QUEUED CHAT ATTACHMENT LEAVES (2026-11-16, the iPhone's 13 MB send that restarted at half):
 * `null` when its blob fits ONE request body ({@link MEDIA_REQUEST_BODY_BUDGET_BYTES}) and keeps the
 * single POST it always took; otherwise the blob format of a RESUMABLE SESSION - the format
 * `encryptAndUpload` would have written, so a reader sees the same bytes either way (a photo's push
 * thumbnail depends on the single-block FORMAT, which both routes write, not on the route).
 * `SEGMENT_TAG_BYTES` is the AES-GCM tag, the same 16 bytes a single block carries. The legacy chunk route it replaces for these files opened a fresh
 * uploadId per attempt: any cut, stall or kill sent the whole file again from byte 0.
 */
export function resumableEncodingFor(
  plaintextBytes: number,
  mimeType: string
): ResumableBlobEncoding | null {
  const segmented = writesSegmented(mimeType);
  const blobBytes = segmented
    ? segmentedCiphertextLength(plaintextBytes)
    : plaintextBytes + SEGMENT_TAG_BYTES;
  if (blobBytes <= MEDIA_REQUEST_BODY_BUDGET_BYTES) return null;
  return segmented ? SEGMENTED_MEDIA_ENCODING : 'single-block';
}

/** How many times `complete` is asked for ONE uploadId when its answer is lost. */
const COMPLETE_ATTEMPTS = 3;

/**
 * The pause before the Nth re-ask is `N * COMPLETE_BACKOFF_STEP_MS` (2 s, then 4 s): a function of
 * the attempt COUNTER, so it is deterministic and bounded by {@link COMPLETE_ATTEMPTS}. Without it
 * the re-asks fire back to back against a server that just failed to answer, which is the moment a
 * restart or an overload most needs room.
 */
const COMPLETE_BACKOFF_STEP_MS = 2_000;

/** Waits `ms` between two attempts; injectable so a test asserts the schedule without a clock. */
export type ReaskPause = (ms: number, signal?: AbortSignal) => Promise<void>;

/** The real pause: a timer a cancel interrupts at once (rejecting as an {@link UploadAbortedError}). */
const pauseUnlessAborted: ReaskPause = (ms, signal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new UploadAbortedError(signal.reason));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new UploadAbortedError(signal?.reason));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * `fetch` for an UPLOAD: one 401 renews the access token and repeats the request ONCE.
 *
 * `authToken` is handed in by the caller, taken before an encryption that can last long enough for
 * a 15-minute token to expire, so a 401 here usually means "stale copy", not "no session" - and a
 * web client that read it as the second used to end up signed out (9 `POST /api/media/upload` 401
 * in 30 h of production, each followed by a logout and a sign-in). Only a 401 AFTER a refresh may
 * end the session, and `refresh()` is single-flight, so a burst of uploads shares ONE renewal. The
 * rule is the one every bearer request obeys, `sendRenewingOn401` (`renewOn401.ts`).
 *
 * Throws what `refresh()` throws (dead cookie, refused, unreachable) unchanged, and
 * `SessionExpiredError` when a freshly minted token is refused too. Any other status is returned
 * for the caller to type as a `MediaUploadError`. The bodies (`FormData`, `Blob`) are re-readable,
 * so the retry resends the same bytes.
 *
 * @param url       Absolute upload URL.
 * @param build     Builds the request init for a token (headers + body).
 * @param authToken The token the caller holds.
 * @param transport When given, the request goes through {@link xhrUpload} instead of `fetch`, which
 *                  is the only way to see its progress, cancel it and bound it by silence. The 401
 *                  retry is the same on both, and a retry reports its progress from zero again.
 *
 * Exported for the other body-carrying upload that is not media's: a form answer's file
 * (`forms/api.ts`), which needs the same progress, cancel, gateway budget and 401 renewal.
 */
export async function fetchUpload(
  url: string,
  build: (token: string) => RequestInit,
  authToken: string,
  transport?: XhrUploadOptions
): Promise<Response> {
  const where = url.replace(/^https?:\/\/[^/]+/, '');
  const send = (token: string): Promise<Response> => {
    const init = build(token);
    // A BODY THE HOST'S WAF WOULD DROP IS NEVER SENT: it answers a 403 HTML page after the whole
    // body has left, which used to read as a failure to retry for ever. Reaching this line means a
    // caller built a request that does not respect the budget - a defect of ours, said loudly.
    const bytes = requestBodyBytes(init.body);
    if (bytes > GATEWAY_MAX_BODY_BYTES) {
      throw new Error(
        `[media] refusing to send ${bytes} body bytes to ${where}: over the ${GATEWAY_MAX_BODY_BYTES}-byte gateway limit`
      );
    }
    // COUNTED BY THE CONNECTIVITY STORE like every other request (`trackRequestOutcome`): a link
    // lost mid-upload marks the server unreachable, so what is owed to the reconnect is owed.
    return trackRequestOutcome(init.method ?? 'POST', url, bytes, () =>
      transport
        ? xhrUpload(
            url,
            {
              method: init.method,
              headers: init.headers as Record<string, string> | undefined,
              body: init.body as FormData | Blob | string | null | undefined,
            },
            transport
          )
        : fetchWithAnswerDeadline(url, init)
    );
  };
  return sendRenewingOn401(send, authToken, {
    tokenNow: () => getToken(),
    renew: () => refresh(),
    refusedRenewed: () => new SessionExpiredError(),
    where,
  });
}

/**
 * Compress an image file using canvas.
 *
 * @param file The original image file
 * @param maxWidth Maximum width (default: 2560)
 * @param maxHeight Maximum height (default: 2560)
 * @param quality WebP quality 0-1 (default: 0.92)
 * @returns Compressed file (or original) with final display dimensions
 */
async function readImageDimensions(file: File): Promise<ImageDimensions | null> {
  if (!file.type.startsWith('image/')) return null;

  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const width = img.naturalWidth;
      const height = img.naturalHeight;
      if (width > 0 && height > 0) resolve({ width, height });
      else resolve(null);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(null);
    };
    img.src = objectUrl;
  });
}

/**
 * What a post uploads for one picked file, and the size it is drawn at: a picture compressed with
 * the `post` preset and its final size, a video RE-ENCODED on the device (`prepareVideoForUpload`,
 * decision C3) with its frame size, anything else as it is with no size. One implementation for
 * the composer and the editor, which each carried a copy that knew only pictures.
 *
 * WHY A POST RECORDS A VIDEO'S SIZE (Mi 9T, 2026-09-29): only images carried `width`/`height`, so
 * the feed reserved every video at the default 4:3 and drew a phone's vertical clip as a narrow
 * strip with a grey band under it. The size now comes from the encoder's own output, rotation
 * already applied.
 *
 * A video also reports its prepared LENGTH (`durationMs`): the publish queue reads it with the frame
 * to decide whether the post is a CanaReel (owner, 2026-11-09, `reels/reelRule.ts`), and its
 * measured LOUDNESS (`MediaRef.loudness`), which the post's media carries to every reader's player.
 *
 * @param video The bounds, progress and cancel for a video; ignored for anything else.
 * @throws {VideoPrepareError} when a video cannot be prepared - typed, so the screen names why.
 */
export async function preparePostMedia(
  file: File,
  video: PrepareVideoOptions = {}
): Promise<{ file: File; dims?: ImageDimensions; durationMs?: number; loudness?: MediaLoudness }> {
  if (await looksLikeImage(file)) {
    const { maxWidth, maxHeight, quality } = IMAGE_COMPRESS_PRESETS.post;
    const compressed = await compressImage(file, maxWidth, maxHeight, quality);
    return { file: compressed.file, dims: { width: compressed.width, height: compressed.height } };
  }
  if (await looksLikeVideo(file)) {
    const prepared = await prepareVideoForUpload(file, video);
    return {
      file: prepared.file,
      dims: { width: prepared.width, height: prepared.height },
      durationMs: Math.round(prepared.durationSeconds * 1000),
      ...(prepared.loudness ? { loudness: prepared.loudness } : {}),
    };
  }
  return { file };
}

/** `length` bytes of `file` from `at`, for walking a PNG's chunks. */
async function sliceOf(file: File, at: number, length: number): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(at, at + length).arrayBuffer());
}

/** A PNG source stays a PNG unless it is more than this many times larger than its JPEG encode. */
const PNG_VS_JPEG_RATIO = 3;

/**
 * Whether any pixel of the decoded canvas is not fully opaque. Looked at only for a format that does
 * not declare its transparency; when the pixels cannot be read, the answer is "yes" (JPEG skipped).
 */
function hasTransparentPixel(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): boolean {
  try {
    const { data } = ctx.getImageData(0, 0, width, height);
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
    return false;
  } catch (error) {
    console.debug('[media] transparency could not be read, assuming some:', error);
    return true;
  }
}

/** The first bytes of `file`, for {@link sniffImageFormat}. */
async function headOf(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(0, IMAGE_SNIFF_BYTES).arrayBuffer());
}

/**
 * Whether `file` is a picture BY ITS BYTES, whatever its label says (a picker may give none, or
 * `application/octet-stream`): callers gate on this, never on `file.type`, before preparing a file.
 */
export async function looksLikeImage(file: File): Promise<boolean> {
  // A label that CLAIMS a picture the sniff does not know (JPEG XL, ICO, JPEG 2000, PSD) is still
  // prepared as one: the canvas tries it and refuses on failure, it is never sent as it is.
  return file.type.startsWith('image/') || sniffImageFormat(await headOf(file)) !== 'unknown';
}

/**
 * Whether `file` is a video BY ITS BYTES when its label does not say (owner, 2026-11-29; principle
 * 1): an Android picker hands a gallery clip over typed `''` or `application/octet-stream`, and a
 * video that is not routed to `prepareVideoForUpload` leaves as it was picked - its GPS atom with it.
 *
 * A `video/*` label is believed. An EMPTY or `application/octet-stream` label is sniffed: an ISO
 * BMFF `ftyp` that is neither a still picture (HEIC, AVIF: {@link sniffImageFormat}) nor an audio-only
 * brand (`M4A `, `M4B `, `M4P `), a Matroska/WebM EBML header, or a RIFF `AVI `. Any other label
 * (an `audio/*` voice note, a PDF) is what it says.
 */
export async function looksLikeVideo(file: File): Promise<boolean> {
  if (file.type.startsWith('video/')) return true;
  if (file.type !== '' && file.type !== 'application/octet-stream') return false;
  const head = await headOf(file);
  const ascii = (at: number, len: number) => String.fromCharCode(...head.subarray(at, at + len));
  const container =
    (ascii(4, 4) === 'ftyp' &&
      sniffImageFormat(head) === 'unknown' &&
      !AUDIO_ONLY_BRANDS.includes(ascii(8, 4))) ||
    (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) ||
    (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'AVI ');
  if (container) {
    console.debug(`[media] an unlabelled file (${file.type || 'no type'}) is a video by its bytes`);
  }
  return container;
}

/** ISO BMFF major brands that name an audio-only file: an `.m4a` is never a video. */
const AUDIO_ONLY_BRANDS = ['M4A ', 'M4B ', 'M4P '];

/**
 * The picture a send, a post or a comment uploads, RE-ENCODED through a canvas, ALWAYS.
 *
 * NO PATH HANDS BACK THE PICKED BYTES (owner decision, 2026-11-29, charter principles 1 and 7). A
 * phone photo carries its GPS position, device and time in EXIF/XMP, and in trailers (gain maps,
 * motion-photo video, provenance manifests) no byte parser here can promise to find: the canvas is
 * the allowlist, it drops EVERY metadata and the decode has already applied the orientation (`<img>`
 * honours `image-orientation: from-image`). That is also what the "already small" and "WebP not
 * smaller" branches used to skip, which is how a photo left with its location.
 *
 * - **The BYTES decide, never the label.** The format is sniffed first: a JPEG labelled empty,
 *   `application/octet-stream` or `image/gif` is a JPEG. A file the sniff does not call a picture
 *   (and is not an SVG) is returned as it is: it is not this function's to clean.
 * - **WebP first, then JPEG, the smallest wins.** A candidate counts as WebP ONLY IF the engine's
 *   answer says so: WebKit (iOS) cannot encode WebP and answers a PNG to the request. Unless the
 *   WebP is a real one at most 85% of the original, a JPEG is also encoded at the same quality (never
 *   for a picture with transparency, which JPEG would paint black), and the smallest result is sent,
 *   never the original. A PNG is encoded as WebP at quality 1 and as PNG.
 * - **GIF, animated WebP and APNG are cleaned, not re-encoded** ({@link cleanGif}, {@link cleanWebp},
 *   {@link cleanApng}: an allowlist of the chunks that draw them, everything else dropped, any
 *   irregularity refuses the file). SVG is kept as it is: not a photo.
 * - **A picture this engine cannot decode or encode is REFUSED** ({@link ImageNotCleanableError}):
 *   HEIC on Android, AVIF on an old engine, TIFF, BMP, a corrupt file. The refusal is logged at
 *   warn level with the format, so its rate is measurable.
 *
 * @throws {ImageNotCleanableError} when the picture cannot be re-encoded here.
 */
export async function compressImage(
  file: File,
  maxWidth: number = IMAGE_COMPRESS_PRESETS.chat.maxWidth,
  maxHeight: number = IMAGE_COMPRESS_PRESETS.chat.maxHeight,
  quality: number = IMAGE_COMPRESS_PRESETS.chat.quality
): Promise<CompressedImage> {
  const head = await headOf(file);
  const format = sniffImageFormat(head);
  const isSvg = format === 'unknown' && file.type === 'image/svg+xml';
  // Not a picture by its bytes AND not labelled as one: not this function's to clean. A LABELLED
  // picture of a format this build does not know goes on to the canvas below.
  if (format === 'unknown' && !isSvg && !file.type.startsWith('image/')) {
    return { file, width: 0, height: 0 };
  }

  const refuse = (reason: ImageNotCleanableError['reason'], cause?: unknown): never => {
    console.warn(
      `[media] picture refused, it cannot be cleaned of its metadata: format=${format} ` +
        `type=${file.type || 'none'} reason=${reason} size=${file.size}${cause ? ` cause=${String(cause)}` : ''}`
    );
    throw new ImageNotCleanableError(format, reason);
  };

  if (isSvg) {
    const dims = await readImageDimensions(file);
    return { file, width: dims?.width ?? 0, height: dims?.height ?? 0 };
  }
  let png: Awaited<ReturnType<typeof scanPng>> | null = null;
  if (format === 'png') {
    try {
      png = await scanPng((at, n) => sliceOf(file, at, n), file.size);
    } catch (error) {
      return refuse('undecodable', error);
    }
  }
  const animatedWebp = format === 'webp' && isAnimatedWebp(head);
  // The pictures a canvas would flatten to one frame: each has its own allowlist rewriter, and any
  // irregularity refuses the file (the original bytes are never the fallback).
  const rewriter: [string, (bytes: Uint8Array) => Uint8Array, string] | null =
    format === 'gif'
      ? ['gif', cleanGif, 'image/gif']
      : animatedWebp
        ? ['animated webp', cleanWebp, 'image/webp']
        : png?.animated
          ? ['apng', cleanApng, 'image/png']
          : null;
  if (rewriter) {
    const [label, clean, mime] = rewriter;
    let cleaned: Uint8Array;
    try {
      cleaned = clean(new Uint8Array(await file.arrayBuffer()));
    } catch (error) {
      return refuse('undecodable', error);
    }
    const out = new File([cleaned as BlobPart], reencodedMediaName(file.name, mime), {
      type: mime,
      lastModified: file.lastModified,
    });
    const dims = await readImageDimensions(out);
    console.debug(
      `[media] ${label} cleaned: ${file.size} -> ${out.size} bytes${cleaned.length < file.size ? ' (metadata dropped)' : ''}`
    );
    return { file: out, width: dims?.width ?? 0, height: dims?.height ?? 0 };
  }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return refuse('no-canvas');

  const img = await new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    const objectUrl = URL.createObjectURL(file);
    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(null);
    };
    image.src = objectUrl;
  });
  if (!img) return refuse('undecodable');

  let { width, height } = img;
  if (width > maxWidth || height > maxHeight) {
    const ratio = Math.min(maxWidth / width, maxHeight / height);
    width = Math.floor(width * ratio);
    height = Math.floor(height * ratio);
  }
  canvas.width = width;
  canvas.height = height;
  ctx.drawImage(img, 0, 0, width, height);

  // Synchronous: `toBlob` waits ~4 s on the Android WebView (utils/canvasBlob.ts). The blob's own
  // `type` is what the engine really produced - read it, never the type that was asked for.
  const candidates: Blob[] = [];
  const encode = (type: string, q: number) => {
    const blob = canvasToBlob(canvas, type, q);
    if (blob) candidates.push(blob);
  };
  // Transparency, which a JPEG would paint black: declared by PNG and WebP, found by looking for a
  // transparent pixel in a format that does not say (AVIF, or a labelled format this build does not know).
  const alpha =
    format === 'png'
      ? png!.alpha
      : format === 'webp'
        ? webpMayHaveAlpha(head)
        : format === 'avif' || format === 'unknown'
          ? hasTransparentPixel(ctx, width, height)
          : false;
  if (format === 'png') {
    encode('image/webp', 1);
    encode('image/png', 1);
    if (!alpha && !candidates.some((c) => c.type === 'image/webp')) encode('image/jpeg', quality);
  } else {
    encode('image/webp', quality);
    const realWebp = candidates.find((c) => c.type === 'image/webp');
    const clearlyWinning =
      realWebp !== undefined && realWebp.size <= file.size * MIN_SIZE_SAVINGS_RATIO;
    // JPEG has no alpha: a picture that may have transparency is never tried as one.
    if (!clearlyWinning && !alpha) encode('image/jpeg', quality);
  }
  if (candidates.length === 0) return refuse('no-encoder');
  let best = candidates.reduce((a, b) => (b.size < a.size ? b : a));
  // A PNG SCREENSHOT on an engine with no WebP (iOS) stays a PNG: a JPEG would soften its text. The
  // JPEG is taken only when the PNG is more than PNG_VS_JPEG_RATIO times larger (a photograph saved as PNG).
  const jpeg = candidates.find((c) => c.type === 'image/jpeg');
  const lossless = candidates.filter((c) => c.type === 'image/png');
  if (
    format === 'png' &&
    jpeg &&
    lossless.length > 0 &&
    !candidates.some((c) => c.type === 'image/webp')
  ) {
    const smallestPng = lossless.reduce((a, b) => (b.size < a.size ? b : a));
    best = smallestPng.size > jpeg.size * PNG_VS_JPEG_RATIO ? jpeg : smallestPng;
  }
  console.debug(
    `[media] compressImage ${format} ${file.size} B at ${width}x${height}: ` +
      `${candidates.map((c) => `${c.type}=${c.size}`).join(' ')} -> ${best.type}=${best.size}` +
      `${best.size > file.size ? ' (LARGER than the original)' : ''}`
  );
  // Keeps the picked name's stem, the extension follows the new type (owner, 2026-12-05).
  return {
    file: new File([best], reencodedMediaName(file.name, best.type), {
      type: best.type,
      lastModified: Date.now(),
    }),
    width,
    height,
    reencoded: true,
  };
}

/**
 * Parse a message content string.
 * Returns the MediaRef if it is a media message, or null if it is plain text.
 */
export function parseMediaMessage(content: string): MediaRef | null {
  if (!content.startsWith('{')) return null;
  try {
    const obj = JSON.parse(content);
    // __media sentinel is required to prevent crafted JSON text from being
    // misinterpreted as a media attachment.
    if (
      obj.__media === true &&
      (obj.type === 'image' ||
        obj.type === 'video' ||
        obj.type === 'audio' ||
        obj.type === 'file') &&
      typeof obj.mediaId === 'string' &&
      typeof obj.key === 'string' &&
      typeof obj.iv === 'string'
    ) {
      return obj as MediaRef;
    }
  } catch {
    // Not JSON - treat as plain text
  }
  return null;
}

// ---------------------------------------------------------------------------
// MediaService
// ---------------------------------------------------------------------------

/**
 * What encryption adds to a file before the server measures it: the AES-GCM authentication tag.
 *
 * The server's ceiling is applied to the CIPHERTEXT, and the client picks a PLAINTEXT file, so the
 * two are not comparing the same bytes. The IV is not part of the difference - it travels beside the
 * blob in the `MediaRef`, never inside it - which leaves exactly the 16-byte tag `crypto.subtle`
 * appends. A file of `maxBytes` therefore does NOT fit, and `maxBytes - 16` is the largest that
 * does: the boundary the two numbers used to disagree about, now written down once.
 */
export const MEDIA_CIPHERTEXT_OVERHEAD_BYTES = 16;

/**
 * What encryption adds to a file of `maxBytes` in the WORST format this client writes.
 *
 * A segmented blob (`mediaSegmented.ts`) carries a 20-byte header and one tag per megabyte - about
 * 820 bytes at 50 MB - so once the writer is on, a file within that margin of the ceiling would be
 * refused by the server after its upload. The ceiling is compared against the larger overhead for
 * every file, which costs a picture under a kilobyte of a 50 MB allowance: nothing a display at
 * megabyte granularity can show. While the writer is off this is exactly the GCM tag, as before.
 */
function worstCaseOverheadBytes(maxBytes: number): number {
  if (!SEGMENTED_MEDIA_WRITER_ENABLED) return MEDIA_CIPHERTEXT_OVERHEAD_BYTES;
  return segmentedCiphertextLength(maxBytes) - maxBytes;
}

/**
 * Whether a file of this type and size is refused BEFORE it is prepared for upload: any type but a
 * video, over the server's plaintext ceiling. A video is re-encoded on the device first, so its own
 * size says nothing about what is sent. `null` limits refuse nothing (see `uploadLimits`).
 *
 * ONE predicate for every path that stages a file: the composer applies it to a picked file, and a
 * share into Canari applies it to a copy still on disk, so a copy the composer would refuse is
 * deleted unread instead of being read whole first.
 */
export function refusedBeforePreparation(
  file: { type: string; size: number },
  limits: { maxPlaintextBytes: number } | null
): boolean {
  if (limits === null || file.type.startsWith('video/')) return false;
  return file.size > limits.maxPlaintextBytes;
}

/**
 * THE UPLOAD CEILING, ASKED OF THE SERVER ONCE PER PAGE, because it is the server's number.
 *
 * (Since 2026-12-14 the server's number is the platform setting `media_max_mb`; the env variable
 * `MEDIA_MAX_SIZE_MB` named below no longer exists.)
 *
 * It used to be `VITE_MEDIA_MAX_SIZE_MB`, inlined at BUILD time. Nothing in CI ever wrote that
 * variable - only `scripts/setup-env.sh`, on a developer's machine - so every shipped build refused
 * at the code default of 100 MB while every server has run at 50, and 50 MB of a 90 MB video went
 * up the wire before anybody said no (measured 2026-09-24). A build-time value could not have been
 * the fix either: an installed APK carries whatever it was built with, and nothing keeps that in
 * step with the box it talks to.
 *
 * Module-level, so a page pays for it once however many `MediaService` instances it makes, and the
 * PROMISE is cached rather than the value, so two concurrent pickers make one request. Keyed by
 * base URL because that is what the answer is about: an instance pointed at another origin is
 * asking a different server, and sharing one entry between them would answer the wrong box.
 */
const ceilings = new Map<string, Promise<{ maxBytes: number; maxPlaintextBytes: number } | null>>();

/**
 * Client-side media operations: encrypt-then-upload and download-then-decrypt.
 * The decryption key (CEK) is never transmitted to or stored on the server - it is embedded inside
 * the MLS-encrypted application message so only group members can decrypt the attachment.
 */
export class MediaService {
  private readonly baseUrl: string;

  /**
   * @param baseUrl Optional override for the media service base URL. Defaults to {@link mediaUrl}.
   */
  constructor(
    baseUrl?: string,
    private readonly pause: ReaskPause = pauseUnlessAborted
  ) {
    this.baseUrl = (baseUrl ?? mediaUrl()).replace(/\/$/, '');
  }

  // -------------------------------------------------------------------------
  // Limits
  // -------------------------------------------------------------------------

  /**
   * This server's upload ceiling, or `null` when it could not be asked.
   *
   * `null` is not a fallback ceiling and must never be turned into one - it is the absence of an
   * OPTIMISATION. The refusal that matters is the server's 413; this number exists only so a member
   * is told before the bytes go up rather than after. When it cannot be had, the upload proceeds and
   * the server decides, which is what happens on every path anyway.
   *
   * TWO NUMBERS, BECAUSE THEY ANSWER TWO QUESTIONS. `maxPlaintextBytes` is what a file is COMPARED
   * against - the server measures ciphertext, so the tag has to come off. `maxBytes` is what the
   * member is TOLD, because the ceiling they were given is 50 MB and announcing "49 Mo" would be
   * wrong by a whole megabyte of files that do fit. The two disagree only over the last 16 bytes,
   * which no display at megabyte granularity can show anyway.
   */
  async uploadLimits(): Promise<{ maxBytes: number; maxPlaintextBytes: number } | null> {
    const cached = ceilings.get(this.baseUrl);
    if (cached) return cached;
    const pending = (async () => {
      try {
        const res = await fetch(`${this.baseUrl}/api/media/limits`);
        if (!res.ok) {
          console.warn(`[media] GET /media/limits answered ${res.status} - no client-side ceiling`);
          return null;
        }
        const { maxBytes } = (await res.json()) as { maxBytes?: unknown };
        if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes <= 0) {
          console.warn(`[media] /media/limits gave no usable maxBytes - no client-side ceiling`);
          return null;
        }
        return { maxBytes, maxPlaintextBytes: maxBytes - worstCaseOverheadBytes(maxBytes) };
      } catch (e) {
        console.warn(`[media] /media/limits unreachable - no client-side ceiling`, e);
        return null;
      }
    })();
    ceilings.set(this.baseUrl, pending);
    return pending;
  }

  // -------------------------------------------------------------------------
  // Upload
  // -------------------------------------------------------------------------

  /**
   * Asks the server to assemble a staged session, and RE-ASKS THE SAME uploadId when the answer is
   * lost. `complete` streams the whole object to storage and the server records its outcome per
   * uploadId, so a repeat returns the same mediaId; starting over under a new uploadId would store
   * the object a second time and orphan the first. Bounded by a COUNTER ({@link COMPLETE_ATTEMPTS}),
   * not a clock: only the absence of an answer (a transport failure, a 5xx) is re-asked, never a
   * refusal and never a cancel.
   */
  private async completeChunkedUpload(
    uploadId: string,
    authToken: string,
    retentionClass: MediaRetentionClass,
    transport?: XhrUploadOptions
  ): Promise<string> {
    for (let attempt = 1; ; attempt++) {
      // A re-ask waits for room first; the pause is outside the `try` so a cancel during it ends the
      // upload as a cancel and is never mistaken for a lost answer.
      if (attempt > 1) {
        await this.pause((attempt - 1) * COMPLETE_BACKOFF_STEP_MS, transport?.signal);
      }
      try {
        const res = await fetchUpload(
          `${this.baseUrl}/api/media/upload/chunk/${uploadId}/complete`,
          (t) => ({
            method: 'POST',
            headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ retentionClass }),
          }),
          authToken,
          transport && { ...transport, onProgress: undefined }
        );
        // A 5xx is no answer. A 409 coded UPLOAD_COMPLETING is none either: another replica is
        // assembling THIS session and will write its memo, so the same uploadId is asked again
        // (the code is the discriminator, never the message).
        const beingCompleted =
          res.status === 409 &&
          refusalCodeOf(
            await res
              .clone()
              .text()
              .catch(() => '')
          ) === UPLOAD_COMPLETING;
        if ((res.status >= 500 || beingCompleted) && attempt < COMPLETE_ATTEMPTS) {
          console.warn(
            `[media] complete ${uploadId} answered ${res.status}${beingCompleted ? ' (being completed elsewhere)' : ''}: asking again (${attempt})`
          );
          continue;
        }
        if (!res.ok) {
          throw await uploadRefusalFrom(res, 'chunked upload complete failed', {
            sessionLost: res.status === 404,
          });
        }
        // A portal's 2xx assembled nothing: `NotFromApiError`, a transport failure, asked again
        // below like any other lost answer (the server's complete is idempotent).
        const { mediaId } = (await readApiJson(
          res,
          `POST /api/media/upload/chunk/${uploadId}/complete`,
          transport?.signal
        )) as { mediaId: string };
        return mediaId;
      } catch (err) {
        if (err instanceof UploadAbortedError || attempt >= COMPLETE_ATTEMPTS) throw err;
        if (!isTransportFailure(err)) throw err;
        console.warn(
          `[media] complete ${uploadId} got no answer (${attempt}/${COMPLETE_ATTEMPTS}): asking again`,
          err
        );
      }
    }
  }

  /**
   * Gives a staged legacy chunk session back to the server (`DELETE /media/upload/chunk/:id`).
   * Best effort by design: the caller is already failing and must not wait on, or be changed by,
   * this call; the server's 24 h sweep remains the backstop. Every outcome is logged.
   */
  private releaseChunkSession(uploadId: string, authToken: string): void {
    // Through `fetchUpload` so a token that expired during a long upload is renewed once.
    fetchUpload(
      `${this.baseUrl}/api/media/upload/chunk/${uploadId}`,
      (t) => ({ method: 'DELETE', headers: { Authorization: `Bearer ${t}` }, keepalive: true }),
      authToken
    )
      .then((res) =>
        console.debug(`[media] released chunk session ${uploadId}: HTTP ${res.status}`)
      )
      .catch((e) => console.warn(`[media] could not release chunk session ${uploadId}`, e));
  }

  /**
   * Encrypt `file` client-side and upload the ciphertext to the media service.
   *
   * @param file           The raw File object selected by the user.
   * @param authToken      JWT token sent in the Authorization header.
   * @param dimensions     Intrinsic width/height, so a feed can reserve the box before it lands.
   * @param retentionClass Which retention the object gets. The server holds only ciphertext and
   *                       cannot tell a post photo from a chat photo, so the surface says it here,
   *                       where it is already known. REQUIRED, so no new call site can forget it:
   *                       `'ephemeral'` (chat) is the only class the idle sweep may take.
   * @param transport      Optional progress sink, cancel signal and stall guard (see
   *                       {@link xhrUpload}). Without it the body goes through `fetch`, which can
   *                       report nothing until the answer arrives - every surface that shows a
   *                       bubble for the upload passes it.
   * @returns              A `MediaRef` ready to be JSON-serialised and embedded
   *                       inside the MLS application message.
   */
  async encryptAndUpload(
    file: File,
    authToken: string,
    dimensions: Partial<ImageDimensions> | undefined,
    retentionClass: MediaRetentionClass,
    transport?: XhrUploadOptions
  ): Promise<MediaRef> {
    const plaintext = await file.arrayBuffer();
    // THE FORMAT IS DECIDED HERE AND DECLARED IN THE REF - see `SEGMENTED_MEDIA_WRITER_ENABLED`,
    // off in the reader release, for when it may be turned on.
    const segmented = writesSegmented(file.type);
    console.debug(
      `[media] encryptAndUpload: ${file.type || 'unknown'}, ${file.size} bytes, ${segmented ? 'segmented' : 'single block'}`
    );
    const { ciphertext, keyHex, ivHex } = segmented
      ? await encryptSegmentedMedia(plaintext)
      : await encryptMediaBuffer(plaintext);

    // 3. Upload the encrypted blob (server stores opaque bytes, no key)
    // ONE REQUEST BODY NEVER EXCEEDS THE HOST WAF'S LIMIT (10 MiB, measured 2026-10-10): the budget is
    // the single-request ceiling AND the chunk size, so anything bigger takes the chunked route.
    const CHUNK_SIZE = MEDIA_REQUEST_BODY_BUDGET_BYTES;
    let mediaId: string;

    if (ciphertext.byteLength > CHUNK_SIZE) {
      // Chunked upload for anything over the per-request budget
      // 3.1 Initialize chunked upload
      const initRes = await fetchUpload(
        `${this.baseUrl}/api/media/upload/chunk/init`,
        (t) => ({ method: 'POST', headers: { Authorization: `Bearer ${t}` } }),
        authToken,
        transport && { ...transport, onProgress: undefined }
      );
      if (!initRes.ok) {
        throw await uploadRefusalFrom(initRes, 'chunked upload init failed');
      }
      const { uploadId } = (await readApiJson(
        initRes,
        'POST /api/media/upload/chunk/init',
        transport?.signal
      )) as { uploadId: string };

      // Whatever ends this attempt before the object exists (a cancel, a refusal, a stall, a lost
      // session) leaves staged bytes that the NEXT attempt, under a new uploadId, never reuses:
      // release them, best effort, without delaying the failure.
      let completing = false;
      try {
        // 3.2 Upload chunks
        const totalChunks = Math.ceil(ciphertext.byteLength / CHUNK_SIZE);
        for (let i = 0; i < totalChunks; i++) {
          const start = i * CHUNK_SIZE;
          const end = Math.min(start + CHUNK_SIZE, ciphertext.byteLength);
          const chunk = ciphertext.slice(start, end);
          const chunkFormData = new FormData();
          chunkFormData.append(
            'chunk',
            new Blob([chunk], { type: 'application/octet-stream' }),
            'chunk'
          );

          const chunkRes = await fetchUpload(
            `${this.baseUrl}/api/media/upload/chunk/${uploadId}`,
            (t) => ({
              method: 'POST',
              headers: { Authorization: `Bearer ${t}` },
              body: chunkFormData,
            }),
            authToken,
            // Progress is the WHOLE blob's, so a chunk reports from where the previous one ended.
            transport && {
              ...transport,
              onProgress: (p: UploadProgress) =>
                transport.onProgress?.({ loaded: start + p.loaded, total: ciphertext.byteLength }),
            }
          );
          if (!chunkRes.ok) {
            throw await uploadRefusalFrom(
              chunkRes,
              `chunk upload failed at chunk ${i + 1}/${totalChunks}`,
              { sessionLost: chunkRes.status === 404 }
            );
          }
          // A portal's 200 stored no chunk: without this the loop moves on and `complete` fails far
          // from the cause. NotFromApiError is a transport failure, so the attempt is retried.
          assertAnsweredByApi(chunkRes, `POST /api/media/upload/chunk/:id (chunk ${i + 1})`);
        }

        // 3.3 Complete chunked upload
        completing = true;
        mediaId = await this.completeChunkedUpload(uploadId, authToken, retentionClass, transport);
      } catch (err) {
        if (completing && err instanceof UploadAbortedError) {
          // The cancel landed while the server may have been assembling: the object can exist and
          // nothing references it. The idle sweep takes it; said here so it is never a mystery.
          console.warn(
            `[media] upload ${uploadId} cancelled during complete: the assembled object may be unreferenced`
          );
        }
        this.releaseChunkSession(uploadId, authToken);
        throw err;
      }
    } else {
      // Standard single-request upload
      const formData = new FormData();
      formData.append(
        'file',
        new Blob([ciphertext], { type: 'application/octet-stream' }),
        'encrypted'
      );
      // A plain text part alongside the blob. Multer parses the whole body before the handler
      // runs, so it reaches `@Body()` whichever order the parts are in.
      formData.append('retentionClass', retentionClass);

      const res = await fetchUpload(
        `${this.baseUrl}/api/media/upload`,
        (t) => ({ method: 'POST', headers: { Authorization: `Bearer ${t}` }, body: formData }),
        authToken,
        // No per-session memo on this route: a repeat stores a second object. So it is NOT given the
        // long answer bound of a chunked `complete` - under 8 MiB the answer is quick or lost.
        transport && { ...transport, answerMs: transport.answerMs ?? DEFAULT_UPLOAD_IDLE_MS }
      );

      if (!res.ok) {
        throw await uploadRefusalFrom(res, 'media upload failed');
      }

      const data = (await readApiJson(res, 'POST /api/media/upload', transport?.signal)) as {
        mediaId: string;
      };
      mediaId = data.mediaId;
    }

    if (typeof mediaId !== 'string') {
      throw new Error('Media service returned no mediaId');
    }

    // 4. Return the reference - the key is only here, never on the server
    const type = mediaTypeOf(file.type);

    const width =
      dimensions?.width && dimensions.width > 0 ? Math.round(dimensions.width) : undefined;
    const height =
      dimensions?.height && dimensions.height > 0 ? Math.round(dimensions.height) : undefined;

    return {
      type,
      mediaId,
      key: keyHex,
      iv: ivHex,
      mimeType: file.type,
      size: file.size,
      fileName: file.name,
      ...(width && height ? { width, height } : {}),
      ...(segmented ? { encoding: SEGMENTED_MEDIA_ENCODING } : {}),
    };
  }

  /**
   * Encrypt `file` as a `segmented-v1` blob and upload it through a RESUMABLE session
   * (`/api/media/upload/session`, reels-in-chat RC-5): only the parts the server does not already
   * hold are sent, so a cut - or a kill, once `resume.persist` has recorded the session - costs at
   * most one part again. See `uploadResumable` for the protocol and the nonce-reuse guard.
   *
   * @param plaintext The prepared bytes as the outbox holds them - NOT copied into a `File` first:
   *               parts are sealed from this view one at a time, so the file is in memory once.
   * @param token  Read before EVERY request, so a long upload over a weak link never sends a token
   *               that expired since it began (`fetchUpload` still renews once on a 401).
   * @param resume The state a previous attempt recorded, and where to record this one's.
   */
  async uploadResumably(
    plaintext: Uint8Array,
    file: { mimeType: string; fileName?: string },
    token: () => Promise<string>,
    dimensions: Partial<ImageDimensions> | undefined,
    retentionClass: MediaRetentionClass,
    resume: {
      state?: ResumableUploadState;
      persist: (state: ResumableUploadState) => Promise<void>;
      /** `single-block` for a photo (see `resumableUpload.ts`); `segmented-v1` when absent. */
      encoding?: ResumableBlobEncoding;
    },
    transport?: XhrUploadOptions
  ): Promise<MediaRef> {
    console.debug(
      `[media] uploadResumably: ${file.mimeType || 'unknown'}, ${plaintext.byteLength} bytes, ${resume.state?.uploadId ? `resuming ${resume.state.uploadId}` : 'new session'}`
    );
    const done = await uploadResumable({
      plaintext,
      retentionClass,
      state: resume.state,
      persist: resume.persist,
      encoding: resume.encoding,
      port: this.uploadSessionPort(token),
      away: awayUpload(`${this.baseUrl}/api/media/upload/ticket/session`),
      transport,
      log: appendLog,
    });
    const width =
      dimensions?.width && dimensions.width > 0 ? Math.round(dimensions.width) : undefined;
    const height =
      dimensions?.height && dimensions.height > 0 ? Math.round(dimensions.height) : undefined;
    return {
      type: mediaTypeOf(file.mimeType),
      mediaId: done.mediaId,
      key: done.keyHex,
      iv: done.ivHex,
      mimeType: file.mimeType,
      size: plaintext.byteLength,
      fileName: file.fileName,
      ...(width && height ? { width, height } : {}),
      ...(done.encoding ? { encoding: done.encoding } : {}),
    };
  }

  /**
   * Uploads a file the chat OUTBOX holds - the one route decision for a queued attachment:
   * - a CHAT REEL: a `segmented-v1` resumable session (RC-5), as since it was built;
   * - a file whose blob is over one request body ({@link resumableEncodingFor}): a resumable session
   *   in the format `encryptAndUpload` would have written, so a cut, a stall or a kill costs the
   *   parts the server does not hold, never the whole file again;
   * - anything smaller: the single POST of {@link encryptAndUpload}.
   *
   * @param resume Where the session's state is persisted (the outbox row), and what a previous
   *               attempt recorded. Absent, every file takes the non-resumable route.
   */
  async uploadQueuedAttachment(
    bytes: Uint8Array,
    file: { mimeType: string; fileName?: string },
    token: () => Promise<string>,
    dimensions: Partial<ImageDimensions> | undefined,
    retentionClass: MediaRetentionClass,
    resume?: {
      state?: ResumableUploadState;
      persist: (state: ResumableUploadState) => Promise<void>;
    },
    transport?: XhrUploadOptions
  ): Promise<MediaRef> {
    // A chat reel keeps exactly the metadata it always had.
    if (resume && retentionClass === 'chat-reel') {
      return this.uploadResumably(
        bytes,
        file,
        token,
        dimensions,
        retentionClass,
        { ...resume, encoding: SEGMENTED_MEDIA_ENCODING },
        transport
      );
    }
    // THE ONE-SHOT ROUTE'S METADATA, ON EITHER ROUTE: `encryptAndUpload` reads them from a `File`,
    // so the name is 'file' when none was kept and the type is the File-normalised one (lower-cased,
    // empty when not printable ASCII). An empty `File` normalises them without copying the bytes.
    const named = new File([], file.fileName ?? 'file', { type: file.mimeType });
    const encoding = resume ? resumableEncodingFor(bytes.byteLength, named.type) : null;
    if (resume && encoding) {
      return this.uploadResumably(
        bytes,
        { mimeType: named.type, fileName: named.name },
        token,
        dimensions,
        retentionClass,
        { ...resume, encoding },
        transport
      );
    }
    // The view, not its buffer: a view over a larger buffer would upload the bytes around it too.
    const blob = new File([bytes as Uint8Array<ArrayBuffer>], named.name, { type: named.type });
    return this.encryptAndUpload(blob, await token(), dimensions, retentionClass, transport);
  }

  /**
   * Releases a resumable session the member withdrew (`DELETE /api/media/upload/session/:id`), so
   * its staged parts and its slot among the owner's open sessions are not held for the server's
   * 24 h sweep. Best effort, logged, never throws, and says whether the server answered
   * ({@link releaseUploadSession}): the durable release mark retries an unanswered one.
   */
  releaseResumableUpload(uploadId: string, token: () => Promise<string>, why: string) {
    return releaseUploadSession(this.uploadSessionPort(token), uploadId, why, appendLog);
  }

  /**
   * Places the CHAT HOLD on a file a chat-reel take adopted from the CanaReels publish step
   * (`POST /api/media/chat-reel/:id/hold`, reels-in-chat 15.5 / RC-14): the post's `reel-pending`
   * upload is then kept for the chats however the post ends. Never throws:
   * - `held`: the server holds it for the chats;
   * - `refused`: media-service's own answer that this file cannot be held (absent, swept past its
   *   24 h, not this owner's) - the take uploads its own, and no retry would change the answer;
   * - `over-budget`: media-service's own 429 naming the daily budget (`code`, never the message) -
   *   a verdict for today, so the take's sends fail for good rather than asking all day;
   * - `unanswered`: a transport failure, an edge page, a 5xx or any other 429 - asked again later.
   */
  async holdChatReel(mediaId: string, token: () => Promise<string>): Promise<ChatReelHoldAnswer> {
    const res = await this.chatReelRequest('POST', `/${mediaId}/hold`, token);
    if (res === null) return 'unanswered';
    if (res.ok) {
      appendLog(`[media] chat hold placed on ${mediaId}: HTTP ${res.status}`);
      return 'held';
    }
    if ([403, 404, 410].includes(res.status) && responseOrigin(res) === 'gateway') {
      appendLog(`[media] chat hold on ${mediaId} REFUSED: HTTP ${res.status}`);
      return 'refused';
    }
    if (res.status === 429 && responseOrigin(res) === 'gateway') {
      const body = await res.text().catch((e: unknown) => {
        appendLog(`[media] chat hold on ${mediaId}: its 429 body unreadable: ${String(e)}`);
        return '';
      });
      if (isOverBudgetBody(body)) {
        appendLog(`[media] chat hold on ${mediaId} REFUSED: over today's chat-reel budget`);
        return 'over-budget';
      }
    }
    appendLog(`[media] chat hold on ${mediaId} unanswered: HTTP ${res.status}, asked again later`);
    return 'unanswered';
  }

  /**
   * Gives back the chat hold of a take's file (`DELETE /api/media/chat-reel/:id`, RC-14): no
   * conversation will cite it any more. Never throws, and says whether the SERVER answered - a 2xx,
   * or media-service's own 403/404 (not this owner's, already gone: nothing a retry would change);
   * anything else is `unanswered`, and the take row that owes it asks again.
   */
  async releaseChatReel(mediaId: string, token: () => Promise<string>): Promise<ReleaseAnswer> {
    const res = await this.chatReelRequest('DELETE', `/${mediaId}`, token);
    if (res === null) return 'unanswered';
    if (res.ok || ([403, 404].includes(res.status) && responseOrigin(res) === 'gateway')) {
      appendLog(`[media] chat reel ${mediaId} released: HTTP ${res.status}`);
      return 'answered';
    }
    appendLog(`[media] chat reel ${mediaId} NOT released: HTTP ${res.status}, still owed`);
    return 'unanswered';
  }

  /** One request to media-service's chat-reel routes, or `null` when it got no answer (logged). */
  private async chatReelRequest(
    method: 'POST' | 'DELETE',
    path: string,
    token: () => Promise<string>
  ): Promise<Response | null> {
    try {
      return await fetchUpload(
        `${this.baseUrl}/api/media/chat-reel${path}`,
        (t) => ({ method, headers: { Authorization: `Bearer ${t}` } }),
        await token()
      );
    } catch (e) {
      appendLog(`[media] chat-reel ${method} ${path} got no answer: ${String(e).slice(0, 120)}`);
      return null;
    }
  }

  /** How a resumable session's requests reach media-service: one `fetchUpload` per request. */
  private uploadSessionPort(token: () => Promise<string>): ResumableUploadPort {
    const base = `${this.baseUrl}/api/media/upload/session`;
    return {
      request: async (method, path, body, partTransport) =>
        fetchUpload(
          `${base}${path}`,
          (t) => ({
            method,
            headers: {
              Authorization: `Bearer ${t}`,
              ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}),
              ...(body instanceof Blob ? { 'Content-Type': 'application/octet-stream' } : {}),
            },
            body,
          }),
          await token(),
          partTransport
        ),
    };
  }

  // -------------------------------------------------------------------------
  // Download
  // -------------------------------------------------------------------------

  /**
   * Download the encrypted blob and decrypt it client-side.
   *
   * The bearer token is resolved per request inside the blob cache, so a long-lived view never
   * downloads with the token it was mounted with.
   *
   * Concurrency is capped by `mediaRequestGate`, so a view that mounts sixty rows at once asks
   * for a few at a time (one large body at a time), nearest first, rather than starving the request the reader is actually waiting for.
   *
   * @param ref        The `MediaRef` extracted from the MLS message.
   * @param signal     This holder leaving. The download is shared with every other holder of the
   *                   same object, so it is abandoned only when the LAST one has left and nobody
   *                   rejoined it in the same turn: dropped from the queue (a row scrolled past
   *                   never asks at all), or stopped on the wire (`mediaBlobCache.ts`, `SharedLoad`).
   * @param distance   How far the row is from the screen, read each time a slot frees: the gate
   *                   serves visible rows first, then the nearest, small bodies before large ones
   *                   (`LoadHint`, `requestGate.ts`). Without it the row is asked for in order.
   * @param lane       `background` for media that must never outrank a real one (no surface uses it today; the fan's back cards did until 2026-12-14).
   * @returns          A cached object URL (`blob:…`). Call
   *                   `releaseDecryptedMediaBlobUrl(ref)` when the element unmounts.
   */
  async downloadAndDecrypt(
    ref: MediaRef,
    signal?: AbortSignal,
    distance?: () => number,
    lane?: GateLane
  ): Promise<string> {
    return acquireDecryptedMediaBlobUrl(ref, this.baseUrl, signal, lane, distance);
  }

  /** Whether this media is already on the device, so a big video loads without a tap. */
  isHeldLocally(ref: MediaRef): Promise<boolean> {
    return isMediaHeldLocally(ref, this.baseUrl);
  }

  // -------------------------------------------------------------------------
  // Raw (unencrypted) upload / download - for group & community avatars
  // -------------------------------------------------------------------------

  /**
   * Upload a group/community avatar to the media service as a PUBLIC asset (no client-side
   * encryption; JPEG, PNG or WebP, which the server resizes to 512px WebP).
   *
   * Public because the invite card, the link preview and the SEO head show this image to someone
   * with no session, through `GET /api/media/public/:id` - which refuses anything not stored as a
   * public asset. The same flag exempts it from the idle sweep, which is what a durable row
   * pointing at it needs: a quiet group's avatar must not disappear one day.
   *
   * @param file        The image File selected by the user.
   * @param authToken   JWT token.
   * @returns           The opaque `mediaId` from the server.
   */
  async uploadRaw(file: File, authToken: string): Promise<string> {
    const formData = new FormData();
    formData.append('file', file, file.name);
    assertWithinRequestBudget(formData);

    const res = await fetchUpload(
      `${this.baseUrl}/api/media/upload/public`,
      (t) => ({ method: 'POST', headers: { Authorization: `Bearer ${t}` }, body: formData }),
      authToken
    );

    if (!res.ok) {
      throw await uploadRefusalFrom(res, 'avatar upload failed');
    }

    const data = await res.json();
    if (typeof data.mediaId !== 'string') throw new Error('Media service returned no mediaId');
    return data.mediaId;
  }

  /**
   * Download a raw (unencrypted) blob from the media service and return an
   * object URL for use in an `<img>` element.
   *
   * Call `releaseRawMediaBlobUrl(mediaId)` when the element unmounts.
   *
   * @param mediaId    The opaque identifier returned by `uploadRaw`.
   * @param signal     Abandons the request while it is still queued.
   */
  async downloadRaw(mediaId: string, signal?: AbortSignal): Promise<string> {
    return acquireRawMediaBlobUrl(mediaId, this.baseUrl, signal);
  }
}
