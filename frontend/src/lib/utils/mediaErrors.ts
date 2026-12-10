/**
 * The single classification of "this media is gone for good".
 *
 * Chat media (retention class `ephemeral`) are garbage-collected server-side after 90 days without
 * an access - every other class, and an object with none, is kept (media-service `isSweepable`) -
 * so a download can fail for a reason no retry, no reload and no other device can repair. That is a DIFFERENT
 * fact from "the download failed", and every surface that renders media has to be able to tell
 * them apart - otherwise a permanent absence is displayed as a transient error, which is a lie
 * the user acts on (they retry, they blame the network, they ask the sender to resend).
 *
 * WHY A CLASS AND NOT A STRING
 * ----------------------------
 * The server answers 410 and the transport layer used to throw `new Error('MEDIA_PURGED_...')`,
 * leaving each call site to sniff the message with `String.includes`. Branching on an error
 * MESSAGE is branching on prose: it survives no refactor, no wrapper, and no translation, and
 * the one surface that did it was the only surface that handled the case at all - the other
 * three rendered a generic failure, and one of them printed the raw token to the user.
 * The type is the contract; `isMediaPurgedError` is the only reader of it.
 */

import { ApiRefusalError, responseOrigin, type ResponseOrigin } from './apiRefusal';
import {
  isSuspendedFailure,
  markDeadlineIfSuspended,
  markIfSuspended,
  suspensionStamp,
  type SuspensionStamp,
} from './suspensionEpoch';
import { BodyInterruptedError, StalledRequestError } from '$lib/mls-client/progressDeadline';
import { SegmentedMediaError, isWrittenByNewerClient } from '$lib/mediaSegmented';
import { isTransportFailure, typeBareFetchRejection } from './transportFailure';
import { m } from '$lib/paraglide/messages';

/** Wire-level marker kept as the message so existing logs stay greppable. */
export const MEDIA_PURGED_MESSAGE = 'MEDIA_PURGED_BY_RETENTION';

/** Thrown when the media service answers 410: the blob was purged by the retention policy. */
export class MediaPurgedError extends Error {
  constructor() {
    super(MEDIA_PURGED_MESSAGE);
    this.name = 'MediaPurgedError';
  }
}

/**
 * True when a rejection means "purged by retention" rather than "the download failed".
 *
 * @param err  Any rejection value caught around a media download.
 */
export function isMediaPurgedError(err: unknown): boolean {
  return err instanceof MediaPurgedError;
}

/**
 * The media service never answered: the request failed in transport (offline, captive portal, DNS,
 * TLS, a dropped connection). Retrying can repair it, and the reader's network is what to check.
 *
 * Thrown where `fetch` rejects, so the cause is decided by the layer that SAW it - a `TypeError`
 * from `fetch` carries no field saying "network", and reading its message would be prose.
 */
export class MediaUnreachableError extends Error {
  constructor(cause: unknown) {
    super('Media service unreachable', { cause });
    this.name = 'MediaUnreachableError';
  }
}

/**
 * Resolves the credential a media request needs, typing a failure to REACH the refresh endpoint as
 * {@link MediaUnreachableError} - the throw is where the cause is known (1.6.8 logs, 2026-11-09: a
 * refresh failing while the phone was unreachable surfaced as the auth store's transport failure,
 * which `mediaFailureCause` rightly did not know, so it was `other`: an error with a stack, no retry).
 * Anything that is NOT a transport failure (a dead session, a sign-out) passes through untouched.
 *
 * @param resolve The credential lookup, normally `() => getToken()`.
 */
export async function resolveMediaCredential<T>(resolve: () => Promise<T>): Promise<T> {
  try {
    return await resolve();
  } catch (err) {
    if (isTransportFailure(err)) throw new MediaUnreachableError(err);
    throw err;
  }
}

/**
 * Marks `err` as the suspension's ONLY when it is a typed transport cut or deadline expiry: a
 * {@link BodyInterruptedError} (the body stopped), a {@link StalledRequestError}, a
 * `TransportFailureError` or a `RequestDeadlineError`. A decrypt or integrity error raised while the
 * app was off screen keeps its warning: it is not the OS's doing, and hiding it at info would bury a
 * corrupted blob. Never throws.
 */
export function markMediaCutIfSuspended(stamp: SuspensionStamp, err: unknown): boolean {
  if (err instanceof BodyInterruptedError || err instanceof StalledRequestError) {
    return markDeadlineIfSuspended(stamp, err);
  }
  return markIfSuspended(stamp, err);
}

/**
 * Reads the body of a media response that already answered, typing a failure of the READ as
 * {@link MediaUnreachableError}. The head came back (the server answered), then the link dropped
 * while the bytes streamed: `fetch` rejects the body read with a bare `TypeError` ("Load failed"
 * on WebKit), which `mediaFailureCause` filed as `other` - an error with a stack for an outage
 * (a 45 MB file, iPhone 12, 2026-11-18). A body read has no other failure than the stream, so the
 * type is decided here at the throw; the caller's own abort goes up unchanged.
 *
 * @param read   The body read, e.g. `() => res.blob()`.
 * @param signal The holder's abort signal, to tell an abandoned load from a lost link.
 */
export async function readMediaBody<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const stamp = suspensionStamp();
  try {
    return await read();
  } catch (err) {
    if (signal?.aborted) throw err;
    // A body cut while the app was off screen is the suspension's, told at the throw (a 4 MB
    // download cut at a network handover with the app hidden, 1.9.2 log 2026-12-09).
    // A bare TypeError from the stream is the transport failure it says, typed here; any other
    // error (an integrity or decode error) is never marked and keeps its warning.
    const typed = typeBareFetchRejection(err, '', { signal });
    markMediaCutIfSuspended(stamp, typed);
    throw new MediaUnreachableError(typed);
  }
}

/** The media service answered 404: no object by that id - deleted, or never uploaded. Permanent. */
export class MediaNotFoundError extends Error {
  constructor() {
    super('Media not found (404)');
    this.name = 'MediaNotFoundError';
  }
}

/** Any other non-2xx answer to a download. The status is carried, never spelled into prose. */
export class MediaDownloadError extends Error {
  constructor(readonly status: number) {
    super(`Media download failed: ${status}`);
    this.name = 'MediaDownloadError';
  }
}

/**
 * The bytes arrived and do not decrypt: the AES-GCM tag refused them, so they are damaged or were
 * altered in storage. `crypto.subtle` rejects with a bare `OperationError`, which says nothing a
 * catch three components away could tell from any other DOMException - so it is named here.
 */
export class MediaDecryptError extends Error {
  constructor(cause: unknown) {
    super('Media ciphertext failed to decrypt', { cause });
    this.name = 'MediaDecryptError';
  }
}

/**
 * Why a media could not be shown, as the ONE vocabulary every renderer speaks.
 *
 * - `unreachable`: transport failure - retry, check the network.
 * - `expired`: purged by retention (410) - permanent, never in red.
 * - `not-found`: 404 - permanent.
 * - `corrupt`: downloaded but failed to decrypt - a retry re-downloads (the cached copy is evicted).
 *   A segmented stream's refusal (`SegmentedMediaError`: a segment whose tag fails, a blob shorter
 *   or longer than its header) is this cause too, thrown raw by the streaming reader - except an
 *   encoding or header version written by a NEWER client, which is `other`: nothing is damaged.
 * - `other`: anything else (a 5xx, an unexpected throw) - retry.
 */
export type MediaFailureCause = 'unreachable' | 'expired' | 'not-found' | 'corrupt' | 'other';

/**
 * Classifies a rejection caught around a media download - by TYPE, never by message.
 *
 * The only reader of the classes above, exactly as `isMediaPurgedError` is of its own; a renderer
 * switches on the answer and nothing else.
 *
 * @param err  Any rejection value caught around a media download.
 */
export function mediaFailureCause(err: unknown): MediaFailureCause {
  if (err instanceof MediaPurgedError) return 'expired';
  if (err instanceof MediaNotFoundError) return 'not-found';
  if (err instanceof MediaUnreachableError) return 'unreachable';
  if (err instanceof MediaDecryptError) return 'corrupt';
  if (err instanceof SegmentedMediaError) return isWrittenByNewerClient(err) ? 'other' : 'corrupt';
  return 'other';
}

/** Whether trying again can change the answer. A 404 and a retention purge cannot. */
export function isRetryableMediaFailure(cause: MediaFailureCause): boolean {
  return cause !== 'expired' && cause !== 'not-found';
}

/** The rejections {@link logMediaFailure} already reported: one failed fetch, one line. */
const reportedMediaFailures = new WeakSet<object>();

/**
 * The one log line of a media that could not be shown, at the level its cause deserves.
 *
 * A purge or a 404 is the server's ANSWER about an object, expected and permanent: a `warn`. A
 * request that got NO answer (`unreachable`, typed at the throw as `MediaUnreachableError`) is the
 * expected state of an absent link, not a failure of this path: a `warn` naming what is owed - the
 * card's Retry - without a stack. Every other cause is a failure of this path and is logged as one.
 * The cause leads the line so a log read in the field separates them without opening the error.
 *
 * ONCE PER FAILED FETCH, NOT ONCE PER WAITER. Every row that wants the same object joins ONE shared
 * load (`mediaBlobCache`), so when it fails they all receive the SAME rejection value: eight taps on
 * one file logged eight identical lines within 40 ms (1.9.2). The value's identity is the fetch's
 * identity, so a rejection already reported is not reported again - the later waiters get one debug
 * line saying so (a swallowed branch still logs). Only an object can be told apart that way.
 */
export function logMediaFailure(
  where: string,
  cause: MediaFailureCause,
  mediaId: string,
  err: unknown
): void {
  if (typeof err === 'object' && err !== null) {
    if (reportedMediaFailures.has(err)) {
      console.debug(
        `[${where}] media not shown (${cause}) - ${mediaId}: already reported for this fetch`
      );
      return;
    }
    reportedMediaFailures.add(err);
  }
  const line = `[${where}] media not shown (${cause})`;
  if (cause === 'unreachable' && isSuspendedFailure(err)) {
    console.info(
      `${line} - cut by the app's suspension, not the media service; Retry draws it again`,
      mediaId
    );
  } else if (cause === 'unreachable') {
    console.warn(
      `${line} - the media service got no answer, Retry draws it again`,
      mediaId,
      String(err)
    );
  } else if (isRetryableMediaFailure(cause)) console.error(line, mediaId, err);
  else console.warn(line, mediaId, err);
}

/**
 * A refusal answered by the media service on the way UP, carrying the STATUS instead of spelling it.
 *
 * THE SAME ARGUMENT AS `MediaPurgedError` ABOVE, one direction later. The five `!res.ok` sites in
 * `MediaService` threw a plain `Error` whose message held the number, and one of them was worse
 * than that: `Media upload failed: 413 (fichier trop volumineux)` put French words inside a
 * dev-facing English sentence, which was then interpolated whole into a French sentence on screen.
 * **NOTHING read that 413 back out.** The special case existed only to write a different string, so
 * the one refusal a member can act on - your file is too big - was, to the code, indistinguishable
 * from a 500.
 *
 * It lives HERE rather than beside the throws so that a screen mapping an upload failure does not
 * have to import `MediaService` to name the type. That is not hypothetical: `$lib/media` sits in a
 * module cycle (`media` -> `mediaBlobCache` -> `mediaTouch` -> `globalChatSingleton` ->
 * `useMessaging` -> `media`), so importing it first is enough to construct `MediaService` before
 * its own module has finished evaluating.
 */
export class MediaUploadError extends ApiRefusalError {
  constructor(
    status: number,
    message: string,
    /**
     * WHO ANSWERED, read at the throw by the ONE helper {@link responseOrigin}. `edge`: a non-JSON
     * page, which the application never produces (its refusals are JSON) - the host's WAF or a
     * proxy speaking, e.g. the CrowdSec ban page a body over 10 MiB earns. `gateway`: our own
     * service.
     */
    readonly origin: ResponseOrigin = 'gateway',
    /**
     * The refusal says the STAGED SESSION is gone (a chunk route answering 404 after a restart or a
     * sweep). Not a verdict on the file: a fresh session mends it, so it is retried.
     */
    readonly sessionLost = false,
    /**
     * media-service's OWN 429 for the daily `chat-reel` budget, read from the `code` its JSON body
     * carries ({@link CHAT_REEL_OVER_BUDGET}) - a verdict for today, never retried (RC-13). Any other
     * 429 (an open-session limit, the edge) has no such code and stays transient.
     */
    readonly overBudget = false,
    /**
     * media-service's OWN refusal for the member's daily bound on everything they upload, read
     * from the `code` of its JSON body ({@link MEMBER_UPLOAD_OVER_BUDGET}) - a verdict for today
     * too. Its status is a 422, which an app older than the code already fails for good.
     */
    readonly overDailyLimit = false,
    /**
     * media-service's OWN 410 for an account whose erasure is recorded, read from the `code` of its
     * JSON body ({@link OWNER_ERASED}): the credential predates the erasure, so no retry with it is
     * ever accepted. Any other 410 has no such code.
     */
    readonly ownerErased = false
  ) {
    super(status, null, message);
    this.name = 'MediaUploadError';
  }
}

/**
 * Builds the typed refusal for a non-2xx answer to an upload. The sentence is for logs: it carries
 * the status and, for the application's own JSON answers only, a short excerpt - NEVER the HTML of
 * a gateway page (it was 5.75 KB of ban page in every retry line). Nothing reads it back.
 */
export async function uploadRefusalFrom(
  res: Response,
  what: string,
  opts: { sessionLost?: boolean } = {}
): Promise<MediaUploadError> {
  const origin = responseOrigin(res);
  const text = origin === 'gateway' ? await res.text().catch(() => '') : '';
  const excerpt = text ? ` - ${text.slice(0, 160)}` : '';
  return new MediaUploadError(
    res.status,
    `${what} (${res.status}${origin === 'edge' ? ', answered by the edge, not the app' : ''})${excerpt}`,
    origin,
    opts.sessionLost === true,
    res.status === 429 && origin === 'gateway' && isOverBudgetBody(text),
    origin === 'gateway' && refusalCodeOf(text) === MEMBER_UPLOAD_OVER_BUDGET,
    res.status === 410 && origin === 'gateway' && refusalCodeOf(text) === OWNER_ERASED
  );
}

/**
 * The `code` of media-service's 429 for the daily `chat-reel` budget (RC-13) - the ONE 429 that is
 * a verdict. The server's copy is `CHAT_REEL_OVER_BUDGET` in `apps/media-service/src/media/media.service.ts`.
 */
export const CHAT_REEL_OVER_BUDGET = 'chat-reel-over-budget';

/**
 * The `code` of media-service's 422 for the member's daily bound on everything they upload. The
 * server's copy is `MEMBER_UPLOAD_OVER_BUDGET` in `apps/media-service/src/media/media.service.ts`.
 */
export const MEMBER_UPLOAD_OVER_BUDGET = 'member-upload-over-budget';

/**
 * The `code` of media-service's 410 for an account whose erasure is recorded. The server's copy is
 * `OWNER_ERASED` in `apps/media-service/src/media/erased-owners.ts`.
 */
export const OWNER_ERASED = 'OWNER_ERASED';

/**
 * The `code` of media-service's 409 that says ANOTHER replica is completing the upload session now.
 * The session is intact and the completion will end by itself: the upload is retried later with the
 * session kept, never re-read in a loop and never reported as a lost session. The server's copy is
 * `UPLOAD_COMPLETING` in `apps/media-service/src/media/upload-session.ts`.
 */
export const UPLOAD_COMPLETING = 'upload-completing';

/** The `code` an application JSON body carries, or `null`: a body that is not JSON carries none. */
export function refusalCodeOf(text: string): string | null {
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body !== 'object' || body === null) return null;
    const code = (body as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  } catch {
    return null;
  }
}

/** Whether an application JSON body carries the over-budget code. A body that is not JSON does not. */
export function isOverBudgetBody(text: string): boolean {
  return refusalCodeOf(text) === CHAT_REEL_OVER_BUDGET;
}

/** The application's own statuses that say no to THIS upload and that no retry changes. */
const REFUSED_BY_THE_APP = [400, 403, 404, 422];

/**
 * Why an upload was REFUSED for good, or `null` when trying again could change the answer.
 *
 * AN ANSWER IS NEVER TRANSIENT: the server (or the gateway in front of it) has said no to THIS
 * request, and sending the same bytes again asks the same question. Read from the TYPE the throw
 * carried (status and origin), never from its message.
 *
 * - `too-large`: 413.
 * - `blocked`: a **403 non-JSON** answer from the EDGE (the host WAF's CrowdSec ban page): the body or
 *   the sender was refused before the application saw it. ONLY that one: a non-JSON 400/404/409/502
 *   from nginx or Cloudflare during a deploy is the infrastructure being briefly wrong, and stays
 *   retried.
 * - `refused`: the application's own 400, 403, 404 or 422, which a retry cannot mend - except a 404
 *   that says the staged chunk session is gone (`sessionLost`): a new session mends that. And its
 *   410 carrying {@link OWNER_ERASED}: the account was erased, and the credential asking predates it.
 *
 * - `over-budget`: media-service's own 429 carrying the daily `chat-reel` budget's code (RC-13).
 * - `over-daily-limit`: its 422 carrying the code of the member's daily bound on every upload.
 *
 * Everything else - 401 (renewed once by `fetchUpload`), 408, 425, any other 429, 5xx, a deadline, a network
 * error - is `null`, retried with backoff.
 */
export function uploadRefusalCause(
  err: unknown
): 'too-large' | 'blocked' | 'refused' | 'over-budget' | 'over-daily-limit' | null {
  if (!(err instanceof MediaUploadError)) return null;
  const { status } = err;
  if (status === 413) return 'too-large';
  if (err.overBudget) return 'over-budget';
  if (err.overDailyLimit) return 'over-daily-limit';
  if (err.origin === 'edge') return status === 403 ? 'blocked' : null;
  if (err.sessionLost) return null;
  if (err.ownerErased) return 'refused';
  return REFUSED_BY_THE_APP.includes(status) ? 'refused' : null;
}

/**
 * The member's sentence for an upload refused by the daily bound, or `null` for anything else: the
 * ONE mapping of that refusal, read by the chat outbox and by every screen that publishes a file
 * (`publishFailureMessage`), so the same answer is never worded twice.
 */
export function overDailyLimitSentence(err: unknown): string | null {
  return uploadRefusalCause(err) === 'over-daily-limit' ? m.upload_over_daily_limit() : null;
}
