/**
 * THE SIGN-OUT A PASSING COMPUTER OWES ITS IDENTITY PROVIDERS (P1, 2026-12-04,
 * docs/wiki/visitor-sign-in.md#the-identity-providers-are-signed-out-with-every-passing-ending).
 *
 * Ending a passing session in Canari is not enough: MiConnect (authentik) keeps its own session, and
 * the school CAS behind it keeps another. Either one answers the next person's "Se connecter"
 * silently with the account that left. So every passing ending leaves, IN THIS ORDER:
 *
 * 1. MiConnect's end-session, with the id_token the sign-in kept as `id_token_hint` (authentik
 *    refuses a return address without it) and a `state` it appends to the return address, so the
 *    return to `/login` PROVES this leg ran;
 * 2. the school CAS's logout, which answers on its own page and offers no way back (a `service`
 *    return is not followed - read 2026-12-04), so it is the last hop.
 *
 * THE OWED LEAVE IS DURABLE STATE, NEVER PAGE MEMORY: a marker in `localStorage` written by the reset
 * BEFORE anything is erased (the factory wipe keeps it and the id_token, {@link passingLeaveEntriesToKeep}),
 * read by the next load before anything else ({@link resumeOwedPassingLeave}), and removed only right
 * before the CAS navigation - the id_token with it, once MiConnect's return proved its leg. A tab closed
 * anywhere in between leaves the marker, and the next opening of the site finishes the leave.
 *
 * Web only: the installed app never opens a passing session (core-service refuses the flag from its
 * origins). The id_token is never logged.
 */

import { decodeTokenClaims } from '$lib/utils/jwtClaims';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';

/** MiConnect's id_token for the session this device signed in with (web: `localStorage`). */
export const OIDC_ID_TOKEN_KEY = 'canari_oidc_id_token';

/** `localStorage` key of the leave a passing ending owes: `{ "state": "<nonce>" }`. */
export const PASSING_LEAVE_KEY = 'canari.passing.leave';

/**
 * The school CAS's logout. Its origin is the CAS source's in `infrastructure/authentik/blueprints/
 * 30-sources.yaml` (`passingLeave.test.ts` holds the two equal). A GET with no ticket ends the CAS
 * session (TGT) of this browser and answers "Logout successful"; with no session it answers the same.
 */
export const SCHOOL_CAS_LOGOUT_URL = 'https://cas.emse.fr/cas/logout';

/** Set once this page has sent the document on a hop: see {@link continueOwedPassingLeave}. */
let leavingThisPage = false;

/**
 * Forgets that this page sent the document on a hop - what a new page load does. For the tests, which
 * stand in for several loads in one module instance; nothing in the app calls it.
 */
export function startNewPageForTests(): void {
  leavingThisPage = false;
}

/** The query parameter authentik appends to the return address: the leave's proof of return. */
const RETURN_STATE_PARAM = 'state';

interface OwedLeave {
  state: string;
  /**
   * Written BEFORE the document is sent to MiConnect: a load that finds it with no matching return
   * knows MiConnect was asked and never answered (a refused hint, a pending flow, no network), and
   * ends the leave through the no-return path instead of sending it again - so a leave ends within
   * two loads whatever MiConnect does, and nothing (a forged token, a rotated key) can make it loop.
   */
  sent?: true;
}

function log(msg: string): void {
  console.log(`[VISITOR_LEAVE] ${msg}`);
}

function readOwed(): OwedLeave | null {
  try {
    const raw = localStorage.getItem(PASSING_LEAVE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OwedLeave>;
    if (typeof parsed.state === 'string' && parsed.state) {
      return parsed.sent === true ? { state: parsed.state, sent: true } : { state: parsed.state };
    }
    console.error('[VISITOR_LEAVE] the owed leave is unreadable - it is retried with a new state');
    return { state: '' };
  } catch (e) {
    console.error(`[VISITOR_LEAVE] the owed leave could not be read: ${String(e)}`);
    return null;
  }
}

/** Whether a passing ending's sign-out is owed in this browser (the sign-in button waits on it). */
export function passingLeaveOwed(): boolean {
  return readOwed() !== null;
}

const owedListeners = new Set<() => void>();

/**
 * Calls `fn` each time this page records an owed leave, so the sign-in button can wait on it while a
 * passing reset runs on the page (a same-tab write fires no `storage` event). Returns the unsubscribe.
 */
export function onPassingLeaveOwed(fn: () => void): () => void {
  owedListeners.add(fn);
  return () => owedListeners.delete(fn);
}

/** `sessionStorage` key of the sentence a passing ending carries to `/login` across its leave. */
export const PASSING_NOTICE_KEY = 'canari.passing.notice';

/** The sentences a passing ending can carry: today, the refusal on a browser keeping the account. */
export type PassingNotice = 'visitor-refused';

/**
 * Carries `notice` across the identity providers' sign-out, in THIS tab only (`sessionStorage`
 * survives a same-tab navigation to another origin and back), for `/login` to show once.
 */
export function carryPassingNotice(notice: PassingNotice): void {
  try {
    sessionStorage.setItem(PASSING_NOTICE_KEY, notice);
  } catch (e) {
    console.warn(`[VISITOR_LEAVE] the notice could not be carried - it is not shown: ${String(e)}`);
  }
}

/** The notice a passing ending carried to this tab, READ ONCE. */
export function takeCarriedPassingNotice(): PassingNotice | null {
  try {
    const notice = sessionStorage.getItem(PASSING_NOTICE_KEY);
    sessionStorage.removeItem(PASSING_NOTICE_KEY);
    return notice === 'visitor-refused' ? notice : null;
  } catch (e) {
    console.warn(`[VISITOR_LEAVE] the carried notice could not be read: ${String(e)}`);
    return null;
  }
}

/**
 * Records, BEFORE the passing reset erases anything, that this browser owes the identity providers
 * a sign-out. The id_token stays where the sign-in wrote it: the wipe keeps both. A leave already
 * owed is KEPT as it is - its state may already be on its way to MiConnect.
 *
 * Never throws: the reset must erase whatever happens. A marker that cannot be written is accused.
 *
 * NEVER IN THE INSTALLED APP: core-service refuses a passing sign-in from its origins, and no load
 * there sends a leave (`leaveAfterPassingEnding`), so a marker written there would only hold the
 * sign-in button disabled for good. Reaching this in the app is accused, not recorded.
 */
export function owePassingLeave(): void {
  if (isTauriRuntime()) {
    console.error('[VISITOR_LEAVE] a passing ending in the installed app - nothing to owe there');
    return;
  }
  try {
    if (readOwed()) {
      log('a leave is already owed - kept');
      return;
    }
    const state = crypto.randomUUID();
    localStorage.setItem(PASSING_LEAVE_KEY, JSON.stringify({ state }));
    for (const fn of owedListeners) {
      try {
        fn();
      } catch (e) {
        console.error(`[VISITOR_LEAVE] a listener of the owed leave failed: ${String(e)}`);
      }
    }
    log(`leave owed (id_token ${localStorage.getItem(OIDC_ID_TOKEN_KEY) ? 'present' : 'absent'})`);
  } catch (e) {
    console.error(
      `[VISITOR_LEAVE] the owed leave could not be recorded - the identity providers may stay signed in: ${String(e)}`
    );
  }
}

/**
 * What the factory wipe must put back after it clears `localStorage`: the owed leave and the id_token
 * it needs, and nothing when no leave is owed (an ordinary revoked device keeps nothing). An ALLOWLIST
 * of two keys, read before the clear.
 */
export function passingLeaveEntriesToKeep(): [string, string][] {
  try {
    const owed = localStorage.getItem(PASSING_LEAVE_KEY);
    if (!owed) return [];
    const kept: [string, string][] = [[PASSING_LEAVE_KEY, owed]];
    const token = localStorage.getItem(OIDC_ID_TOKEN_KEY);
    if (token) kept.push([OIDC_ID_TOKEN_KEY, token]);
    return kept;
  } catch (e) {
    console.error(`[VISITOR_LEAVE] the owed leave could not be read before the wipe: ${String(e)}`);
    return [];
  }
}

/** Forgets an owed leave: a new sign-in in this browser supersedes it (its own session is not owed). */
export function forgetOwedPassingLeave(): void {
  try {
    if (localStorage.getItem(PASSING_LEAVE_KEY)) {
      localStorage.removeItem(PASSING_LEAVE_KEY);
      log('a new sign-in supersedes the owed leave');
    }
  } catch (e) {
    console.error(`[VISITOR_LEAVE] the owed leave could not be forgotten: ${String(e)}`);
  }
}

/** Where a passing leave sends the document next. */
export type PassingLeaveStep =
  /** MiConnect's end-session, coming back to `/login` with the leave's state. */
  | { kind: 'miconnect'; url: string }
  /**
   * MiConnect's end-session WITHOUT a return: no usable id_token (`reason`), so authentik ends its
   * session and stops on its own page - the CAS leg cannot follow.
   */
  | {
      kind: 'miconnect-no-return';
      url: string;
      reason: 'no-id-token' | 'foreign-issuer' | 'never-returned';
    }
  /** The CAS logout, once MiConnect's return proved its leg. */
  | { kind: 'school'; url: string }
  /** MiConnect is not configured on this build: nothing to leave. */
  | { kind: 'none' };

/**
 * Decides the next hop of an owed leave from facts already known - the stored id_token, the build's
 * MiConnect base, and the address this load arrived at. Pure, so every branch is tested.
 *
 * The end-session endpoint is the id_token's issuer + `end-session/` (as for an ordinary sign-out);
 * an issuer on another origin than the build's MiConnect is never trusted with the hint. The
 * network is NOT asked: a passing leave navigates whatever Canari's own backend answers, because a
 * browser error page beats a live account, and the durable marker retries at the next load.
 */
export function planPassingLeave(input: {
  owedState: string;
  /** Whether MiConnect's leg was already sent once (`OwedLeave.sent`). */
  sent: boolean;
  idToken: string | null;
  authentikBase: string;
  loginUrl: string;
  arrivedAt: URL | null;
}): PassingLeaveStep {
  if (!input.authentikBase) return { kind: 'none' };
  const returned = input.arrivedAt?.searchParams.get(RETURN_STATE_PARAM) ?? null;
  if (
    input.owedState &&
    returned === input.owedState &&
    input.arrivedAt?.pathname === new URL(input.loginUrl).pathname
  ) {
    return { kind: 'school', url: SCHOOL_CAS_LOGOUT_URL };
  }
  const base = input.authentikBase.replace(/\/+$/, '');
  const issuer = input.idToken ? (decodeTokenClaims(input.idToken)?.iss ?? null) : null;
  let sameOrigin = false;
  try {
    sameOrigin = !!issuer && new URL(issuer).origin === new URL(base).origin;
  } catch (e) {
    console.warn(`[VISITOR_LEAVE] MiConnect issuer or base URL unparsable: ${String(e)}`);
  }
  if (input.sent) {
    // MiConnect was asked and did not come back with this state: it refused the hint or the return
    // address (a 400 page), answered nothing (a flow plan pending in its session), or was never
    // reached. Asking again would loop, so the leave ends here, without a return.
    return {
      kind: 'miconnect-no-return',
      url: `${base}/flows/-/default/invalidation/`,
      reason: 'never-returned',
    };
  }
  if (!input.idToken || !issuer || !sameOrigin) {
    // Without a trusted hint authentik refuses any return address, and the provider (whose slug only
    // the issuer names) is unknown: the brand's default invalidation flow ends the MiConnect session
    // and stops on its own page.
    return {
      kind: 'miconnect-no-return',
      url: `${base}/flows/-/default/invalidation/`,
      reason: input.idToken ? 'foreign-issuer' : 'no-id-token',
    };
  }
  const params = new URLSearchParams({
    id_token_hint: input.idToken,
    post_logout_redirect_uri: input.loginUrl,
    state: input.owedState,
  });
  return { kind: 'miconnect', url: `${issuer.replace(/\/+$/, '')}/end-session/?${params}` };
}

/**
 * Sends the document to the next hop of the owed leave, and answers whether it did. `false` when no
 * leave is owed (or MiConnect is not configured): the caller goes its usual way.
 *
 * Before the CAS hop - the last, since it never comes back - the marker and the id_token are removed:
 * MiConnect's return has proved its leg. Before the MiConnect hop the marker is stamped `sent`: a tab
 * closed before MiConnect answered, a refused hint, a pending flow or no network all bring the next
 * load back WITHOUT the state, and that load ends the leave through the no-return path (marker and
 * token removed, said at error) - so every owed leave ends within two loads.
 *
 * ONE HOP PER PAGE: once this page has sent the document somewhere, a second seam reaching here (the
 * expiry seam after a chosen sign-out) answers `true` and sends nothing - read as `sent`, it would
 * replace MiConnect's navigation with the no-return one.
 *
 * @param navigate How the document leaves (`location.assign`); injected for the tests.
 */
export function continueOwedPassingLeave(deps: {
  authentikBase: string;
  loginUrl: string;
  arrivedAt: URL | null;
  navigate: (url: string) => void;
}): boolean {
  if (leavingThisPage) {
    log('this page is already leaving - nothing more sent');
    return true;
  }
  const owed = readOwed();
  if (!owed) return false;
  if (!owed.state) {
    // Unreadable: rewritten with a fresh state, so the return can still prove the leg.
    localStorage.removeItem(PASSING_LEAVE_KEY);
    owePassingLeave();
  }
  const current = readOwed();
  if (!current) return false;
  let idToken: string | null = null;
  try {
    idToken = localStorage.getItem(OIDC_ID_TOKEN_KEY);
  } catch (e) {
    console.error(`[VISITOR_LEAVE] the MiConnect id_token could not be read: ${String(e)}`);
  }
  const step = planPassingLeave({
    owedState: current.state,
    sent: current.sent === true,
    idToken,
    authentikBase: deps.authentikBase,
    loginUrl: deps.loginUrl,
    arrivedAt: deps.arrivedAt,
  });
  switch (step.kind) {
    case 'none':
      console.error(
        '[VISITOR_LEAVE] a leave is owed but this build names no MiConnect - nothing to leave'
      );
      localStorage.removeItem(OIDC_ID_TOKEN_KEY);
      localStorage.removeItem(PASSING_LEAVE_KEY);
      return false;
    case 'school':
      localStorage.removeItem(OIDC_ID_TOKEN_KEY);
      localStorage.removeItem(PASSING_LEAVE_KEY);
      log('MiConnect signed out (its return carried the state) - leaving through the school CAS');
      deps.navigate(step.url);
      leavingThisPage = true;
      return true;
    case 'miconnect-no-return':
      // The leg cannot come back, so nothing would ever prove it: the marker goes with the hop.
      console.error(
        `[VISITOR_LEAVE] MiConnect is signed out WITHOUT a return (${step.reason}) - the school CAS session is NOT ended`
      );
      localStorage.removeItem(OIDC_ID_TOKEN_KEY);
      localStorage.removeItem(PASSING_LEAVE_KEY);
      deps.navigate(step.url);
      leavingThisPage = true;
      return true;
    case 'miconnect':
      // `sent` BEFORE the navigation: whatever MiConnect does next, the next load either sees the
      // state come back or ends the leave without a return.
      localStorage.setItem(PASSING_LEAVE_KEY, JSON.stringify({ state: current.state, sent: true }));
      log('leaving through MiConnect end-session (the marker stays until it comes back)');
      deps.navigate(step.url);
      leavingThisPage = true;
      return true;
  }
}
