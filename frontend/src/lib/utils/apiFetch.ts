/**
 * Shared authenticated fetch wrapper.
 *
 * - Injects the Bearer token automatically.
 * - On a 401 response, attempts one silent token refresh and retries.
 * - On a second 401, throws `SessionExpiredError` so the caller can redirect.
 * - Never issues an anonymous request: a token that cannot be obtained is rethrown as it came.
 * - Every call has a response-head deadline (a typed `RequestDeadlineError`, a transport failure -
 *   never a logout) and feeds the connectivity store's `slow` reading.
 * - Never flattens a refusal into a sentence: what `refresh()` threw is what callers catch.
 */

import { isQuietRequestPath, loggedRequestPath } from './requestPath';
import {
  getToken,
  learnSuspensionDetails,
  refresh,
  SessionExpiredError,
  SignOutInProgressError,
} from '$lib/stores/auth';
import { noteSuspensionFromBody } from '$lib/stores/accountSuspension.svelte';
import { IdentitySplitError } from '$lib/stores/tokenIdentity.svelte';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { trackedFetch } from '$lib/utils/trackedFetch';
import { isAppOnScreen, onAppScreenChange } from '$lib/utils/appForeground';
import { isSuspendedFailure } from '$lib/utils/suspensionEpoch';
import { sendRenewingOn401 } from '$lib/utils/renewOn401';
import { RequestDeadlineError } from '$lib/utils/requestDeadline';

/** The rejecters of the GETs parked until the app is back on screen, released at the session teardown. */
const parkedForScreen = new Set<(reason: Error) => void>();

/** Resolves now when the app is on screen, otherwise at the next return to it (an event, never a clock). */
function untilAppOnScreen(): Promise<void> {
  if (isAppOnScreen()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const release = (reason: Error): void => {
      off();
      parkedForScreen.delete(release);
      reject(reason);
    };
    const off = onAppScreenChange((onScreen) => {
      if (!onScreen) return;
      off();
      parkedForScreen.delete(release);
      resolve();
    });
    parkedForScreen.add(release);
  });
}

/**
 * Releases every GET parked for the return to the screen, rejecting it with
 * {@link SignOutInProgressError}: the session that asked is over, and a replay at the next
 * foreground would send its request into the next sign-in's (or into none). Called by the session
 * teardown.
 */
export function releaseParkedApiRequests(): void {
  if (parkedForScreen.size === 0) return;
  console.info(
    `[API] ${parkedForScreen.size} GET(s) parked for the foreground released at sign-out`
  );
  for (const release of parkedForScreen) release(new SignOutInProgressError('parked request'));
}

/**
 * One attempt: the shared tracked, deadline-bounded fetch. A transport failure marks the server
 * unreachable, any HTTP answer marks it reachable, and a response head that never arrives raises
 * `RequestDeadlineError` - see `trackedFetch` and `requestDeadline`.
 *
 * A stalled GET is retried ONCE: the connection is probably dead rather than the server slow, and a
 * fresh socket is what fixes that. The retry is bounded so it cannot multiply load - a single
 * attempt, a GET only (a write of unknown fate is never replayed here), jittered so a burst of
 * stalls does not retry in lockstep, and skipped as soon as the store has seen two stalls in a row
 * (`isOffline`), at which point the link, not the call, is the problem.
 */
async function attempt(
  url: string,
  init: RequestInit,
  deadlineMs: number | undefined
): Promise<Response> {
  try {
    return await trackedFetch(fetch, url, init, { deadlineMs });
  } catch (e) {
    const isGet = (init.method ?? 'GET').toUpperCase() === 'GET';
    if (!(e instanceof RequestDeadlineError) || !isGet || connectivity.isOffline) throw e;
    if (isSuspendedFailure(e)) {
      // PARKED BY THE OS, NOT STALLED: a retry now would go into the same freeze. The GET is
      // idempotent, so it is replayed once at the return to screen (immediately when already back).
      // Below the log ring for the scheme's routes: even redacted, a line would date a reading.
      (isQuietRequestPath(e.path) ? console.debug : console.info)(
        `[API] ${e.message} - cut by the app's suspension, replayed once at the return`
      );
      await untilAppOnScreen();
      return trackedFetch(fetch, url, init, { deadlineMs });
    }
    const jitter = 250 + Math.random() * 750;
    (isQuietRequestPath(e.path) ? console.debug : console.warn)(
      `[API] ${e.message} - one retry in ${Math.round(jitter)} ms`
    );
    await new Promise((r) => setTimeout(r, jitter));
    return trackedFetch(fetch, url, init, { deadlineMs });
  }
}

/** Options for `apiFetch` - extends `RequestInit` with a typed `headers` override. */
export interface ApiFetchOptions extends RequestInit {
  /** Extra headers merged in (in addition to Content-Type and Authorization). */
  headers?: Record<string, string>;
  /**
   * Overrides the response-head deadline (ms) chosen from the method and body size; `0` disables
   * it. Only for a route that legitimately computes for longer than a class allows.
   */
  deadlineMs?: number;
  /**
   * Told the bearer token of the attempt whose response is returned - the retry's after a 401. For
   * a caller that must know WHOSE request the server answered (an account deletion), which the
   * page's own idea of the signed-in account cannot tell it.
   */
  onAuthorization?: (bearer: string) => void;
}

/**
 * A relative url reached `apiFetch`. In the native apps it resolves against the app's own local
 * asset server, which answers 200 (SPA fallback) while NO request reaches the API: a reaction made
 * from a phone never notified its author this way. Thrown before any token or network work, and
 * read by type, never by message.
 */
export class RelativeApiUrlError extends Error {
  /** The url refused, as a log may name it (requestPath.ts). */
  readonly url: string;

  constructor(url: string) {
    super(
      `apiFetch needs an absolute url (built from a *Url() helper), got "${loggedRequestPath(url)}"`
    );
    this.url = loggedRequestPath(url);
    this.name = 'RelativeApiUrlError';
  }
}

/**
 * Whether `url` names its own origin (`https:`, `http:`...). `deliveryUrl()` and its siblings return
 * the page origin on the web and the baked `VITE_*_URL` natively, so every correct caller passes one.
 */
function isAbsoluteUrl(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(url);
}

/** Authenticated fetch wrapper: injects the Bearer token, retries once on 401, and throws on a second 401. */
export async function apiFetch(url: string, options: ApiFetchOptions = {}): Promise<Response> {
  if (!isAbsoluteUrl(url)) {
    console.error(`[API] refused a relative url, no request sent: ${loggedRequestPath(url)}`);
    throw new RelativeApiUrlError(url);
  }
  const { deadlineMs, onAuthorization, ...init } = options;
  const method = (init.method ?? 'GET').toUpperCase();
  const logUrl = loggedRequestPath(url);
  const t0 = Date.now();

  let token: string;
  try {
    token = await getToken();
  } catch (e) {
    // A dead session is an ANSWER, not a hiccup: retrying anonymously turns "you are logged out"
    // into "there is nothing here", which is what left Android showing an empty feed for a revoked
    // session (WP-ANDROID-SESS-1).
    if (e instanceof SessionExpiredError) {
      console.warn(`[API] session expired on ${method} ${logUrl} - no anonymous retry`);
      throw e;
    }
    // The same for a split identity: the token exists but is for ANOTHER account than the local
    // one, so the request is refused here rather than sent as somebody it does not name.
    if (e instanceof IdentitySplitError) {
      console.warn(`[API] identity split on ${method} ${logUrl} - request not sent`);
      throw e;
    }
    // NOR IS ANY OTHER FAILURE A REASON TO SEND IT ANONYMOUSLY. This branch used to send the request
    // with no token after a transport failure ("some routes answer without a token, and offline
    // startup depends on that"). Measured on the Mi 9T, offline cold start of `v1.2.9-alpha.1`
    // (2026-10-15): 23 requests went out unauthenticated in six seconds, each into the same dead
    // link the refresh had just failed on, each with its own warn line - and no route the app calls
    // through here answers a signed-in user without a token, so the attempt could only fail again or
    // be answered 401. The refresh's failure IS the answer: a transport failure (typed, see
    // `refresh`) or a refusal (`RefreshFailedError`, or its no-verdict subclass `TransientAnswerError`), rethrown as it came. The refresh already said
    // why at its own throw; the caller says what it could not do.
    throw e;
  }

  // Do not set a default Content-Type for FormData/Blob bodies - the browser must
  // generate the correct multipart boundary (or octet-stream) automatically.
  // Forcing application/json on those requests causes the NestJS JSON body-parser
  // to intercept the binary payload and reject it with 413.
  const needsJsonContentType = !(init.body instanceof FormData) && !(init.body instanceof Blob);
  const headers: Record<string, string> = {
    ...(needsJsonContentType && { 'Content-Type': 'application/json' }),
    ...init.headers,
  };

  // Polling routes are demoted to debug to avoid drowning the console; the reporting scheme's, so that
  // no line in the log ring dates a referent's reading (`requestPath.ts`). Debug never enters it.
  const POLL_ROUTES = ['/api/presence', '/api/moderation/me/mute-status'];
  const quiet = POLL_ROUTES.some((r) => logUrl.startsWith(r)) || isQuietRequestPath(logUrl);
  const log = quiet ? console.debug : console.log;

  log(`[API] → ${method} ${logUrl}`);
  // A 401 renews the token and sends the same request once more, a 401 on the renewed token is a
  // `SessionExpiredError` here, and a failed renewal is rethrown AS IT CAME (`refresh()` separates a dead
  // cookie, a non-verdict answer and a transport failure at its own throw) - the one rule, in
  // `renewOn401.ts`, shared with the media upload and the MLS delivery API.
  const answered = await sendRenewingOn401(
    async (bearer) => {
      headers['Authorization'] = `Bearer ${bearer}`;
      const answer = await attempt(url, { ...init, headers }, deadlineMs);
      onAuthorization?.(bearer);
      log(`[API] ← ${answer.status} ${method} ${logUrl} (${Date.now() - t0}ms)`);
      return answer;
    },
    token,
    {
      tokenNow: () => getToken(),
      renew: () => refresh(),
      // Core's guard IS the session authority: a renewed token it refuses means the session is over.
      refusedRenewed: () => new SessionExpiredError(),
      where: `${method} ${logUrl}`,
      signal: init.signal,
    }
  );
  await noteIfSuspended(answered, `${method} ${logUrl}`);
  return answered;
}

/**
 * A 403 whose body is the typed `ACCOUNT_SUSPENDED` refusal is the server saying the ACCOUNT is
 * suspended: the screen is raised, the details are fetched once (single-flight), and the response is
 * returned UNCHANGED - a 403 is never a sign-out, and any other 403 is left alone. Branches on the
 * body's `code`, never on its words.
 */
async function noteIfSuspended(answer: Response, where: string): Promise<void> {
  if (answer.status !== 403) return;
  let body: unknown = null;
  try {
    body = await answer.clone().json();
  } catch {
    console.debug(`[API] 403 of ${where} carries no JSON body - not a typed refusal`);
    return;
  }
  if (!noteSuspensionFromBody(body)) return;
  console.warn(`[API] ${where} refused: the account is suspended - details asked once`);
  void learnSuspensionDetails();
}
