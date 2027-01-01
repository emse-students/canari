<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import { coversScreen } from '$lib/actions/coversScreen.svelte';
  import { focusTrap } from '$lib/actions/focusTrap.svelte';
  import { portal } from '$lib/actions/portal';
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { normalizePayerEmail } from '$lib/payments/payerEmail';
  import { m } from '$lib/paraglide/messages';
  import { inGuestVoice } from '$lib/forms/guestVoice';
  import { useOverlayLayer } from '$lib/utils/overlayLayer.svelte';
  import { bindHistoryOverlay } from '$lib/utils/bindHistoryOverlay.svelte';

  interface Props {
    /** Called with the validated address when the payer confirms. */
    onSubmit: (email: string) => void;
    /** Called when the payer dismisses the prompt without paying. */
    onClose: () => void;
  }

  let { onSubmit, onClose }: Props = $props();
  /** The public form says "vous" (owner, 2026-12-18); a member's page keeps "tu". */
  const guest = inGuestVoice();
  const layer = useOverlayLayer(() => true, 'PayerEmailPrompt');

  /**
   * Mounted only while asked, so it is open for as long as it exists: the system Back cancels it,
   * like "Annuler", instead of leaving the form under it (audit of 2026-10-13).
   */
  bindHistoryOverlay(
    () => true,
    () => onClose()
  );

  let value = $state('');
  let touched = $state(false);
  const email = $derived(normalizePayerEmail(value));

  function submit(e: Event) {
    e.preventDefault();
    touched = true;
    if (email) onSubmit(email);
  }
</script>

<!--
  PORTALLED, AND ON THE MODAL RUNG. The form page writes this prompt INSIDE `.page-scroll-wrap`,
  whose `will-change: transform` makes it the containing block of every `fixed` descendant and a
  stacking context of its own (`app.css`, the layer ladder). Left there, the overlay scrolled with
  the form instead of covering the window, and the page's sticky submit bar - also `z-50`, written
  later - painted over the hint and the e-mail field (dev, 2026-10-07).
-->
<div {@attach fromAction(portal)}>
  <div
    {@attach fromAction(coversScreen, () => true)}
    data-keyboard-aware-overlay
    style:z-index={layer.z}
    class="flex items-end justify-center bg-black/40 sm:items-center"
    role="presentation"
  >
    <div
      {@attach fromAction(focusTrap)}
      role="dialog"
      aria-modal="true"
      aria-label={guest ? m.form_guest_payer_email_title() : m.payer_email_title()}
      class="keyboard-aware-modal-panel border-cn-border bg-cn-surface w-full max-w-md rounded-t-3xl border p-6 shadow-2xl sm:rounded-2xl"
    >
      <form onsubmit={submit} class="space-y-4">
        <div>
          <h2 class="text-text-main text-base font-bold">
            {guest ? m.form_guest_payer_email_title() : m.payer_email_title()}
          </h2>
          <p class="text-text-muted mt-1 text-xs">
            {guest ? m.form_guest_payer_email_hint() : m.payer_email_hint()}
          </p>
        </div>
        <Input
          type="email"
          autocomplete="email"
          bind:value
          label={m.payer_email_label()}
          required
          error={
            touched && !email
              ? guest
                ? m.form_guest_payer_email_invalid()
                : m.payer_email_invalid()
              : undefined
          }
        />
        <div class="flex justify-end gap-2">
          <Button variant="ghost" onclick={onClose}>{m.payer_email_cancel()}</Button>
          <Button type="submit">{m.payer_email_confirm()}</Button>
        </div>
      </form>
    </div>
  </div>
</div>
