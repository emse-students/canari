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
 * 2. the LAST hop, which answers on its own page and offers no way back (a `service` return is not
 *    followed - read 2026-12-04), so only ONE can be sent, chosen by the source of THIS sign-in:
 *    the school CAS's logout, or - for a sign-in that came through the Alumni SAML source -
 *    Alumnforce's single logout ({@link ALUMNI_SLO_URL}). The source is the `signin_via_alumni`
 *    claim MiConnect stamped on the sign-in, kept with the id_token and written into the owed marker
 *    BEFORE the reset erases the profile ({@link owePassingLeave}). An UNKNOWN source (the claim never
 *    arrived) is accused and ends on the CAS hop: it is the hop that has always been sent, and a
 *    guess from the account's link or its username would be wrong for exactly the accounts it
 *    matters for.
 *
 * A leg that never comes back ends through Canari's passing-leave FLOW instead
 * ({@link PASSING_LEAVE_FLOW_SLUG}, or {@link PASSING_LEAVE_ALUMNI_FLOW_SLUG} for an Alumni sign-in):
 * authentik's logout, then a redirect to the same last hop - both providers again, with no hint and
 * no return.
 *
 * THE OWED LEAVE IS DURABLE STATE, NEVER PAGE MEMORY: a marker in `localStorage` written by the reset
 * BEFORE anything is erased (the factory wipe keeps it and the id_token, {@link passingLeaveEntriesToKeep}),
 * read by the next load before anything else ({@link continueOwedPassingLeave}), and removed only right
 * before the last navigation - the id_token with it, once MiConnect's return proved its leg. A tab closed
 * anywhere in between leaves the marker, and the next opening of the site finishes the leave.
 *
 * SEVERAL TABS SHARE THE MARKER, NEVER THE PROOF OF A SENT LEG: which leg a tab sent is kept in that
 * tab's `sessionStorage` (it survives the tab's own round trip through MiConnect), so only the tab that
 * sent a leg may conclude it never came back. See {@link planPassingLeave}.
 *
 * Web only: the installed app never opens a passing session (core-service refuses the flag from its
 * origins). The id_token is never logged.
 */

import { decodeTokenClaims } from '$lib/utils/jwtClaims';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { suppressUnloadPrompts } from '$lib/navigation/unloadPrompt';

/** MiConnect's id_token for the session this device signed in with (web: `localStorage`). */
export const OIDC_ID_TOKEN_KEY = 'canari_oidc_id_token';

/**
 * MiConnect's `signin_via_alumni` answer for the session this device signed in with, kept beside the
 * id_token (`'yes'` / `'no'`; ABSENT is unknown - the server did not say). Read once, by
 * {@link owePassingLeave}; removed with the id_token everywhere it is.
 */
export const OIDC_SIGNIN_VIA_ALUMNI_KEY = 'canari_oidc_signin_via_alumni';

/** The stored text of a sign-in's source answer (see {@link OIDC_SIGNIN_VIA_ALUMNI_KEY}). */
export function signInViaAlumniEntry(viaAlumni: boolean): string {
  return viaAlumni ? 'yes' : 'no';
}

/** `localStorage` key of the leave a passing ending owes: `{ "state": "<nonce>", "sent"?: [...], "viaAlumni"?: bool }`. */
export const PASSING_LEAVE_KEY = 'canari.passing.leave';

/** `sessionStorage` key of the MiConnect leg THIS TAB sent (its state): the per-tab proof of sending. */
export const PASSING_LEG_KEY = 'canari.passing.leg';

/**
 * Canari's passing-leave flow (`infrastructure/authentik/blueprints/40-authentication.yaml`): the
 * authentik logout, then a redirect to {@link SCHOOL_CAS_LOGOUT_URL}, with no interactive stage
 * (`test-end-session.py` pins both). The no-return path: it needs no id_token and ends both providers.
 */
export const PASSING_LEAVE_FLOW_SLUG = 'canari-passing-leave';

/**
 * The same flow for an Alumni sign-in: authentik's logout, then {@link ALUMNI_SLO_URL} in place of the
 * CAS logout (`40-authentication.yaml`, `test-end-session.py` pins it).
 */
export const PASSING_LEAVE_ALUMNI_FLOW_SLUG = 'canari-passing-leave-alumni';

/**
 * Alumnforce's single-logout endpoint, the Alumni source's own: a bare GET ends the Alumni session of
 * this browser (read and counted passed by the owner, 2026-12-07). Its origin is the Alumni source's
 * `sso_url` in `30-sources.yaml` (`passingLeave.test.ts` holds the two equal).
 */
export const ALUMNI_SLO_URL = 'https://mines-saint-etienne.org/sso/saml/sloservice';

/**
 * The school CAS's logout. Its origin is the CAS source's in `infrastructure/authentik/blueprints/
 * 30-sources.yaml` (`passingLeave.test.ts` holds the two equal). A GET with no ticket ends the CAS
 * session (TGT) of this browser and answers "Logout successful"; with no session it answers the same.
 */
export const SCHOOL_CAS_LOGOUT_URL = 'https://cas.emse.fr/cas/logout';

/** Set once this page has sent the document on a hop: see {@link continueOwedPassingLeave}. */
let leavingThisPage = false;

/** Whether this page listens for its return from the back/forward cache (installed once). */
let watchingReturn = false;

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
  /** The ending's nonce, and the state of its FIRST MiConnect leg. */
  state: string;
  /**
   * The states of the MiConnect legs sent for this ending, by any tab, each written BEFORE its
   * navigation. A return carrying one of them proves MiConnect's leg ran. Which of them a given tab
   * sent is in that tab's `sessionStorage` ({@link PASSING_LEG_KEY}), never here.
   */
  sent?: string[];
  /**
   * Whether the sign-in this leave ends came through the Alumni source (`true`: the last hop is
   * {@link ALUMNI_SLO_URL}). ABSENT is unknown, and ends on the CAS - accused when written.
   */
  viaAlumni?: boolean;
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
      const sent = Array.isArray(parsed.sent)
        ? parsed.sent.filter((v): v is string => typeof v === 'string' && v !== '')
        : [];
      const viaAlumni =
        typeof parsed.viaAlumni === 'boolean' ? { viaAlumni: parsed.viaAlumni } : {};
      return { state: parsed.state, ...(sent.length ? { sent } : {}), ...viaAlumni };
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
  // The installed app never owes one, and never sends one: a marker there would hold the button.
  if (isTauriRuntime()) return false;
  return readOwed() !== null;
}

/** The MiConnect leg this tab sent, or `null` (none, or `sessionStorage` unreadable - said). */
function readTabLeg(): string | null {
  try {
    return sessionStorage.getItem(PASSING_LEG_KEY);
  } catch (e) {
    console.error(`[VISITOR_LEAVE] this tab's sent leg could not be read: ${String(e)}`);
    return null;
  }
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
 * The source of the sign-in the leave ends, as the sign-in stored it: `true` for an Alumni sign-in,
 * `false` for any other, `null` UNKNOWN (never stored, or unreadable) - accused, because an unknown
 * source ends on the CAS hop and an Alumni session may then stay open.
 */
function readSignInViaAlumni(): boolean | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(OIDC_SIGNIN_VIA_ALUMNI_KEY);
  } catch (e) {
    console.error(`[VISITOR_LEAVE] the sign-in source could not be read: ${String(e)}`);
  }
  if (raw === signInViaAlumniEntry(true)) return true;
  if (raw === signInViaAlumniEntry(false)) return false;
  console.error(
    `[VISITOR_LEAVE] the source of this sign-in is unknown (${raw === null ? 'never stored' : 'unreadable'}) - the leave ends on the school CAS, an Alumni session may stay open`
  );
  return null;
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
    const viaAlumni = readSignInViaAlumni();
    localStorage.setItem(
      PASSING_LEAVE_KEY,
      JSON.stringify(viaAlumni === null ? { state } : { state, viaAlumni })
    );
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
  /** MiConnect's end-session, coming back to `/login` with `legState`. */
  | { kind: 'miconnect'; url: string; legState: string }
  /**
   * Canari's passing-leave flow, WITHOUT a return: no usable id_token, or this tab's leg never came
   * back (`reason`). authentik logs out and redirects to the last hop - both providers, no proof.
   */
  | {
      kind: 'miconnect-no-return';
      url: string;
      reason: 'no-id-token' | 'foreign-issuer' | 'never-returned';
    }
  /** The last hop, once MiConnect's return proved its leg: the school CAS's logout, or Alumnforce's. */
  | { kind: 'last-hop'; url: string; source: 'cas' | 'alumni' }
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
  /** The states of the MiConnect legs already sent for this ending, by any tab (`OwedLeave.sent`). */
  sentLegs: string[];
  /** The leg THIS tab sent (`sessionStorage`), or `null`. */
  tabLeg: string | null;
  /** The state a new leg would carry: `owedState` for the first, a fresh nonce after. */
  nextLegState: string;
  idToken: string | null;
  /** The marker's source answer: `true` Alumni, `false` any other, `null` unknown (the CAS hop). */
  viaAlumni: boolean | null;
  authentikBase: string;
  loginUrl: string;
  arrivedAt: URL | null;
}): PassingLeaveStep {
  if (!input.authentikBase) return { kind: 'none' };
  const returned = input.arrivedAt?.searchParams.get(RETURN_STATE_PARAM) ?? null;
  if (
    returned &&
    (returned === input.owedState || input.sentLegs.includes(returned)) &&
    input.arrivedAt?.pathname === new URL(input.loginUrl).pathname
  ) {
    return input.viaAlumni === true
      ? { kind: 'last-hop', url: ALUMNI_SLO_URL, source: 'alumni' }
      : { kind: 'last-hop', url: SCHOOL_CAS_LOGOUT_URL, source: 'cas' };
  }
  const base = input.authentikBase.replace(/\/+$/, '');
  const issuer = input.idToken ? (decodeTokenClaims(input.idToken)?.iss ?? null) : null;
  let sameOrigin = false;
  try {
    sameOrigin = !!issuer && new URL(issuer).origin === new URL(base).origin;
  } catch (e) {
    console.warn(`[VISITOR_LEAVE] MiConnect issuer or base URL unparsable: ${String(e)}`);
  }
  const flow = passingLeaveFlowUrl(base, input.viaAlumni);
  if (input.tabLeg && input.sentLegs.includes(input.tabLeg)) {
    // THIS TAB sent a leg and came back without its state: MiConnect refused the hint or the return
    // address (a 400 page), answered nothing (a flow plan pending in its session), or was never
    // reached. Asking again would loop, so the leave ends here, through the flow, without a return.
    //
    // ONLY the tab that sent it may conclude that. A leg sent by ANOTHER tab may still be on its way
    // back (that tab is mid-hop), and ending the leave here would remove the marker under it - its
    // return would then find nothing owed and skip the CAS. Such a tab sends a leg of its own below.
    return { kind: 'miconnect-no-return', url: flow, reason: 'never-returned' };
  }
  if (!input.idToken || !issuer || !sameOrigin) {
    // Without a trusted hint authentik refuses any return address: the passing-leave flow ends the
    // MiConnect session and the CAS one, with no way back to prove it.
    return {
      kind: 'miconnect-no-return',
      url: flow,
      reason: input.idToken ? 'foreign-issuer' : 'no-id-token',
    };
  }
  const params = new URLSearchParams({
    id_token_hint: input.idToken,
    post_logout_redirect_uri: input.loginUrl,
    state: input.nextLegState,
  });
  return {
    kind: 'miconnect',
    url: `${issuer.replace(/\/+$/, '')}/end-session/?${params}`,
    legState: input.nextLegState,
  };
}

/** The no-return flow of the source this sign-in came through (see {@link PASSING_LEAVE_FLOW_SLUG}). */
function passingLeaveFlowUrl(authentikBase: string, viaAlumni: boolean | null): string {
  const slug = viaAlumni === true ? PASSING_LEAVE_ALUMNI_FLOW_SLUG : PASSING_LEAVE_FLOW_SLUG;
  return `${authentikBase.replace(/\/+$/, '')}/if/flow/${slug}/`;
}

/**
 * Sends the document to the next hop of the owed leave, and answers whether it did. `false` when no
 * leave is owed (or MiConnect is not configured): the caller goes its usual way.
 *
 * Before the CAS hop - the last, since it never comes back - the marker and the id_token are removed:
 * MiConnect's return has proved its leg. Before a MiConnect hop its state is added to the marker's
 * `sent` AND kept as this tab's leg (`sessionStorage`): a refused hint, a pending flow or no network
 * bring THIS tab's next load back without the state, and that load ends the leave through the flow
 * (marker and token removed, said at error).
 *
 * TERMINATION, from durable state only, whatever the tabs do: a tab that did not send a leg sends its
 * own (end-session is idempotent - a second one ends nothing more and still comes back), and a tab
 * that sent one ends the leave at its next load, through the CAS when its return proves the leg and
 * through the flow when it does not. So the leave ends at the first load, in ANY tab, that follows a
 * leg it sent - a closed sending tab only hands the ending to the next tab that loads.
 *
 * ONE HOP PER PAGE: once this page has sent the document somewhere, a second seam reaching here (the
 * expiry seam after a chosen sign-out) answers `true` and sends nothing - it would replace MiConnect's
 * navigation.
 *
 * NOTHING CAN KEEP THE PAGE: no "leave this page?" prompt is raised while a hop is under way
 * (`navigation/unloadPrompt.ts`, the one way the app raises one - the session is dead, unsaved work
 * could not be saved anyway). A hop is therefore never cancelled by the member, and nothing is ever
 * put back: what a hop removed was removed for good (review of #4438, which found a put-back that
 * read a prompt answered "Leave" as "Stay" and wrote the previous person's id_token back).
 *
 * A page the back/forward cache brings back after a hop is RELOADED: its root load never settled (it
 * waited for this departure), so the restored page could not draw a route; the reload's load reads
 * the store afresh.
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
  const sentLegs = current.sent ?? [];
  const step = planPassingLeave({
    owedState: current.state,
    sentLegs,
    tabLeg: readTabLeg(),
    nextLegState: sentLegs.length ? crypto.randomUUID() : current.state,
    idToken,
    viaAlumni: current.viaAlumni ?? null,
    authentikBase: deps.authentikBase,
    loginUrl: deps.loginUrl,
    arrivedAt: deps.arrivedAt,
  });
  switch (step.kind) {
    case 'none':
      console.error(
        '[VISITOR_LEAVE] a leave is owed but this build names no MiConnect - nothing to leave'
      );
      endLeave();
      return false;
    case 'last-hop':
      endLeave();
      log(
        `MiConnect signed out (its return carried the state) - leaving through ${step.source === 'alumni' ? 'the Alumni single logout' : 'the school CAS'}`
      );
      sendHop(deps, step.url);
      return true;
    case 'miconnect-no-return':
      // The leg cannot come back, so nothing would ever prove it: the marker goes with the hop.
      console.error(
        `[VISITOR_LEAVE] MiConnect and the school CAS are signed out through the passing-leave flow, WITHOUT a return (${step.reason})`
      );
      endLeave();
      sendHop(deps, step.url);
      return true;
    case 'miconnect': {
      // The leg is recorded BEFORE the navigation, in the marker (any tab's return proves it) and in
      // this tab (only this tab may conclude it never came back). A tab that cannot keep its leg
      // could never conclude that, and would send a new leg at every load; a marker that cannot be
      // written would let no return prove anything. Either ends the leave through the flow instead,
      // deterministically, and never escapes into the page (the root load runs this).
      try {
        sessionStorage.setItem(PASSING_LEG_KEY, step.legState);
        localStorage.setItem(
          PASSING_LEAVE_KEY,
          JSON.stringify({
            state: current.state,
            sent: [...sentLegs, step.legState],
            ...(current.viaAlumni === undefined ? {} : { viaAlumni: current.viaAlumni }),
          })
        );
      } catch (e) {
        console.error(
          `[VISITOR_LEAVE] the sent leg cannot be recorded (${String(e)}) - leaving through the passing-leave flow instead`
        );
        endLeave();
        sendHop(deps, passingLeaveFlowUrl(deps.authentikBase, current.viaAlumni ?? null));
        return true;
      }
      log(
        `leaving through MiConnect end-session (leg ${sentLegs.length + 1}; the marker stays until a leg comes back)`
      );
      sendHop(deps, step.url);
      return true;
    }
  }
}

/**
 * Ends the owed leave: the marker, the id_token, the sign-in's source and this tab's sent leg go together. Never throws:
 * each removal that fails is accused.
 */
function endLeave(): void {
  for (const [storage, key] of [
    [() => localStorage, OIDC_ID_TOKEN_KEY],
    [() => localStorage, OIDC_SIGNIN_VIA_ALUMNI_KEY],
    [() => localStorage, PASSING_LEAVE_KEY],
    [() => sessionStorage, PASSING_LEG_KEY],
  ] as const) {
    try {
      storage().removeItem(key);
    } catch (e) {
      console.error(`[VISITOR_LEAVE] ${key} could not be removed: ${String(e)}`);
    }
  }
}

/**
 * Sends the document on `url` and marks this page leaving. No unload prompt may hold it from here
 * (`suppressUnloadPrompts`, BEFORE the navigation, whose `beforeunload` fires within it). A
 * navigation that THROWS never left: the page is not marked leaving and its prompts are allowed
 * again, and the error goes on to the caller.
 */
function sendHop(deps: { navigate: (url: string) => void }, url: string): void {
  const allowPromptsAgain = suppressUnloadPrompts(
    'a passing computer is signing out of its identity providers'
  );
  try {
    deps.navigate(url);
  } catch (e) {
    allowPromptsAgain();
    throw e;
  }
  watchReturn();
  leavingThisPage = true;
}

/** Reloads a page the back/forward cache brings back after a hop (installed once per page). */
function watchReturn(): void {
  if (watchingReturn || typeof window === 'undefined') return;
  watchingReturn = true;
  window.addEventListener('pageshow', (ev) => {
    if (!ev.persisted || !leavingThisPage) return;
    log(
      'shown again from the back/forward cache after a hop - reloaded, its root load never settled'
    );
    window.location.reload();
  });
}
