/**
 * THE BODY OF `trackedFetch.ts`, parameterised by WHO COUNTS THE REQUEST ({@link RequestTracker}), so
 * the MLS delivery API can count with the service's environment (`mlsServiceEnvironment.ts`) instead
 * of importing the page's connectivity store - a Svelte rune store the browser-wide worker cannot
 * evaluate. `trackedFetch.ts` binds the page's store, and is what every other caller imports.
 *
 * `fetch` that keeps the connectivity store honest AND lives under a deadline - the ONE place both
 * are done, so `apiFetch` and the MLS delivery POST cannot drift apart on either.
 *
 * - OUR API's answer (any status) proves the server is there: reachable, and its time-to-head feeds
 *   the smoothed latency behind the `slow` hint. WHO ANSWERED is read by the ONE helper the refusal
 *   paths and `assertAnsweredByApi` use, {@link responseOrigin}: a captive portal's `511`, a WAF's
 *   HTML `403` or an edge's 5xx page is not the server, so it proves nothing and moves nothing
 *   (`tracked.unproven`). Not marked unreachable either: a route that answers non-JSON on purpose
 *   (media, files) looks the same from the header, and the reader that knows which it asked for
 *   throws `NotFromApiError` itself. EXCEPT on a route that ALWAYS answers JSON
 *   ({@link speaksJsonOnly}: the version probe, the MLS send and commit): there a non-JSON 2xx is
 *   a portal standing in for the server (an HTML 401, 403 or 413 is nginx's own and is an answer), so the server is marked unreachable and its
 *   return - the first JSON answer - is the reconnect edge the held sends wait for. A poll answered
 *   by the same portal stays unproven, so it can neither mark the server up again nor fire a resume.
 * - A transport failure marks the server unreachable - unless the request STRADDLED a suspension
 *   (the app left the screen while it was in flight): that one is the OS's doing, thrown as a
 *   marked (`isSuspendedFailure`) and never fed to the store (`suspensionEpoch.ts`).
 * - A deadline expiry ({@link RequestDeadlineError}) is a transport failure too, but one expiry is
 *   only a stall: the store flips to unreachable after two in a row with nothing answered.
 *
 * Only the transport half is a connectivity signal - a 502 is the server telling us it is there and
 * unhappy, and a status code is an ANSWER: it never logs anyone out from here.
 */

import type { TrackedRequest, TrackRequestOptions } from '$lib/stores/connectivity.svelte';
import { TransportFailureError, stackOfAnswer } from '$lib/utils/transportFailure';
import { assertJsonLeafBudget } from '$lib/utils/jsonLeafBudget';
import {
  isLinkUnprovenSinceEdge,
  markIfSuspended,
  noteAnswerAfterEdge,
  suspensionStamp,
} from '$lib/utils/suspensionEpoch';
import { NotFromApiError, responseOrigin } from '$lib/utils/apiJson';
import { speaksJsonOnly } from '$lib/utils/jsonRoutes';
import { loggedRequestPath } from '$lib/utils/requestPath';
import { raiseIfSuspended } from '$lib/utils/suspensionRefusal';
import { AccountSuspendedError } from '$lib/stores/authErrors';
import {
  StuckReadResentError,
  headLedger,
  markResent,
  originOf,
  type HeadLedger,
} from './stuckReadResend';
import {
  bodyByteLength,
  classOfMethod,
  DEADLINE_MS,
  deadlineFor,
  fetchUnderDeadline,
  type RequestClass,
} from '$lib/utils/requestDeadline';
import type { RoutedInit } from '$lib/utils/fetchRouting';

/**
 * Whether `status` is a success no layer of OURS writes with a non-JSON body: a 2xx (a redirect the
 * engine followed lands here) that is not a body-less 204/205. A 401, 403 or 413 with an HTML body is
 * nginx's own (`auth_request` and the body limit have no JSON `error_page` for every status): a STATUS
 * CODE IS AN ANSWER, so it proves the server is there and moves nothing.
 */
function isForeignSuccess(status: number): boolean {
  return status >= 200 && status < 300 && status !== 204 && status !== 205;
}

/** Bodies above this are mostly upload time, so their head latency says nothing about the link's RTT. */
const LATENCY_BODY_CEILING_BYTES = 16 * 1024;

/** Whatever counts a request and settles it from its outcome: the page's store, or a worker's own. */
interface RequestTracker {
  trackRequest(opts?: TrackRequestOptions): TrackedRequest;
}

/** Reads the tracker at each request, so an environment installed later is the one that counts. */
export type RequestTrackerSource = () => RequestTracker;

interface TrackedFetchOptions {
  /** Defaults to `read` for GET/HEAD and `write` for everything else. */
  requestClass?: RequestClass;
  /** Overrides the class deadline; `0` disables it. */
  deadlineMs?: number;
  /**
   * The caller reads the `403 ACCOUNT_SUSPENDED` answer ITSELF (the refresh, which carries the date and
   * the reason): the answer is returned instead of thrown as {@link AccountSuspendedError}.
   */
  readsSuspension?: boolean;
  /**
   * Opt-in to the stuck-read re-send (`stuckReadResend.ts`): asked at send time, true when this GET
   * may be cut and replayed once. Absent = never. `apiFetch` offers its first attempt only.
   */
  mayResend?: () => boolean;
}

/** The signature of {@link trackedFetch}, whichever tracker counts. */
export type TrackedFetch = (
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  opts?: TrackedFetchOptions
) => Promise<Response>;

/** See the file header. `fetchImpl` is `globalThis.fetch` on web and `plugin-http`'s on Tauri. */
export function createTrackedFetch(tracker: RequestTrackerSource): TrackedFetch {
  return (fetchImpl, url, init, opts = {}) => trackedFetchWith(tracker, fetchImpl, url, init, opts);
}

async function trackedFetchWith(
  tracker: RequestTrackerSource,
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  opts: TrackedFetchOptions
): Promise<Response> {
  // The edge WAF refuses a JSON body of over 1000 leaves with a 403 no retry changes: refuse it here, typed.
  assertJsonLeafBudget(init.method ?? 'GET', url, init.body);
  const requestClass = opts.requestClass ?? classOfMethod(init.method ?? 'GET');
  const bytes = bodyByteLength(init.body);
  const deadlineMs = deadlineFor(requestClass, bytes, opts.deadlineMs);
  return trackRequestOutcomeWith(
    tracker,
    init.method ?? 'GET',
    url,
    bytes,
    () => fetchResendingStuckRead(fetchImpl, url, init, requestClass, deadlineMs, opts.mayResend),
    opts.readsSuspension === true
  );
}

/**
 * `fetchImpl` whose GETs and HEADs cannot hang: each one that brings no bound of its own (no
 * `signal`) lives under the `read` deadline, and is re-sent once when it is proven stuck on a dead
 * pooled socket ({@link fetchResendingStuckRead}). For a client that calls `fetch` directly rather
 * than through `apiFetch` (the MLS delivery API): a read that never settles would otherwise be
 * handed to every caller that joins it. Writes pass through untouched, and a `keepOnPlugin` read
 * gets the deadline without the re-send.
 *
 * @param mayResend asked at send time; false (offline) leaves the read with its deadline alone.
 */
export function boundedReads<F extends typeof fetch>(fetchImpl: F, mayResend: () => boolean): F {
  return ((input: RequestInfo | URL, init?: RoutedInit) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (typeof input !== 'string' || (method !== 'GET' && method !== 'HEAD') || init?.signal) {
      return fetchImpl(input, init);
    }
    return fetchResendingStuckRead(
      fetchImpl,
      input,
      init ?? {},
      'read',
      DEADLINE_MS.read,
      init?.keepOnPlugin ? undefined : mayResend
    );
  }) as F;
}

/**
 * {@link fetchUnderDeadline} plus the proof-based re-send of a stuck idempotent read
 * (`stuckReadResend.ts`). Every request numbers itself and reports its head to the ledger (the
 * evidence); only a GET/HEAD read that opted in (`mayResend`) and was sent in the resume window
 * (`inResumeWindow`) can be condemned by it, once.
 */
export async function fetchResendingStuckRead(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  requestClass: RequestClass,
  deadlineMs: number,
  mayResend: (() => boolean) | undefined,
  ledger: HeadLedger = headLedger,
  inResumeWindow: () => boolean = isLinkUnprovenSinceEdge
): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  const origin = originOf(url);
  const seq = ledger.begin();
  let headSeen = false;
  // Set in the fetch continuation itself, synchronously: a plugin-http hop between the head and the
  // deadline wrapper's resolution cannot let a condemn land on a read whose head already arrived.
  const observed: typeof fetch = (u, i) =>
    fetchImpl(u, i).then((res) => {
      headSeen = true;
      // The proof is the one that closes the window: an answer of OURS. A 5xx page, a 304 from a
      // cache or a captive portal's HTML 200 proves nothing about the socket of another request.
      if (responseOrigin(res) === 'gateway') ledger.headArrived(origin, seq);
      return res;
    });
  const watchable =
    (method === 'GET' || method === 'HEAD') &&
    requestClass === 'read' &&
    deadlineMs > 0 &&
    mayResend !== undefined &&
    mayResend() &&
    inResumeWindow();
  if (!watchable) {
    return fetchUnderDeadline(observed, url, init, requestClass, deadlineMs);
  }

  const handle: { abort?: (reason: unknown) => void } = {};
  const startedAt = Date.now();
  let condemned = false;
  let waitedMs = 0;
  const unwatch = ledger.watch(origin, seq, () => {
    if (headSeen) return;
    condemned = true;
    const path = loggedRequestPath(url);
    const waited = Date.now() - startedAt;
    waitedMs = waited;
    console.warn(
      `[STUCK_READ] condemned ${method} ${path} after ${waited} ms: a later request to the same origin answered in the resume window, re-sending once`
    );
    handle.abort?.(new StuckReadResentError(method, path, waited));
  });
  try {
    return await fetchUnderDeadline(observed, url, init, requestClass, deadlineMs, handle);
  } catch (e) {
    if (!condemned || init.signal?.aborted) throw e;
    // The second attempt is the ordinary one: full deadline, never condemned again.
    console.debug(`[STUCK_READ] ${method} ${loggedRequestPath(url)} re-sent`);
    const resentAt = Date.now();
    try {
      const res = await fetchUnderDeadline(observed, url, init, requestClass, deadlineMs);
      // THE EVIDENCE THE CONDEMNATION LACKS: a read that really sat on a dead socket answers its
      // re-send in tens of ms (a fresh socket); one that answers in about the time it was condemned
      // at was only slow, and was cut for a faster neighbour. Read the pair, never guess it.
      console.debug(
        `[STUCK_READ] ${method} ${loggedRequestPath(url)} answered ${res.status} ${Date.now() - resentAt} ms after its re-send (condemned after ${waitedMs} ms)`
      );
      return res;
    } catch (e2) {
      console.debug(
        `[STUCK_READ] ${method} ${loggedRequestPath(url)} failed again after its re-send, ${Date.now() - resentAt} ms`
      );
      markResent(e2);
      throw e2;
    }
  } finally {
    unwatch();
  }
}

/**
 * Counts ONE request with the connectivity store and settles it from its outcome - the half of
 * {@link trackedFetch} that is not the deadline, shared with the upload transport (`fetchUpload`,
 * `media.ts`), whose XHR has its own bounds. Without it a link lost mid-upload told the store
 * nothing, so `isOffline` stayed false and nothing was owed to the reconnect (review of #2944).
 *
 * A bare `TypeError` from the transport is re-raised as {@link TransportFailureError}: by contract it
 * means "no answer", and a consumer asks for THAT type rather than for a programming bug's.
 *
 * A `403 ACCOUNT_SUSPENDED` is the server's ANSWER (reachability is credited) and leaves as an
 * {@link AccountSuspendedError}, unless the caller reads it itself (`readsSuspension`): this is the
 * lowest seam every first-party request passes, so no reader of a 403 can mistake it for a membership
 * or a session verdict (`suspensionRefusal.ts`).
 */
export async function trackRequestOutcomeWith(
  tracker: RequestTrackerSource,
  method: string,
  url: string,
  bytes: number,
  send: () => Promise<Response>,
  readsSuspension = false
): Promise<Response> {
  const tracked = tracker().trackRequest({ transfer: bytes >= LATENCY_BODY_CEILING_BYTES });
  const stamp = suspensionStamp();
  try {
    const res = await send();
    if (responseOrigin(res) === 'gateway') {
      noteAnswerAfterEdge();
      tracked.answered(bytes < LATENCY_BODY_CEILING_BYTES, stackOfAnswer(res));
    } else if (speaksJsonOnly(url) && isForeignSuccess(res.status)) {
      // A FOREIGN SUCCESS ON A JSON-ONLY ROUTE IS NO ANSWER: the server is not there, a portal is.
      const path = loggedRequestPath(url);
      const type = res.headers.get('content-type');
      console.debug(
        `[CONNECTIVITY] ${method} ${path} answered ${res.status} with ${type ?? 'no content type'} on a JSON-only route - the server is behind something else`
      );
      tracked.failed(new NotFromApiError(`${method} ${path}`, res.status, type));
    } else {
      // The PATH only, as a log may name it (requestPath.ts): a query can carry what no log may (a
      // sender's address hash, a search), and this line reaches the uploaded log (review of #4323).
      tracked.unproven(
        `${method} ${loggedRequestPath(url)} answered ${res.status} with ${res.headers.get('content-type') ?? 'no content type'}`
      );
    }
    return readsSuspension ? res : await raiseIfSuspended(res);
  } catch (e) {
    // An ANSWER, not a failure: the connectivity store was already told the server is there.
    if (e instanceof AccountSuspendedError) throw e;
    const failure =
      e instanceof TypeError && !(e instanceof TransportFailureError)
        ? new TransportFailureError(e)
        : e;
    if (markIfSuspended(stamp, failure)) {
      tracked.suspended();
      throw failure;
    }
    tracked.failed(failure);
    throw failure;
  }
}
