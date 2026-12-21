<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { gotoAppPath } from '$lib/navigation/gotoAppPath';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { handleOidcCallback, getOidcReturnTo, OidcSignInError } from '$lib/stores/auth';
  import { pathWithoutFragment } from '$lib/utils/logSanitize';
  import { currentUserId } from '$lib/stores/user';
  import { m } from '$lib/paraglide/messages';

  let error = $state('');
  let status = $state('');

  /**
   * Leaves the callback for the return target. OUTSIDE the exchange's `try` on purpose: the reader
   * IS signed in by now, so a navigation that fails is a navigation failure, logged as one - never
   * reported to them as a failed exchange.
   */
  async function leaveCallback(): Promise<void> {
    try {
      const returnTo = await getOidcReturnTo();
      console.debug('[callback] goto ->', pathWithoutFragment(returnTo));
      await gotoAppPath(returnTo, { replace: true });
      console.debug('[callback] goto resolved');
    } catch (e: unknown) {
      console.error('[callback] signed in, but the navigation to the return target failed:', e);
    }
  }

  onMount(async () => {
    status = m.auth_callback_authenticating();
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const authError = params.get('error');

    if (authError) {
      error = m.auth_callback_denied({ reason: params.get('error_description') || authError });
      return;
    }

    if (!code || !state) {
      error = m.auth_callback_missing_params();
      return;
    }

    // Guard against double-load (Android WebView may navigate to the callback URL twice)
    const dedupKey = `oidc_code_${code}`;
    if (sessionStorage.getItem(dedupKey)) {
      console.warn('[callback] code already processed, ignoring duplicate load');
      return;
    }
    sessionStorage.setItem(dedupKey, '1');

    try {
      console.debug('[callback] starting handleOidcCallback, code length:', code.length);
      status = m.auth_callback_exchanging_code();
      const user = await handleOidcCallback(code, state);
      console.debug('[callback] handleOidcCallback resolved, user:', user?.id);

      status = m.auth_callback_success();
    } catch (e: unknown) {
      if (e instanceof OidcSignInError && e.failure === 'visitor-refused') {
        // A designed outcome, already said at `warn` by `[VISITOR] passing sign-in refused`
        // (auth.ts): the page only shows the sentence the person is owed, it reports no failure.
        console.info(
          '[callback] passing sign-in refused (account kept durably here): sentence shown'
        );
      } else if (
        e instanceof OidcSignInError &&
        e.failure === 'no-sign-in-pending' &&
        currentUserId()
      ) {
        // A REPLAYED CALLBACK, NOT A FAILED SIGN-IN: this browsing context holds no pending sign-in
        // (its state was spent by the exchange that already happened) and an identity is saved here,
        // so the code in the URL is a consumed one - an activity recreated by a text-size change
        // re-read the launch link (Mi 9T, 2026-12-07). Say nothing to the reader; the app's own
        // guards take it from the return target, to its screen or to the sign-in if the session is gone.
        console.warn(
          '[callback] consumed callback replayed with a saved identity: leaving without a sign-in failure'
        );
        await leaveCallback();
        return;
      } else {
        console.error('[callback] error:', e);
      }
      error = e instanceof OidcSignInError ? e.message : m.auth_callback_exchange_failed();
      return;
    }

    await leaveCallback();
  });
</script>

<!--
  The URL carries a one-time code, so the page sends only its origin as Referer (strict-origin:
  no-referrer would outlive the page and make every same-origin POST carry `Origin: null`). The policy
  is a HEADER of this page (`$capability_referrer_policy`, Dockerfile.frontend); this <meta> restates it
  where no nginx answers - the Tauri app, a dev server - and for a client-side navigation here.
-->
<svelte:head>
  <meta name="referrer" content="strict-origin" />
</svelte:head>

<div class="flex min-h-dvh items-center justify-center px-4">
  <div
    class="border-cn-border w-full max-w-sm rounded-3xl border p-10 text-center shadow-lg"
    style="background: color-mix(in srgb, var(--cn-surface) 88%, transparent); backdrop-filter: blur(12px);"
  >
    {#if error}
      <div class="space-y-4">
        <div class="bg-red-err/20 mx-auto flex h-16 w-16 items-center justify-center rounded-full">
          <span class="text-red-err text-2xl">✗</span>
        </div>
        <h2 class="text-text-main text-lg font-bold">{m.auth_callback_error_title()}</h2>
        <p class="text-red-err text-sm">{error}</p>
        <Button
          variant="bare"
          onclick={() => goto('/login', { replace: true })}
          class="bg-accent text-on-accent hover:bg-accent-hover mt-4 rounded-2xl px-6 py-3 font-bold transition-all"
        >
          {m.auth_callback_retry()}
        </Button>
      </div>
    {:else}
      <div class="space-y-4">
        <div class="bg-accent/20 mx-auto flex h-16 w-16 items-center justify-center rounded-full">
          <span
            class="border-cn-dark/20 border-t-cn-dark inline-block h-6 w-6 animate-spin rounded-full border-3"
          ></span>
        </div>
        <p class="text-text-muted text-sm font-medium">{status}</p>
      </div>
    {/if}
  </div>
</div>
