<script lang="ts">
  /**
   * THE COLLECTION SECTION ("Encaissement", owner, 2026-12-09): how an entity gets paid, in two
   * blocks that were two pages. The Lydia account (and its cashiers) is `MANAGE_PAYOUT_ACCOUNT`'s,
   * an association's alone; the payment delegation, both halves, is `MANAGE_PRODUCTS`'s and a list's
   * only way to collect. Each block carries its OWN gate, decided by the route (`mayOpenEditBlock`),
   * so a reader holding one right sees one block and never an empty page.
   */
  import { CreditCard } from '@lucide/svelte';
  import type { Association } from '$lib/associations/api';
  import {
    activePaymentProvider,
    loadActivePaymentProvider,
  } from '$lib/associations/activePaymentProvider.svelte';
  import LydiaBusinessOnboardingForm from '$lib/components/associations/edit/LydiaBusinessOnboardingForm.svelte';
  import EditDelegationTab from '$lib/components/associations/edit/EditDelegationTab.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    asso: Association;
    /** The Lydia block: the reader holds the payout-account right on a kind that can hold one. */
    showLydia: boolean;
    /** The delegation block (both halves): the reader holds the products right. */
    showDelegation: boolean;
    /** The delegated purchases are the entity's own members' read (owner, 2026-12-24). */
    canReadPurchases?: boolean;
    /** The Lydia onboarding was validated (`true`) or the account disconnected (`false`). */
    onLydiaChanged: (complete: boolean) => void;
  }

  let {
    asso,
    showLydia,
    showDelegation,
    canReadPurchases = true,
    onLydiaChanged,
  }: Props = $props();
</script>

<div class="space-y-6">
  {#if showLydia && activePaymentProvider.current === null}
    <!-- Provider unknown: no provider-specific card until it is. A default drew the wrong
         provider's card for a deep link straight onto this section. -->
    <div class="border-cn-border bg-cn-surface space-y-4 rounded-2xl border p-6 shadow-sm">
      <h2 class="text-text-main flex items-center gap-2 text-lg font-bold">
        <CreditCard size={20} />
        {m.asso_payments_section_title()}
      </h2>
      {#if activePaymentProvider.failed}
        <p class="text-red-err text-sm" role="alert">{m.asso_payments_provider_error()}</p>
        <Button variant="secondary" onclick={() => void loadActivePaymentProvider()}>
          {m.asso_payments_provider_retry()}
        </Button>
      {:else}
        <p class="text-text-muted text-sm">{m.asso_payments_provider_loading()}</p>
      {/if}
    </div>
  {:else if showLydia && activePaymentProvider.current === 'lydia'}
    <LydiaBusinessOnboardingForm
      {asso}
      onValidated={() => onLydiaChanged(true)}
      onDisconnected={() => onLydiaChanged(false)}
    />
  {:else if showLydia && activePaymentProvider.current === 'disabled'}
    <!-- Payments declared OFF platform-wide: the existing "not configured" state, never an
         onboarding flow. -->
    <div class="border-cn-border bg-cn-surface space-y-4 rounded-2xl border p-6 shadow-sm">
      <h2 class="text-text-main flex items-center gap-2 text-lg font-bold">
        <CreditCard size={20} />
        {m.asso_payments_section_title()}
      </h2>
      <p class="text-amber-warn-text text-sm">{m.asso_payments_unavailable()}</p>
    </div>
  {/if}

  {#if showDelegation}
    <EditDelegationTab {asso} {canReadPurchases} />
  {/if}
</div>
