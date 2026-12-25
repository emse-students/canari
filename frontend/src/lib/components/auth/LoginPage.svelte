<script lang="ts">
  import { Log } from '$lib/utils/Log';
  import { appPathFromPathname, safeInternalPath } from '$lib/utils/internalPath';
  import { gotoAppPath } from '$lib/navigation/gotoAppPath';
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import {
    startOidcLogin,
    hasStoredSession,
    getToken,
    PASSWORD_LOGIN_FLOW_SLUG,
    type OidcLoginStart,
  } from '$lib/stores/auth';
  import { BiometricService } from '$lib/services/biometric';
  import LoginForm from './LoginForm.svelte';
  import { loginOpenInAppOffer } from '$lib/mobile/openInApp';
  import { paymentReturnAppLink } from '$lib/shop/checkoutReturn';
  import { isTauriRuntime } from '$lib/utils/openExternal';
  import { PHONE_VIEWPORT_QUERY, isPhoneViewport, onViewportChange } from '$lib/utils/viewport';
  import { onAppForegroundChange } from '$lib/utils/appForeground';
  import {
    getAppVersionCheck,
    isBelowMinClientVersion,
    refreshAppVersionCheck,
  } from '$lib/stores/appVersionCheck.svelte';
  import { m } from '$lib/paraglide/messages';
  import { pathWithoutFragment } from '$lib/utils/logSanitize';
  import { attemptRestore } from '$lib/services/restoreCredential';
  import { rememberVisitorChoice } from '$lib/stores/visitorSession';
  import {
    onPassingLeaveOwed,
    passingLeaveOwed,
    takeCarriedPassingNotice,
  } from '$lib/stores/passingLeave';

  // ─── Auth state ─────────────────────────────────────────────────────────────
  let isLoggingIn = $state(false);
  /** "Ordinateur de passage", offered in a browser only (docs/wiki/visitor-sign-in.md). */
  const offerVisitor = !isTauriRuntime();
  let visitor = $state(false);
  /** Set while a restore key is being tried (WP-RESTORE-1): the busy button says so. */
  let busyLabel = $state<string | null>(null);
  let loginError = $state('');
  let biometricAvailable = $state(false);
  /**
   * Where the sign-in goes back to, read from the URL REACTIVELY: the route is reused when a second
   * redirect reaches `/login` with a new `?returnTo=` (a push tapped while this page is mounted),
   * and a value read once in `onMount` signed in to the previous page (Mi 9T, 2026-11-15).
   */
  const requestedReturnTo = $derived(page.url.searchParams.get('returnTo') ?? '');
  /** Store badges: a phone-sized WEB visitor, never the native app itself. */
  let showStoreBadges = $state(false);
  let openInAppHref = $state<string | null>(null);
  /** The app's link to the payment this login stands in front of (`paymentReturnAppLink`). */
  let paymentReturnHref = $state<string | null>(null);

  /** The payer's link back to the app, when this login stands in front of a payment return. */
  $effect(() => {
    const paidAppLink = isTauriRuntime() ? null : paymentReturnAppLink(requestedReturnTo);
    if (paidAppLink) {
      // The payer paid in the phone's browser and has no session here: say where the payment went.
      console.info('[auth] login in front of a payment return, offering the app');
    }
    paymentReturnHref = paidAppLink;
  });

  const platformInfo = $derived(getAppVersionCheck());
  /**
   * A passing computer's sign-out from its identity providers is owed (`stores/passingLeave.ts`): the
   * page is about to leave for MiConnect, so the sign-in waits - a click now would be answered by the
   * very session being ended. Written by a reset that may run while this page is up, hence the listener.
   */
  let passingLeavePending = $state(passingLeaveOwed());
  $effect(() => onPassingLeaveOwed(() => (passingLeavePending = true)));
  const loginDisabled = $derived(isBelowMinClientVersion() || passingLeavePending);
  const maintenanceNotice = $derived.by(() => {
    if (!platformInfo?.maintenance.enabled) return null;
    return platformInfo.maintenance.message || m.auth_maintenance_default();
  });

  /** Key holding the last auto-redirect target and its timestamp, for the loop breaker. */
  const LAST_AUTO_REDIRECT_KEY = 'canari_login_auto_redirect';
  /** A second bounce to the same target within this window is treated as a loop. */
  const AUTO_REDIRECT_LOOP_WINDOW_MS = 5000;

  // ─── Helpers ─────────────────────────────────────────────────────────────────
  function getSafeReturnTarget(): string {
    const target = safeInternalPath(requestedReturnTo, '/posts');
    // Prevent redirect loops back to the login page.
    if (target === '/login' || target.startsWith('/login?')) return '/posts';
    return target;
  }

  /**
   * Loop breaker for the silent post-session redirect.
   *
   * A page can send the user here because ITS notion of "signed in" is unmet while the OIDC
   * session this page checks is perfectly valid - the two never converge, and the pair spins
   * at roughly one full round trip per second, each one burning a token refresh. Refusing the
   * second identical bounce inside a short window leaves the user on /login, where the sign-in
   * button is reachable.
   *
   * Only the automatic redirect is throttled; an explicit sign-in still honours returnTo.
   */
  function shouldAutoRedirectTo(target: string): boolean {
    try {
      const raw = sessionStorage.getItem(LAST_AUTO_REDIRECT_KEY);
      const now = Date.now();
      if (raw) {
        const { target: last, at } = JSON.parse(raw) as { target: string; at: number };
        if (last === target && now - at < AUTO_REDIRECT_LOOP_WINDOW_MS) {
          sessionStorage.removeItem(LAST_AUTO_REDIRECT_KEY);
          console.warn(
            `[auth] redirect loop to ${pathWithoutFragment(target)} broken - staying on /login`
          );
          loginError = m.auth_redirect_loop_blocked();
          return false;
        }
      }
      sessionStorage.setItem(LAST_AUTO_REDIRECT_KEY, JSON.stringify({ target, at: now }));
    } catch (e) {
      // sessionStorage unavailable (private mode): fall through and redirect as before.
      Log.w(
        'AUTH',
        'redirect-loop guard unavailable - redirecting as before',
        String(e).slice(0, 160)
      );
    }
    return true;
  }

  // ─── Initialization ──────────────────────────────────────────────────────────
  onMount(() => {
    // The sentence a passing ending carried across its sign-out (the durable-browser refusal).
    if (takeCarriedPassingNotice() === 'visitor-refused')
      loginError = m.auth_visitor_refused_durable();
  });

  onMount(() => {
    // A reader: the root layout's mount read is the request, this joins it (or takes its answer).
    void refreshAppVersionCheck({ reuseAnswer: true });

    // Reset isLoggingIn when the user returns to the page (e.g. after a failed
    // navigation to Authentik or after a biometric prompt).
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        isLoggingIn = false;
        // No read here: the root layout asks ONCE per return (`watchVersionReturns`), and the
        // sign-in below needs no fresher answer than that one.
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    // A phone's WebView stays `visible` in the background, so coming back from the identity
    // provider's browser is seen only through the native foreground edge.
    const unsubscribeForeground = onAppForegroundChange((foreground) => {
      if (foreground) onVisible();
    });

    // 2. Unified session + biometric check.
    const initAuth = async () => {
      await refreshAppVersionCheck({ reuseAnswer: true });
      if (isBelowMinClientVersion()) return;

      const isTauri = isTauriRuntime();

      // Biometric check is Tauri-only.
      if (isTauri) {
        try {
          biometricAvailable = await BiometricService.isAvailable();
        } catch {
          biometricAvailable = false;
        }
      }

      // Session check (Tauri + Web).
      if (await hasStoredSession()) {
        try {
          await getToken();
        } catch {
          // Token expired or invalid: stay on login so the user can re-authenticate.
          console.debug('Session expired or invalid, re-login required.');
          return;
        }
        const target = getSafeReturnTarget();
        const current = appPathFromPathname(window.location.pathname) + window.location.search;

        // Only redirect when not already on the target page, and never twice in a row to a
        // target that just bounced back here. A navigation that fails is a navigation failure,
        // logged as one - never read as an expired session.
        if (target !== current && shouldAutoRedirectTo(target)) {
          await gotoAppPath(target, { replace: true }).catch((err: unknown) =>
            console.error(
              '[LOGIN] signed in, but leaving /login for the return target failed:',
              err
            )
          );
        }
        return;
      }

      // No session here. On the first start of a fresh Android install, a restore key carried by
      // the phone's Google backup may move the old phone's session here (docs/wiki/account-restore.md).
      // `attemptRestore` decides whether it applies and never throws.
      await tryRestore();
    };

    void initAuth();

    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      unsubscribeForeground();
    };
  });

  /**
   * Tries a restore key while the sign-in button is held busy, then either goes where a sign-in goes
   * or hands the form back - with the sentence of a refusal that has one (erasure, maintenance).
   */
  async function tryRestore() {
    isLoggingIn = true;
    busyLabel = m.auth_restore_in_progress();
    try {
      const attempt = await attemptRestore();
      if (attempt.outcome === 'restored') {
        console.debug('[LOGIN] session restored, leaving /login');
        await gotoAppPath(getSafeReturnTarget(), { replace: true }).catch((err: unknown) =>
          console.error('[LOGIN] session restored, but leaving /login failed:', err)
        );
        return;
      }
      if (attempt.outcome === 'refused' && attempt.shown) loginError = attempt.shown;
      isLoggingIn = false;
    } finally {
      busyLabel = null;
    }
  }

  // ─── Event handlers ────────────────────────────────────────────────────────
  /**
   * Runs the pre-flight both login buttons owe: clear the last error, hold the form busy, and
   * refuse a login the server would reject for an outdated client.
   *
   * The busy flag is raised BEFORE the version check on purpose. `refreshAppVersionCheck()` carries
   * its own retry ladder (3 x 8 s timeouts plus backoff), and raising the flag after it left that
   * whole window with the button enabled and no spinner: a press looked ignored, and pressing again
   * was the only visible move. The disabled state and the spinner already exist in `LoginForm` -
   * they were simply switched on too late.
   *
   * @returns `true` when the caller may start the OIDC flow, `false` when it must not.
   */
  async function beginLoginAttempt(): Promise<boolean> {
    console.debug('[LOGIN] Attempt starting, checking client version.');
    loginError = '';
    isLoggingIn = true;
    await refreshAppVersionCheck();
    if (isBelowMinClientVersion()) {
      console.debug('[LOGIN] Refused: client below minClientVersion.');
      loginError = m.auth_update_required({ version: platformInfo?.minClientVersion ?? '?' });
      isLoggingIn = false;
      return false;
    }
    // Carried across the MiConnect redirect; the server's answer decides what the session IS.
    rememberVisitorChoice(offerVisitor && visitor);
    return true;
  }

  /**
   * Reports a sign-in that failed on THIS side of the identity provider, and hands the form back.
   *
   * Two kinds reach it, neither carrying an HTTP status: a failure before MiConnect was reached (a
   * discovery document that would not parse, a redirect the engine refused), and - on a phone - an
   * in-app browser that failed after reaching it (the session errored, or its callback could not be
   * re-dispatched to the app). A sheet the USER closed is not one: that is `cancelled`, an outcome.
   *
   * The card carries a GENERIC line and the console carries the exception: its message is dev prose
   * in English, and this is the most exposed card in the application, read by someone who is not
   * signed in and has no way past it.
   */
  function failLoginAttempt(e: unknown) {
    console.warn(`[LOGIN] OIDC sign-in failed: ${String(e)}`);
    loginError = m.auth_login_attempt_failed();
    isLoggingIn = false;
  }

  /**
   * Acts on how the sign-in left the page. A sheet the USER CLOSED (iOS) hands the form back at
   * once: it raises no visibility, focus or foreground edge, so `onVisible` never would - the button
   * stayed on "Redirection..." until the app was killed (iPhone 12, 2026-11-03). Every other outcome
   * is followed by a navigation, the callback's deep link or the foreground edge, and stays busy.
   */
  function settleLoginStart(start: OidcLoginStart) {
    if (start !== 'cancelled') {
      console.debug(`[LOGIN] sign-in under way (${start}), the form stays busy.`);
      return;
    }
    console.debug('[LOGIN] sign-in sheet closed by the user, the form is handed back.');
    isLoggingIn = false;
  }

  async function handleLogin() {
    if (!(await beginLoginAttempt())) return;
    try {
      // Awaited: `startOidcLogin` is async, and an unawaited rejection would escape this `catch`
      // and leave the form busy for ever.
      settleLoginStart(await startOidcLogin(getSafeReturnTarget()));
    } catch (e: unknown) {
      failLoginAttempt(e);
    }
  }

  async function handlePasswordLogin() {
    if (!(await beginLoginAttempt())) return;
    try {
      settleLoginStart(
        await startOidcLogin(getSafeReturnTarget(), { flowSlug: PASSWORD_LOGIN_FLOW_SLUG })
      );
    } catch (e: unknown) {
      failLoginAttempt(e);
    }
  }

  // A native install already IS the app; only a phone-sized web visitor is offered a store.
  $effect(() => {
    if (isTauriRuntime()) {
      showStoreBadges = false;
      openInAppHref = null;
      return;
    }
    openInAppHref =
      loginOpenInAppOffer(window.location.href, navigator.userAgent)?.openHref ?? null;
    showStoreBadges = isPhoneViewport();
    return onViewportChange(PHONE_VIEWPORT_QUERY, (narrow) => {
      showStoreBadges = narrow;
    });
  });
</script>

<LoginForm
  {isLoggingIn}
  {busyLabel}
  {loginError}
  {biometricAvailable}
  {maintenanceNotice}
  {loginDisabled}
  {showStoreBadges}
  {openInAppHref}
  {paymentReturnHref}
  {offerVisitor}
  bind:visitor
  onLogin={handleLogin}
  onPasswordLogin={handlePasswordLogin}
/>
