/**
 * (The body is `trackedFetchCore.ts`; this file binds the PAGE's connectivity store to it.)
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

import { connectivity } from '$lib/stores/connectivity.svelte';
import { createTrackedFetch, trackRequestOutcomeWith } from './trackedFetchCore';

export type { TrackedFetchOptions } from './trackedFetchCore';

/** `fetch` counted by the page's connectivity store, under a deadline. See the file header. */
export const trackedFetch = createTrackedFetch(() => connectivity);

/**
 * Counts ONE request with the page's connectivity store and settles it from its outcome - the half
 * of {@link trackedFetch} that is not the deadline, shared with the upload transport (`fetchUpload`,
 * `media.ts`). See `trackRequestOutcomeWith`.
 */
export function trackRequestOutcome(
  method: string,
  url: string,
  bytes: number,
  send: () => Promise<Response>,
  readsSuspension = false
): Promise<Response> {
  return trackRequestOutcomeWith(() => connectivity, method, url, bytes, send, readsSuspension);
}
