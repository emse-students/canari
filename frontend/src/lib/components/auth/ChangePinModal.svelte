<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import Modal from '$lib/components/shared/Modal.svelte';
  import type { GateName } from '$lib/utils/overlayStack';
  import { LoaderCircle, TriangleAlert, KeyRound } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import type { PinOperationProgress } from '$lib/utils/chat/pinChange';
  import { isValidPin } from '$lib/utils/chat/pinValidation';

  interface Props {
    /** Whether the modal is visible. */
    open: boolean;
    /** A pinned gate (`GATES_TOP_FIRST`): a fixed place above the whole normal stack, never open order. */
    gate?: GateName;

    /** Called with the current and new PIN when the form passes local validation. */
    onSubmit: (currentPin: string, newPin: string) => void;
    /** Called when the user dismisses the modal. */
    onClose: () => void;
    /** Error message set by the parent (e.g. wrong current PIN); shown below the form. */
    externalError?: string;
    /** Whether a change attempt is in progress; disables inputs and shows a spinner. */
    isLoading?: boolean;
    /** Live progress for the in-flight PIN change / recovery operation. */
    loadingProgress?: PinOperationProgress | null;
    /**
     * 'change' (default): a logged-in user rotates their PIN.
     * 'recover': the PIN was changed on another device - the user types their OLD PIN
     * (to decrypt this device) plus the NEW account PIN to recover their messages.
     * 'reseal': the PIN was RESET on another device while this one is unlocked - the user types
     * only the NEW account PIN; the old key is still in memory (owner, 2026-12-02).
     */
    variant?: 'change' | 'recover' | 'reseal';
  }

  let {
    open,
    gate,
    onSubmit,
    onClose,
    externalError = '',
    isLoading = false,
    loadingProgress = null,
    variant = 'change',
  }: Props = $props();

  const isRecover = $derived(variant === 'recover');
  const isReseal = $derived(variant === 'reseal');
  const title = $derived(
    isReseal
      ? m.auth_pin_reseal_title()
      : isRecover
        ? m.auth_changepin_title_recover()
        : m.auth_changepin_title()
  );
  const currentLabel = $derived(
    isRecover ? m.auth_changepin_current_recover() : m.auth_changepin_current()
  );
  const newLabel = $derived(
    isRecover || isReseal ? m.auth_changepin_new_recover() : m.auth_changepin_new()
  );
  const submitLabel = $derived(
    isReseal
      ? m.auth_pin_reseal_submit()
      : isRecover
        ? m.auth_changepin_title_recover()
        : m.auth_changepin_title()
  );

  let currentPin = $state('');
  let newPin = $state('');
  let confirmPin = $state('');
  let internalError = $state('');

  // Reset the form whenever the modal is (re)opened so stale input never lingers.
  $effect(() => {
    if (open) {
      currentPin = '';
      newPin = '';
      confirmPin = '';
      internalError = '';
    }
  });

  const displayError = $derived(externalError || internalError);

  /** Maps a progress stage to a localized step label for the progress bar. */
  function progressLabel(progress: PinOperationProgress): string {
    const current = progress.current ?? 0;
    const total = progress.total ?? 0;
    switch (progress.stage) {
      case 'verify':
        return m.auth_changepin_progress_verify();
      case 'server':
        return m.auth_changepin_progress_server();
      case 'mls':
        return m.auth_changepin_progress_mls();
      case 'messages_decrypt':
        return m.auth_changepin_progress_messages_decrypt({ current, total });
      case 'messages_encrypt':
        return m.auth_changepin_progress_messages_encrypt({ current, total });
      case 'finalize':
        return m.auth_changepin_progress_finalize();
      case 'login':
        return m.auth_changepin_progress_login();
      case 'waiting_tabs':
        return m.auth_changepin_progress_waiting_tabs();
      default:
        return isRecover ? m.auth_changepin_recovering() : m.auth_changepin_changing();
    }
  }

  const progressCaption = $derived(loadingProgress ? progressLabel(loadingProgress) : '');

  function handleSubmit(e: Event) {
    e.preventDefault();
    const cur = currentPin.trim();
    const next = newPin.trim();
    const confirm = confirmPin.trim();
    if ((!isReseal && !cur) || !next || !confirm) {
      internalError = m.auth_changepin_fill_all();
      return;
    }
    // Same minimum in both modes. In 'recover' the "new" field is the PIN already chosen on
    // another device, so it could not take a stricter rule anyway.
    if (!isValidPin(next)) {
      internalError = m.auth_changepin_min_length();
      return;
    }
    if (next !== confirm) {
      internalError = m.auth_changepin_mismatch();
      return;
    }
    if (!isReseal && next === cur) {
      internalError = isRecover ? m.auth_changepin_diff_old() : m.auth_changepin_diff_current();
      return;
    }
    internalError = '';
    onSubmit(cur, next);
  }

  /**
   * The `<form>`'s id, so the submit button can live in the modal FOOTER and still submit it.
   * Distinct from the PIN gate's: two modals can be mounted at once (the gate raises this one on the
   * recover path), and two forms sharing an id would make `form=` resolve to whichever came first.
   */
  const FORM_ID = 'change-pin-form';

  const inputClass =
    'w-full rounded-xl border border-cn-border/60 bg-white/5 dark:bg-black/20 px-4 py-3 text-center text-lg tracking-[0.3em] font-mono focus:border-accent-icon focus:ring-2 focus:ring-accent/30 focus:outline-none transition-all placeholder:tracking-normal placeholder:text-text-muted/50 disabled:opacity-50';
</script>

<Modal {open} {title} {onClose} footerEdge {gate}>
  <form id={FORM_ID} onsubmit={handleSubmit} class="space-y-5 p-1">
    <div class="border-accent/30 bg-accent/10 rounded-xl border px-4 py-3">
      {#if isReseal}
        <p class="text-text-muted text-sm leading-relaxed">{m.auth_pin_reseal_explain()}</p>
      {:else if isRecover}
        <p class="text-text-muted text-sm leading-relaxed">
          {m.auth_changepin_recover_p1()}<strong class="text-text-main"
            >{m.auth_changepin_recover_old()}</strong
          >{m.auth_changepin_recover_p2()}<strong class="text-text-main"
            >{m.auth_changepin_recover_new()}</strong
          >{m.auth_changepin_recover_p3()}
        </p>
      {:else}
        <p class="text-text-muted text-sm leading-relaxed">
          {m.auth_changepin_change_p1()}<strong class="text-text-main"
            >{m.auth_pin_never_sent()}</strong
          >{m.auth_changepin_change_p2()}<strong class="text-text-main"
            >{m.auth_changepin_change_reconnect()}</strong
          >{m.auth_changepin_change_p3()}
        </p>
      {/if}
    </div>

    {#if !isReseal}
      <div class="space-y-2">
        <label for="current-pin" class="text-text-muted block px-1 text-xs font-bold"
          >{currentLabel}</label
        >
        <input
          id="current-pin"
          type="password"
          autocomplete="one-time-code"
          bind:value={currentPin}
          oninput={() => (internalError = '')}
          disabled={isLoading}
          placeholder="······"
          class={inputClass}
        />
      </div>
    {/if}

    <div class="space-y-2">
      <label for="new-pin" class="text-text-muted block px-1 text-xs font-bold">{newLabel}</label>
      <input
        id="new-pin"
        type="password"
        autocomplete="one-time-code"
        bind:value={newPin}
        oninput={() => (internalError = '')}
        disabled={isLoading}
        placeholder="······"
        class={inputClass}
      />
    </div>

    <div class="space-y-2">
      <label for="confirm-pin" class="text-text-muted block px-1 text-xs font-bold"
        >{m.auth_changepin_confirm_label()}</label
      >
      <input
        id="confirm-pin"
        type="password"
        autocomplete="one-time-code"
        bind:value={confirmPin}
        oninput={() => (internalError = '')}
        disabled={isLoading}
        placeholder="······"
        class={inputClass}
      />
    </div>

    {#if displayError}
      <p role="alert" class="flex items-center gap-2 px-1 text-sm font-medium text-red-500">
        <TriangleAlert size={16} class="shrink-0" />
        {displayError}
      </p>
    {/if}

    {#if isLoading && loadingProgress}
      <div class="space-y-2 px-1" role="status" aria-live="polite">
        <div class="text-text-muted flex items-center justify-between gap-3 text-xs">
          <span class="truncate">{progressCaption}</span>
          <span class="shrink-0 font-mono tabular-nums">{loadingProgress.percent}%</span>
        </div>
        <div
          class="h-2 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10"
          aria-hidden="true"
        >
          <div
            class="bg-accent h-full rounded-full transition-[width] duration-300 ease-out"
            style="width: {loadingProgress.percent}%"
          ></div>
        </div>
      </div>
    {/if}
  </form>

  <!--
    THE SAME FIX AS THE PIN GATE'S, FOR THE SAME REASON MEASURED ON THE SAME DAY.

    This modal had the same shape the gate did - the submit as the last block of an `overflow-y-auto`
    form - and the same defect, milder: measured on W3 2026-09-15, at 360 x 640 the form stood 567 px
    in a 510 px scrollport and the button ended **69 px below the fold**. It is not a softlock the way
    the gate was, because this modal IS dismissible and its close button lives in the header, which
    never scrolls. What makes it worth the same treatment is the keyboard: every field here is a text
    input, so the on-screen keyboard is UP whenever anyone uses this, and it takes far more than the
    69 px that were already missing.
  -->
  {#snippet footer()}
    <Button class="min-h-12 w-full" type="submit" form={FORM_ID} disabled={isLoading}>
      {#if isLoading}
        <LoaderCircle size={16} class="animate-spin" />
        {isRecover || isReseal ? m.auth_changepin_recovering() : m.auth_changepin_changing()}
      {:else}
        <KeyRound size={16} strokeWidth={2.5} />
        {submitLabel}
      {/if}
    </Button>
  {/snippet}
</Modal>
