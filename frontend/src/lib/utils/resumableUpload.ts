/**
 * THE RESUMABLE UPLOAD OF A CHAT REEL (reels-in-chat RC-5), A FEED POST'S FILES, AND EVERY QUEUED
 * CHAT ATTACHMENT OVER ONE REQUEST BODY (2026-11-16) - the client half of media-service's upload
 * sessions (`/api/media/upload/session`, WP-S1, docs/wiki/services/media-streaming-upload.md).
 *
 * WHAT IT REPLACES. `encryptAndUpload` seals the whole file, then sends it as one body or
 * as legacy chunks under a FRESH uploadId per attempt: a cut at 90 % restarts from byte 0, and nothing
 * says how many bytes the server holds. Here the SERVER says which parts it holds (`GET`), and only
 * the missing ones are sent - a fact the server reports, never a guess by the client.
 *
 * WHY A RE-SENT PART IS THE SAME BYTES. The blob is `segmented-v1` (`mediaSegmented.ts`): segment `i`
 * is sealed under the CEK with the nonce `iv[0..7] || be32(i) || last`. Sealing the same plaintext
 * under the same CEK and IV yields the same bytes, so a part may be re-sealed and re-sent after a
 * crash with NO nonce-reuse risk - provided the PLAINTEXT is the same. That proviso is enforced, not
 * assumed: the state carries the SHA-256 of the plaintext it was opened for, and a state whose digest
 * differs from the bytes being uploaded is discarded (fresh CEK, fresh session). Without it a
 * re-prepared take - an encoder is not bit-exact across runs - would be sealed under a used nonce.
 *
 * WHAT IS PERSISTED, AND WHERE. {@link ResumableUploadState} - the CEK, the IV, the session id - is
 * handed to the caller's `persist`, which writes it into the ENCRYPTED outbox row: the row and its
 * blob hold the file itself, so the key adds no exposure the row did not already carry.
 *
 * Every request body is one part, {@link REEL_UPLOAD_PART_BYTES} (1 MiB), {@link RESUMABLE_PARTS_IN_FLIGHT}
 * at a time: under the host WAF's 10 MiB
 * drop and the 8 MiB budget, and the most a cut on a weak link can cost.
 *
 * TWO BLOB FORMATS, ONE PROTOCOL (2026-11-06, the background publish queue). What `writesSegmented`
 * names - a video, while the segmented writer is on - is `segmented-v1`, sealed range by range.
 * EVERYTHING ELSE is `single-block` - ONE AES-GCM block - because the link preview
 * (`post-preview.service.ts`) and every reader before the segmented one read it that way: a photo,
 * and a video too while the writer is off. The whole ciphertext is sealed once per call and held in
 * memory while its parts are sent, so its size is bounded only by the upload ceiling the file was
 * prepared under (`uploadLimits`) - a photo after `compressImage` is a few hundred KB, a video with
 * the writer off can reach that ceiling. The same nonce argument holds: the same key, IV and
 * plaintext give the same block, and the digest guard keeps the plaintext the same.
 */
import type { ReleaseAnswer } from '$lib/utils/chat/uploadReleaseMarks';
import {
  SEGMENTED_MEDIA_ENCODING,
  SEGMENTED_MEDIA_HEADER_BYTES,
  SEGMENTED_MEDIA_SEGMENT_BYTES,
  SEGMENT_TAG_BYTES,
  encodeSegmentedHeader,
  segmentNonce,
  segmentedCiphertextLength,
} from '$lib/mediaSegmented';
import { generateMediaCek, generateMediaIv, hexDecode, hexEncode } from '$lib/mediaCrypto';
import { MEDIA_REQUEST_BODY_BUDGET_BYTES } from '$lib/utils/mediaRequestLimits';
import {
  UPLOAD_COMPLETING,
  refusalCodeOf,
  uploadRefusalCause,
  uploadRefusalFrom,
} from '$lib/utils/mediaErrors';
import { responseOrigin } from '$lib/utils/apiRefusal';
import { UploadAbortedError, type XhrUploadOptions } from '$lib/utils/uploadXhr';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { assertAnsweredByApi, readApiJson } from '$lib/utils/apiJson';
import type { MediaRetentionClass } from '$lib/media';
import type { AwayUpload } from '$lib/utils/awayUpload';
import type { OutboxResumableUpload } from '$lib/db/types';

/**
 * One request body. 1 MiB, not the 4 MiB the streaming design proposed: a cut on a weak uplink
 * costs at most this much again, and it stays under every body limit on the way (the host WAF drops
 * over 10 MiB; a legacy relay refused over 1 MiB - `<=` passes). 50 parts at the 50 MB ceiling, far
 * under the server's 4096.
 */
export const REEL_UPLOAD_PART_BYTES = 1024 * 1024;

/**
 * Parts on the wire at once. Two, as `media-streaming-upload` 3.2 designed: measured 2026-11-16 from a
 * workstation against dev, a 13 MiB single-block session took 4.2 s with one part at a time
 * (3.2 MB/s, a round trip idle between parts) and 2.5 s with two (5.5 MB/s); on a throttled link
 * (Fast 3G) all three shapes - legacy 8 MiB chunks, one part, two parts - ran at the link's 77 to
 * 80 KB/s. More would only split a weak uplink further, and the outbox already runs two uploads.
 * A round starts with ONE part and opens the second once a part has committed (see the lanes).
 */
export const RESUMABLE_PARTS_IN_FLIGHT = 2;

/** How many times one call re-reads the server's fact before giving the failure to its caller. */
export const RESUMABLE_MAX_ROUNDS = 3;

/** What survives a kill - the outbox row's `media.upload` (see the module comment for the digest). */
export type ResumableUploadState = OutboxResumableUpload;

/** How a request reaches media-service: the production one is `MediaService`'s, a test's a fake server. */
export interface ResumableUploadPort {
  /**
   * Sends one request to `/api/media/upload/session<path>`. JSON bodies are strings; a part is a
   * `Blob` and gets the transport (progress, cancel, stall guard). Resolves with whatever status the
   * server answered; rejects only when NO answer came (a transport failure, a cancel).
   */
  request(
    method: 'POST' | 'PUT' | 'GET' | 'DELETE',
    path: string,
    body: Blob | string | null,
    transport?: XhrUploadOptions
  ): Promise<Response>;
}

/** The blob format of a session: {@link SEGMENTED_MEDIA_ENCODING}, or ONE AES-GCM block. */
export type ResumableBlobEncoding = typeof SEGMENTED_MEDIA_ENCODING | 'single-block';

export interface ResumableUploadOptions {
  /** The plaintext to upload (the prepared video, or the compressed photo). */
  plaintext: Uint8Array;
  /**
   * How the blob is sealed; `segmented-v1` when absent (every caller before the publish queue). A
   * state opened under the other encoding is never resumed: its parts are other bytes.
   */
  encoding?: ResumableBlobEncoding;
  retentionClass: MediaRetentionClass;
  /** What a previous attempt persisted, if any. */
  state?: ResumableUploadState;
  /**
   * Writes the state durably. Called once the session exists, BEFORE its first part leaves. A
   * failure is the caller's to log; the upload goes on (the cost of a lost write is one re-upload
   * after a kill, never a wrong byte - the digest guards that).
   */
  persist: (state: ResumableUploadState) => Promise<void>;
  port: ResumableUploadPort;
  /** Progress (whole blob), cancel and stall guard for each part. */
  transport?: XhrUploadOptions;
  log: (line: string) => void;
  /**
   * The part size to ask for; {@link REEL_UPLOAD_PART_BYTES} when absent. The server checks it
   * (1 KiB to 8 MiB) and echoes it; a test asks for small parts so a small file has several.
   */
  partBytes?: number;
  /** The phone's hand-off when the app is left (`awayUpload.ts`); absent where there is none. */
  away?: AwayUpload;
}

/** What the upload produced: the ref fields the message carries. */
export interface ResumableUploadResult {
  mediaId: string;
  keyHex: string;
  ivHex: string;
  /** The ref's `encoding`: absent for a single-block blob, which is how every reader knows it. */
  encoding?: typeof SEGMENTED_MEDIA_ENCODING;
}

/** The server's answer to `GET /session/:id`. */
interface SessionStatus {
  totalBytes: number;
  partBytes: number;
  totalParts: number;
  received: number[];
  mediaId?: string;
}

/** SHA-256 of `bytes`, hex. */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return hexEncode(new Uint8Array(digest));
}

/** An encrypt-capable CEK (the shared importer is decrypt-only, for readers). */
function importSealingKey(keyHex: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    hexDecode(keyHex),
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );
}

/**
 * Seals byte range `[start, end)` of the segmented blob of `plaintext` - the header, then whichever
 * sealed segments the range overlaps - holding only those segments in memory, never the whole blob.
 * Deterministic: the same inputs give the same bytes, which is what makes a re-sent part harmless.
 */
export async function sealBlobRange(
  plaintext: Uint8Array,
  key: CryptoKey,
  iv: Uint8Array,
  start: number,
  end: number
): Promise<Uint8Array<ArrayBuffer>> {
  const seg = SEGMENTED_MEDIA_SEGMENT_BYTES;
  const sealedSeg = seg + SEGMENT_TAG_BYTES;
  const header = encodeSegmentedHeader(seg, plaintext.byteLength);
  const count = Math.max(1, Math.ceil(plaintext.byteLength / seg));
  const out = new Uint8Array(end - start);
  let written = 0;
  if (start < SEGMENTED_MEDIA_HEADER_BYTES) {
    const h = header.subarray(start, Math.min(end, SEGMENTED_MEDIA_HEADER_BYTES));
    out.set(h, 0);
    written += h.byteLength;
  }
  const bodyStart = Math.max(start, SEGMENTED_MEDIA_HEADER_BYTES) - SEGMENTED_MEDIA_HEADER_BYTES;
  const bodyEnd = end - SEGMENTED_MEDIA_HEADER_BYTES;
  if (bodyEnd <= bodyStart) return out;
  const first = Math.floor(bodyStart / sealedSeg);
  const last = Math.min(count - 1, Math.floor((bodyEnd - 1) / sealedSeg));
  for (let i = first; i <= last; i++) {
    const sealed = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: segmentNonce(iv, i, i === count - 1), additionalData: header },
        key,
        plaintext.subarray(i * seg, Math.min((i + 1) * seg, plaintext.byteLength)) as BufferSource
      )
    );
    const segAt = i * sealedSeg;
    const from = Math.max(bodyStart, segAt) - segAt;
    const to = Math.min(bodyEnd, segAt + sealed.byteLength) - segAt;
    out.set(sealed.subarray(from, to), written);
    written += to - from;
  }
  return out;
}

/**
 * Gives an open session (its staged parts, its slot among the owner's open sessions, its budget)
 * back to the server: `DELETE /session/:id`. Never throws, and SAYS WHETHER THE SERVER ANSWERED:
 * `answered` for a 2xx, or media-service's own 403/404/409 (not this owner's, already gone,
 * completed - nothing a retry would change); `unanswered` for a transport failure, an edge page, a
 * 5xx or a refused token, which the durable release mark (`uploadReleaseMarks.ts`) retries.
 */
export async function releaseUploadSession(
  port: ResumableUploadPort,
  uploadId: string,
  why: string,
  log: (line: string) => void
): Promise<ReleaseAnswer> {
  try {
    const res = await port.request('DELETE', `/${uploadId}`, null);
    if (res.ok || sessionAnswered(res, 403, 404, 409)) {
      log(`[UPLOAD-RESUME] session ${uploadId} released (${why}): HTTP ${res.status}`);
      return 'answered';
    }
    log(
      `[UPLOAD-RESUME] session ${uploadId} NOT released (${why}): HTTP ${res.status}, still owed`
    );
    return 'unanswered';
  } catch (e) {
    log(`[UPLOAD-RESUME] session ${uploadId} NOT released (${why}), still owed: ${String(e)}`);
    return 'unanswered';
  }
}

/**
 * The SERVER said this session is gone (404) or not in a state to take this request (409) - read
 * from the answer's ORIGIN as well as its status: a non-JSON 404/409 is the edge or a proxy speaking
 * (a deploy, a restart), which says nothing about the session and is retried like any edge answer.
 */
function sessionAnswered(res: Response, ...statuses: number[]): boolean {
  return statuses.includes(res.status) && responseOrigin(res) === 'gateway';
}

/**
 * Uploads `plaintext` as a `segmented-v1` blob through a resumable session, resuming what `state`
 * names. NO PART THE SERVER HOLDS IS SENT AGAIN, and a session the server already completed is
 * answered from its memo without a byte (a kill between `complete` and the ref's write).
 *
 * Throws what the outbox already classifies: a `MediaUploadError` for an answer (typed at the throw,
 * `sessionLost` when the session is gone and could not be reopened within {@link RESUMABLE_MAX_ROUNDS}),
 * a transport failure as the transport threw it, `UploadAbortedError` on any abort. Only a refusal
 * for good releases the session here; anything else keeps it for the next call, and a withdrawal
 * releases it through {@link releaseUploadSession}.
 */
export async function uploadResumable(
  opts: ResumableUploadOptions
): Promise<ResumableUploadResult> {
  const { plaintext, port, log, transport, retentionClass } = opts;
  const encoding: ResumableBlobEncoding = opts.encoding ?? SEGMENTED_MEDIA_ENCODING;
  const singleBlock = encoding === 'single-block';
  const digest = await sha256Hex(plaintext);
  let state = opts.state;
  /**
   * A SESSION THIS CALL STOPS USING IS GIVEN BACK: it holds a slot among the owner's open sessions
   * (4) and its declared bytes against their staging budget until the 24 h sweep, and the row that
   * named it is about to name another, so nothing else would ever release it. Best effort.
   */
  const supersede = (uploadId: string | undefined, why: string) => {
    if (uploadId) void releaseUploadSession(port, uploadId, `superseded: ${why}`, log);
  };
  if (state && (state.encoding ?? SEGMENTED_MEDIA_ENCODING) !== encoding) {
    log(
      `[UPLOAD-RESUME] the saved session was opened as ${state.encoding ?? SEGMENTED_MEDIA_ENCODING}, this upload is ${encoding} - discarded, a new key and session`
    );
    supersede(state.uploadId, 'another encoding');
    state = undefined;
  }
  if (
    state &&
    (state.plaintextSha256 !== digest || state.plaintextBytes !== plaintext.byteLength)
  ) {
    // A state opened for OTHER bytes (a re-prepared take): resealing under its nonces would reuse
    // them with a different plaintext. Never resumed; a new key and a new session.
    log(
      `[UPLOAD-RESUME] the saved session was opened for other bytes (${state.plaintextBytes} vs ${plaintext.byteLength}) - discarded, a new key and session`
    );
    supersede(state.uploadId, 'other bytes');
    state = undefined;
  }
  if (!state) {
    const { keyHex } = await generateMediaCek();
    const { ivHex } = generateMediaIv();
    state = {
      keyHex,
      ivHex,
      plaintextSha256: digest,
      plaintextBytes: plaintext.byteLength,
      ...(singleBlock ? { encoding } : {}),
    };
  }
  const key = await importSealingKey(state.keyHex);
  const iv = hexDecode(state.ivHex);
  const totalBytes = singleBlock
    ? plaintext.byteLength + SEGMENT_TAG_BYTES
    : segmentedCiphertextLength(plaintext.byteLength);
  const header = singleBlock
    ? null
    : encodeSegmentedHeader(SEGMENTED_MEDIA_SEGMENT_BYTES, plaintext.byteLength);
  const resultEncoding = singleBlock ? {} : { encoding: SEGMENTED_MEDIA_ENCODING };

  /**
   * The single block, sealed once on the first part this call sends (never when nothing is owed).
   * Memoised as a PROMISE: two parts in flight ask for it in the same turn, and a value memo would
   * let both start a seal of the whole file.
   */
  let block: Promise<Uint8Array> | null = null;
  const sealRange = async (start: number, end: number): Promise<Uint8Array<ArrayBuffer>> => {
    if (!singleBlock) return sealBlobRange(plaintext, key, iv, start, end);
    block ??= crypto.subtle
      .encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, plaintext as BufferSource)
      .then((sealed) => new Uint8Array(sealed));
    return (await block).slice(start, end);
  };

  const answer = async (res: Response, what: string, sessionLost = false) => {
    throw await uploadRefusalFrom(res, what, { sessionLost });
  };

  /** Opens a session for these bytes; persists the state before any part leaves. */
  const open = async (): Promise<void> => {
    const res = await port.request(
      'POST',
      '',
      JSON.stringify({
        retentionClass,
        totalBytes,
        partBytes: opts.partBytes ?? REEL_UPLOAD_PART_BYTES,
        ...(header ? { header: hexEncode(header) } : { encoding }),
        ...(opts.away ? { ticket: true } : {}),
      }),
      transport && { signal: transport.signal }
    );
    if (!res.ok) await answer(res, 'upload session init failed');
    // A portal's 2xx opened no session: NotFromApiError, a transport failure the outbox retries.
    const body = (await readApiJson(res, 'POST /api/media/upload/session', transport?.signal)) as {
      uploadId?: unknown;
      partBytes?: unknown;
      ticket?: unknown;
    };
    if (typeof body.uploadId !== 'string' || typeof body.partBytes !== 'number') {
      throw new Error('[UPLOAD-RESUME] init answered no uploadId/partBytes');
    }
    const ticket = typeof body.ticket === 'string' ? body.ticket : undefined;
    if (opts.away && !ticket) {
      log(`[UPLOAD-AWAY] session ${body.uploadId} has no ticket: it resumes when the app returns`);
    }
    state = { ...state!, uploadId: body.uploadId, partBytes: body.partBytes, ticket };
    log(`[UPLOAD-RESUME] session ${body.uploadId} opened: ${totalBytes} bytes`);
    await opts.persist(state);
  };

  /** The server's fact for the current session, or `null` when it no longer has it (404). */
  const status = async (): Promise<SessionStatus | null> => {
    const res = await port.request(
      'GET',
      `/${state!.uploadId}`,
      null,
      transport && { signal: transport.signal }
    );
    if (sessionAnswered(res, 404)) return null;
    if (!res.ok) await answer(res, 'upload session status failed');
    return (await readApiJson(
      res,
      'GET /api/media/upload/session/:id',
      transport?.signal
    )) as SessionStatus;
  };

  const release = (why: string) => {
    const id = state?.uploadId;
    // Never awaited by the failure it follows: the server's sweep is the backstop.
    if (id) void releaseUploadSession(port, id, why, log);
  };

  /** Resolves when the app is back on the screen; replaced at each leaving. */
  let returned: Promise<void> = Promise.resolve();
  let resume: () => void = () => undefined;
  /** Gives the shell every part of the round in progress that the server does not hold. */
  let handOff: () => void = () => undefined;
  /** Bumped by each hand-off: an older one ends at its next step, so only the latest sends. */
  let handOffs = 0;
  /** The hand-offs in turn: a new one starts once the older one's pending part is answered. */
  let handing: Promise<void> = Promise.resolve();
  const stopWatching = opts.away?.watch({
    left: () => {
      returned = new Promise((resolve) => (resume = resolve));
      handOff();
    },
    back: () => {
      if (state?.uploadId) opts.away!.cancel(state.uploadId);
      resume();
    },
  });

  try {
    for (let round = 1; ; round++) {
      let received = new Set<number>();
      // Before the status is read, so that it counts what the shell sent and nothing else sends.
      if (state.uploadId && opts.away && !opts.away.isAway()) opts.away.cancel(state.uploadId);
      if (state.uploadId) {
        const fact = await status();
        if (fact?.mediaId) {
          log(`[UPLOAD-RESUME] session ${state.uploadId} was already completed: no byte re-sent`);
          return {
            mediaId: fact.mediaId,
            keyHex: state.keyHex,
            ivHex: state.ivHex,
            ...resultEncoding,
          };
        }
        if (!fact || fact.totalBytes !== totalBytes || fact.partBytes !== state.partBytes) {
          // Gone (the 24 h window, the 15 min empty one, a cancel) or not ours to resume: the same
          // key, a new session - every part again, said once, since it is the costly branch.
          log(
            `[UPLOAD-RESUME] session ${state.uploadId} ${fact ? 'does not match these bytes' : 'is gone on the server'} - reopening, every part again`
          );
          // One that still exists but does not match is ours to give back; a gone one is not.
          if (fact) supersede(state.uploadId, 'does not match these bytes');
          state = { ...state, uploadId: undefined, partBytes: undefined, ticket: undefined };
        } else {
          received = new Set(fact.received);
          log(
            `[UPLOAD-RESUME] session ${state.uploadId} resumed: the server holds ${received.size}/${fact.totalParts} part(s)`
          );
        }
      }
      if (!state.uploadId) await open();
      const partBytes = state.partBytes!;
      const parts = Math.ceil(totalBytes / partBytes);
      if (partBytes > MEDIA_REQUEST_BODY_BUDGET_BYTES) {
        throw new Error(`[UPLOAD-RESUME] a part of ${partBytes} bytes is over the body budget`);
      }
      // PROGRESS IS THE SERVER'S COMMITTED BYTES PLUS WHAT THE PARTS IN FLIGHT HAVE MOVED: an attempt
      // starts from what the server says it holds, never from zero.
      let held = [...received].reduce(
        (sum, i) => sum + Math.min(partBytes, totalBytes - i * partBytes),
        0
      );
      const moving = new Map<number, number>();
      const report = () => {
        let inFlight = 0;
        for (const n of moving.values()) inFlight += n;
        transport?.onProgress?.({ loaded: held + inFlight, total: totalBytes, committed: held });
      };
      report();
      let handed = false;
      handOff = () => {
        const mine = ++handOffs;
        const over = () => handOffs !== mine || !opts.away!.isAway();
        const run = async () => {
          const { uploadId, ticket } = state!;
          if (!uploadId || !ticket || over()) return;
          // Parts in flight included: the page may be killed before they land.
          const missing = Array.from({ length: parts }, (_, i) => i).filter(
            (i) => !received.has(i)
          );
          log(`[UPLOAD-AWAY] session ${uploadId}: handing ${missing.length} part(s) to the phone`);
          handed = true;
          try {
            for (const i of missing) {
              const bytes = await sealRange(
                i * partBytes,
                Math.min(totalBytes, (i + 1) * partBytes)
              );
              // The app may have returned, or left anew, while it was sealed.
              if (over()) return;
              // One at a time, each acknowledged: a low-memory phone never holds the file in base64.
              if (!(await opts.away!.send(uploadId, i, ticket, bytes))) {
                log(
                  `[UPLOAD-AWAY] session ${uploadId}: part ${i} not kept, the rest waits for the app`
                );
                return;
              }
              if (over()) return;
            }
          } finally {
            // A newer hand-off of this session is still at work.
            if (handOffs === mine) opts.away!.done(uploadId);
          }
        };
        handing = handing
          .then(run)
          .catch((e) =>
            log(`[UPLOAD-AWAY] session ${state?.uploadId} not handed off: ${String(e)}`)
          );
      };
      if (opts.away?.isAway()) {
        returned = new Promise((resolve) => (resume = resolve));
        handOff();
      }
      const owed = Array.from({ length: parts }, (_, i) => i).filter((i) => !received.has(i));
      let reread = false;
      let failure: { error: unknown } | null = null;
      let handedBack = false;
      const roundStarted = Date.now();
      const sentBefore = held;
      /**
       * THE SECOND LANE OPENS ONLY ONCE THIS ROUND HAS COMMITTED A PART (review of #3661). Two parts
       * started together share the link from their first byte: on an uplink cut every N seconds with
       * N x rate under two parts (40 KB/s cut every 30 s), neither ever commits, every attempt ends
       * with nothing the server holds, and the outbox gives up after three. One lane first means
       * every round that moves a part's worth of bytes commits it - what the serial writer did. Also
       * opened when the first lane ends, so a round that ends without a commit never waits on it.
       */
      let widen!: () => void;
      const widened = new Promise<void>((resolve) => (widen = resolve));
      /**
       * One lane of {@link RESUMABLE_PARTS_IN_FLIGHT}: takes the next owed part until none is left,
       * or until another lane met an answer that ends the round. A failure of one lane does not
       * abort the other's part: that part's bytes count once the server answered for it.
       */
      const lane = async (): Promise<void> => {
        while (!reread && !failure && owed.length > 0) {
          // The phone has the rest: no new part until the app returns, then the server is asked again.
          if (opts.away?.isAway() && state!.ticket) {
            await untilReturned(returned, transport?.signal);
            reread = true;
            handedBack = true;
            return;
          }
          const i = owed.shift()!;
          const start = i * partBytes;
          const end = Math.min(totalBytes, start + partBytes);
          try {
            const body = await sealRange(start, end);
            moving.set(i, 0);
            const res = await port.request(
              'PUT',
              `/${state!.uploadId}/parts/${i}`,
              new Blob([body], { type: 'application/octet-stream' }),
              transport && {
                ...transport,
                onProgress: (p) => {
                  moving.set(i, p.loaded);
                  report();
                },
              }
            );
            moving.delete(i);
            if (sessionAnswered(res, 404, 409)) {
              // Closed under us (expired, cancelled elsewhere) or being completed: re-read the fact.
              log(`[UPLOAD-RESUME] part ${i} answered ${res.status} - re-reading the session`);
              reread = true;
              return;
            }
            if (!res.ok) await answer(res, `upload part ${i + 1}/${parts} failed`);
            // A portal's 200 stored nothing: counting the part as held would complete a session
            // the server never filled. The header proves who answered; the part is re-sent.
            // The thrown NotFromApiError carries the status and content type: the one log line.
            assertAnsweredByApi(res, 'PUT /api/media/upload/session/:id/parts/:index');
            held += end - start;
            received.add(i);
            report();
            widen();
          } catch (e) {
            moving.delete(i);
            failure ??= { error: e };
            return;
          }
        }
      };
      const extra = Math.min(RESUMABLE_PARTS_IN_FLIGHT, owed.length) - 1;
      await Promise.all([
        lane().finally(widen),
        ...Array.from({ length: Math.max(0, extra) }, () => widened.then(lane)),
      ]);
      // THE RATE THIS DEVICE REACHED, in the session log: what the iPhone's "40 to 65 KB/s" could
      // not be read from (2026-11-16). Committed bytes only, so a cut part does not inflate it.
      const elapsed = Date.now() - roundStarted;
      if (held > sentBefore) {
        log(
          `[UPLOAD-RESUME] session ${state.uploadId} round ${round}: ${held - sentBefore} bytes committed in ${elapsed} ms (${Math.round((held - sentBefore) / Math.max(1, elapsed))} KB/s), ${received.size}/${parts} part(s) held`
        );
      }
      if (failure) throw (failure as { error: unknown }).error;
      // A hand-back is not a failed round: it costs none of {@link RESUMABLE_MAX_ROUNDS}.
      if (handedBack) {
        round--;
        continue;
      }
      if (!reread) {
        if (handed) opts.away!.cancel(state.uploadId!);
        const res = await port.request(
          'POST',
          `/${state.uploadId}/complete`,
          null,
          transport && { signal: transport.signal }
        );
        if (res.ok) {
          const { mediaId } = (await readApiJson(
            res,
            'POST /api/media/upload/session/:id/complete',
            transport?.signal
          )) as { mediaId?: unknown };
          if (typeof mediaId !== 'string')
            throw new Error('[UPLOAD-RESUME] complete answered no mediaId');
          log(`[UPLOAD-RESUME] session ${state.uploadId} completed -> ${mediaId}`);
          return {
            mediaId,
            keyHex: state.keyHex,
            ivHex: state.ivHex,
            ...resultEncoding,
          };
        }
        if (!sessionAnswered(res, 404, 409)) await answer(res, 'upload session complete failed');
        // BEING COMPLETED ELSEWHERE is an answer by its `code`, never by its message: every part is
        // held and a re-read would find the same session, so the rounds are not burnt on it. The
        // attempt ends with the 409 (retried with backoff, the session kept); the next one reads the
        // memo's mediaId once that completion has written it.
        if (
          res.status === 409 &&
          refusalCodeOf(
            await res
              .clone()
              .text()
              .catch(() => '')
          ) === UPLOAD_COMPLETING
        ) {
          log(
            `[UPLOAD-RESUME] session ${state.uploadId} is being completed by another replica - keeping it for the next attempt`
          );
          throw await uploadRefusalFrom(res, 'upload session is being completed');
        }
        log(`[UPLOAD-RESUME] complete answered ${res.status} - re-reading the session`);
      }
      if (round >= RESUMABLE_MAX_ROUNDS) {
        throw await uploadRefusalFrom(
          new Response(null, { status: 404 }),
          `upload session could not be completed in ${RESUMABLE_MAX_ROUNDS} rounds`,
          { sessionLost: true }
        );
      }
    }
  } catch (e) {
    // A REFUSAL FOR GOOD ends this upload: give the session (and its budget) back now. Anything
    // else - no answer, a 5xx, an edge page, a local failure, any abort - keeps it. AN ABORT IS NOT A
    // WITHDRAWAL: a teardown aborts too, and its row resumes at the next launch. The member's
    // withdrawal releases the session itself, from the id it reads in the row ({@link
    // releaseUploadSession}), which covers the entries with no transfer running to abort.
    // Decided by type (`uploadRefusalCause` reads status and origin).
    const cause = e instanceof UploadAbortedError ? null : uploadRefusalCause(e);
    if (cause) release(`refused: ${cause}`);
    else
      log(
        `[UPLOAD-RESUME] attempt ended (${e instanceof Error ? e.name : typeof e}${isTransportFailure(e) ? ', no answer' : ''}) - session ${state?.uploadId ?? '(none)'} kept for the next attempt`
      );
    throw e;
  } finally {
    // The shell's work is left running: after a failure with the app away, it is the only sender.
    stopWatching?.();
  }
}

/** Waits for the app's return; a cancel of the upload ends the wait as it ends a request. */
function untilReturned(returned: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return returned;
  if (signal.aborted) return Promise.reject(new UploadAbortedError(signal.reason));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new UploadAbortedError(signal.reason));
    signal.addEventListener('abort', onAbort, { once: true });
    void returned.then(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
}
