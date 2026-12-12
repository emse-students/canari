/**
 * `fetch` that keeps the connectivity store honest AND lives under a deadline - the ONE place both
 * are done, so `apiFetch` and the MLS delivery POST cannot drift apart on either.
 *
 * - OUR API's answer (any status) proves the server is there: reachable, and its time-to-head feeds
 *   the smoothed latency behind the `slow` hint. WHO ANSWERED is read by the ONE helper the refusal
 *   paths and `assertAnsweredByApi` use, {@link responseOrigin}: a captive portal's `511`, a WAF's
 *   HTML `403` or an edge's 5xx page is not the server, so it proves nothing and moves nothing
 *   (`tracked.unproven`). Not marked unreachable either: a route that answers non-JSON on purpose
 *   (media, files) looks the same from the header, and the reader that knows which it asked for
 *   throws `NotFromApiError` itself.
 * - A transport failure marks the server unreachable - unless the request STRADDLED a suspension
 *   (the app left the screen while it was in flight): that one is the OS's doing, thrown as a
 *   marked (`isSuspendedFailure`) and never fed to the store (`suspensionEpoch.ts`).
 * - A deadline expiry ({@link RequestDeadlineError}) is a transport failure too, but one expiry is
 *   only a stall: the store flips to unreachable after two in a row with nothing answered.
 *
 * Only the transport half is a connectivity signal - a 502 is the server telling us it is there and
 * unhappy, and a status code is an ANSWER: it never logs anyone out from here.
 */

import { connectivity } from '$lib/stores/connectivity.svelte';
import { TransportFailureError, stackOfAnswer } from '$lib/utils/transportFailure';
import { assertJsonLeafBudget } from '$lib/utils/jsonLeafBudget';
import { markIfSuspended, noteAnswerAfterEdge, suspensionStamp } from '$lib/utils/suspensionEpoch';
import { responseOrigin } from '$lib/utils/apiJson';
import {
  bodyByteLength,
  classOfMethod,
  deadlineFor,
  fetchUnderDeadline,
  type RequestClass,
} from '$lib/utils/requestDeadline';

/** Bodies above this are mostly upload time, so their head latency says nothing about the link's RTT. */
const LATENCY_BODY_CEILING_BYTES = 16 * 1024;

export interface TrackedFetchOptions {
  /** Defaults to `read` for GET/HEAD and `write` for everything else. */
  requestClass?: RequestClass;
  /** Overrides the class deadline; `0` disables it. */
  deadlineMs?: number;
}

/** See the file header. `fetchImpl` is `globalThis.fetch` on web and `plugin-http`'s on Tauri. */
export async function trackedFetch(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  opts: TrackedFetchOptions = {}
): Promise<Response> {
  // The edge WAF refuses a JSON body of over 1000 leaves with a 403 no retry changes: refuse it here, typed.
  assertJsonLeafBudget(init.method ?? 'GET', url, init.body);
  const requestClass = opts.requestClass ?? classOfMethod(init.method ?? 'GET');
  const bytes = bodyByteLength(init.body);
  const deadlineMs = deadlineFor(requestClass, bytes, opts.deadlineMs);
  return trackRequestOutcome(init.method ?? 'GET', url, bytes, () =>
    fetchUnderDeadline(fetchImpl, url, init, requestClass, deadlineMs)
  );
}

/**
 * Counts ONE request with the connectivity store and settles it from its outcome - the half of
 * {@link trackedFetch} that is not the deadline, shared with the upload transport (`fetchUpload`,
 * `media.ts`), whose XHR has its own bounds. Without it a link lost mid-upload told the store
 * nothing, so `isOffline` stayed false and nothing was owed to the reconnect (review of #2944).
 *
 * A bare `TypeError` from the transport is re-raised as {@link TransportFailureError}: by contract it
 * means "no answer", and a consumer asks for THAT type rather than for a programming bug's.
 */
export async function trackRequestOutcome(
  method: string,
  url: string,
  bytes: number,
  send: () => Promise<Response>
): Promise<Response> {
  const tracked = connectivity.trackRequest({ transfer: bytes >= LATENCY_BODY_CEILING_BYTES });
  const stamp = suspensionStamp();
  try {
    const res = await send();
    if (responseOrigin(res) === 'gateway') {
      noteAnswerAfterEdge();
      tracked.answered(bytes < LATENCY_BODY_CEILING_BYTES, stackOfAnswer(res));
    } else {
      // The PATH only: a query can carry what no log may (a sender's address hash, a search), and
      // this line reaches the uploaded log (review of #4323).
      tracked.unproven(
        `${method} ${url.split('?')[0]} answered ${res.status} with ${res.headers.get('content-type') ?? 'no content type'}`
      );
    }
    return res;
  } catch (e) {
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
