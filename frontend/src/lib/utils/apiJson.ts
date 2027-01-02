/**
 * A 2xx THAT IS NOT THE API'S JSON DID NOT COME FROM THE API.
 *
 * Every first-party endpoint this client reads answers a JSON body with a JSON content type (Nest
 * serialises what a handler returns as `application/json`). A captive portal, a hotel or campus
 * login page, a proxy that rewrites traffic: each can answer ANY request with `200 text/html`, and
 * that `200` is not the server's verdict on the request - the request never reached it. Reading such
 * a body as "accepted, its answer unreadable" is what silently lost a sent message under a portal
 * (cross-client rig, `1.4.1-alpha.3`): the outbox dropped an entry the server never received.
 *
 * So the question "who answered?" is decided HERE, at the throw, from facts the response already
 * carries, and travels as a type: {@link NotFromApiError} is a {@link TransportFailureError}, so
 * the one predicate (`isTransportFailure`) and every caller that already keeps and retries on a
 * transport failure read it with no new branch.
 *
 * - The CONTENT TYPE decides first ({@link responseOrigin}, the helper the refusal paths already
 *   use to tell the edge from the gateway): a 2xx without a JSON type was not written by the API,
 *   and its body is never read.
 * - A JSON type whose body does not PARSE is not the API's answer either (an empty body, a
 *   truncated one): the same type, carrying the parse error as its cause.
 * - A body that parses is the API's answer, WHATEVER ITS SHAPE: a field it lacks (a server older
 *   than the field) is the caller's question, never this helper's.
 * - A body LOST on the way (the stream failed after the head) is no answer either:
 *   {@link AnswerBodyLostError}, a transport failure too.
 */

import { isContractRefusalCode } from './refusalContract';
import { TransportFailureError } from './transportFailure';
import { redactRequestText } from './requestPath';
import { isAccountSuspendedBody } from './suspensionRefusal';

/**
 * WHO ANSWERED: our gateway (`gateway`, a JSON body) or something in front of it (`edge`: the host's
 * CrowdSec WAF 'Ban' page, a CDN or proxy error page - HTML or any non-JSON body).
 *
 * Read from the `Content-Type` HEADER, never from the body's words. The same status means opposite
 * things by origin: a gateway 403 is a verdict on the caller, an edge 403 is a verdict on the
 * network path and says nothing about the caller. Classify it at the THROW with this one helper.
 */
export type ResponseOrigin = 'gateway' | 'edge';

/**
 * The header a service of ours puts on an answer whose body is not JSON (an image), the one
 * mechanism proving its origin there (server: `utils/api-answer.ts`).
 */
const API_ANSWER_HEADER = 'x-canari-api';

/**
 * See {@link ResponseOrigin}. A response with neither a JSON content type nor
 * {@link API_ANSWER_HEADER} was not written by the gateway.
 */
export function responseOrigin(res: Pick<Response, 'headers'>): ResponseOrigin {
  const type = res.headers.get('content-type') ?? '';
  return /json/i.test(type) || res.headers.get(API_ANSWER_HEADER) !== null ? 'gateway' : 'edge';
}

/**
 * WHO REFUSED, for a refusal whose reading DESTROYS something (a sign-out, a retired conversation, a
 * forgotten exit): `gateway` only when the JSON body is one of the three shapes our services write.
 *
 * - NEST'S ENVELOPE, whose `statusCode` repeats the HTTP status (`{ statusCode, message, error }`):
 *   no service here installs an exception filter, so every `HttpException` built from a string and
 *   every guard refusal leaves in that shape.
 * - A CODED REFUSAL, `{ code, message, ...extra }` (`refusalBody`): an `HttpException` built from an
 *   OBJECT is serialised as that object alone, WITHOUT `statusCode`. Believed only when `code` is
 *   one of the shared contract's ({@link isContractRefusalCode}) - the membership refusals
 *   (`NOT_A_MEMBER`, `MEMBERSHIP_NOT_ALLOWED`) a removed member is answered with take this shape,
 *   and reading them as the edge's kept a removed member's conversation and replayed an owed leave
 *   forever. An unknown `code` string proves nothing.
 * - THE 409 OF A SEAT AWAITING ADMISSION, `{ error: 'awaiting_admission', message }`
 *   ({@link isAwaitingAdmissionBody}): the delivery service's answer to a pending member, which no
 *   reader destroys anything on - recognised so a log or an error names its origin truthfully.
 *
 * WHY THE HEADER ALONE IS NOT ENOUGH HERE: the estate sits behind an edge that can answer in JSON
 * too (a WAF or CDN block page served as `application/json`, `{ type, title, status, detail,
 * error_code }`). Its body never repeats the status as `statusCode` and never carries a contract
 * code, so these shapes separate it where {@link responseOrigin} cannot. The gateway's own error
 * pages (nginx) imitate the envelope for 413/429/5xx, and for a 404 under `/api/media/public/live/`:
 * no destructive reader acts on a 5xx, nor on that route. ONE acts on a 413 or a 429:
 * `poolRefusedUnstored` (`keyPackages.ts`) forgets a key package pool, which is safe whoever wrote
 * the page, because nginx gives both before it proxies the request. A body that does not parse is the
 * edge's. The body is read from a CLONE, so the caller can still
 * read or report the original.
 *
 * Non-destructive readings keep {@link responseOrigin}: a misread there costs a retry, not a state.
 */
export async function refusalOrigin(res: Response): Promise<ResponseOrigin> {
  if (responseOrigin(res) === 'edge') return 'edge';
  let body: unknown;
  try {
    body = JSON.parse(await res.clone().text());
  } catch (e) {
    console.debug(`[HTTP] a ${res.status} with a JSON type did not parse - read as the edge's:`, e);
    return 'edge';
  }
  if (!body || typeof body !== 'object') {
    console.debug(`[HTTP] a ${res.status} whose JSON is not an object - read as the edge's`);
    return 'edge';
  }
  const { statusCode, code } = body as { statusCode?: unknown; code?: unknown };
  // A SUSPENSION IS NEITHER A MEMBERSHIP NOR A SESSION VERDICT: nginx writes it in Nest's envelope
  // (`statusCode` repeats the 403), which would otherwise read as the delivery service's own refusal.
  // Read as the edge's, so no destructive reader acts on it; `raiseIfSuspended` is the typed path.
  if (isAccountSuspendedBody(body)) {
    console.debug(
      `[HTTP] a ${res.status} carrying ACCOUNT_SUSPENDED - read as no verdict on anything`
    );
    return 'edge';
  }
  if (statusCode === res.status || isContractRefusalCode(code)) return 'gateway';
  if (isAwaitingAdmissionBody(res.status, body)) return 'gateway';
  console.debug(
    `[HTTP] a ${res.status} JSON body is neither Nest's envelope, a contract refusal code nor an awaiting-admission answer` +
      ` (code ${typeof code === 'string' ? code : 'absent'}) - read as the edge's`
  );
  return 'edge';
}

/** The `error` the delivery service names a seat still awaiting a member's admission with. */
export const AWAITING_ADMISSION_ERROR = 'awaiting_admission';

/**
 * Whether a parsed refusal body is the delivery service's 409 for a seat still awaiting a member's
 * admission (`awaitingAdmissionRefusal`, `{ error: 'awaiting_admission', message }`). Status AND
 * field, the one reading `awaitingAdmissionFrom` (`mlsDeliveryApi.ts`) and {@link refusalOrigin} share.
 *
 * @param status The HTTP status of the refusal.
 * @param body Its parsed JSON body.
 */
export function isAwaitingAdmissionBody(status: number, body: unknown): boolean {
  return (
    status === 409 &&
    !!body &&
    typeof body === 'object' &&
    (body as { error?: unknown }).error === AWAITING_ADMISSION_ERROR
  );
}

/**
 * A 2xx answered by something IN FRONT of the API - its body is not the API's JSON. No answer from
 * the API, so nothing it would have decided may be assumed: the caller keeps what it was sending
 * and retries exactly as for any other transport failure.
 */
export class NotFromApiError extends TransportFailureError {
  /** What was being asked, for the log (`POST /api/mls/send`), as a log may name it (requestPath.ts). */
  readonly where: string;

  constructor(
    where: string,
    /** The status the impostor answered with - a 2xx, which is the whole point. */
    readonly status: number,
    /** The `Content-Type` it sent, or null when it sent none. */
    readonly contentType: string | null,
    /** The parse error, when the type claimed JSON and the body was not; null otherwise. */
    cause: unknown = null
  ) {
    super(
      cause,
      `${redactRequestText(where)} answered ${status} with ${contentType ?? 'no content type'}` +
        `${cause === null ? '' : ` and an unparseable body (${String(cause)})`}` +
        ' - not the API, read as no answer'
    );
    this.where = redactRequestText(where);
    this.name = 'NotFromApiError';
  }
}

/**
 * A 2xx that DID come from the API (its JSON content type, a body that parsed) but whose shape is
 * none the route documents. Distinct from {@link NotFromApiError}, which says the answerer was not
 * the API at all: here the API spoke and said something this build cannot read (a newer or older
 * server), so the log must not blame a portal. Still a transport failure for every caller: nothing
 * it would have decided may be assumed.
 */
export class UnexpectedApiShapeError extends TransportFailureError {
  constructor(
    /** What was being asked, for the log (`GET /api/mls/groups/:id`). */
    readonly where: string,
    /** The 2xx status it answered with. */
    readonly status: number,
    /** What shape was expected, for the log. */
    readonly expected: string
  ) {
    super(
      null,
      `${where} answered ${status} with JSON of an unexpected shape (wanted ${expected})`
    );
    this.name = 'UnexpectedApiShapeError';
  }
}

/**
 * Throws {@link NotFromApiError} unless `res` carries the API's JSON content type. For a 2xx whose
 * BODY the caller does not need: the header alone proves who answered. The unread body is released.
 *
 * @param where What was asked, for the log line the caller writes from the error.
 */
export function assertAnsweredByApi(res: Response, where: string): void {
  if (responseOrigin(res) === 'gateway') return;
  res.body?.cancel().catch((e: unknown) => {
    console.debug(`[HTTP] ${where}: the non-API body could not be released:`, e);
  });
  throw new NotFromApiError(where, res.status, res.headers.get('content-type'));
}

/**
 * A 2xx whose head arrived and whose BODY was lost on the way (the stream failed: the engine's
 * `TypeError`, Tauri's string). The answer never reached the caller, so it is NO ANSWER - a
 * {@link TransportFailureError}, read by every caller exactly as a request nobody answered. It used to
 * escape as the engine's own error, which no predicate reads as a transport failure: the boot refresh
 * took it as a verdict and sent the user to login. Whether the server acted on the request is as
 * unknown as after any lost answer, and the callers already hold that ambiguity (the outbox
 * resubmits, receivers deduplicate; a commit is resubmitted until the gate answers).
 *
 * THE REFRESH IS THE ONE PLACE THIS DOES NOT FULLY HEAL. A refresh 200 whose body is lost may have
 * ROTATED the credential server-side. Where the cookie carries it, the jar may still hold the new
 * one. Where the client carries its own token (`X-Canari-Refresh`: iOS, macOS, Linux), it still holds
 * the OLD one: a retry within the 60 s rotation grace is answered from the grace and heals, a retry
 * after it presents a replaced token and the session is REVOKED as a replay. Bounded (the boot
 * retries on the user's tap or the `online` event) and rare; recorded in offline-and-weak-network.
 */
export class AnswerBodyLostError extends TransportFailureError {
  constructor(
    /** What was being asked, for the log. */
    readonly where: string,
    /** The status whose body was lost. */
    readonly status: number,
    cause: unknown
  ) {
    super(
      cause,
      `${where} answered ${status} and its body was lost (${String(cause)}) - no answer`
    );
    this.name = 'AnswerBodyLostError';
  }
}

/**
 * The parsed JSON body of a 2xx from the API, or {@link NotFromApiError} when the response is not
 * the API's (see the module comment for the three cases), or {@link AnswerBodyLostError} when the body
 * read itself fails. A read the CALLER cancelled rejects with its own error, untouched: decided from
 * the caller's `signal` being aborted - a fact - never from the error's words, since an abort WITH a
 * reason (`abort('cancel')`) and Tauri's `Error('Request cancelled')` are no `AbortError`.
 *
 * @param where What was asked, for the log line the caller writes from the error.
 * @param signal The signal the request was sent under, when the caller can cancel it.
 */
export async function readApiJson(
  res: Response,
  where: string,
  signal?: AbortSignal | null
): Promise<unknown> {
  assertAnsweredByApi(res, where);
  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new AnswerBodyLostError(where, res.status, e);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    throw new NotFromApiError(where, res.status, res.headers.get('content-type'), e);
  }
}
