// Tauri doesn't have a Node.js server to do proper SSR
// so we use adapter-static with a fallback to index.html to put the site in SPA mode
// See: https://svelte.dev/docs/kit/single-page-apps

import { swallowed } from '$lib/utils/swallowed';
import type { LoadEvent } from '@sveltejs/kit';
import { currentUserId } from '$lib/stores/user';
import { checkSessionUserInBackground } from '$lib/utils/sessionProfileCheck';
import {
  leaveAfterPassingEnding,
  recoverSessionWithoutSavedUser,
  startPendingRevocationRetry,
} from '$lib/stores/auth';
import { settleBootSession, startBootSession } from '$lib/stores/bootSession.svelte';
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import {
  appPathFromPathname,
  internalPath,
  isSignedOutPath,
  loginReturningTo,
} from '$lib/utils/internalPath';
import { guestPathForMemberLink, memberFormIdOfPath } from '$lib/forms/shareLink';
import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
import { inAppBrowserGuard } from '$lib/mobile/inAppBrowserGuard';
// See: https://v2.tauri.app/start/frontend/sveltekit/ for more info
export const ssr = false;

export const load = async (event: LoadEvent) => {
  // A META IN-APP BROWSER RUNS NOTHING (owner decision of 2026-11-25): no refresh, no redirect to
  // login, no session. Asked FIRST, so the address it captures is the one the visitor was sent; the
  // layout then draws only the way out (`$lib/mobile/inAppBrowserGuard`).
  if (typeof window !== 'undefined' && inAppBrowserGuard()) return;

  // A PASSING COMPUTER'S OWED SIGN-OUT FROM ITS IDENTITY PROVIDERS GOES BEFORE ANYTHING ELSE (P1,
  // 2026-12-04, docs/wiki/visitor-sign-in.md): before a session check, a cold-start reset or a usable
  // `/login`. Durable state decides it - the marker its reset wrote - and the address this load
  // arrived at says whether MiConnect's leg already came back (then the school CAS is next).
  //
  // THE LOAD THEN NEVER SETTLES: the route must not mount while the document is on its way out. A
  // mounted `/auth/callback` could finish a sign-in, whose adoption forgets the owed leave, and the
  // school CAS hop would be skipped; a mounted `/login` could be clicked.
  if (typeof window !== 'undefined' && leaveAfterPassingEnding(event.url)) {
    return new Promise<never>(() => {});
  }

  // Get user ID from local store and validate it against the server.

  // `/f/` is a PUBLIC form's guest page: answered without an account, so a visitor with no
  // session must reach it rather than be sent to the login screen.
  const isAuthRoute = isSignedOutPath(event.url.pathname);

  if (typeof window === 'undefined') return;
  // A SIGN-OUT THE SERVER NEVER ANSWERED stays owed until it does (idempotent; before the auth-route
  // return, since the login screen is where a signed-out phone starts).
  startPendingRevocationRetry();
  if (isAuthRoute) return;

  // MLS session already active - no need to re-verify the profile on every navigation.
  if (globalSession.isLoggedIn) {
    settleBootSession();
    return;
  }

  /** The profile check, once the session is known - never held in front of the page (WP-NAV-1). */
  const checkSession = (userId: string) => {
    // Skip when MLS login is in progress to avoid racing with the biometric/PIN flow.
    if (globalSession.isLoginInProgress) return;

    // THE PROFILE CHECK NEVER HOLDS THE NAVIGATION (WP-NAV-1). It decides one thing - "redirect to
    // login on a confirmed 404, survive everything else" - and nothing it learns is needed to draw
    // the page, so it runs beside it. Awaited here it put a profile round trip (20 s deadline) in
    // front of EVERY navigation while the session was not yet unlocked, which on a weak link is the
    // whole cold-start window.
    void checkSessionUserInBackground(userId, () => goToLogin());
  };

  // window.location.hash, not event.url.hash: SvelteKit throws on reading `.hash` off a `load`
  // event's URL (hash changes never re-run load, so it refuses to let one depend on it). Safe here
  // regardless, since this whole function is already behind the `typeof window` guard above.
  const goToLogin = () =>
    goto(
      resolve(
        internalPath(loginReturningTo(event.url.pathname, event.url.search, window.location.hash))
      ),
      { replace: true }
    );

  // A SIGNED-OUT visitor on a form's MEMBER link (`/forms/<id>`, the address the forms list used to
  // hand out for a public form) is sent to the form's guest page when the server serves it as
  // public, to the login screen otherwise. Asked only here, once no session is confirmed.
  // Any other path goes to login SYNCHRONOUSLY, as before: only the member-form shape pays a read.
  const goToLoginOrGuestForm = () => {
    const appPath = appPathFromPathname(event.url.pathname);
    if (!memberFormIdOfPath(appPath)) return goToLogin();
    return guestPathForMemberLink(appPath).then((guest) =>
      guest ? goto(resolve(internalPath(guest)), { replace: true }) : goToLogin()
    );
  };

  const userId = currentUserId();
  if (userId) {
    // A known user ends any session question still open (an OIDC return that settled it).
    settleBootSession();
    checkSession(userId);
    return;
  }

  // userId may be null while the HTTP session (refresh cookie) is still valid - a first launch after
  // OIDC, or a store cleared by the system. THE SILENT REFRESH RUNS BESIDE THE PAGE, NEVER IN FRONT
  // OF IT: awaited here, a path that hangs held the whole app on the splash for up to 40 s (two
  // users abroad, 2026-11-05) - an SPA draws nothing until the root load resolves. The layout draws
  // the boot state meanwhile (`BootGate`), and `bootSession` navigates or says "unreachable" from
  // the refresh's own outcome. `event.fetch`, so SvelteKit does not warn on every navigation - see
  // `refresh`. Through `recoverSessionWithoutSavedUser`, which sends nothing where the answer is
  // already known (a signed-out iPhone carries no credential, and no cookie can exist there): the
  // boot then goes straight to login.
  startBootSession({
    refresh: () => recoverSessionWithoutSavedUser(event.fetch),
    currentUserId,
    goToLogin: () =>
      goToLoginOrGuestForm().catch(swallowed('LAYOUT', 'the boot redirect to login')),
    onSessionKnown: checkSession,
  });
};
