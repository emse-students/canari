<script lang="ts">
  import PaymentHandedNotice from '$lib/components/payments/PaymentHandedNotice.svelte';
  import { fade, slide } from 'svelte/transition';
  import { PLAY_STORE_URL, APP_STORE_URL } from '$lib/mobile/storeUrls';
  import { TriangleAlert } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** Whether an OIDC or dev login request is in progress. */
    isLoggingIn: boolean;
    /** What the busy button says; the OIDC redirect's sentence when not given. */
    busyLabel?: string | null;
    /** Error message to display below the login button; empty string hides it. */
    loginError: string;
    /** Whether biometric authentication is available on the current device. */
    biometricAvailable: boolean;
    /** Optional maintenance notice shown above the login button. */
    maintenanceNotice?: string | null;
    /** When true, the login button is disabled (e.g. client below min version). */
    loginDisabled?: boolean;
    /** True on a phone-sized web visit (never the native app): offers the store badges. */
    showStoreBadges?: boolean;
    /** Where "Ouvrir dans l'application" goes (phone web visit with a claimed host); null hides it. */
    openInAppHref?: string | null;
    /**
     * The app's link to a form payment this login stands in front of (a payer the Android return
     * left in the phone's browser): the page says where the payment went and offers the app. Null
     * hides it.
     */
    paymentReturnHref?: string | null;
    /**
     * Whether "Ordinateur de passage" is offered: a browser only, never the installed app, which IS
     * the person's own device (docs/wiki/visitor-sign-in.md).
     */
    offerVisitor?: boolean;
    /** The box's state, owned by the page that starts the sign-in. */
    visitor?: boolean;
    /** Called when the user clicks the main OIDC login button. */
    onLogin: () => void;
    /** Called when the user clicks the password test login button (store review). */
    onPasswordLogin: () => void;
  }

  let {
    isLoggingIn,
    busyLabel = null,
    loginError,
    biometricAvailable: _biometricAvailable,
    maintenanceNotice = null,
    loginDisabled = false,
    showStoreBadges = false,
    openInAppHref = null,
    paymentReturnHref = null,
    offerVisitor = false,
    visitor = $bindable(false),
    onLogin,
    onPasswordLogin,
  }: Props = $props();
</script>

<!-- `min-h-full`, NOT `min-h-dvh`: the height to fill is the one the SHELL was left, which is a
     viewport minus whatever the window-scale banners took (`routes/+layout.svelte`). Asking for a
     whole `dvh` inside a box that is deliberately shorter is a second, independent statement about
     the same height, and it wins by exactly the banner's height - a page that cannot be scrolled to
     the bottom on the one screen that has nothing to scroll. -->
<div
  class="flex min-h-full items-start justify-center overflow-y-auto bg-transparent px-4 py-10 pt-[max(2.5rem,var(--safe-area-inset-top,0px))] pb-[max(2.5rem,var(--safe-area-inset-bottom,0px))] md:items-center"
  in:fade
>
  <!--
    FLAT, LIKE EVERY COMPONENT IN THE ECOSYSTEM: no glow, no blur shadow, no drop-shadow. The card
    is separated by its border and its tonal surface; the identity lives in the page background.
    The checklist and its measurement (2 glows here, 0 on the references) are in
    docs/wiki/ecosystem-convergence.md section 12.
  -->
  <div
    class="w-full max-w-sm rounded-3xl border border-zinc-200 bg-white p-10 text-center dark:border-white/10 dark:bg-zinc-900"
  >
    <!-- Logo -->
    <div class="mb-10">
      <div
        class="bg-cn-ink mx-auto mb-6 flex h-24 w-24 items-center justify-center rounded-lg border border-white/10"
      >
        <img src="/favicon.png" alt="Canari Logo" class="h-2/3 w-2/3 object-contain" />
      </div>
      <h1 class="font-brand text-text-main text-5xl font-bold">Canari</h1>
      <p class="text-text-muted mt-3 text-base font-medium">{m.auth_brand_subtitle()}</p>
    </div>

    <!-- OIDC Login Button -->
    <div class="space-y-5">
      {#if maintenanceNotice}
        <div
          role="status"
          class="border-amber-warn/25 bg-amber-warn/15 text-amber-warn-text flex items-start gap-2 rounded-xl border px-4 py-3 text-sm font-medium"
        >
          <TriangleAlert size={16} class="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{maintenanceNotice}</span>
        </div>
      {/if}

      {#if paymentReturnHref}
        <PaymentHandedNotice href={paymentReturnHref} />
      {/if}

      <button
        onclick={onLogin}
        disabled={isLoggingIn || loginDisabled}
        class="bg-accent text-on-accent hover:bg-accent-hover w-full rounded-2xl py-4 text-lg font-bold transition-colors disabled:cursor-wait disabled:opacity-70"
      >
        {#if isLoggingIn}
          <span class="inline-flex items-center gap-2">
            <span
              class="border-cn-ink/20 border-t-cn-ink inline-block h-4 w-4 animate-spin rounded-full border-2"
            ></span>
            {busyLabel ?? m.auth_redirecting()}
          </span>
        {:else}
          {m.auth_sign_in()}
        {/if}
      </button>

      <p class="text-text-muted text-xs">{m.auth_secure_login()}</p>

      {#if offerVisitor}
        <!-- A passing computer: the session's device is not a durable member and ends with it
             (owner decision of 2026-12-03, docs/wiki/visitor-sign-in.md). -->
        <label class="flex cursor-pointer items-start gap-3 text-left select-none">
          <input
            type="checkbox"
            data-visitor-sign-in
            bind:checked={visitor}
            disabled={isLoggingIn || loginDisabled}
            class="border-cn-border/60 accent-accent mt-0.5 size-5 shrink-0 rounded"
          />
          <span>
            <span class="text-text-main block text-sm font-medium">{m.auth_visitor_label()}</span>
            <span class="text-text-muted block text-xs">{m.auth_visitor_hint()}</span>
            <!-- The Alumni site's session is not ended by a passing sign-out (no single logout is
                 wired, docs/wiki/visitor-sign-in.md): said, so the person closes the browser. -->
            <span class="text-text-muted mt-1 block text-xs" data-visitor-alumni-hint
              >{m.auth_visitor_alumni_hint()}</span
            >
          </span>
        </label>
      {/if}

      {#if loginError}
        <div
          role="alert"
          aria-live="assertive"
          class="mt-6 rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm font-medium text-red-500 dark:text-red-400"
          transition:slide
        >
          {loginError}
        </div>
      {/if}

      <!--
        Discreet secondary action: rarely used by end users (store review),
        so styled as a low-emphasis text link to keep the primary OIDC
        button the clear focal point.
      -->
      <div class="text-text-muted mt-8 flex flex-col items-center gap-2.5 text-xs">
        <button
          type="button"
          onclick={onPasswordLogin}
          disabled={isLoggingIn || loginDisabled}
          class="hover:text-text-main underline transition-colors disabled:cursor-wait disabled:opacity-70"
        >
          {m.auth_test_login_password()}
        </button>
      </div>

      {#if showStoreBadges}
        <div class="border-cn-border mt-8 border-t pt-6" transition:slide>
          <p class="text-text-muted mb-3 text-xs font-medium">{m.auth_get_app_prompt()}</p>
          {#if openInAppHref}
            <a
              href={openInAppHref}
              class="text-accent-text mb-4 inline-block text-sm font-semibold underline"
              >{m.auth_open_in_app()}</a
            >
          {/if}
          <div class="flex items-center justify-center gap-3">
            <a href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">
              <img src="/app-store-badge.svg" alt={m.auth_app_store_button()} class="h-10 w-auto" />
            </a>
            <a href={PLAY_STORE_URL} target="_blank" rel="noopener noreferrer">
              <img
                src="/google-play-badge.png"
                alt={m.auth_play_store_button()}
                class="h-10 w-auto"
              />
            </a>
          </div>
        </div>
      {/if}

      <div class="text-text-muted mt-6 flex justify-center gap-4 text-xs">
        <a href="/legal/privacy" class="hover:text-accent-text transition-colors"
          >{m.auth_privacy()}</a
        >
        <span>·</span>
        <a href="/legal/cgu" class="hover:text-accent-text transition-colors">{m.auth_terms()}</a>
      </div>
    </div>
  </div>
</div>
