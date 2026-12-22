<script lang="ts">
  import { m } from '$lib/paraglide/messages';
  import type {
    AssociationPurchase,
    AssociationRefund,
    RefundStanding,
  } from '$lib/associations/api';
  import {
    lateAnswerNotice,
    notRefundableHint,
    refundStateLabel,
    refundAwaitingManager,
  } from '$lib/associations/refundWording';
  import Button from '$lib/components/ui/Button.svelte';
  import RefundDialog from './RefundDialog.svelte';
  import RefundCheckDialog from './RefundCheckDialog.svelte';

  interface Props {
    /** The association that REFUNDS: the one whose Lydia Business took the payment. */
    associationId: string;
    purchase: AssociationPurchase;
    /** The refund standings and refunds this association's refunds route answered. */
    refundView: { standings: RefundStanding[]; refunds: AssociationRefund[] };
    /** The buyer's name as the purchases list writes it. */
    buyer: string;
    /** What was bought, as the purchases list names it. */
    item: string;
    /** Called once a refund or a check has an outcome, so the list re-reads. */
    onSettled: () => void;
  }

  let { associationId, purchase, refundView, buyer, item, onSettled }: Props = $props();

  /**
   * The refund state, button and dialogs of ONE payment row. Shared by the association's own
   * purchases list and by a delegated child's rows in the receiver's delegation section: the
   * payment's own standing decides everything, and a payment the refunding association's Business
   * did not take has none, so it draws nothing here.
   */
  const standing = $derived(refundView.standings.find((s) => s.purchaseRecordId === purchase.id));
  const stateLabel = $derived(refundStateLabel(standing));
  const waiting = $derived(refundAwaitingManager(standing, refundView.refunds));
  const hint = $derived(notRefundableHint(standing));
  const late = $derived(lateAnswerNotice(purchase.id, refundView.refunds));

  let refundOpen = $state(false);
  let checkTarget = $state<{
    refund: AssociationRefund;
    action: 'check' | 'record';
  } | null>(null);
</script>

{#if stateLabel}
  <span class="text-text-muted mt-1 block text-xs font-semibold" data-testid="refund-state">
    {stateLabel}
  </span>
{/if}
{#if late}
  <span class="text-red-err mt-1 block text-xs font-semibold" data-testid="refund-late">
    {late}
  </span>
{/if}
{#if waiting}
  <Button
    variant="secondary"
    size="compact"
    class="mt-1"
    onclick={() => (checkTarget = waiting)}
    data-testid="refund-{waiting.action}-open"
  >
    {waiting.action === 'record' ? m.asso_refund_record_button() : m.asso_refund_check_button()}
  </Button>
{:else if standing?.openRefund}
  <!-- A refund in progress: its result is coming, nothing to do and no new refund. -->
{:else if standing?.refundable && standing.refundedCents < standing.paidCents}
  <Button
    variant="secondary"
    size="compact"
    class="mt-1"
    onclick={() => (refundOpen = true)}
    data-testid="refund-open"
  >
    {m.asso_refund_button()}
  </Button>
{:else if hint}
  <span class="text-text-muted mt-1 block text-xs font-normal">{hint}</span>
{/if}

{#if refundOpen && standing}
  <RefundDialog
    {associationId}
    {purchase}
    {standing}
    {buyer}
    {item}
    onClose={() => (refundOpen = false)}
    {onSettled}
  />
{/if}

{#if checkTarget}
  <RefundCheckDialog
    {associationId}
    refund={checkTarget.refund}
    {buyer}
    action={checkTarget.action}
    onClose={() => (checkTarget = null)}
    {onSettled}
  />
{/if}
