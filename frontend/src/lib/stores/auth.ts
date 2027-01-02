/**
 * Client-side auth store - Authentik OIDC flow.
 *
 * 1. `startOidcLogin()` redirects the user to Authentik's authorize endpoint.
 * 2. Authentik redirects back to `/auth/callback?code=…&state=…`.
 * 3. `handleOidcCallback()` sends the code to core-service which exchanges it
 *    server-side (keeping client_secret safe) and returns an internal JWT pair.
 *
 * Access token  → kept in memory only (lost on page reload, recovered via refresh).
 * Refresh token → HttpOnly cookie set by the backend (never accessible to JS).
 */

import { clearWebViewHttpCache } from '$lib/utils/webViewHttpCache';
import { Log } from '$lib/utils/Log';
import { discardLocalMessageIndex } from '$lib/search/localIndexRegistry';
import { saveUserLocally, clearUserLocally, currentUserId, getSavedUserId } from '$lib/stores/user';
import type { AccountLiveness } from '$lib/utils/accountLocalWipe';
import { forgetDeletedAccountOnSignIn } from '$lib/utils/deletedAccountMarker';
import { setGlobalAdmin } from '$lib/stores/userState.svelte';
import { noteSessionAnswered } from '$lib/stores/sessionAnswer.svelte';
import {
  IdentitySplitError,
  checkTokenIdentity,
  clearIdentitySplit,
  getIdentitySplit,
} from '$lib/stores/tokenIdentity.svelte';
import { decodeTokenClaims } from '$lib/utils/jwtClaims';
import { createPkcePair } from '$lib/utils/pkce';
import { authentikUrl } from '$lib/utils/authentikUrl';
import { isTauri } from '@tauri-apps/api/core';
import { coreUrl } from '$lib/utils/apiUrl';
import { showToast } from '$lib/stores/toast.svelte';
import { m } from '$lib/paraglide/messages';
import {
  OIDC_MOBILE_HTTPS_REDIRECT_URI,
  OIDC_MOBILE_POST_LOGOUT_URI,
  OIDC_MOBILE_REDIRECT_URI,
} from '$lib/mobile/appSiteAssociation';
import { nativeHttpsCallback, usesHttpsSignInCallback } from '$lib/mobile/signInCallback';
import { isTauriRuntime } from '$lib/utils/openExternal';
import { discardSharedOut } from '$lib/sharing/shareOutCleanup';
import { eraseAwayUploads } from '$lib/utils/awayUpload';
import { eraseAccountShortcuts } from '$lib/sharing/shareTargetsNative';
import { endMailOnSignOut } from '$lib/mail/mailSignOut';
import { owedMailSendCountOnDevice } from '$lib/mail/mailOutboxSlots';
import { showConfirm } from '$lib/stores/confirm.svelte';
import { eraseFormDraftCopies } from '$lib/forms/draftCopies';
import { eraseAnswerCopies } from '$lib/forms/answerCopyStore';
import { eraseComposerMedia } from '$lib/posts/composerMediaStore';
import { swallowed } from '$lib/utils/swallowed';
import { eraseIncomingShare } from '$lib/mobile/incomingShareSignOut';
import { endPushRegistration } from '$lib/services/PushNotificationService';
import { pathWithoutFragment } from '$lib/utils/logSanitize';
import type { SignOutCause } from '$lib/stores/signOutCause';
import {
  adoptVisitorAnswer,
  hasDurableLocalState,
  isVisitorAccount,
  takeVisitorChoice,
} from '$lib/stores/visitorSession';
import {
  OIDC_ID_TOKEN_KEY,
  OIDC_SIGNIN_VIA_ALUMNI_KEY,
  signInViaAlumniEntry,
  carryPassingNotice,
  continueOwedPassingLeave,
  forgetOwedPassingLeave,
  owePassingLeave,
} from '$lib/stores/passingLeave';
import { getClientAppVersion, isMobileTauriRuntime } from '$lib/utils/appVersion';
import { openCustomTab, type CustomTabOutcome } from '$lib/services/customTabsCommands';
import {
  clearRestoreKey,
  forgetRestoreKeyRegistrations,
  markRestoreAttempted,
} from '$lib/services/restoreKey';
import { clearPersistedPendingAcks } from '$lib/mls-client/ackRetry';
import { forgetPinSaltAhead } from '$lib/composables/session/pinSaltAhead';
import { connectivity } from '$lib/stores/connectivity.svelte';
import {
  isTransportFailure,
  RefreshFailedError,
  TransientAnswerError,
  isTransientAnswer,
  TransportFailureError,
} from '$lib/utils/transportFailure';
import { DEADLINE_MS, RequestDeadlineError } from '$lib/utils/requestDeadline';
import { trackedFetch } from '$lib/utils/trackedFetch';
import {
  expireAndroidRefreshCookie,
  flushAndroidCookies,
  readAndroidRefreshCookie,
} from '$lib/utils/androidCookies';
import { isAndroidTauriRuntime } from '$lib/utils/appVersion';
import { isAppOnScreen, onAppForegroundChange } from '$lib/utils/appForeground';
import { isSuspendedFailure } from '$lib/utils/suspensionEpoch';
import { readApiJson, refusalOrigin, responseOrigin } from '$lib/utils/apiJson';
import { revokedDeviceOfRefusal, type RevokedDeviceIdentity } from '$lib/utils/refusalCodes';
import { setAvatarToken } from '$lib/utils/avatarUrl';
import { mailClassOf } from '$lib/mail/eligibility';
import {
  SessionExpiredError,
  SessionEndedByDeviceRevocationError,
  SignOutInProgressError,
  AccountSuspendedError,
} from '$lib/stores/authErrors';
import { noteSuspensionFromBody, clearAccountSuspension } from '$lib/stores/accountSuspension';
import {
  REFRESH_HEADER,
  NativeCredentialUnreadableError,
  onlyCarriedCredentialCanExist,
  parkCarriedTokenForRevocation,
  parkNativeRefreshTokenForRevocation,
  readNativeRefreshToken,
  readPendingRevocations,
  settlePendingRevocation,
  usesBodyRefreshTransport,
  whyNoNativeRefreshToken,
  writeNativeRefreshToken,
} from '$lib/stores/nativeRefreshToken';

/**
 * The query parameter by which this refresh declares the receipt protocol; its twin is
 * `REFRESH_RECEIPT_PARAM` in `apps/core-service/src/auth/refresh-transport.ts`, which labels anything
 * but this exact value `clock` on its log lines - a label since 2026-12-06, never a rule.
 */
export const REFRESH_RECEIPT_PARAM = 'receipt';
/** The declaring value - see {@link REFRESH_RECEIPT_PARAM}. */
export const REFRESH_RECEIPT_VALUE = '1';

/**
 * Says the caller held a signed-in user when it asked, so a refusal of an EMPTY cookie jar can be told
 * from an anonymous first visit, which only the client can know. Its twin is `REFRESH_HELD_PARAM` in
 * `apps/core-service/src/auth/refresh-transport.ts`.
 */
export const REFRESH_HELD_PARAM = 'held';
/** The value - see {@link REFRESH_HELD_PARAM}. */
export const REFRESH_HELD_VALUE = '1';

const OIDC_STATE_KEY = 'canari_oidc_state';
const OIDC_RETURN_KEY = 'canari_oidc_return';
/** The redirect URI the pending sign-in sent: its code is redeemed with the same one. */
const OIDC_REDIRECT_KEY = 'canari_oidc_redirect';
/**
 * The PKCE verifier of the sign-in under way, redeemed with its code - see `$lib/utils/pkce`. On the
 * web it lives in `sessionStorage`, not `localStorage`: the redirect to MiConnect and back happens in
 * the SAME tab, which is all `sessionStorage` has to survive, and the secret then dies with the tab
 * instead of staying readable by every tab of the origin. A native app keeps it in the store file
 * with the state, for the reason {@link setOidcEntry} gives.
 */
const OIDC_VERIFIER_KEY = 'canari_oidc_verifier';
/**
 * Says that the sign-in under way sent a challenge, stored WITH the state (`localStorage` on the web,
 * the store file in an app) and holding no secret. It exists because the web keeps the state and the
 * verifier in two storages: a callback that lands in another browsing context - a link reopened in a
 * new tab, an installed PWA handing off to the browser - finds the state and not the verifier. Without
 * this marker that callback would post a challenged code with no verifier and get a bare refusal;
 * with it, the client knows before posting that the proof is gone (see {@link OidcSignInError}).
 */
const OIDC_CHALLENGED_KEY = 'canari_oidc_challenged';
/** The account's SCHOOL address, for the mail sign-in's prefill - see {@link schoolMailAddress}. */
const SCHOOL_MAIL_KEY = 'canari_school_mail';
/**
 * Set when the last MiConnect sign-in said this account can NEVER have a school address - see
 * {@link accountHasNoSchoolMail}. Written and removed with {@link SCHOOL_MAIL_KEY}, by the same paths.
 */
const NO_SCHOOL_MAIL_KEY = 'canari_school_mail_none';
/** The member pressed "Activer" and has not come back from MiConnect yet (durable: a web redirect reloads the page). */
const ACTIVATION_ASKED_KEY = 'canari_school_mail_asked';
/** The last activation came back and MiConnect STILL sent no school address: the card says so. */
const ACTIVATION_EMPTY_KEY = 'canari_school_mail_empty';

const schoolMailListeners = new Set<() => void>();

/**
 * Runs `listener` each time a MiConnect sign-in has written (or cleared) the school address on this
 * device: the mail client re-reads the account's eligibility on that EVENT, because the same user id
 * keeps the same client across the re-sign-in (no timer). Returns the unsubscribe.
 */
export function onSchoolMailWritten(listener: () => void): () => void {
  schoolMailListeners.add(listener);
  return () => void schoolMailListeners.delete(listener);
}

function notifySchoolMailWritten(): void {
  alog(`school mail written: ${schoolMailListeners.size} reader(s) told`);
  for (const listener of schoolMailListeners) {
    try {
      listener();
    } catch (err) {
      console.error(`[A] a school-mail listener threw: ${err}`);
    }
  }
}
const OIDC_STORE_FILE = 'oidc-state.json';

/**
 * Writes an OIDC state entry.
 * On Tauri desktop uses `tauri-plugin-store` (survives WebKitGTK navigation
 * which clears `localStorage`). On web, `webStorage` - `localStorage` unless the entry says otherwise.
 */
async function setOidcEntry(
  key: string,
  value: string,
  webStorage: Storage = localStorage
): Promise<void> {
  if (isTauriRuntime()) {
    const { load } = await import('@tauri-apps/plugin-store');
    const store = await load(OIDC_STORE_FILE, { autoSave: true, defaults: {} });
    await store.set(key, value);
  } else {
    webStorage.setItem(key, value);
  }
}

/** Reads an OIDC state entry (Tauri Store on desktop, `webStorage` on web). */
async function getOidcEntry(
  key: string,
  webStorage: Storage = localStorage
): Promise<string | null> {
  if (isTauriRuntime()) {
    const { load } = await import('@tauri-apps/plugin-store');
    const store = await load(OIDC_STORE_FILE, { autoSave: true, defaults: {} });
    return (await store.get<string>(key)) ?? null;
  }
  return webStorage.getItem(key);
}

/** Removes an OIDC state entry (Tauri Store on desktop, `webStorage` on web). */
async function removeOidcEntry(key: string, webStorage: Storage = localStorage): Promise<void> {
  if (isTauriRuntime()) {
    const { load } = await import('@tauri-apps/plugin-store');
    const store = await load(OIDC_STORE_FILE, { autoSave: true, defaults: {} });
    await store.delete(key);
  } else {
    webStorage.removeItem(key);
  }
}

let _accessToken: string | null = null;
// Shared in-flight refresh promise - prevents concurrent getToken() callers from
// each firing a separate /api/auth/refresh request.
let _pendingRefresh: Promise<string> | null = null;
/**
 * Counts the sign-outs this process has STARTED - see {@link clearAuth}. A refresh captures it before
 * it sends and compares it when the answer arrives: a different value means a sign-out began while it
 * was in flight, and the answer is about a session being revoked. It is DROPPED - no identity, no
 * token, no rotation stored, no verdict announced - because applying it re-saved the user the sign-out
 * had just cleared (`_doRefresh` restores the identity from the token after an Android process kill),
 * which is "a saved user, nobody logged in": the vault unlock, its 401, and a second sign-out.
 */
let _signOutGeneration = 0;

/**
 * The number of sign-outs this process has started (see `_signOutGeneration`), for work that spans
 * awaits and must not complete for an account that signed out meanwhile.
 *
 * A caller captures it when it starts and compares it after each await: a different value means a
 * sign-out began in between, whether or not it has finished. The login is the case that named it - a
 * sign-out during a ~12 s native decrypt found no live session to stop, and the login then set
 * `isLoggedIn` for a signed-out user (`loginImpl`).
 */
export function signOutGeneration(): number {
  return _signOutGeneration;
}
/**
 * How many {@link clearAuth} calls are running; while any is, a refresh asked for is not sent at all.
 * A count because sign-outs overlap - see `clearAuth`.
 */
let _signOutsUnderway = 0;
/**
 * The transport failure of the refresh SENT while the browser reported no network: the proof every
 * later caller of the same spell is answered from (see `refresh`). Null when no spell is proven.
 */
let _noNetworkSpellFailure: TransportFailureError | RequestDeadlineError | null = null;
/**
 * The spell's proof was a SUSPENSION cut (`isSuspendedFailure`), not the browser's `offline`: the
 * app was off screen and the OS held the link (owner's Android log, 2026-12-09: 37 refreshes in 40 s
 * across one off-screen cold start, `navigator.onLine` true all along). Such a spell holds while the
 * app is OFF screen and ends at the foreground edge, which {@link endNoNetworkSpell} already hears.
 */
let _noNetworkSpellSuspended = false;

/**
 * How long a refresh waits for its response head before it is a transport failure
 * ({@link RequestDeadlineError}), never an answer - so it can never log anyone out.
 *
 * THE ROTATION IS WHY A DEADLINE IS SAFE HERE. The server rotates the refresh token on RECEIPT, so a
 * deadline can abandon a refresh the server already executed and lose the new token. That loses the
 * RESPONSE, not the session: the replaced token is answered with the CURRENT one, rotating nothing,
 * for as long as no access token minted beside the current one has been used
 * (`isPreviousTokenAnswerable`, `apps/core-service/src/auth/auth-sessions.service.ts`) - and this
 * client publishes that access token only once the refresh token is durable (`_doRefresh`), so a
 * lost answer is never proven received. No clock: the grace ends on that fact, not after 60 s
 * (docs/wiki/sessions.md).
 *
 * The refresh still re-sends itself, ONCE, at once, with the SAME credential
 * ({@link REFRESH_DEADLINE_RESENDS}) - the stored copy where the client carries it
 * (`X-Canari-Refresh`), the jar's current cookie otherwise - because a cold start's
 * `hasStoredSession` swallows the failure and would leave the user on the login screen for a link
 * that is merely slow. The re-send is safe by the server's construction: a first request that never
 * arrived means the re-send rotates normally; one that did arrive means the re-send is answered with
 * the token it issued. Never a double rotation. **One case is accepted:** an abandoned original
 * delivered to the server AFTER the re-send rotated AND this client used that answer reads as a
 * second holder and revokes the session - any retry of a rotating request has that case.
 *
 * It is the read class's number and the call is labelled `read`, on purpose: what the deadline policy
 * needs is a call that may be re-sent once without a second effect, which is what a GET is and what
 * this POST is while its answer is unreceived. With NO deadline a stalled link holds every request of
 * a cold open behind this one for as long as the engine tolerates, minutes.
 */
export const REFRESH_DEADLINE_MS = DEADLINE_MS.read;

/** How many times a refresh whose head missed its deadline is re-sent - see {@link REFRESH_DEADLINE_MS}. */
const REFRESH_DEADLINE_RESENDS = 1;

/**
 * How long a sign-out waits for the server's revocation before the local sign-out goes on without
 * it. The write class's base: the revocation is a small POST, and the user is watching the button.
 */
export const LOGOUT_DEADLINE_MS = DEADLINE_MS.write;
/** A refresh was answered from that proof since the spell began - so the line is said once a spell. */
let _refreshHeldForNoNetwork = false;

/** Ends a no-network spell: the next refresh is sent and becomes the new proof. */
function endNoNetworkSpell(reason: string): void {
  if (!_noNetworkSpellFailure) return;
  _noNetworkSpellFailure = null;
  _noNetworkSpellSuspended = false;
  _refreshHeldForNoNetwork = false;
  alog(`refresh no-network spell ended (${reason}) - the next refresh is sent`);
}
// Two events end it: the reconnect (the browser's `online`, or any request answered after a
// transport failure) and the app coming back to the foreground, which is where a WebView that
// missed `online` while suspended is caught.
connectivity.onReconnect(() => endNoNetworkSpell('reconnect'));
onAppForegroundChange((foreground) => {
  if (foreground) endNoNetworkSpell('foreground');
});

/**
 * A refused refresh's JSON body, read from a CLONE, or `null` when it is not JSON - which names no
 * revoked device, so the refusal stays an ordinary dead session.
 */
async function readRefusalBody(res: Response): Promise<unknown> {
  try {
    return (await res.clone().json()) as unknown;
  } catch (e) {
    alog(`refresh refusal body is not JSON (${res.status}) - it names no revoked device: ${e}`);
    return null;
  }
}

/**
 * The `code` of a coded refusal body (`{ code, message }`, core-service's `MAINTENANCE`) and, for a
 * maintenance, the operator's own text (`maintenanceMessage`, null when none was set). Read as
 * FIELDS, so the boot screen names a maintenance without matching the message's words.
 */
function codedRefusalOf(body: unknown): { code: string | null; maintenanceMessage: string | null } {
  if (!body || typeof body !== 'object') return { code: null, maintenanceMessage: null };
  const { code, maintenanceMessage } = body as { code?: unknown; maintenanceMessage?: unknown };
  const named = typeof code === 'string' && code ? code : null;
  const operatorText =
    named === 'MAINTENANCE' && typeof maintenanceMessage === 'string' && maintenanceMessage.trim()
      ? maintenanceMessage
      : null;
  return { code: named, maintenanceMessage: operatorText };
}

/**
 * The three session errors are defined in `authErrors.ts` so the browser-wide MLS worker links the
 * SAME classes (an `instanceof` across the page and the worker must agree) without this store; they
 * are re-exported here, where every caller has always imported them.
 */
export { SessionExpiredError, SessionEndedByDeviceRevocationError, SignOutInProgressError };

/**
 * The refresh endpoint ANSWERED with no token: {@link RefreshFailedError} (an app-origin 4xx, a
 * verdict on the request) and its subclass {@link TransientAnswerError} (a 5xx, 408, 429 or an edge's
 * answer - no verdict). Defined in `transportFailure.ts` so the boot reads them without this store;
 * re-exported here, where every caller has always imported them.
 */
export { RefreshFailedError, TransientAnswerError };

const alog = (msg: string) => console.log('[A] ' + msg);
const awarn = (msg: string) => console.warn('[A] ' + msg);

/** Fires once when the refresh cookie is proven dead. Set by the app shell. */
/**
 * Where the user was (or was going) when the verdict was reached - the target a sign-in must bring
 * them back to. Captured AT the verdict, because a handler that registers later reads a location a
 * redirect may already have moved.
 */
export type SessionExpiredTarget = { pathname: string; search: string; hash: string };
type SessionExpiredHandler = (target: SessionExpiredTarget | null) => void;
let _sessionExpiredHandler: SessionExpiredHandler | null = null;
let _sessionExpiredNotified = false;
/** Callers of {@link refreshAnswerHeldByCaller} awaiting their answer: a dead-session verdict is theirs. */
let _verdictHeldByCaller = 0;
/** The target of the verdict, kept for a handler that registers after it. */
let _sessionExpiredTarget: SessionExpiredTarget | null = null;

/** The page in flight when a verdict lands (`window.location`), or null where there is none. */
function currentTarget(): SessionExpiredTarget | null {
  if (typeof window === 'undefined') return null;
  const { pathname, search, hash } = window.location;
  return { pathname, search, hash };
}

/**
 * Latched the moment the SERVER proves the refresh credential is dead (401/403 on `/api/auth/refresh`).
 *
 * This is a different question from {@link _sessionExpiredNotified}, which only records whether the
 * app has already ANNOUNCED the verdict - and using one for the other is what let the request itself
 * repeat. `_pendingRefresh` collapses callers that overlap in TIME; it does nothing for the caller
 * that arrives one millisecond after the previous request settled, so a screen's worth of API calls
 * each discovered the same dead cookie separately. Measured on prod 2026-08-27: 120 `POST
 * /api/auth/refresh` from one iPhone in 45 minutes, in bursts of eleven inside a single second,
 * every one of them a 401 for the same absent cookie.
 *
 * A 401 here is a PROOF ABOUT A CREDENTIAL, not a transient failure: asking again with the same
 * cookie cannot produce a different answer, so the second request is guaranteed-useless work. The
 * latch is in memory only and is cleared wherever a NEW refresh credential can have arrived - a
 * successful rotation, the OIDC callback, or {@link setToken} - because those are the only events
 * that change the answer. A cold start begins with it clear, which keeps the first refresh of every
 * launch the connectivity probe the rest of this module relies on.
 */
let _refreshCredentialProvenDead = false;

/**
 * Latched with {@link _refreshCredentialProvenDead} when the server said the session died BECAUSE
 * its owner revoked the device it was bound to - WHICH device and account, as the refusal names
 * them - and cleared with it. Read by whoever must choose between a sign-out that keeps the stores and
 * the full reset ({@link revokedDeviceOfEndedSession}), which follows only when it names THIS device.
 */
let _sessionEndedByDeviceRevocation: RevokedDeviceIdentity | null = null;

/**
 * True once the SERVER has proven this client's refresh credential dead, and no new one has arrived.
 *
 * Exported so a caller can decline work the answer makes pointless BEFORE starting it, rather than
 * starting it and reading the refusal. The encryption-PIN prompt is the case that named this: it
 * was mounted, and accepted a correct PIN, on a client whose credential was already known dead -
 * the modal then closed a second later and the user landed on the login gate, having typed a secret
 * for nothing. NEVER LEARN BY FAILING WHAT A FACT COULD HAVE TOLD YOU.
 *
 * Read it only to SKIP something. It is not a logout trigger: the logout is announced from
 * {@link setSessionExpiredHandler} at the moment the latch is set, and a second reaction here would
 * be a second answer to a question already answered.
 */
export function isRefreshCredentialProvenDead(): boolean {
  return _refreshCredentialProvenDead;
}

/**
 * The device (and account) whose revocation by its owner ended this client's session, as the
 * SERVER named it, or `null` - no such answer, or a new credential since.
 *
 * THE DISCRIMINATOR, CARRIED TO WHERE THE DECISION IS MADE: the session-expired reaction reads it to
 * choose the full reset over the sign-out that keeps every store, and resets only when it names THIS
 * device and the saved account. Read from the latch rather than passed through the notification, so
 * it does not matter which path reaches that reaction first - the notifier, a login that met the dead
 * session, or a late handler registration replaying the verdict.
 */
export function revokedDeviceOfEndedSession(): RevokedDeviceIdentity | null {
  return _sessionEndedByDeviceRevocation;
}

/** The app's reaction to a sign-out, registered by the app shell; see {@link setSignOutHandler}. */
let _signOutHandler: (() => void) | null = null;

/**
 * Registers what the app must stop when the session is ended on purpose - the live chat session.
 *
 * EVERY SIGN-OUT IN THE APP IS `clearAuth()` THEN `/login` (the dashboard, the navbar, the PIN gate,
 * the platform gate, the identity-split notice, a dead session), and none of them could reach the
 * live session, which is owned by the app shell. So since 2026-04-09 a sign-out ended the session
 * on the SERVER and left it running on the device: `isLoggedIn` true, the socket's foreground resume
 * still armed. On the Mi 9T, 2026-10-14, the resume after the sign-in browser ran BEFORE the OIDC
 * callback had its token, read the dead credential, logged the half-ended session out, and the new
 * sign-in was never unlocked ("Connexion en cours..." for 4 minutes). Announced from here because
 * this is the one function every sign-out already calls, so no exit can forget it.
 *
 * Called FIRST in {@link clearAuth}, synchronously, before the local identity is dropped. It sends
 * NOTHING to the server: THE SERVER ENDS THE DEVICE'S PUSH ROWS ITSELF when the revocation deletes
 * the session (`SessionPushEndService`, a durable outbox written in the same transaction), so a
 * client-side deregistration was a second owner of the same fact - and it earned `HTTP 401` at
 * every sign-out past the first access token's 15 minutes, because it carried the token the session
 * was opened with (iPhone 12, `1.8.4-alpha.1`). The DEVICE's half of ending the push registration is
 * not the handler's either - `clearAuth` runs it itself, so it holds with no handler.
 */
export function setSignOutHandler(fn: (() => void) | null): void {
  _signOutHandler = fn;
}

/**
 * The ending of a PASSING-COMPUTER session (docs/wiki/visitor-sign-in.md): erases everything the
 * account left on this browser, its own `clearAuth` included (which ends the session on the server,
 * and with it the device). Registered by the app shell, which owns the live session the erasure tears
 * down first; `account` is the leaving account.
 */
type VisitorSignOutHandler = (account: string) => Promise<void>;
let _visitorSignOutHandler: VisitorSignOutHandler | null = null;

/** Registers (or, with null, removes) the passing-computer ending - see {@link signOutByChoice}. */
export function setVisitorSignOutHandler(fn: VisitorSignOutHandler | null): void {
  _visitorSignOutHandler = fn;
}

/**
 * Ends the signed-in account's session the way its KIND requires, and answers whether it did it the
 * passing-computer way. A passing computer keeps nothing: the erasure runs (and signs out); any
 * other session signs out keeping its stores, by the user's decision. ONE decision for every control
 * a person signs out with (the navbar, the dashboard, the PIN gate).
 *
 * An account marked as a passing one with no ending registered is a defect of the shell, accused at
 * error: the plain sign-out still ends the session on the server (and so the device), but the local
 * copy stays until the next visit's session check erases it.
 */
export async function endSessionByChoice(cause: SignOutCause): Promise<void> {
  const account = currentUserId();
  if (account && isVisitorAccount(account)) {
    if (_visitorSignOutHandler) {
      alog(`signout of a passing-computer session (${cause}) - erasing this browser's copy`);
      await _visitorSignOutHandler(account);
      return;
    }
    console.error(
      '[VISITOR] passing-computer sign-out with no erasure registered - the local copy stays until the next visit'
    );
  }
  await clearAuth(cause);
}

/** Records that a live refresh credential exists again, voiding both verdicts above. */
function noteRefreshCredentialAlive(): void {
  _refreshCredentialProvenDead = false;
  _sessionEndedByDeviceRevocation = null;
  _sessionExpiredNotified = false;
  _sessionExpiredTarget = null;
}

/**
 * Registers the app-level reaction to a definitively dead session (log out, go to `/login`).
 *
 * Every caller of `refresh()`/`getToken()` used to own that decision itself, and each one that
 * forgot produced a signed-in-looking app with nothing in it: `apiFetch` swallowed the error and
 * retried anonymously, and the Android reconnect path returned before `getToken()` was ever
 * called, so nothing raised the error that redirects (WP-ANDROID-SESS-1). The verdict is reached
 * in exactly one place - here - so it is announced from here too.
 */
export function setSessionExpiredHandler(fn: SessionExpiredHandler | null): void {
  _sessionExpiredHandler = fn;
  // The verdict can be reached before anything is listening: on a cold start the first refresh
  // runs before the app shell mounts. It is QUEUED with its target and the handler - the ONE place
  // that decides the login redirect - is told the moment it registers. A bare redirect here was the
  // other reaction: it left the PIN modal open over `/login`, never cleared the stale auth state
  // (Android, 2026-08-06) and dropped the page a tapped push was going to (Mi 9T, 2026-11-15).
  // Running it twice is the handler's own problem to guard.
  if (fn && _sessionExpiredNotified) {
    awarn('session-expired handler registered after the verdict - replaying it');
    fn(_sessionExpiredTarget);
  }
}

/**
 * Announces a dead session, at most once per session.
 *
 * Gated on a locally saved user: with no saved user there is nothing to log out OF, and a 401 is
 * the ordinary answer during the login flow itself, where a forced redirect would be a loop.
 */
function notifySessionExpired(): void {
  if (_sessionExpiredNotified || !currentUserId()) return;
  // THE CALLER OF `refreshAnswerHeldByCaller` OWNS THIS VERDICT: it reads the refusal itself.
  if (_verdictHeldByCaller > 0) {
    alog('session dead - verdict held by the caller that asked');
    return;
  }
  _sessionExpiredNotified = true;
  _sessionExpiredTarget = currentTarget();
  awarn(
    _sessionEndedByDeviceRevocation
      ? 'session dead: a device was revoked by its owner → reset if it is this one'
      : 'session dead → logout'
  );
  if (_sessionExpiredHandler) {
    _sessionExpiredHandler(_sessionExpiredTarget);
    return;
  }
  // No handler yet is the cold start: the verdict stays queued and `setSessionExpiredHandler`
  // replays it. There is deliberately NO redirect of our own - a fallback is a signal, never a path.
  awarn('no session-expired handler registered yet - verdict queued with its target');
}

/**
 * Writes the access token into the `canari_ws_token` JS-readable cookie used by
 * WebSocket and sync API requests. Adds the `Secure` flag when served over HTTPS.
 */
function setWsSessionCookie(token: string): void {
  if (typeof document === 'undefined') return;
  // Tauri desktop runs under tauri:// which is not https: but traffic is local
  // → we still want the Secure flag for parity with the web production build.
  const proto = window.location.protocol;
  const secure = proto === 'https:' || proto === 'tauri:' ? '; Secure' : '';
  document.cookie = `canari_ws_token=${encodeURIComponent(token)}; Path=/; SameSite=Lax${secure}`;
  alog('ws+');
}

/** Removes the `canari_ws_token` cookie by setting `Max-Age=0`. */
function clearWsSessionCookie(): void {
  if (typeof document === 'undefined') return;
  const proto = window.location.protocol;
  const secure = proto === 'https:' || proto === 'tauri:' ? '; Secure' : '';
  document.cookie = `canari_ws_token=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  alog('ws-');
}

/** Re-exported: the one accessor lives in `utils/authentikUrl.ts` (the in-app browser gate reads it too). */
export { authentikUrl };

function authentikClientId(): string {
  return (import.meta.env.VITE_AUTHENTIK_CLIENT_ID as string) || '';
}

async function oidcRedirectUri(): Promise<string> {
  const configured = (import.meta.env.VITE_AUTHENTIK_REDIRECT_URI as string | undefined)?.trim();
  if (configured) return configured;
  // On Tauri mobile (Android + iOS) use a custom-scheme deep link so Authentik
  // redirects back to the app via the OS URL handler (Android intent-filter /
  // iOS CFBundleURLTypes) rather than navigating the main WebView away. A dev build may ask for
  // the verified `https` return instead (`signInCallback.ts`).
  if (isMobileTauriRuntime()) {
    return (await usesHttpsSignInCallback())
      ? OIDC_MOBILE_HTTPS_REDIRECT_URI
      : OIDC_MOBILE_REDIRECT_URI;
  }
  return `${window.location.origin}/auth/callback`;
}

/** Slug of the MiConnect Authentik flow for password login (Google/Apple review). */
export const PASSWORD_LOGIN_FLOW_SLUG = 'password-login';

export type OidcLoginOptions = {
  /** Slug du flow d'authentification Authentik (ex. password-login). */
  flowSlug?: string;
};

/**
 * How a started sign-in left the page: `navigating` (web and desktop - the document is on its way
 * to MiConnect), or the in-app browser's own outcome on a phone ({@link CustomTabOutcome}). Only
 * `cancelled` hands the form back: every other value is followed by a navigation, a deep link or
 * the app's foreground edge.
 */
export type OidcLoginStart = 'navigating' | CustomTabOutcome;

/**
 * Redirect the user to Authentik's authorize endpoint.
 * After login, Authentik will redirect back to `/auth/callback`.
 * When `flowSlug` is set, the user is sent through `/if/flow/{slug}/` first.
 *
 * On a phone it resolves when the in-app browser ENDS (iOS: when its sheet goes away), so the
 * caller learns of a sheet the user closed - see {@link OidcLoginStart}.
 */
export async function startOidcLogin(
  returnTo = '/chat',
  options?: OidcLoginOptions
): Promise<OidcLoginStart> {
  const baseUrl = authentikUrl();
  const clientId = authentikClientId();
  if (!baseUrl || !clientId) {
    throw new Error(
      'Authentik OIDC is not configured (VITE_AUTHENTIK_URL / VITE_AUTHENTIK_CLIENT_ID)'
    );
  }

  // Generate random state for CSRF protection and persist it.
  // On desktop (Tauri) we use the native Store plugin since WebKitGTK clears
  // localStorage during full cross-origin navigation; on web localStorage is fine.
  const state = crypto.randomUUID();
  await setOidcEntry(OIDC_STATE_KEY, state);
  await setOidcEntry(OIDC_RETURN_KEY, returnTo);

  // PKCE binds the code MiConnect hands back to the verifier kept here until the redemption, so a
  // code captured on its way back is refused without it. Every sign-in carries it: both estates
  // forward the verifier and the client floor is past the first release that did not (the former
  // `oidcPkce` capability, retired 2026-12-22). A verifier left by a sign-in that never came back is
  // simply overwritten here.
  const pkce = await createPkcePair();
  await setOidcEntry(OIDC_VERIFIER_KEY, pkce.verifier, sessionStorage);
  await setOidcEntry(OIDC_CHALLENGED_KEY, 'S256');

  const redirectUri = await oidcRedirectUri();
  await setOidcEntry(OIDC_REDIRECT_KEY, redirectUri);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    // `school_mail`: the school address, for CAS accounts only (mail-client-transport.md#eligibility).
    // A MiConnect whose blueprint does not define the scope yet ignores it, and sends no claim.
    scope: 'openid profile promo name formation school_mail',
    state,
  });
  params.set('code_challenge', pkce.challenge);
  params.set('code_challenge_method', 'S256');

  const authorizePath = `/application/o/authorize/?${params}`;
  const authUrl = options?.flowSlug
    ? `${baseUrl}/if/flow/${options.flowSlug}/?next=${encodeURIComponent(authorizePath)}`
    : `${baseUrl}${authorizePath}`;
  alog(
    `login returnTo=${pathWithoutFragment(returnTo)} uri=${redirectUri} flow=${options?.flowSlug ?? 'default'} pkce=S256`
  );

  // On Tauri mobile (Android + iOS), open in a dedicated in-app browser session so the main
  // WebView is never navigated away and the Tauri IPC bridge stays intact. The callback returns
  // via the fr.emse.canari://callback deep link handled by plugin-deep-link - shared by both
  // platforms and unaffected by which browser surface presented the login page.
  //
  // tauri-plugin-customtabs backs this with a Chrome Custom Tab on Android and an
  // ASWebAuthenticationSession on iOS (WP-OIDC-TAB-1). Both are closed automatically once the
  // flow completes - the OS does it for the Custom Tab when this app resumes to the foreground
  // on that deep link, the plugin does it for the session by re-dispatching its callback
  // through the same deep link. A plain system-browser launch (openUrl), used before this
  // plugin existed, left the tab/window open afterward with nothing able to dismiss it from
  // either side, which read as "the login failed".
  //
  // THE ANSWER IS THE BROWSER'S END, NOT ITS OPENING (2026-11-04): on iOS a sheet the user closed
  // raises no visibility, focus or foreground edge, so the page can only learn it from here.
  if (isMobileTauriRuntime()) {
    const httpsReturn = nativeHttpsCallback(redirectUri);
    const outcome = await openCustomTab(
      authUrl,
      httpsReturn
        ? {
            redirectUri: httpsReturn,
            onCallback: (callbackUrl) =>
              void import('$lib/mobile/appLinkRouter')
                .then(({ processAppLinks }) => processAppLinks([callbackUrl]))
                .catch(swallowed('AUTH', 'routing the https sign-in callback')),
          }
        : undefined
    );
    alog(`login: in-app browser ended (${outcome})`);
    return outcome;
  }
  window.location.href = authUrl;
  return 'navigating';
}

/**
 * Why a MiConnect sign-in failed, when the reason is one the user can act on by starting again.
 * - `verifier-lost`: the code came back to a browsing context that does not hold the PKCE verifier
 *   of the request that produced it (a new tab, a PWA handing off), so it was never posted.
 * - `code-refused`: core-service answered `OIDC_PKCE_REFUSED` or `OIDC_CODE_REFUSED` - MiConnect
 *   would not redeem the code (spent, expired, or a verifier that does not match).
 * - `visitor-refused`: a passing-computer sign-in of an account this browser already keeps durably
 *   (review of #4427): the session the server just opened is ended, nothing local is touched, and the
 *   person is told to sign that account out first.
 * - `no-sign-in-pending`: the callback names a `state` and this browsing context holds none, because
 *   the sign-in it belongs to was already redeemed (the state is spent with the first exchange) or was
 *   never started here. It is the shape of a REPLAYED callback: the page decides from the saved
 *   identity whether that is a stale link or a sign-in already done.
 * The message is already localized; the callback page renders it on `instanceof`, never on its text.
 */
export type OidcSignInFailure =
  | 'verifier-lost'
  | 'code-refused'
  | 'visitor-refused'
  | 'no-sign-in-pending';

/** A sign-in failure classified where it is known - see {@link OidcSignInFailure}. */
export class OidcSignInError extends Error {
  constructor(readonly failure: OidcSignInFailure) {
    super(
      failure === 'verifier-lost'
        ? m.auth_oidc_verifier_lost()
        : failure === 'visitor-refused'
          ? m.auth_visitor_refused_durable()
          : failure === 'no-sign-in-pending'
            ? m.auth_oidc_no_sign_in_pending()
            : m.auth_oidc_code_refused()
    );
    this.name = 'OidcSignInError';
  }
}

/**
 * Refuses a PASSING-COMPUTER sign-in of an account this browser already keeps durably (owner
 * decisions of 2026-12-03, item 6, as amended by the review of #4427): this computer is the person's,
 * so nothing is taken over and nothing is wiped. The account is known only from the server's answer,
 * so the session it just opened is ended at once - it named no device, so its ending retires nothing -
 * and the session is never adopted: no token is kept, no store is opened.
 *
 * The logout is answered or not: either way nothing local changes, and a session the server did not
 * end dies at its own deadline (it is a passing one), which the line says.
 */
async function refuseVisitorOnDurableBrowser(
  userId: string,
  idToken: string | undefined,
  viaAlumni: boolean | undefined
): Promise<void> {
  console.warn(
    `[VISITOR] passing sign-in refused: this browser keeps ${userId.slice(0, 8)} durably - ending the session just opened, nothing local touched`
  );
  // THE PERSON ASKED FOR A PASSING SIGN-IN, so the identity providers are signed out as for any
  // passing ending (review of #4438): the leave is owed BEFORE the logout below, and the refusal's
  // sentence is carried to `/login` across it. The callback hands this sign-in's id_token; a refresh
  // has none, and the one kept here (this account's) serves as the hint.
  // The source is kept the same way: a sign-in callback (it has an id_token) says it, a refresh has
  // none and must KEEP the one stored by the sign-in it continues, or the leave below would lose it.
  if (idToken) {
    await setOidcEntry(OIDC_ID_TOKEN_KEY, idToken);
    await rememberSignInSource(viaAlumni);
  } else {
    alog('visitor refused on a refresh: the stored sign-in source is kept as it is');
  }
  owePassingLeave();
  carryPassingNotice('visitor-refused');
  try {
    const res = await fetch(`${coreUrl()}/api/auth/logout`, {
      method: 'POST',
      credentials: 'include',
    });
    if (res.ok) alog(`visitor refused: the session just opened is ended (${res.status})`);
    else
      awarn(
        `visitor refused: logout answered ${res.status} - the passing session ends at its own deadline`
      );
  } catch (e) {
    awarn(
      `visitor refused: logout unreachable (${String(e)}) - the passing session ends at its own deadline`
    );
  }
}

/**
 * Exchange the authorization code received from Authentik for internal tokens.
 * Called from the `/auth/callback` page. Throws {@link OidcSignInError} for a failure the user
 * resolves by signing in again from the start.
 */
export async function handleOidcCallback(
  code: string,
  state: string
): Promise<{ id: string; email: string; displayName: string }> {
  // Counted while it runs, so `accountLiveness` can say a sign-in is in flight (WP-DEL-LOCAL).
  const run = handleOidcCallbackUnderway(code, state);
  _signInsInFlight.add(run);
  try {
    return await run;
  } finally {
    _signInsInFlight.delete(run);
  }
}

/**
 * The OIDC callbacks under way. A sign-in names its account only when it lands, so until then
 * nothing may act on "who is signed in here" - the resumed wipe of a deleted account included.
 */
const _signInsInFlight = new Set<Promise<unknown>>();

/**
 * Whether an account is signed in here, and whether one is about to be - for the resume of an
 * account-deletion wipe (`resumePendingDeletedAccountWipes`), which must never delete what a live
 * session uses. Each answer is read at the moment it is asked.
 *
 * `isLive` IS PROVEN BY A TOKEN, NEVER BY THE SAVED IDENTITY. The saved user (`canari_saved_user`)
 * is a leftover, not a sign-in: a kill between the pending-wipe marker and `clearAuth()` leaves it
 * naming the deleted account, and an answer read from it made the next start drop the marker and keep
 * the data for ever (every offline cold start). Access tokens live in memory only, so one held here
 * landed IN THIS PROCESS - by an OIDC callback or a refresh - and every resume runs in a process
 * started after the deletion was confirmed; the server refuses a refresh for a deleted account, so a
 * token naming it can only come from that subject signing in AGAIN.
 *
 * A TOKEN IS ENOUGH ONLY BECAUSE THE TOKENLESS ENTRIES ARE CLOSED ELSEWHERE: a successful callback
 * drops the marker of a subject the server let back in (`forgetDeletedAccountOnSignIn`, below), so
 * another tab or a later offline start never resumes a wipe over the new account; and every login -
 * the offline unlock is the one with no token - refuses an account deleted here before it opens a
 * store (`isDeletedAccountHere` in `loginImpl`), so no session can re-create what the wipe removes.
 */
export const accountLiveness: AccountLiveness = {
  isLive: (userId) => _accessToken !== null && decodeTokenClaims(_accessToken)?.sub === userId,
  signInInFlight: () => _pendingRefresh !== null || _signInsInFlight.size > 0,
  whenSignInSettled: async () => {
    while (accountLiveness.signInInFlight()) {
      const pending: Promise<unknown>[] = [..._signInsInFlight];
      if (_pendingRefresh) pending.push(_pendingRefresh);
      alog(`deletion wipe waits for ${pending.length} sign-in(s) in flight`);
      await Promise.allSettled(pending);
    }
  },
};

/** The body of {@link handleOidcCallback}, run while it is counted in `_signInsInFlight`. */
async function handleOidcCallbackUnderway(
  code: string,
  state: string
): Promise<{ id: string; email: string; displayName: string }> {
  // CSRF state check - enforced on all platforms.
  // On desktop (Tauri) the state is read from the native Store plugin (survives
  // WebKitGTK navigation that clears localStorage). On web, localStorage is used.
  console.debug('[auth] handleOidcCallback isDesktop:', isTauriRuntime());
  const savedState = await getOidcEntry(OIDC_STATE_KEY);
  console.debug('[auth] savedState present:', !!savedState, 'matches:', savedState === state);
  if (!savedState) {
    // Typed at the throw: a spent or absent state is a replay, not an attack, and the callback page
    // tells it from the mismatch below without reading a message.
    console.warn(
      '[auth] OIDC callback with no sign-in pending here - the state was spent or never held'
    );
    throw new OidcSignInError('no-sign-in-pending');
  }
  if (savedState !== state) {
    throw new Error('Invalid OIDC state - possible CSRF attack');
  }
  await removeOidcEntry(OIDC_STATE_KEY);
  // Read once and spent: a code can be redeemed once, and so can the proof that goes with it. None is
  // held when the sign-in was started by a build before PKCE, and then its code carries no
  // challenge either.
  const challenged = (await getOidcEntry(OIDC_CHALLENGED_KEY)) !== null;
  const codeVerifier = await getOidcEntry(OIDC_VERIFIER_KEY, sessionStorage);
  await removeOidcEntry(OIDC_CHALLENGED_KEY);
  await removeOidcEntry(OIDC_VERIFIER_KEY, sessionStorage);
  alog(
    `callback pkce=${codeVerifier ? 'verifier' : 'none'} challenged=${challenged ? 'yes' : 'no'}`
  );
  if (challenged && !codeVerifier) {
    // The code was issued against a challenge and the verifier stayed in the browsing context that
    // started the sign-in. MiConnect would refuse it whatever core-service does, so it is not posted.
    console.warn('[auth] OIDC callback in a context without the PKCE verifier - not redeemed');
    throw new OidcSignInError('verifier-lost');
  }

  // The one the start sent, never a second reading: what decides it can change in between.
  let redirectUri = await getOidcEntry(OIDC_REDIRECT_KEY);
  await removeOidcEntry(OIDC_REDIRECT_KEY);
  if (!redirectUri) {
    console.warn('[auth] OIDC callback with no kept redirect URI - deciding it again');
    redirectUri = await oidcRedirectUri();
  }
  console.debug('[auth] redirectUri:', redirectUri, 'coreUrl:', coreUrl());

  console.debug('[auth] POSTing to core-service /api/auth/oidc/callback…');
  const res = await fetch(`${coreUrl()}/api/auth/oidc/callback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include', // receive HttpOnly cookie
    body: JSON.stringify({
      code,
      redirect_uri: redirectUri,
      ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
      ...(takeVisitorChoice() ? { visitor: true } : {}),
    }),
  });
  console.debug('[auth] core-service response status:', res.status);

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let message = text || `Authentication failed (${res.status})`;
    let refusal: OidcSignInError | null = null;
    try {
      const parsed = JSON.parse(text) as {
        message?: string | { message?: string; code?: string };
        code?: string;
      };
      const msgField = parsed.message;
      const nested = typeof msgField === 'string' ? msgField : msgField?.message;
      const code = parsed.code ?? (typeof msgField === 'object' ? msgField?.code : undefined);
      if (code === 'ACCOUNT_SUSPENDED') {
        // A sign-in the server refused as suspended: the same screen as any request of a suspended
        // account (`AccountSuspendedOverlay`), details from this body.
        console.warn('[auth] sign-in refused: account suspended');
        noteSuspensionFromBody(parsed);
        message = m.auth_account_suspended();
      } else if (code === 'MAINTENANCE') {
        message =
          nested || 'Canari est en maintenance. Seuls les administrateurs peuvent se connecter.';
      } else if (code === 'ACCOUNT_ERASURE_PENDING') {
        // The account was deleted and its erasure is still running on the server: signing in now
        // would recreate it under the same identity (docs/wiki/account-erasure.md).
        console.warn('[auth] sign-in refused: account erasure pending');
        message = m.auth_account_erasure_pending();
      } else if (code === 'USER_ID_INVALID') {
        // The identity provider's subject is not a mintable user id (visible ASCII, no whitespace, no ':' -
        // core-service `users/user-id.ts`): nothing on this device can fix it, only a human can.
        console.error('[auth] sign-in refused: the subject is not a valid user id');
        message = m.auth_user_id_invalid();
      } else if (code === 'ACCOUNT_ERASURE_BLOCKED') {
        // A permanent failure the server could not fix by retrying: only a human finishes it.
        console.warn('[auth] sign-in refused: account erasure blocked');
        message = m.auth_account_erasure_blocked();
      } else if (code === 'OIDC_PKCE_REFUSED' || code === 'OIDC_CODE_REFUSED') {
        // MiConnect would not redeem this code: spent, expired, or its verifier did not match.
        console.warn(`[auth] sign-in refused by MiConnect: ${code}`);
        refusal = new OidcSignInError('code-refused');
      } else if (nested) {
        message = nested;
      }
    } catch {
      console.debug(`[auth] OIDC callback refusal is not JSON (${res.status}), raw text kept`);
    }
    if (refusal) throw refusal;
    throw new Error(message);
  }

  const data = (await res.json()) as SignedInSession;
  if (data.visitor === true && hasDurableLocalState(data.user.id)) {
    await refuseVisitorOnDurableBrowser(data.user.id, data.id_token, data.signin_via_alumni);
    leaveAfterPassingEnding();
    throw new OidcSignInError('visitor-refused');
  }
  // THE SESSION'S KIND IS THE SERVER'S ANSWER, never the box the page remembers: recorded before the
  // session is adopted, so nothing this account writes on this browser predates the mark.
  adoptVisitorAnswer(data.user.id, data.visitor === true);
  await adoptSignedInSession(data, 'miconnect');
  console.debug('[auth] handleOidcCallback complete');
  return data.user;
}

/** What a session-minting route answers: core-service's `issueSession` body. */
export interface SignedInSession {
  access_token: string;
  refresh_token?: string;
  /** The viewer-bound token every avatar URL carries as `?t=` (`avatarUrl.ts`). */
  avatar_token?: string;
  /** MiConnect's id_token, kept for ONE use: the `id_token_hint` of the sign-out. */
  id_token?: string;
  /**
   * Whether THIS sign-in came through the Alumni SAML source (MiConnect claim `signin_via_alumni`):
   * a passing leave then ends on Alumnforce's single logout instead of the CAS logout. ABSENT when
   * MiConnect did not say - see {@link rememberSignInSource}.
   */
  signin_via_alumni?: boolean;
  /**
   * The account's school address (MiConnect claim `school_mail`), handed to this device ONCE and
   * stored nowhere on the server, which keeps only its class - see {@link schoolMailAddress}.
   */
  school_mail?: string;
  /**
   * `true` when MiConnect was asked for the school address and the account has none it can EVER
   * have (not created by the CAS): the server stored that third state (mail-client D10), and the
   * Mail tab is hidden - see {@link accountHasNoSchoolMail}.
   */
  no_school_mail?: true;
  /**
   * Present only on a passing-computer sign-in (owner decision of 2026-12-03): nothing of this
   * account stays on this browser once the session ends (docs/wiki/visitor-sign-in.md).
   */
  visitor?: true;
  user: {
    id: string;
    email: string;
    displayName: string;
    firstYearOfSchool: number | null;
    avatarMediaId: string | null;
    bio: string | null;
    admin: boolean;
  };
}

/**
 * Adopts a session the server has just MINTED, whichever way the account was proven: a MiConnect
 * callback, or a restore key on a new Android phone (WP-RESTORE-1, docs/wiki/account-restore.md).
 * ONE implementation, so a restored session can never be missing a step a signed-in one takes.
 *
 * `via` decides the one difference: a restore has no MiConnect id_token, by construction (MiConnect
 * was not asked), so the stale one of a previous sign-in is removed WITHOUT the warning that says a
 * server forgot to send it.
 */
async function adoptSignedInSession(
  data: SignedInSession,
  via: 'miconnect' | 'restore'
): Promise<void> {
  console.debug(`[auth] got access_token (${via}), saving user:`, data.user?.id);
  // THE SERVER LET THIS SUBJECT IN, so any erasure of it has completed and this is a new account: a
  // wipe still owed on this device for the deleted one must never reach it (WP-DEL-LOCAL). First,
  // before this session's token or identity exists anywhere another tab's resume could miss.
  forgetDeletedAccountOnSignIn(data.user.id);
  // A passing ending's owed sign-out spoke of the session that ended; this one is not owed.
  forgetOwedPassingLeave();
  // A NEW SIGN-IN NAMES ITS OWN USER (saved just below), so a split latched for the previous
  // identity is about somebody who is no longer here.
  clearIdentitySplit();
  _accessToken = data.access_token;
  // The avatar token of the session just minted (`avatarUrl.ts`); absent on an estate minting none.
  setAvatarToken(data.avatar_token);
  // The first credential of this session. On a cookie platform it arrived as a `Set-Cookie` and
  // there is nothing to do; where the cookie cannot live, this response body is the ONLY copy that
  // will ever exist, so losing it here costs the user a fresh login at the next launch.
  if (usesBodyRefreshTransport()) {
    if (data.refresh_token) {
      await writeNativeRefreshToken(data.refresh_token);
      console.debug('[auth] stored native refresh credential');
    } else {
      awarn('login✓ but no refresh_token in the response - this session cannot survive a restart');
    }
  }
  // A brand-new `canari_refresh` just arrived, so any latched verdict from the previous session is
  // about a credential that no longer exists.
  noteRefreshCredentialAlive();
  setWsSessionCookie(data.access_token);
  // The response carried the first `canari_refresh` of this session; on Android it is only in
  // WebView memory until something flushes it.
  await flushAndroidCookies('login');

  saveUserLocally(data.user);
  // After the save, so the account it names is already the signed-in one when a reader compares.
  noteSessionAnswered(data.user.id);
  // A NEW SESSION HAS NO RESTORE KEY YET: the marker that says "registered" spoke of the previous
  // session's, so the next start registers one for this one. And this install is past its first
  // start, so it never attempts a restore again.
  forgetRestoreKeyRegistrations();
  markRestoreAttempted();
  if (via === 'miconnect') {
    await rememberMiconnectIdToken(data.id_token);
    await rememberSignInSource(data.signin_via_alumni);
    await rememberSchoolMail(data.school_mail, data.no_school_mail === true);
    await settleSchoolMailActivation();
    notifySchoolMailWritten();
  } else {
    await removeOidcEntry(OIDC_ID_TOKEN_KEY);
    await removeOidcEntry(OIDC_SIGNIN_VIA_ALUMNI_KEY);
    // The school address is KEPT, never erased: the server stores only its class, so a restore on
    // the same device must not lose a known address (a new phone holds none and is offered the
    // activation card).
    alog(
      'restored session: no MiConnect id_token, by construction - the sign-out will not end MiConnect; the school address this device holds, if any, is kept'
    );
  }
}

/**
 * Closes a pending "Activer": when the member asked for it and this sign-in left NEITHER an address
 * NOR "never one", MiConnect still sends no claim - said to the person by the card
 * ({@link schoolMailActivationEmpty}) and accused here, since it is the rollout state surfacing.
 */
async function settleSchoolMailActivation(): Promise<void> {
  if ((await getOidcEntry(ACTIVATION_ASKED_KEY)) === null) return;
  await removeOidcEntry(ACTIVATION_ASKED_KEY);
  if ((await schoolMailAddress()) === null && !(await accountHasNoSchoolMail())) {
    awarn('mail activation: MiConnect still sent no school address after "Activer"');
    await setOidcEntry(ACTIVATION_EMPTY_KEY, '1');
  } else {
    await removeOidcEntry(ACTIVATION_EMPTY_KEY);
  }
}

/** Whether the last "Activer" came back with no school address (the card tells the person). */
export async function schoolMailActivationEmpty(): Promise<boolean> {
  return (await getOidcEntry(ACTIVATION_EMPTY_KEY)) !== null;
}

/** Forgets both facts of the school address on this device: the address, and "never one". */
async function forgetSchoolMail(): Promise<void> {
  await removeOidcEntry(SCHOOL_MAIL_KEY);
  await removeOidcEntry(NO_SCHOOL_MAIL_KEY);
}

/**
 * Keeps what this sign-in said of the school address: the address, or - `noSchoolMail` - that the
 * account can never have one (the server's stored third state, mail-client D10), or neither, which
 * forgets the previous answer: "not known".
 *
 * ABSENT IS AN ANSWER, NOT A FAULT: an address off the school domains, and - until the stable that
 * applies the blueprint - every account, since MiConnect does not emit the claim yet (the expected
 * rollout state, docs/wiki/mail-client-transport.md#eligibility). The line names the class, never
 * the address.
 */
async function rememberSchoolMail(
  address: string | undefined,
  noSchoolMail: boolean
): Promise<void> {
  const mailClass = mailClassOf(address);
  if (address && mailClass) {
    await setOidcEntry(SCHOOL_MAIL_KEY, address.trim().toLowerCase());
    await removeOidcEntry(NO_SCHOOL_MAIL_KEY);
    alog(`login: school address kept for the mail sign-in (class ${mailClass})`);
    return;
  }
  await forgetSchoolMail();
  if (noSchoolMail && !address) {
    await setOidcEntry(NO_SCHOOL_MAIL_KEY, '1');
    alog('login: this account can never have a school address - the Mail tab is not offered');
    return;
  }
  if (address) {
    // core-service validates the claim against the same contract: reaching this is a server that
    // disagrees with the client about the school domains.
    awarn('login: school_mail is not on a school domain - not kept, mail not offered');
  } else {
    alog('login: no school address in this sign-in - mail not offered');
  }
}

/**
 * Re-runs the MiConnect sign-in to fetch the school address and refresh the mail class - the
 * MiConnect link the mail sign-in shows after the relay refused the account (4005; owner,
 * 2026-11-29, docs/wiki/mail-client-transport.md#the-sign-in-screen).
 *
 * WHY A SIGN-IN. The class is written only by a MiConnect sign-in GRANTED `school_mail`, and an
 * account signed in before the client asked for that scope, or before MiConnect's blueprint emitted
 * it, has none yet. MiConnect's session is usually still alive, so this is one tap: authorize answers
 * at once, and the callback (`handleOidcCallback` -> `adoptSignedInSession`) stores the class on the
 * server and the address on this device, then returns to `returnTo`. It is the ordinary sign-in
 * entry point, {@link startOidcLogin}, and nothing else: one path writes the class.
 * @public called by the mail tab's activation button (lot 3)
 */
export async function startSchoolMailActivation(returnTo: string): Promise<OidcLoginStart> {
  alog(`mail activation: re-running the MiConnect sign-in (return ${returnTo})`);
  await removeOidcEntry(ACTIVATION_EMPTY_KEY);
  await setOidcEntry(ACTIVATION_ASKED_KEY, '1');
  return startOidcLogin(returnTo);
}

/**
 * The signed-in account's SCHOOL address on this device, or `null` when it has none (mail not
 * offered). For the mail client's sign-in (lot 2): it PREFILLS the address, and the person still
 * types their password - Canari holds no mail credential.
 *
 * Written by every MiConnect sign-in (set, or removed when the claim is absent), removed by a
 * restore and by every sign-out; lives in the same store as the OIDC state, on this device only.
 * @public consumed by the mail client's sign-in (lot 2)
 */
export async function schoolMailAddress(): Promise<string | null> {
  return getOidcEntry(SCHOOL_MAIL_KEY);
}

/**
 * Whether the last MiConnect sign-in on this device said the account can NEVER have a school
 * address (`no_school_mail`: granted the scope, no claim, stored as such by core-service - not a CAS
 * account). Not the absence of {@link schoolMailAddress}, which is also "not known yet": the Mail
 * tab is hidden on this fact only (mail-client D10, docs/wiki/mail-client-transport.md#eligibility).
 * @public consumed by the mail client's eligibility (`mailContext.ts`)
 */
export async function accountHasNoSchoolMail(): Promise<boolean> {
  return (await getOidcEntry(NO_SCHOOL_MAIL_KEY)) !== null;
}

/**
 * Adopts the session `POST /api/auth/restore/assertion` minted, counted as a sign-in in flight
 * while it lands (as {@link handleOidcCallback} is), so a resumed deletion wipe waits for it.
 */
export async function adoptRestoredSession(data: SignedInSession): Promise<void> {
  const run = adoptSignedInSession(data, 'restore');
  _signInsInFlight.add(run);
  try {
    await run;
  } finally {
    _signInsInFlight.delete(run);
  }
}

/**
 * Get the intended return path after OIDC callback, then clear it.
 * Async because on Tauri desktop the value lives in the native Store
 * (WebKitGTK clears localStorage during cross-origin navigation to Authentik).
 */
export async function getOidcReturnTo(): Promise<string> {
  const returnTo = (await getOidcEntry(OIDC_RETURN_KEY)) || '/chat';
  await removeOidcEntry(OIDC_RETURN_KEY);
  return returnTo;
}

/**
 * Keeps MiConnect's id_token for the sign-out that will end this session (or forgets the previous
 * one when the server sent none).
 *
 * WHY THE CLIENT HOLDS IT. Authentik's end-session REFUSES a `post_logout_redirect_uri` without an
 * `id_token_hint` (`end_session.py`, "id_token_hint required"), and without that redirect the user
 * is stranded on an Authentik page - inside the Custom Tab, on a phone. The sign-out happens days
 * after the sign-in, across reloads, so it is persisted in the same store as the OIDC state.
 *
 * WHY THAT IS NOT AN ACCESS TOKEN IN STORAGE. No Canari service accepts it (they verify their own
 * HS256 JWT) and Authentik reads it only as a logout HINT, expiry ignored. It carries the protocol
 * claims ONLY (iss, sub, aud, times): Canari's providers copy no scope claim into it
 * (`include_claims_in_id_token: false`, 50-providers.yaml), so no profile and no school address is
 * kept here - this client reads `iss` alone (`planMiconnectSignOut`). What it can do in other hands
 * is sign this user out of MiConnect, which any page can already do by navigating to end-session
 * without a hint.
 */
async function rememberMiconnectIdToken(idToken: string | undefined): Promise<void> {
  if (idToken) {
    await setOidcEntry(OIDC_ID_TOKEN_KEY, idToken);
    return;
  }
  // A sign-in with no id_token is a server that predates it, and its sign-out cannot end MiConnect.
  await removeOidcEntry(OIDC_ID_TOKEN_KEY);
  awarn('login✓ but no id_token in the response - the sign-out will NOT end the MiConnect session');
}

/**
 * Keeps which source THIS sign-in came through, beside the id_token, until the leave (or the next
 * sign-in) takes it: a passing leave ends on Alumnforce's single logout for an Alumni sign-in and on
 * the CAS logout otherwise ({@link owePassingLeave} copies it into the owed marker before the reset
 * erases the profile). An answer the server did not give REPLACES the previous one with nothing -
 * a stale answer from another sign-in would pick the wrong hop - and is said at warn; the leave
 * accuses it again when it finds none.
 */
async function rememberSignInSource(viaAlumni: boolean | undefined): Promise<void> {
  if (typeof viaAlumni === 'boolean') {
    alog(`sign-in source kept: ${viaAlumni ? 'Alumni' : 'not Alumni'}`);
    await setOidcEntry(OIDC_SIGNIN_VIA_ALUMNI_KEY, signInViaAlumniEntry(viaAlumni));
    return;
  }
  awarn(
    'login✓ but no signin_via_alumni in the response - a passing leave will end on the CAS only'
  );
  await removeOidcEntry(OIDC_SIGNIN_VIA_ALUMNI_KEY);
}

/** What a sign-out the USER chose does with the MiConnect session - see {@link leaveSignedOut}. */
export type MiconnectSignOutPlan =
  /** Web and desktop: the document goes to end-session, which sends it back to `/login`. */
  | { kind: 'navigate-document'; url: string }
  /** Phone apps: end-session runs in the in-app browser the sign-in used, the app goes to `/login`. */
  | { kind: 'in-app-browser'; url: string }
  /** MiConnect is not asked. The Canari sign-out is complete; the MiConnect session is NOT ended. */
  | { kind: 'local-only'; reason: 'not-configured' | 'offline' | 'no-id-token' | 'foreign-issuer' };

/**
 * Decides how a sign-out reaches MiConnect's end-session, from facts already known - never by
 * trying and reading the failure.
 *
 * The endpoint is the id_token's issuer + `end-session/` (Authentik's discovery says the same:
 * `/application/o/<slug>/end-session/`), which names the right provider on every estate without a
 * build variable. An issuer on another origin than `VITE_AUTHENTIK_URL` is refused: the stored
 * token is the only input here that is not the build's own.
 *
 * @param input.webLoginUrl The absolute `/login` of this origin - the web `post_logout_redirect_uri`.
 */
export function planMiconnectSignOut(input: {
  idToken: string | null;
  authentikBase: string;
  mobile: boolean;
  offline: boolean;
  webLoginUrl: string;
}): MiconnectSignOutPlan {
  if (!input.authentikBase) return { kind: 'local-only', reason: 'not-configured' };
  if (input.offline) return { kind: 'local-only', reason: 'offline' };
  if (!input.idToken) return { kind: 'local-only', reason: 'no-id-token' };
  // Read without verifying it: Authentik verifies the hint itself.
  const issuer = decodeTokenClaims(input.idToken)?.iss ?? null;
  let sameOrigin = false;
  try {
    sameOrigin = !!issuer && new URL(issuer).origin === new URL(input.authentikBase).origin;
  } catch (e) {
    awarn(`MiConnect issuer or base URL unparsable: ${String(e)}`);
  }
  if (!issuer || !sameOrigin) return { kind: 'local-only', reason: 'foreign-issuer' };
  const params = new URLSearchParams({
    id_token_hint: input.idToken,
    post_logout_redirect_uri: input.mobile ? OIDC_MOBILE_POST_LOGOUT_URI : input.webLoginUrl,
  });
  const url = `${issuer.replace(/\/+$/, '')}/end-session/?${params}`;
  return input.mobile ? { kind: 'in-app-browser', url } : { kind: 'navigate-document', url };
}

/**
 * Sends the document on the leave a PASSING-COMPUTER ending owes, when one is owed
 * (`stores/passingLeave.ts`, docs/wiki/visitor-sign-in.md): MiConnect's end-session, then, once it
 * came back, the school CAS's logout. Answers whether it did, so the caller does not ALSO send the
 * page to `/login`, which would race the document navigation; `false` when nothing is owed.
 *
 * Used after an ending nobody chose (the session found ended by a refresh, the device removed, the
 * gate's binding refused), by every chosen sign-out ({@link leaveSignedOut}), and by the first load
 * of the site, before anything else, with the address it arrived at. Never decided by Canari's own
 * backend being reachable: a browser error page beats a live account, and the durable marker sends
 * the leave again at the next load.
 */
export function leaveAfterPassingEnding(arrivedAt: URL | null = null): boolean {
  // The installed app never opens a passing session (core-service refuses the flag from its origins).
  if (typeof window === 'undefined' || isTauriRuntime()) return false;
  return continueOwedPassingLeave({
    authentikBase: authentikUrl(),
    loginUrl: new URL('/login', window.location.origin).href,
    arrivedAt,
    navigate: (url) => window.location.assign(url),
  });
}

/**
 * Where a sign-out the USER chose goes once `clearAuth()` has run: through MiConnect's end-session
 * (user decision, 2026-10-14). Before it, signing out of Canari left the MiConnect cookie alive and
 * the next "Se connecter" came straight back as the account that had just left - on the Mi 9T the
 * user could not reach their own account at all. It ends MiConnect's session only: a session the
 * person holds at the school CAS or at the Alumni site is theirs and stays open.
 *
 * ONLY FOR A SIGN-OUT SOMEBODY ASKED FOR. A dead session (`handleSessionExpired`) and a revoked
 * device go to `/login` directly: nobody chose to leave MiConnect there, and its cookie is what
 * makes the next sign-in one tap -
 * EXCEPT ON A PASSING COMPUTER, where EVERY ending owes MiConnect's AND the school CAS's sign-out
 * ({@link leaveAfterPassingEnding}): their sessions there serve only the next person.
 *
 * MiConnect is best-effort and NEVER holds the Canari sign-out hostage: `clearAuth` has already
 * revoked the session and dropped the credentials. When MiConnect is not asked (`local-only`), that
 * is said at warn, because the next sign-in on this device may then be answered by the old account.
 * The id_token is taken whatever happens: its lifetime is the Canari session's.
 */
export async function leaveSignedOut(): Promise<void> {
  if (leaveAfterPassingEnding()) return;
  const idToken = await getOidcEntry(OIDC_ID_TOKEN_KEY);
  await removeOidcEntry(OIDC_ID_TOKEN_KEY);
  await removeOidcEntry(OIDC_SIGNIN_VIA_ALUMNI_KEY);
  const [{ goto }, { resolve }] = await Promise.all([
    import('$app/navigation'),
    import('$app/paths'),
  ]);
  const loginPath = resolve('/login');
  const plan = planMiconnectSignOut({
    idToken,
    authentikBase: authentikUrl(),
    mobile: isMobileTauriRuntime(),
    offline: connectivity.isOffline,
    webLoginUrl: new URL(loginPath, window.location.origin).href,
  });
  if (plan.kind === 'local-only') {
    awarn(
      `signout: MiConnect session NOT ended (${plan.reason}) - the next sign-in on this device may be answered by the account that left`
    );
  } else if (plan.kind === 'navigate-document') {
    alog('signout→MiConnect end-session (document)');
    window.location.href = plan.url;
    return;
  } else {
    // NOT awaited: the plugin answers when the sheet goes away (iOS), and the app goes to /login
    // behind it at once, as it always did - the outcome is only logged.
    alog('signout→MiConnect end-session (in-app browser)');
    void openCustomTab(plan.url).then(
      (outcome) => alog(`signout: MiConnect end-session browser ended (${outcome})`),
      (e: unknown) =>
        awarn(
          `signout: MiConnect end-session could not open (${String(e)}) - its session is NOT ended`
        )
    );
  }
  await goto(loginPath, { replace: true });
}

/**
 * MAILS OWED ON THIS DEVICE ARE SAID BEFORE A CHOSEN SIGN-OUT ERASES THEM (D16): every exit a person
 * presses (the navbar, the dashboard, the PIN gate, the platform gate, the identity-split notice)
 * asks this FIRST, and goes on only on `true`. With sends owed or held - any account's, as the sweep
 * erases every account's - the person confirms, told how many; with none, nothing is asked. An end
 * nobody chose (an expired session) asks nothing and erases nothing of it (`ClearAuthOptions`).
 */
export async function confirmChosenSignOut(): Promise<boolean> {
  const owed = owedMailSendCountOnDevice();
  if (owed === 0) return true;
  const go = await showConfirm(m.mail_signout_owed_confirm({ count: owed }), {
    confirmLabel: m.mail_signout_owed_confirm_label(),
    danger: true,
  });
  alog(
    go
      ? `signout confirmed with ${owed} mail send(s) owed - they are erased`
      : `signout cancelled: ${owed} mail send(s) owed on this device`
  );
  return go;
}

/**
 * THE SIGN-OUT A USER CHOSE, from a control they tapped (the navbar, the dashboard row): revoke the
 * session, then leave through MiConnect. One function, so the two controls cannot drift apart.
 *
 * A failure is not swallowed by the `void` a click handler gives it: it is logged as an error and
 * the user is told the sign-out did not finish, so they can retry rather than believe they left.
 * Owed mails are said first ({@link confirmChosenSignOut}).
 */
export async function signOutByChoice(): Promise<void> {
  alog('signout requested by the user');
  if (!(await confirmChosenSignOut())) return;
  try {
    await endSessionByChoice('chosen');
    await leaveSignedOut();
  } catch (e) {
    console.error('[auth] sign-out the user chose failed:', e);
    showToast(m.auth_signout_failed());
  }
}

/**
 * Rotate the access token using the HttpOnly refresh cookie.
 * The browser sends the cookie automatically with `credentials: 'include'`.
 *
 * `fetchImpl` is for ONE caller: the root layout's `load`, which hands over `event.fetch`. SvelteKit
 * warns on every navigation when a `load` reaches `window.fetch` (`Loading .../api/auth/refresh
 * using window.fetch`), and a line printed on every navigation is one its reader learns to skip.
 * Both of the warning's reasons are moot here (`ssr = false`), so this buys nothing but the silence -
 * which is the point. Every other caller uses the global `fetch`. A refresh already in flight is
 * joined whatever `fetch` the joiner brought, since the question and its answer are the same.
 *
 * `why` is what made the caller ask (`getToken`: no token, or one about to expire), printed on the
 * `refresh→` line only when a request actually leaves - a joiner or a held caller logs nothing.
 */
export async function refresh(fetchImpl: typeof fetch = fetch, why?: string): Promise<string> {
  // A SIGN-OUT IS REVOKING THIS CREDENTIAL RIGHT NOW: the answer is known, and a 200 racing the
  // revocation would rotate the very session being ended. Nothing is announced - the sign-out IS the
  // outcome - and the caller gets a type of its own, never a dead-session verdict it would act on.
  if (_signOutsUnderway > 0) {
    alog('refresh✗not sent - a sign-out is in progress');
    throw new SignOutInProgressError('request');
  }
  // The server already answered this question about this exact cookie. Repeating the request is a
  // round trip whose result is known, and 119 of them is what one iPhone sent in 45 minutes.
  if (_refreshCredentialProvenDead) {
    alog(
      `refresh✗latched (cookie already proven dead${_sessionEndedByDeviceRevocation ? ' by this device revocation' : ''} - not asking again)`
    );
    notifySessionExpired();
    throw _sessionEndedByDeviceRevocation
      ? new SessionEndedByDeviceRevocationError(_sessionEndedByDeviceRevocation)
      : new SessionExpiredError();
  }
  // A STANDING IDENTITY SPLIT ANSWERS THIS TOO: the credential is alive but belongs to somebody
  // else than the local state, and asking again would rotate it for the same verdict. Only a
  // sign-out changes the answer.
  const split = getIdentitySplit();
  if (split) {
    alog('refresh✗identity split (not asking again until sign-out)');
    throw new IdentitySplitError(split);
  }
  // ONE REFRESH PER NO-NETWORK SPELL, NEVER ZERO. Each caller of `getToken` used to send its own
  // refresh into a dead link: an offline cold start on the Mi 9T (`v1.2.9-alpha.1`, 2026-10-15)
  // logged 23 `refresh✗transport` lines in six seconds, one per request that wanted a token.
  //
  // `navigator.onLine === false` is NOT a proof either way, so it never decides alone: a stale false
  // (WebKitGTK behind a full-tunnel VPN, a WebView that missed the `online` event while suspended)
  // would lock a signed-in user out if it did - no token means no request, and nothing would ever
  // answer to end it. So the FIRST refresh of a spell is sent, and its outcome is the proof: an
  // answer sets reachability and ends the spell; a transport failure, while the browser still says
  // no network, is the fact every later caller is answered from, without a request. The spell ends
  // on the reconnect (the `online` event, or any request answered) and on the app's return to the
  // foreground - events, never a clock.
  if (
    _noNetworkSpellFailure &&
    (_noNetworkSpellSuspended ? !isAppOnScreen() : connectivity.browserReportsNoNetwork())
  ) {
    // THE BROWSER'S WORD ALONE HOLDS THIS SPELL, so a refused caller asks the app for the proof it can
    // make: one probe (single-flight, bounded). A stale `navigator.onLine === false` with the server
    // back would otherwise hold every caller until an `online` event or a foreground that may never
    // come, because a refused caller sends nothing that could answer. A suspension spell is ended by
    // the foreground edge and is not asked about here.
    if (!_noNetworkSpellSuspended) connectivity.requestProbeDespiteBrowser('refresh held');
    if (!_refreshHeldForNoNetwork) {
      _refreshHeldForNoNetwork = true;
      alog(
        _noNetworkSpellSuspended
          ? "refresh not sent: the app is off screen and this spell's refresh was cut by the suspension - held until the foreground"
          : 'refresh not sent: the browser reports no network and this spell refresh got no answer - held until the reconnect or the foreground'
      );
    }
    throw _noNetworkSpellFailure;
  }
  if (_pendingRefresh) return _pendingRefresh;
  _pendingRefresh = withRefreshLock(() => _doRefresh(fetchImpl, why)).finally(() => {
    _pendingRefresh = null;
  });
  return _pendingRefresh;
}

/**
 * The Web Lock every realm of this origin takes around a refresh - see {@link withRefreshLock}. ONE
 * name for the origin, not one per account: what it guards is the refresh COOKIE, and a browser
 * profile holds exactly one whatever account each tab believes it shows.
 */
export const REFRESH_LOCK_NAME = 'canari-refresh';

/**
 * How long reading the refresh answer's BODY may take once its head is in. The head deadline stops
 * at the head ({@link fetchUnderDeadline}), which is right for a transfer of any size - but this body
 * is a few hundred bytes read INSIDE {@link REFRESH_LOCK_NAME}, so an unbounded read would hold every
 * other tab. The read class's number, like the head's.
 */
export const REFRESH_BODY_DEADLINE_MS = DEADLINE_MS.read;

/**
 * How long a refresh HOLDING {@link REFRESH_LOCK_NAME} can last at most, by its own bounds: every
 * head it may send ({@link REFRESH_DEADLINE_RESENDS} re-sends, each under
 * {@link REFRESH_DEADLINE_MS}) plus the read of the answer's body ({@link REFRESH_BODY_DEADLINE_MS}).
 * A realm WAITING for the lock waits exactly that long, so it gives up only on a holder that has
 * outlived every bound it has - one stuck in something unbounded (the native credential write, which
 * no second realm shares, or a tab the engine froze mid-refresh).
 */
export const REFRESH_LOCK_WAIT_MS =
  (REFRESH_DEADLINE_RESENDS + 1) * REFRESH_DEADLINE_MS + REFRESH_BODY_DEADLINE_MS;

/**
 * Runs `run` holding {@link REFRESH_LOCK_NAME}, so two tabs never refresh at once.
 *
 * WHY: the server answers the PREVIOUS refresh token only until the current one is proven received
 * (docs/wiki/sessions.md). Two tabs that refreshed side by side used to present the same cookie: one
 * won the rotation, and the other - if the winner had already USED its answer - was read as a second
 * holder and the session was revoked. Under the lock the second tab waits for the first to finish;
 * its request leaves after the winner's `Set-Cookie` reached the shared jar, so it presents the
 * CURRENT token and rotates normally. The race is removed, not healed. `_pendingRefresh` stays the
 * single flight inside one realm; this is the one across realms.
 *
 * BOTH SIDES ARE BOUNDED. The hold: every head under its deadline, and the body read under
 * {@link REFRESH_BODY_DEADLINE_MS} (`readRefreshBody`) - the head deadline alone stops at the head.
 * The wait: {@link REFRESH_LOCK_WAIT_MS}, the holder's own worst case, after which the waiting realm
 * fails with a {@link RequestDeadlineError} - a transport failure, never a sign-out - and its next
 * caller asks again. Refreshes are SERIAL across tabs, so N tabs opening at once complete in at most
 * N x {@link REFRESH_LOCK_WAIT_MS} for the last of them, and in N round trips on a live link. The
 * browser releases a lock whose realm is closed or discarded.
 *
 * WITHOUT `navigator.locks` the refresh runs unlocked, correct in ONE realm. Said once per realm, and
 * said for what it is: in a native shell (WebKitGTK on Linux lacks the API) it is EXPECTED - Tauri
 * runs one webview and no other JS context refreshes (`sessions.md`, "A replay line says WHICH replay
 * it was"); on a web origin it is a real gap - two tabs keep the race, answered by the server only
 * while the winner has not used its token.
 */
async function withRefreshLock<T>(run: () => Promise<T>): Promise<T> {
  const locks =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { locks?: LockManager }).locks
      : undefined;
  if (!locks) {
    if (!_refreshLockAbsenceSaid) {
      _refreshLockAbsenceSaid = true;
      if (isTauri()) {
        alog(
          'refresh lock: navigator.locks unavailable in this native shell - one realm, expected'
        );
      } else {
        awarn(
          'refresh lock: navigator.locks unavailable on a web origin - two tabs may refresh at once and present one cookie'
        );
      }
    }
    return run();
  }
  // Asked first WITHOUT waiting, so the log says when another realm held it - a fact the lock
  // manager states, not a duration guessed from a clock.
  const NOT_TAKEN = Symbol('not-taken');
  const immediate = (await locks.request(REFRESH_LOCK_NAME, { ifAvailable: true }, (lock) =>
    lock ? run() : NOT_TAKEN
  )) as T | typeof NOT_TAKEN;
  if (immediate !== NOT_TAKEN) return immediate;
  const asked = Date.now();
  alog(
    'refresh lock: another realm is refreshing - waiting for it, then presenting the cookie it left'
  );
  const wait = new AbortController();
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    wait.abort();
  }, REFRESH_LOCK_WAIT_MS);
  try {
    return (await locks.request(REFRESH_LOCK_NAME, { signal: wait.signal }, async () => {
      clearTimeout(timer);
      alog(`refresh lock: taken after ${Date.now() - asked}ms`);
      return run();
    })) as T;
  } catch (e) {
    if (!expired) throw e;
    awarn(
      `refresh✗lock not granted after ${REFRESH_LOCK_WAIT_MS}ms - another realm holds it past every bound of a refresh`
    );
    throw new RequestDeadlineError(
      'read',
      REFRESH_LOCK_WAIT_MS,
      'POST',
      '/api/auth/refresh (waiting for another tab)',
      0
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Whether the absence of `navigator.locks` was already said in this realm. */
let _refreshLockAbsenceSaid = false;

/**
 * Reads the refresh answer's body under {@link REFRESH_BODY_DEADLINE_MS}: on expiry the exchange is
 * aborted (releasing the stream where the engine honours the signal) and the read rejects with a
 * {@link RequestDeadlineError} - a transport failure, never an answer, so no caller logs anyone out.
 * The race against the timer is what makes it hold on an engine whose body ignores the signal.
 */
async function readRefreshBody<T>(exchange: AbortController, read: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      exchange.abort();
      reject(
        new RequestDeadlineError('read', REFRESH_BODY_DEADLINE_MS, 'POST', '/api/auth/refresh', 0)
      );
    }, REFRESH_BODY_DEADLINE_MS);
  });
  try {
    return await Promise.race([read(), expiry]);
  } finally {
    clearTimeout(timer);
  }
}

async function _doRefresh(fetchImpl: typeof fetch, why?: string): Promise<string> {
  // The build doing the asking, carried the way `users/me/announcement` already carries it: as a
  // query parameter, because nothing in a request states a client's version. It is here for the
  // server's REPORT, not for any decision. A refused refresh has causes that only the version tells
  // apart - a client too old to carry its own credential, which is expected and needs nothing, and a
  // client that should have carried one and did not, which is a defect in the store write. A query
  // parameter rather than a second custom header: the header would need its own CORS allowance on
  // four services, and this needs none.
  //
  // `receipt=1` DECLARES that this code takes part in the receipt protocol - it publishes the access
  // token only after the rotated refresh token is durable, and a web tab refreshes under the
  // cross-tab lock (`withRefreshLock`) - which is what makes the server's proof of receipt mean
  // "durable". Since 2026-12-06 the server judges every client by that one rule and only LABELS its
  // lines with the declaration (`protocol=`), so a replay line says which builds it came from
  // (docs/wiki/sessions.md). The declaration and the behaviour ship in one bundle, which is why it is
  // this code that says it and not a version the server compares.
  // WHO WAS SIGNED IN WHEN THIS ASKED: a sign-in completing while the request is in flight changes
  // the local identity under it, and the answer is then about the PREVIOUS credential, not a split.
  const localAtStart = currentUserId();
  // `held` is read from STORAGE, not from `localAtStart`: that is this tab's memory, which still names
  // an account another tab has signed out, and its empty jar is then expected. A passing computer
  // loses its cookie with the browser by design, so it states nothing either.
  const savedUser = getSavedUserId();
  const held = savedUser !== null && !isVisitorAccount(savedUser);
  const endpoint =
    `${coreUrl()}/api/auth/refresh` +
    `?clientVersion=${encodeURIComponent(getClientAppVersion())}` +
    `&${REFRESH_RECEIPT_PARAM}=${REFRESH_RECEIPT_VALUE}` +
    (held ? `&${REFRESH_HELD_PARAM}=${REFRESH_HELD_VALUE}` : '');
  alog(`refresh→ ${endpoint}${why ? ` (${why})` : ''}`);
  const t0 = Date.now();
  // WHICH SIGN-OUT THIS ASKED AFTER - see `_signOutGeneration`.
  const signOutsAtStart = _signOutGeneration;
  /** Drops an answer (or a send) that a sign-out started since has made moot. */
  const supersededBySignOut = (stage: string): SignOutInProgressError | null => {
    if (_signOutGeneration === signOutsAtStart) return null;
    alog(`refresh✗${stage} dropped - a sign-out started while it was in flight`);
    return new SignOutInProgressError(stage);
  };

  // On a platform whose WebView can refuse the cookie, the credential is ours to carry. A store that
  // PROVABLY holds none is not proof of no session everywhere: `tauri://` is also the desktop
  // origin, where the HttpOnly cookie may work perfectly and is invisible to this code by design. So
  // the request is still made there - the header is added only when we actually hold a copy, and it
  // is authoritative when present. Where no cookie can exist (`onlyCarriedCredentialCanExist`) the
  // proof is complete and the guard below sends nothing. A store that could NOT BE READ is not
  // "empty" at all (`NativeCredentialUnreadableError`): it throws before anything is decided.
  const bodyTransport = usesBodyRefreshTransport();
  let carried: string | null = null;
  if (bodyTransport) {
    try {
      carried = await readNativeRefreshToken();
    } catch (e) {
      // UNREADABLE IS NO ANSWER (iOS before the first unlock, a transient I/O error): nothing is
      // sent, no verdict is reached, no latch is set - the next resume or process reads again.
      awarn(
        e instanceof NativeCredentialUnreadableError
          ? `refresh✗not sent - the carried credential is not readable now, so nothing is known about the session (no verdict, no latch): ${String(e)}`
          : `refresh: the carried credential could not be read (cause=read-failed): ${String(e)}`
      );
      throw e;
    }
    if (carried) alog('refresh carries=stored credential');
    else alog(`refresh carries=nothing (cookie only), cause=${await missingCredentialCause()}`);
  }
  // The stored credential is read across an await, during which a sign-out may have begun.
  const droppedBeforeSend = supersededBySignOut('request');
  if (droppedBeforeSend) throw droppedBeforeSend;

  // THE ANSWER IS KNOWN WHEN NO COOKIE CAN EXIST AND NO CREDENTIAL IS CARRIED (iOS): the server could
  // only refuse, and it did - `Refresh refused for the NATIVE app ... x-canari-refresh=absent` from a
  // 1.10.0 iPhone at night (2026-12-11), a resume or push-wake `getToken` that reached here with the
  // store empty, after a sign-out or a lost credential. This is the ONE place every refresh passes,
  // so the guard lives here and not in each caller (`recoverSessionWithoutSavedUser` covers only the
  // cold start). It ends as the server's 401 would have: dead credential, announced to a saved user
  // (`notifySessionExpired` is gated on one), nothing sent.
  if (bodyTransport && !carried && onlyCarriedCredentialCanExist()) {
    awarn(
      `refresh✗not sent - no cookie can carry this session and no credential is held (cause=${await missingCredentialCause()}): the server could only refuse`
    );
    _accessToken = null;
    clearWsSessionCookie();
    _refreshCredentialProvenDead = true;
    _sessionEndedByDeviceRevocation = null;
    setAvatarToken(null);
    noteSessionAnswered(null);
    notifySessionExpired();
    throw new SessionExpiredError();
  }

  // The refresh is the first call of every cold start, so it is also the app's primary
  // connectivity probe. A transport failure here means "no network"; an HTTP status - any status -
  // means the server answered and the session question is decided below. Keeping the two apart is
  // what lets an offline launch unlock instead of being reported as an expired session.
  //
  // UNDER A DEADLINE, like every first-party request: `trackedFetch` bounds the wait for the head
  // (see `REFRESH_DEADLINE_MS` for why that is safe with a rotating token) and tells the
  // connectivity store what happened - an answer is reachability, a transport failure is not, and a
  // deadline expiry counts as a stall. Without it a stalled or captive link held every request of a
  // cold open behind this one for as long as the engine tolerates, minutes.
  //
  // A head that missed its deadline is re-sent ONCE, at once, with the SAME credential - the stored
  // copy where we carry it (`carried` is read once above), the jar's current cookie otherwise (an
  // aborted request delivered no `Set-Cookie`) - inside this shared promise so
  // the single flight holds - see `REFRESH_DEADLINE_MS` for why that can never rotate twice.
  const exchange = new AbortController();
  const send = (): Promise<Response> =>
    trackedFetch(
      fetchImpl,
      endpoint,
      {
        method: 'POST',
        // `credentials` still says `include` on every platform: where the cookie works it IS the
        // credential, and where it does not the header carries it and the flag costs nothing.
        credentials: 'include',
        headers: carried ? { [REFRESH_HEADER]: carried } : undefined,
        // Alive past the head: `readRefreshBody` aborts it when the body overruns its deadline.
        signal: exchange.signal,
      },
      { requestClass: 'read', deadlineMs: REFRESH_DEADLINE_MS, readsSuspension: true }
    );
  let res: Response;
  try {
    let resends = 0;
    for (;;) {
      try {
        res = await send();
        break;
      } catch (e) {
        if (!(e instanceof RequestDeadlineError) || resends >= REFRESH_DEADLINE_RESENDS) throw e;
        resends++;
        awarn(
          `refresh✗deadline ${Date.now() - t0}ms - re-sent once with the same credential, so a rotation the server made is answered from its grace`
        );
      }
    }
  } catch (e) {
    _accessToken = null;
    clearWsSessionCookie();
    awarn(`refresh✗transport ${Date.now() - t0}ms: ${String(e)}`);
    if (!isTransportFailure(e)) throw e;
    // TYPED AT THE THROW, by `trackedFetch`: a `TransportFailureError` when nothing answered, a
    // `RequestDeadlineError` when the head did not come back in time. Both say "no answer" by their
    // NAME, so no caller of `getToken` reads a raw `TypeError` or a sentence.
    const failure =
      e instanceof TransportFailureError || e instanceof RequestDeadlineError
        ? e
        : new TransportFailureError(e);
    // The proof the spell gate in `refresh` answers later callers from - see there.
    // A cut the app's suspension made is a proof too, whatever `navigator.onLine` says: the next
    // callers are answered from it until the app is back on screen, never one request each.
    const cutBySuspension = isSuspendedFailure(failure);
    if (cutBySuspension || connectivity.browserReportsNoNetwork()) {
      _noNetworkSpellFailure = failure;
      _noNetworkSpellSuspended = cutBySuspension;
    }
    throw failure;
  }

  // BEFORE ANY STATUS IS READ: a 200 would re-save the identity and store a rotation, a 401 would
  // latch and announce - each a reaction to a session the user is already ending.
  const droppedAnswer = supersededBySignOut('answer');
  if (droppedAnswer) throw droppedAnswer;

  if (!res.ok) {
    // Don't call clearAuth() - that would wipe userId from localStorage and revoke
    // the refresh cookie server-side, forcing a full OIDC re-auth even when the
    // failure was transient. Just drop the in-memory token.
    _accessToken = null;
    clearWsSessionCookie();
    awarn(`refresh✗${res.status} ${Date.now() - t0}ms`);
    // Only 401/403 prove the refresh cookie is dead. No other status does (a 502/503
    // while the backend restarts during a deploy is transient): throwing
    // SessionExpiredError there would force a logout + cookie revocation for a hiccup.
    // ...and only when core-service SAID it: an edge's HTML 403 (a WAF ban page, a portal) is a
    // verdict on the network path, never on the credential, so it is transient like a 5xx. Read
    // from Nest's error envelope, not the header alone: an edge can answer in JSON too.
    const origin = await readRefreshBody(exchange, () => refusalOrigin(res));
    // A SUSPENDED ACCOUNT IS AN ANSWER ABOUT THE ACCOUNT, NOT ABOUT THE CREDENTIAL (design of
    // 2026-12-17): read from the body's `code` BEFORE the 403 below is taken for a dead cookie. Nothing
    // is latched, no session-expired is announced, the stored identity stays, so a lift needs no
    // re-enrolment (the next refresh then answers the ordinary 401 of the ended session).
    // (`refusalOrigin` reads that body as no verdict on purpose, so the JSON type is the test here.)
    if (res.status === 403 && responseOrigin(res) === 'gateway') {
      const suspension = await readRefreshBody(exchange, () => readRefusalBody(res));
      if (noteSuspensionFromBody(suspension)) {
        awarn(
          'refresh✗403 ACCOUNT_SUSPENDED - the account is suspended, the credential is not judged'
        );
        throw new AccountSuspendedError();
      }
    }
    if ((res.status === 401 || res.status === 403) && origin === 'gateway') {
      // The proof, latched: only a new credential can change this answer. WHY it is dead is latched
      // with it, from the refusal's CODE and the device it NAMES - the one cause a device answers
      // with a full reset, and only when the device named is itself.
      const revoked = revokedDeviceOfRefusal(
        await readRefreshBody(exchange, () => readRefusalBody(res))
      );
      // The ended session of a LIFTED suspension answers this 401: the screen has served its purpose.
      clearAccountSuspension();
      _refreshCredentialProvenDead = true;
      _sessionEndedByDeviceRevocation = revoked;
      // The session is PROVEN gone, so the server refuses its avatar token too - drop it. A transport
      // failure above keeps it: the session may well be alive, and its token with it.
      setAvatarToken(null);
      noteSessionAnswered(null);
      // AFTER both latches: the reaction reads the cause from them.
      notifySessionExpired();
      throw revoked ? new SessionEndedByDeviceRevocationError(revoked) : new SessionExpiredError();
    }
    // NOT A VERDICT, typed at the throw (`TransientAnswerError`): a 5xx (core-service's 503
    // `MAINTENANCE` among them, its code carried), a 408 or 429, or any answer the edge wrote. An
    // app-origin 4xx left is a verdict on the REQUEST (a 404 or 410 in Nest's envelope) that no retry
    // changes: the plain base, which closes the boot's session question.
    if (isTransientAnswer(res.status, origin)) {
      // The code is read for the boot screen's WORDING only, so the JSON content type suffices: the
      // 503 `MAINTENANCE` body (`{ code, message }`) is outside the shared contract, and
      // `refusalOrigin` - built for destructive readings - calls it the edge's.
      const coded =
        responseOrigin(res) === 'gateway'
          ? codedRefusalOf(await readRefreshBody(exchange, () => readRefusalBody(res)))
          : { code: null, maintenanceMessage: null };
      throw new TransientAnswerError(res.status, coded.code, coded.maintenanceMessage);
    }
    awarn(
      `refresh✗${res.status} is the app's own refusal of the request - a verdict, not on the session`
    );
    throw new RefreshFailedError(res.status);
  }

  // A 2xx that is not the API's JSON (a captive portal's `200 text/html`) is NO ANSWER: typed at the
  // throw as `NotFromApiError`, a transport failure, so the boot says "cannot reach" instead of
  // sending the user to login on a `SyntaxError`.
  let data: {
    access_token: string;
    refresh_token?: string;
    avatar_token?: string;
    visitor?: true;
  };
  try {
    data = (await readRefreshBody(exchange, () =>
      readApiJson(res, 'POST /api/auth/refresh')
    )) as typeof data;
  } catch (e) {
    _accessToken = null;
    clearWsSessionCookie();
    awarn(
      e instanceof RequestDeadlineError
        ? `refresh✗body deadline ${Date.now() - t0}ms - the head came, the body did not: no answer`
        : `refresh✗not the API ${Date.now() - t0}ms: ${String(e)}`
    );
    throw e;
  }
  // The body is read across an await too.
  const droppedBody = supersededBySignOut('answer');
  if (droppedBody) throw droppedBody;
  // SUPERSEDED BY A SIGN-IN: the local identity changed while this was in flight (handleOidcCallback
  // saved a different user). The response belongs to the old credential - comparing it to the NEW
  // identity would latch a false split and lock out the person who just signed in, and persisting its
  // rotation would overwrite the new session's credential. It is dropped, and the new token stands.
  if (localAtStart && currentUserId() !== localAtStart && _accessToken) {
    alog('refresh✗superseded by a sign-in as another account - stale answer dropped');
    return _accessToken;
  }
  // A PASSING SESSION IS REFUSED ON EVERY ADOPTION, NOT ONLY AT THE SIGN-IN (review of #4427): a
  // refused sign-in whose logout was lost (or whose tab closed first) leaves its passing cookie, and
  // the next load meets it here. Of an account this browser keeps durably it is never adopted: it is
  // ended, and the browser is signed out keeping its stores (no passing mark is written, so the
  // session-end reaction erases nothing). Before the token is published anywhere.
  if (data.visitor === true) {
    const passingSub = decodeTokenClaims(data.access_token)?.sub ?? null;
    if (passingSub && hasDurableLocalState(passingSub)) {
      await refuseVisitorOnDurableBrowser(passingSub, undefined, undefined);
      _accessToken = null;
      clearWsSessionCookie();
      _refreshCredentialProvenDead = true;
      _sessionEndedByDeviceRevocation = null;
      setAvatarToken(null);
      noteSessionAnswered(null);
      notifySessionExpired();
      throw new SessionExpiredError();
    }
    if (passingSub && !isVisitorAccount(passingSub)) adoptVisitorAnswer(passingSub, true);
  }
  // WHOSE TOKEN IS THIS? Compared with the local/MLS identity BEFORE it is published anywhere: a
  // token for another account must never reach the socket cookie, or the gateway registers this
  // device's id under it (measured 2026-10-10, see `tokenIdentity.svelte.ts`).
  const identityOk = checkTokenIdentity(data.access_token, currentUserId());
  // The credential ROTATED. Where we carry it ourselves, the new value must be on disk BEFORE the
  // access token minted beside it is published below: the server reads the first use of that access
  // token as the proof this client RECEIVED the new refresh token, and from then on reads the old one
  // as a REPLAY that deletes the session row (docs/wiki/sessions.md). Published first, a request
  // could prove a receipt that a process death during the write then undoes. A server that answered
  // 200 without one would leave this device holding a token it has just invalidated, so say so
  // rather than storing nothing.
  if (bodyTransport) {
    if (data.refresh_token) {
      await writeNativeRefreshToken(data.refresh_token);
      alog('refresh✓stored');
    } else {
      // The rotation happened regardless, so the session is fine for this run - but nothing durable
      // came with it, and the next cold start will have only the cookie to go on. That is either a
      // server that predates this transport or one that stopped sending the field, and both are
      // worth naming rather than silently degrading to "logs in every launch".
      awarn(
        'refresh✓ but no refresh_token in the response - nothing to persist for the next launch'
      );
    }
  }
  // The refresh token ROTATED: the cookie the server just set is the only one it will accept once the
  // access token below is used. On Android that cookie is in WebView memory only, so a process death
  // before Chromium's own commit timer would hand the next cold start the superseded value and get
  // the session revoked (WP-ANDROID-SESS-1).
  await flushAndroidCookies('refresh');
  // AND ACROSS THE TWO WRITES ABOVE: a sign-out begun during them must not see the token published,
  // and what follows (the credential declared alive, the identity restored) must not undo it.
  const droppedAfterWrites = supersededBySignOut('answer');
  if (droppedAfterWrites) throw droppedAfterWrites;
  // ONLY NOW, with the refresh token durable, is the access token handed to any caller: its first
  // use is the receipt on which the server stops answering the previous refresh token.
  if (identityOk) {
    _accessToken = data.access_token;
    setWsSessionCookie(data.access_token);
    // The avatar token rides with the access token, minted for the same session (`avatarUrl.ts`).
    setAvatarToken(data.avatar_token);
  } else {
    _accessToken = null;
    clearWsSessionCookie();
    setAvatarToken(null);
  }
  // The session answered AND rotated, so both the verdict and the latch are void.
  clearAccountSuspension();
  noteRefreshCredentialAlive();

  // The rotation above is persisted whatever the verdict, so the sign-out that follows a split can
  // still revoke the session. Nothing else of a foreign token is applied.
  const split = getIdentitySplit();
  if (!identityOk && split) throw new IdentitySplitError(split);

  // Decode claims from the new JWT and keep reactive state in sync.
  let tokenExp: number | null = null;
  const decoded = decodeTokenClaims(data.access_token);
  if (decoded) {
    setGlobalAdmin(!!decoded.admin);
    tokenExp = decoded.exp ?? null;
    // Restore userId if localStorage was cleared (e.g., Android process kill).
    if (decoded.sub && !currentUserId()) {
      saveUserLocally({ id: decoded.sub, admin: !!decoded.admin });
    }
    // The token is this account's (`identityOk`, or the split above would have thrown): what may
    // start on a token alone - the community listing - may start now.
    if (decoded.sub && identityOk) noteSessionAnswered(decoded.sub);
  }

  const expIn = tokenExp ? tokenExp - Math.floor(Date.now() / 1000) : null;
  alog(`refresh✓ ${Date.now() - t0}ms${expIn !== null ? ` exp=${expIn}s` : ''}`);
  return data.access_token;
}

/** Decode the `exp` claim from a JWT without verifying the signature. */
function jwtExpiresAt(token: string): number | null {
  const exp = decodeTokenClaims(token)?.exp;
  return typeof exp === 'number' ? exp : null;
}

/**
 * Returns the current access token, attempting a silent refresh if none is
 * held in memory (e.g. after a page reload in Tauri) or if it expires within
 * the next 60 seconds.
 */
export async function getToken(): Promise<string> {
  // THE REASON TRAVELS WITH THE REQUEST, NOT WITH EVERY CALLER. Each caller that found no token used
  // to log `token→refresh` before `refresh()` decided anything - joined the refresh in flight,
  // answered from the no-network spell, refused on a latch - so the line counted callers: 653 of it
  // for 51 refreshes actually sent (production 1.5.1, one phone). Only the request leaving says it
  // (`refresh→ <endpoint> (<why>)`), and every other outcome of `refresh()` already has its own line.
  let why = 'no token in memory';
  if (_accessToken) {
    const exp = jwtExpiresAt(_accessToken);
    const remaining = exp !== null ? exp - Math.floor(Date.now() / 1000) : null;
    if (remaining === null || remaining >= 60) return _accessToken;
    why = `token exp=${remaining}s`;
    _accessToken = null;
  }
  return await refresh(fetch, why);
}

/** Override the in-memory token (used when a token is received externally). */
export function setToken(token: string): void {
  _accessToken = token;
  setWsSessionCookie(token);
  // Whoever supplied this token supplied a live session with it.
  noteRefreshCredentialAlive();
  noteSessionAnswered(decodeTokenClaims(token)?.sub ?? null);
}

/**
 * Logs the user out: clears the in-memory token and WebSocket cookie,
 * calls the backend logout endpoint to revoke the HttpOnly refresh cookie,
 * and erases all locally persisted user data.
 *
 * `cause` names who decided it (see {@link SignOutCause}): printed here and handed to the native
 * push-registration end, whose line is the only one a phone's logcat carries.
 */
export async function clearAuth(
  cause: SignOutCause,
  options: ClearAuthOptions = {}
): Promise<void> {
  alog(`clear (${cause})${options.keepOwedMail ? ' - the owed mail is kept' : ''}`);
  // FIRST OF ALL, before the handler: every refresh from here to the end of the revocation is moot -
  // one asked for is not sent, one already in flight drops its answer (`_signOutGeneration`).
  //
  // A COUNT, NOT A FLAG. Two sign-outs can overlap (a double tap, a session expiry during the PIN
  // gate's or the navbar's sign-out), and either may finish first: a flag the first finisher lowered
  // let a refresh be sent while the other was still revoking - and that refresh captured the CURRENT
  // generation, so nothing dropped its answer and it re-saved the user. The refusal holds until the
  // LAST sign-out under way has finished.
  await clearAuthCounted({ revokeServerSession: true, cause, ...options });
}

/** What a sign-out keeps that an ordinary one erases. */
export interface ClearAuthOptions {
  /**
   * Keep the school mail's OUTBOX (`mailOutbox.svelte.ts`, D16): set by an end NOBODY CHOSE (the
   * server ended the session). Its entries are sealed under the device key, which an expiry does not
   * touch, and bound to this Canari account and its mailbox: they are replayed once the same account
   * signs in again and its mailbox opens. Only a chosen sign-out (after {@link confirmChosenSignOut}),
   * a closed mailbox (D8) or the account deletion erase them.
   */
  keepOwedMail?: boolean;
}

/**
 * Ends THIS TAB's session and forgets its identity, and touches NOTHING shared: no
 * `POST /api/auth/logout`, no cookie flush, no native refresh credential.
 *
 * For a tab told by ANOTHER tab that its account was deleted (`deletedAccountGuards.ts`). The refresh
 * cookie and the native credential are one per origin, not one per tab: the deleting tab already
 * revoked its own session, and by the time the notice arrives that cookie may belong to an account
 * signed in since - a second logout here would end THAT account's session for nothing.
 */
export async function clearAuthLocally(): Promise<void> {
  const cause: SignOutCause = 'account-deleted-in-another-tab';
  alog(`clear (${cause}) - local only`);
  await clearAuthCounted({ revokeServerSession: false, cause });
}

/** Counts one sign-out under way around {@link clearAuthUnderway} - see {@link clearAuth}. */
async function clearAuthCounted(
  options: {
    revokeServerSession: boolean;
    cause: SignOutCause;
  } & ClearAuthOptions
): Promise<void> {
  _signOutGeneration++;
  _signOutsUnderway++;
  try {
    await clearAuthUnderway(options);
  } finally {
    _signOutsUnderway--;
  }
}

/** The body of {@link clearAuth}, run while it is counted in `_signOutsUnderway`. */
async function clearAuthUnderway(
  options: {
    revokeServerSession: boolean;
    cause: SignOutCause;
  } & ClearAuthOptions
): Promise<void> {
  // THE LIVE SESSION ENDS BEFORE ANYTHING IT USES IS GONE - see `setSignOutHandler`. A throw here is
  // a session left running for a signed-out user, so it is accused by name, and the sign-out goes on.
  // A PASSING ACCOUNT'S SIGN-OUT FROM ITS IDENTITY PROVIDERS IS OWED BY EVERY SIGN-OUT OF IT, here at
  // the root, before anything is dropped (review of #4438): the identity-split notice, the account
  // deletion and a shell with no passing ending registered all reach `clearAuth` without the reset
  // that owes it, and each left MiConnect and the school CAS signed in. `leaveSignedOut`, every load
  // and the expiry seam then send it (`stores/passingLeave.ts`).
  //
  // ONLY WHILE THE BROWSER STILL NAMES THAT ACCOUNT (review of #4438): `currentUserId` is this TAB's
  // memory, and a lingering tab of the passing account can run a late sign-out (another tab's
  // deletion, `clearAuthLocally`) after the next person signed in elsewhere - owing then would sign
  // the NEW person out of MiConnect and the CAS at their next load. The first sign-out of the
  // passing account already owed it, while the saved user still named it.
  clearAccountSuspension();
  const leaving = currentUserId();
  if (leaving && isVisitorAccount(leaving)) {
    if (getSavedUserId() === leaving) owePassingLeave();
    else alog('passing account signed out in a tab the browser has moved on from - nothing owed');
  }
  if (_signOutHandler) {
    try {
      _signOutHandler();
    } catch (e) {
      console.error(`[A] sign-out handler failed - the live session may still be running: ${e}`);
    }
  } else {
    alog('clear with no sign-out handler registered - no live session to end');
  }
  // THE DEVICE STOPS BEING A PUSH DESTINATION FOR THE ACCOUNT THAT LEFT, at EVERY sign-out: with a
  // live session or none, a dead credential, no network, or no registration marker in this tab. Not
  // awaited - it never rejects and logs its own failures, and a deletion it cannot finish stays owed
  // on disk until it does.
  const pushEnded = endPushRegistration(options.cause);
  // Whose account is leaving, read before the identity below is forgotten.
  const leavingUserId = currentUserId();
  // THE LOCAL IDENTITY GOES NOW, BEFORE THE FIRST AWAIT - never after the revocation below. The
  // handler has just set `isLoggedIn` false, and every unlock trigger in the app shell (the user-id
  // effect, `afterNavigate`) starts the unlock on "a saved user, nobody logged in". Left until the
  // end, that state held for the whole logout round trip: on the Mi 9T (`1.2.9-alpha.7`, 2026-10-17)
  // the "Rester connecte" vault logged the user straight back in, its refresh met the logout and came
  // back 401, and the session-expired path signed out a SECOND time (two `POST /api/auth/logout`,
  // landing on `/login?returnTo=/dashboard`). With no saved user, no unlock starts and a 401 met
  // during the sign-out announces nothing (`notifySessionExpired` is gated on a saved user). The one
  // path that could put the identity BACK - `_doRefresh` restoring it from a token's `sub` - is shut
  // by `_signOutGeneration` above: no refresh is sent now, and none in flight applies its answer.
  const nameCopiesForgotten = clearUserLocally({ keepOwedMail: options.keepOwedMail });
  _accessToken = null;
  setAvatarToken(null);
  noteSessionAnswered(null);
  clearWsSessionCookie();
  clearIdentitySplit();
  // Drop persisted message ACKs so a next user on this tab can't ACK the previous user's ids.
  clearPersistedPendingAcks();
  // And a PIN salt asked for a keypad this session will never submit.
  forgetPinSaltAhead('signed out', alog);
  // And a link preview being fetched, or kept ready, for a draft of the account that left (dynamic: this
  // module is imported by `apiFetch`, which this store imports).
  void import('$lib/linkPreview/senderLinkPreview')
    .then((m) => m.resetComposePreviews())
    .catch((e: unknown) => alog(`link preview reset on sign-out failed: ${String(e)}`));
  // And the answers the WebView's HTTP cache holds for it (Android; elsewhere left, see the helper).
  // HERE, under every exit: the PIN gate, the overlays and an expiry never pass `signOutByChoice`.
  void clearWebViewHttpCache(false).catch((e: unknown) =>
    console.warn('[A] sign-out: the HTTP cache was not cleared:', e)
  );
  // And the decrypted file the last share out of Canari left in the cache (phone apps).
  void discardSharedOut('signed out');
  // And the parts of a file the phone was still sending for the app (Android), with their worker.
  eraseAwayUploads('signed out');
  // And a share INTO Canari still waiting: it must never land in the account signed in next.
  void eraseIncomingShare('signed out');
  // And the shortcuts the phone holds for THIS account - the share sheet's suggestions and the
  // notifications' conversation shortcuts, names and faces the next account must never see. The
  // notifications' half after the push registration's end, which strips the extension's proof of an
  // account first (`eraseAccountShortcuts`).
  void eraseAccountShortcuts('signed out', pushEnded);
  // And the forms' edits this device kept for a save that has not landed: the next account must
  // neither see nor send them (owner, 2026-11-08).
  void eraseFormDraftCopies(leavingUserId, 'signed out');
  // ...and the anonymous answers' copies still waiting for "Mes notes" (sealed, never the next account's).
  void eraseAnswerCopies(leavingUserId, 'signed out');
  // ...and the files the new-post composer copied for a kill or a reload.
  void eraseComposerMedia(leavingUserId, 'signed out');
  // And the universal search's decrypted message index, held in memory while a search is open: the
  // next account must never search the last one's messages (`search/localIndexRegistry.ts`).
  discardLocalMessageIndex('signed out');
  // And the school mailbox's session: its token dropped, the server told, and the leaving account's
  // remembered password forgotten whether or not a mail client was built (`mail/mailSignOut.ts`).
  // Not awaited - it never rejects and logs its own failures.
  void endMailOnSignOut('signed out', leavingUserId, undefined, {
    keepOwedMail: options.keepOwedMail,
  });
  if (!options.revokeServerSession) {
    alog('clear✓ local only - the shared cookie and credential are left to the tab that owns them');
    await nameCopiesForgotten;
    return;
  }
  // THE SCHOOL ADDRESS GOES WITH THE ACCOUNT: the next account on this device must not see it
  // prefilled. Not in the local-only branch above: it is one per origin, like the cookie. A store
  // that cannot be written never holds the sign-out: it is accused, and the sign-out goes on.
  try {
    await forgetSchoolMail();
    await removeOidcEntry(ACTIVATION_ASKED_KEY);
    await removeOidcEntry(ACTIVATION_EMPTY_KEY);
  } catch (err) {
    console.error(
      `[A] could not forget the school address at sign-out - it stays prefilled: ${err}`
    );
  }
  // THE RESTORE KEY GOES WITH THE SESSION (WP-RESTORE-1). The server's copy dies with the session
  // row the logout below revokes; this is the platform's copy, so no later backup carries it. And
  // the install is past its first start: a key that a sign-out could not reach the server about
  // must never sign this user straight back in from `/login`. Not in the local-only branch above:
  // the key, like the cookie, is one per app, and that branch touches nothing shared.
  forgetRestoreKeyRegistrations();
  markRestoreAttempted();
  void clearRestoreKey('signed out');
  // Tell the backend to REVOKE the session row - the cookie is the least of it. The credential has
  // to travel the same way it does on a refresh, or the server cannot name the row to delete and a
  // logout on iOS would clear the local copy while leaving the session alive for thirty more days.
  //
  // AWAITED, BUT UNDER A DEADLINE. Awaited because a web sign-out navigates the document to
  // MiConnect's end-session next (`leaveSignedOut`), which would abort a request still in flight;
  // bounded because on a stalled link it used to hold the sign-out, with no feedback, for as long as
  // the engine tolerates. Past the deadline the local sign-out goes on - that is what signing out
  // IS - and the line says the server did not revoke, because the session row then lives on.
  // An unreadable store must not stop the sign-out: it goes on without a header, accused by name.
  //
  // THE CREDENTIAL IS PARKED, NOT ERASED, until the server answers (owner, 2026-12-21): a revocation
  // that never arrived leaves the session row alive for its idle life, and with it any restore key
  // a Google backup holds. The token moves into its own pending record in the same protected file;
  // only a status erases it, a transport failure keeps it for a retry (`retryPendingRevocations`).
  let parked: string | null = null;
  let presented: string | null = null;
  if (usesBodyRefreshTransport()) {
    try {
      parked = await parkNativeRefreshTokenForRevocation();
      presented = parked;
    } catch (e) {
      // A REFUSED PARK MUST NOT DROP THE HEADER: without it the server revokes nothing on a device
      // with no cookie, while the live credential stays on disk and signs the user back in at the
      // next start. The probe-read token is presented as before; it stays where it is.
      console.error(
        `[A] logout: the carried credential could not be parked (${String(e)}) - presenting the token as read`
      );
      try {
        presented = await readNativeRefreshToken();
      } catch (e2) {
        console.error(
          `[A] logout: the carried credential could not be read either (${String(e2)}) - the revocation is sent without it`
        );
      }
    }
  } else if (isAndroidTauriRuntime()) {
    // ANDROID: the credential is an HttpOnly cookie the page cannot read, so a sign-out the server
    // never hears of would leave nothing to retry with. Read it from the jar, park it in the
    // protected file (excluded from every backup channel) and expire the jar cookie in the same
    // step; the request and every retry then present that exact value in the header, which
    // `/logout` reads from the app's own origin. Failure of any step keeps the jar cookie, so the
    // sign-out still reaches the server the way it always did.
    const logoutUrl = `${coreUrl()}/api/auth/logout`;
    const fromJar = await readAndroidRefreshCookie(logoutUrl);
    if (fromJar) {
      try {
        await parkCarriedTokenForRevocation(fromJar);
        parked = fromJar;
        presented = fromJar;
        if (!(await expireAndroidRefreshCookie(logoutUrl))) {
          console.error(
            '[A] logout: the jar cookie was not expired after parking - the jar still carries it'
          );
        }
      } catch (e) {
        console.error(
          `[A] logout: the jar credential could not be parked (${String(e)}) - the cookie goes as before`
        );
      }
    }
  }
  const t0 = Date.now();
  const outcome = await sendLogout(presented);
  if (outcome.kind === 'answered') {
    if (outcome.ok) alog(`logout✓${outcome.status} ${Date.now() - t0}ms`);
    else
      awarn(
        `logout✗${outcome.status} ${Date.now() - t0}ms - signed out locally, the server answered but did NOT revoke the session`
      );
  } else {
    awarn(
      `logout✗${outcome.status ?? ''} ${Date.now() - t0}ms: ${outcome.detail} - signed out locally, the server did NOT revoke the session${parked ? '; the credential is kept and the revocation retried' : ''}`
    );
  }
  // Same reasoning as the rotation: the cookie DELETION must reach disk too, or a process death
  // resurrects a revoked cookie at the next launch.
  await flushAndroidCookies('logout');
  // And the copy we carry ourselves, which no `Set-Cookie` can clear: erased ONLY once the SERVER answered.
  if (parked && outcome.kind === 'answered') await settleParked(parked);
  // THE LAST STEP, never before the revocation: the native name copies' removal (salon names
  // included) is part of the sign-out - awaited, never rejecting, its failures said by
  // `clearUserLocally` - but a native call stuck behind its gate must not keep the session from
  // being revoked. Rust's own sign-out removes the copies whatever this does
  // (`end_push_registration`).
  await nameCopiesForgotten;
}

/**
 * What one `POST /api/auth/logout` came to. `answered`: the SERVER (our gateway) answered - a 2xx, or
 * a refusal whose origin is the gateway - and the parked credential may be erased. `unanswered`:
 * nothing came back, or what came back is not the server's verdict (an edge page, any 5xx): the
 * credential is KEPT. The endpoint itself only ever answers 200 or a 5xx, so a 401/403/429/502/503/52x
 * seen here is the edge's (nginx, CDN, WAF) and says nothing about the session.
 */
export type LogoutOutcome =
  | { kind: 'answered'; status: number; ok: boolean }
  | { kind: 'unanswered'; detail: string; status?: number };

/**
 * Sends one logout, presenting `carried` as the credential when there is one. Classified at the
 * throw, by TYPE: a resolved fetch is judged by its status and ORIGIN ({@link refusalOrigin}), a
 * {@link TransportFailureError} or {@link RequestDeadlineError} never reached an answer, anything
 * else is accused at error level and also keeps the record (fail safe). Never throws.
 * `credentials` is `'omit'` for a RETRY of a parked sign-out (see {@link retryPendingRevocations}).
 */
export async function sendLogout(
  carried: string | null,
  credentials: RequestCredentials = 'include'
): Promise<LogoutOutcome> {
  try {
    const res = await trackedFetch(
      fetch,
      `${coreUrl()}/api/auth/logout`,
      {
        method: 'POST',
        credentials,
        headers: carried ? { [REFRESH_HEADER]: carried } : undefined,
      },
      { requestClass: 'write', deadlineMs: LOGOUT_DEADLINE_MS }
    );
    if (res.ok) {
      // A 2xx is the server's only if it is the gateway's: a captive portal or an SPA fallback
      // answers 200 HTML. The real logout returns JSON `{ ok: true }`.
      if (responseOrigin(res) === 'gateway')
        return { kind: 'answered', status: res.status, ok: true };
      return { kind: 'unanswered', status: res.status, detail: "a 2xx that is not the gateway's" };
    }
    if (res.status >= 500) {
      return {
        kind: 'unanswered',
        status: res.status,
        detail: `the server could not revoke`,
      };
    }
    // ONLY 401/403 are a verdict on the session: a gateway 404 is Nest's "no such route", not
    // "session gone". The branch exists for future guards on this route.
    if ((res.status === 401 || res.status === 403) && (await refusalOrigin(res)) === 'gateway') {
      return { kind: 'answered', status: res.status, ok: false };
    }
    return {
      kind: 'unanswered',
      status: res.status,
      detail: "the answer is the edge's, not the server's",
    };
  } catch (e) {
    if (!(e instanceof TransportFailureError) && !(e instanceof RequestDeadlineError)) {
      console.error(`[A] logout: an unexpected failure, the credential is kept: ${String(e)}`);
    }
    return { kind: 'unanswered', detail: String(e) };
  }
}

/** Erases an answered revocation's parked credential; a refusal is accused and the entry stays. */
async function settleParked(token: string): Promise<void> {
  try {
    await settlePendingRevocation(token);
  } catch (e) {
    console.error(
      `[A] logout: the answered revocation's credential was NOT erased (${String(e)}) - retried at the next start`
    );
  }
}

/** A retry pass under way, so `online` and a start never run two at once. */
let _revocationRetry: Promise<void> | null = null;

/**
 * Retries every owed revocation once: an answer from the server erases the entry, anything else
 * keeps it and ends the pass (the link is down or the edge refuses; the rest would fail the same).
 * Called once at the start and at each `online` event - never from a timer. Never throws.
 */
export function retryPendingRevocations(reason: string): Promise<void> {
  if (_revocationRetry) return _revocationRetry;
  _revocationRetry = (async () => {
    try {
      if (!usesBodyRefreshTransport() && !isAndroidTauriRuntime()) return;
      const pending = await readPendingRevocations();
      if (pending.length === 0) return;
      alog(`revocation retry (${reason}): ${pending.length} owed`);
      for (const token of pending) {
        // 'omit': a parked token belongs to a session that signed out, and the jar's cookie to whoever
        // is signed in NOW - the retry must neither present it nor let the answer expire it.
        const outcome = await sendLogout(token, 'omit');
        if (outcome.kind === 'unanswered') {
          awarn(`revocation retry (${reason}): no answer (${outcome.detail}) - kept for the next`);
          return;
        }
        alog(`revocation retry (${reason}): answered ${outcome.status} - erased`);
        await settlePendingRevocation(token);
      }
    } catch (e) {
      console.error(`[A] revocation retry (${reason}) failed: ${String(e)}`);
    } finally {
      _revocationRetry = null;
    }
  })();
  return _revocationRetry;
}

let _revocationRetryArmed = false;

/**
 * Arms the owed-revocation retry: ONE pass now and one at each `online`, once per process (the root
 * `load` re-runs at every navigation and calls this each time).
 */
export function startPendingRevocationRetry(): void {
  if (typeof window === 'undefined' || !isTauri()) return;
  if (_revocationRetryArmed) return;
  _revocationRetryArmed = true;
  window.addEventListener('online', () => void retryPendingRevocations('online'));
  void retryPendingRevocations('start');
}

/** The recorded cause of an empty credential store (`whyNoNativeRefreshToken`), never throwing. */
async function missingCredentialCause(): Promise<string> {
  try {
    return await whyNoNativeRefreshToken();
  } catch (e) {
    awarn(`refresh: the cause of the empty credential store could not be named: ${String(e)}`);
    return 'unknown';
  }
}

/**
 * Whether this runtime can hold its session ONLY in the credential it carries
 * (`onlyCarriedCredentialCanExist`) and holds none: a refresh would then be refused with certainty.
 * A store that cannot be read proves nothing, so it answers false and the request decides, as before.
 */
async function carriesNoCredentialWhereOnlyOneCanExist(): Promise<boolean> {
  if (!onlyCarriedCredentialCanExist()) return false;
  try {
    return (await readNativeRefreshToken()) === null;
  } catch (e) {
    awarn(`session: the carried credential could not be read (${String(e)}) - the refresh decides`);
    return false;
  }
}

/**
 * What {@link recoverSessionWithoutSavedUser} did: sent the refresh, or knew its answer and sent
 * nothing - and why, so the caller's log says what happened rather than what it expected.
 */
export type SessionRecovery = 'sent' | 'not-sent-signed-out' | 'not-sent-no-credential';

/**
 * The silent refresh a process with NO saved user sends to recover a session it may still hold, and
 * the ONE place that decides whether it is sent - the root `load` at a cold start and
 * {@link hasStoredSession} on the login screen both ask here.
 *
 * Nothing is sent when the answer is already known, on a native shell:
 * - **a sign-out ran in THIS process.** The identity was emptied on purpose and the credential
 *   revoked (`refresh✗401` ~100 ms after every `logout✓200`, both phones, 2026-11-08);
 * - **no cookie can carry the session and no credential is carried** (iOS,
 *   `onlyCarriedCredentialCanExist`): the server could only refuse. Until 2026-12-02 only the login
 *   screen asked this; the root `load` did not, so every signed-out iPhone cold start sent a refresh
 *   with no `X-Canari-Refresh`, and production logged `Refresh refused for the NATIVE app ...
 *   x-canari-refresh=absent` for it - 54 of that line's 62 in 48 h came from iPhones and iPads
 *   (docs/wiki/sessions.md, "The credential a client carries itself").
 *
 * Resolves with which of those it was when nothing is sent (`currentUserId()` stays null); otherwise
 * resolves `sent` once {@link refresh} did, or throws what it throws.
 */
export async function recoverSessionWithoutSavedUser(
  fetchImpl: typeof fetch = fetch
): Promise<SessionRecovery> {
  if (isTauri() && _signOutGeneration > 0) {
    alog('session: signed out in this process - no recovery refresh');
    return 'not-sent-signed-out';
  }
  if (isTauri() && (await carriesNoCredentialWhereOnlyOneCanExist())) {
    alog('session: no carried credential and no cookie on this platform - no recovery refresh');
    return 'not-sent-no-credential';
  }
  await refresh(fetchImpl);
  return 'sent';
}

/**
 * Whether this process has a session, for the login screen.
 *
 * With a saved user, a silent refresh decides: true when the credential this platform carries the
 * session in (the HttpOnly cookie, or on iOS the `X-Canari-Refresh` copy the app keeps) is still
 * honoured. With none, only a native shell asks the server - through
 * {@link recoverSessionWithoutSavedUser}, which sends nothing when the answer is already known - and
 * the answer is true only when that refresh restored the user id. A browser with no saved user
 * answers false without asking (prevents loops after logout).
 */
export async function hasStoredSession(): Promise<boolean> {
  let uid = currentUserId();
  alog(`session uid=${uid ?? 'null'}`);
  if (!uid) {
    // On a native shell, localStorage may be wiped after an OS process kill while the credential
    // survives (the WebView's cookie, or the copy the app carries on iOS). Attempt a silent refresh -
    // _doRefresh will restore userId from the JWT sub claim - unless its answer is already known
    // (`recoverSessionWithoutSavedUser`).
    if (isTauri()) {
      try {
        await recoverSessionWithoutSavedUser();
        uid = currentUserId();
      } catch (error) {
        Log.d('auth', 'no silent recovery without a saved user - cookie absent or expired', error);
      }
    }
    if (!uid) {
      alog('session→F');
      return false;
    }
    alog('session→T restored');
    return true;
  }
  try {
    await refresh();
    alog('session→T');
    return true;
  } catch {
    alog('session→F refresh✗');
    return false;
  }
}

/**
 * Renews the access token like {@link refresh}, but a dead-session verdict is NOT announced: the
 * rejection is the caller's to act on, and the app-wide session-expired reaction (the redirect to
 * `/login`) does not run.
 *
 * For the PIN gate, which asks WHY a PIN route refused its session and shows the answer where the
 * person already is (a removed device sees "Cet appareil a ete retire", not a bare sign-in page). The
 * hold lasts as long as the call and no longer - it is the call's scope, never a clock. The verdict
 * is still latched (`isRefreshCredentialProvenDead`, `revokedDeviceOfEndedSession`), so every later
 * reader sees it, and the caller must answer it: a verdict dropped here is announced to nobody.
 */
/** The in-flight lookup of {@link learnSuspensionDetails}: one at a time, however many requests were refused. */
let _suspensionLookup: Promise<void> | null = null;

/**
 * Asks the server why this account is refused (date, reason) once a request was answered
 * `403 ACCOUNT_SUSPENDED`, which carries neither: the refresh answers them. SINGLE-FLIGHT, and it
 * never throws - the refusal it expects IS the answer, and anything else is logged and leaves the
 * bare screen. The refresh refuses a suspended account BEFORE rotating anything, so this costs the
 * session nothing.
 */
export function learnSuspensionDetails(): Promise<void> {
  if (_suspensionLookup) return _suspensionLookup;
  alog('suspension details asked of the refresh');
  _suspensionLookup = refresh(fetch, 'suspension-details')
    .then(() => undefined)
    .catch((e: unknown) => {
      if (e instanceof AccountSuspendedError) return;
      awarn(`suspension details unavailable, the screen stays bare: ${String(e)}`);
    })
    .finally(() => {
      _suspensionLookup = null;
    });
  return _suspensionLookup;
}

export async function refreshAnswerHeldByCaller(why: string): Promise<string> {
  _verdictHeldByCaller++;
  try {
    return await refresh(fetch, why);
  } finally {
    _verdictHeldByCaller--;
  }
}

/**
 * Announces a dead-session verdict that refreshAnswerHeldByCaller held, when its caller can no
 * longer act on it (the login that held it was aborted, or the account signed out meanwhile): a
 * verdict held for a listener that left would otherwise reach nobody until some later refresh.
 * Nothing is announced when no verdict is latched, or while another caller still holds one.
 */
export function announceHeldVerdict(): void {
  if (_refreshCredentialProvenDead && _verdictHeldByCaller === 0) notifySessionExpired();
}
