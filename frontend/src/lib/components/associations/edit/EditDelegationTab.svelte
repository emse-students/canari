<script lang="ts">
  import { intlLocale } from '$lib/utils/intlLocale';
  import Button from '$lib/components/ui/Button.svelte';
  import { onMount } from 'svelte';
  import Picker from '$lib/components/ui/Picker.svelte';
  import type { PickerOption } from '$lib/components/ui/picker';
  import { associationPickerOptions } from '$lib/associations/selectGroups';
  import {
    listAssociations,
    getPaymentDelegation,
    requestPaymentDelegation,
    cancelPaymentDelegation,
    isPaymentAccountReady,
    listDelegatedChildren,
    approveDelegatedChild,
    rejectDelegatedChild,
    listChildPurchases,
    listChildRefunds,
    exportChildPurchases,
    type Association,
    type PaymentDelegationState,
    type DelegatedChild,
    type AssociationPurchase,
    type AssociationRefund,
    type RefundStanding,
  } from '$lib/associations/api';
  import {
    activePaymentProvider,
    loadActivePaymentProvider,
  } from '$lib/associations/activePaymentProvider.svelte';
  import {
    Share2,
    Inbox,
    Check,
    X,
    Download,
    ChevronDown,
    ChevronUp,
    TriangleAlert,
  } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import { purchaseBuyerName } from '$lib/associations/purchaseBuyer';
  import { SvelteSet } from 'svelte/reactivity';
  import { providerRefusalMessage } from '$lib/associations/paymentRefusal';
  import { formatAmount } from '$lib/forms/fillAnswers';
  import { refusalStatus } from '$lib/utils/apiRefusal';
  import { Log } from '$lib/utils/Log';
  import PurchaseRefundCell from './PurchaseRefundCell.svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';

  interface Props {
    asso: Association;
    /** The children's purchases and their export are an own-members read (owner, 2026-12-24). */
    canReadPurchases?: boolean;
  }

  let { asso, canReadPurchases = true }: Props = $props();

  let loading = $state(true);
  let error = $state('');

  // Club-side (this association delegating to a parent).
  let delegation = $state<PaymentDelegationState | null>(null);
  let associations = $state<Association[]>([]);
  let selectedParentId = $state('');
  let requesting = $state(false);
  let cancelling = $state(false);

  // Parent-side (this association receiving delegated payments).
  let children = $state<DelegatedChild[]>([]);
  /** Per-child accounting rows, loaded lazily on expand. */
  let childPurchases = $state<Record<string, AssociationPurchase[]>>({});
  /**
   * Per-child refund standings of the payments THIS association's Business took. Absent for a
   * member without MANAGE_PAYOUT_ACCOUNT (the route answers 403): no refund control is drawn then.
   */
  let childRefunds = $state<
    Record<string, { standings: RefundStanding[]; refunds: AssociationRefund[] }>
  >({});
  let expandedChildId = $state<string | null>(null);
  let childLoading = $state<string | null>(null);
  /** Set of child ids with an approve/reject/export in flight. */
  const busyChildIds = new SvelteSet<string>();

  /** True when this association already receives delegated payments and so cannot delegate its own. */
  const isParent = $derived(children.length > 0);
  /** Parent-side approvals require this association's own payout account to be ready. */
  const canReceiveDelegation = $derived(isPaymentAccountReady(asso, activePaymentProvider.current));
  /** A list holds no Lydia account, so it can only delegate, never receive (server: LIST_NO_OWN_LYDIA_ACCOUNT). */
  const receivesNever = $derived(asso.type === 'list');
  /** Candidate parents: every other regular association (server enforces chain/parent rules). */
  const parentCandidates = $derived(associations.filter((a) => a.id !== asso.id));
  const parentPickerOptions = $derived<PickerOption[]>(associationPickerOptions(parentCandidates));

  onMount(() => {
    void loadActivePaymentProvider();
    void loadAll();
  });

  async function loadAll() {
    loading = true;
    error = '';
    try {
      const [state, kids, assos] = await Promise.all([
        getPaymentDelegation(asso.id),
        listDelegatedChildren(asso.id),
        listAssociations('association'),
      ]);
      delegation = state;
      children = kids;
      associations = assos;
    } catch (e) {
      error = m.common_load_error();
    } finally {
      loading = false;
    }
  }

  async function handleRequest() {
    if (!selectedParentId) return;
    requesting = true;
    error = '';
    try {
      delegation = await requestPaymentDelegation(asso.id, selectedParentId);
      selectedParentId = '';
    } catch (e) {
      error = providerRefusalMessage(e) ?? m.common_generic_error_label();
    } finally {
      requesting = false;
    }
  }

  async function handleCancel() {
    cancelling = true;
    error = '';
    try {
      delegation = await cancelPaymentDelegation(asso.id);
    } catch (e) {
      error = m.common_generic_error_label();
    } finally {
      cancelling = false;
    }
  }

  function setChildBusy(childId: string, busy: boolean) {
    if (busy) busyChildIds.add(childId);
    else busyChildIds.delete(childId);
  }

  async function handleApprove(childId: string) {
    setChildBusy(childId, true);
    error = '';
    try {
      await approveDelegatedChild(asso.id, childId);
      children = await listDelegatedChildren(asso.id);
    } catch (e) {
      // A BDE governing the receiver may not accept for it (owner, 2026-11-02): say so by its code.
      error = providerRefusalMessage(e) ?? m.common_load_error();
    } finally {
      setChildBusy(childId, false);
    }
  }

  async function handleReject(childId: string) {
    setChildBusy(childId, true);
    error = '';
    try {
      await rejectDelegatedChild(asso.id, childId);
      children = await listDelegatedChildren(asso.id);
      if (expandedChildId === childId) expandedChildId = null;
    } catch (e) {
      // A BDE governing the receiver may not refuse or end it for it either: said by its code.
      error = providerRefusalMessage(e) ?? m.common_load_error();
    } finally {
      setChildBusy(childId, false);
    }
  }

  /** Reads a child's refund standings; a 403 hides the refund controls, never the rows. */
  async function loadChildRefunds(childId: string) {
    Log.d('ASSO', `delegated refunds of ${childId.slice(0, 8)}: reading`);
    try {
      childRefunds = { ...childRefunds, [childId]: await listChildRefunds(asso.id, childId) };
    } catch (e) {
      const { [childId]: _dropped, ...rest } = childRefunds;
      childRefunds = rest;
      if (refusalStatus(e) === 403) {
        Log.d('ASSO', 'delegated refunds hidden: not a payout manager of this association');
      } else {
        console.error('[ASSO] loading the delegated refunds failed:', e);
      }
    }
  }

  /** After a refund or a check: the child's rows and their refund states are read again. */
  async function reloadChild(childId: string) {
    try {
      childPurchases = { ...childPurchases, [childId]: await listChildPurchases(asso.id, childId) };
    } catch (e) {
      console.error('[ASSO] reloading the delegated purchases failed:', e);
    }
    await loadChildRefunds(childId);
  }

  async function toggleAccounting(childId: string) {
    if (expandedChildId === childId) {
      expandedChildId = null;
      return;
    }
    expandedChildId = childId;
    if (childPurchases[childId]) return;
    childLoading = childId;
    error = '';
    try {
      const [rows] = await Promise.all([
        listChildPurchases(asso.id, childId),
        loadChildRefunds(childId),
      ]);
      childPurchases = { ...childPurchases, [childId]: rows };
    } catch (e) {
      error = m.common_load_error();
      expandedChildId = null;
    } finally {
      childLoading = null;
    }
  }

  async function handleExportChild(childId: string) {
    setChildBusy(childId, true);
    error = '';
    try {
      await exportChildPurchases(asso.id, childId);
    } catch (e) {
      error = m.common_generic_error_label();
    } finally {
      setChildBusy(childId, false);
    }
  }

  function paymentMethodLabel(method: AssociationPurchase['paymentMethod']): string {
    // Every non-cash value is an online payment: `online`, or the historic `stripe` kept at rest.
    return method === 'cash' ? m.asso_achats_payment_cash() : m.asso_achats_payment_online();
  }
</script>

<div class="space-y-6">
  {#if error}
    <div class="border-red-err/30 bg-red-err/10 text-red-err rounded-xl border px-4 py-3 text-sm">
      {error}
    </div>
  {/if}

  {#if loading}
    <div class="flex justify-center py-12">
      <div
        class="border-accent-icon h-6 w-6 animate-spin rounded-full border-4 border-t-transparent"
      ></div>
    </div>
  {:else}
    <!-- Club-side: delegate this association's payments to a parent. -->
    <section class="border-cn-border bg-cn-surface space-y-4 rounded-2xl border p-6 shadow-sm">
      <div>
        <h2 class="text-text-main flex items-center gap-2 text-lg font-bold">
          <Share2 size={20} />
          {m.asso_deleg_club_title()}
        </h2>
        <p class="text-text-muted mt-1 text-sm">{m.asso_deleg_club_desc()}</p>
      </div>

      {#if isParent}
        <p class="border-cn-border bg-cn-bg text-text-muted rounded-xl border px-4 py-3 text-sm">
          {m.asso_deleg_is_parent_note()}
        </p>
      {:else if delegation?.status === 'pending'}
        <div
          class="space-y-1 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sky-900 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-100"
        >
          <p class="text-sm font-semibold">{m.asso_deleg_status_pending_title()}</p>
          <p class="text-sm leading-relaxed">
            {m.asso_deleg_status_pending_desc({ parent: delegation.parentName ?? '' })}
          </p>
        </div>
        <Button variant="secondary" onclick={() => void handleCancel()} disabled={cancelling}>
          {cancelling ? m.asso_deleg_cancelling() : m.asso_deleg_cancel_button()}
        </Button>
      {:else if delegation?.status === 'approved'}
        <div
          class="space-y-1 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-100"
        >
          <p class="text-sm font-semibold">{m.asso_deleg_status_approved_title()}</p>
          <p class="text-sm leading-relaxed">
            {m.asso_deleg_status_approved_desc({ parent: delegation.parentName ?? '' })}
          </p>
        </div>
        {#if !delegation.parentReady}
          <p class="text-amber-warn-text flex items-start gap-2 text-sm">
            <TriangleAlert size={16} class="mt-0.5 shrink-0" />
            {m.asso_deleg_parent_not_ready()}
          </p>
        {/if}
        <Button variant="secondary" onclick={() => void handleCancel()} disabled={cancelling}>
          {cancelling ? m.asso_deleg_cancelling() : m.asso_deleg_cancel_button()}
        </Button>
      {:else}
        <div class="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <div>
            <label for="deleg-parent" class="text-text-muted mb-1 block text-xs font-semibold">
              {m.asso_deleg_select_label()}
            </label>
            <Picker
              id="deleg-parent"
              value={selectedParentId}
              options={parentPickerOptions}
              onValueChange={(v) => (selectedParentId = v)}
              label={m.asso_deleg_select_label()}
              placeholder={m.asso_deleg_select_placeholder()}
              variant="field"
            />
          </div>
          <Button onclick={() => void handleRequest()} disabled={requesting || !selectedParentId}>
            {requesting ? m.asso_deleg_requesting() : m.asso_deleg_request_button()}
          </Button>
        </div>
      {/if}
    </section>

    <!-- Parent-side: incoming delegation requests and approved children accounting. A list never
         receives one (it holds no Lydia account of its own, owner 2026-11-02), so it never sees it. -->
    {#if !receivesNever}
      <section class="border-cn-border bg-cn-surface space-y-4 rounded-2xl border p-6 shadow-sm">
        <div>
          <h2 class="text-text-main flex items-center gap-2 text-lg font-bold">
            <Inbox size={20} />
            {m.asso_deleg_parent_title()}
          </h2>
          <p class="text-text-muted mt-1 text-sm">{m.asso_deleg_parent_desc()}</p>
        </div>

        {#if !canReceiveDelegation}
          <p class="text-amber-warn-text flex items-start gap-2 text-sm">
            <TriangleAlert size={16} class="mt-0.5 shrink-0" />
            {m.asso_deleg_parent_not_payments_ready()}
          </p>
        {/if}

        {#if children.length === 0}
          <EmptyState layout="inline" titleLevel="p" title={m.asso_deleg_queue_empty()} />
        {:else}
          <ul class="space-y-3">
            {#each children as child (child.associationId)}
              <li class="border-cn-border/70 bg-cn-bg/30 space-y-3 rounded-xl border p-4">
                <div class="flex flex-wrap items-center justify-between gap-3">
                  <div class="flex items-center gap-2">
                    <span class="text-text-main font-semibold">{child.name}</span>
                    <span
                      class="rounded-full px-2 py-0.5 text-xs font-semibold {child.status ===
                      'approved'
                        ? 'bg-green-ok/15 text-green-ok'
                        : 'bg-amber-warn/15 text-amber-warn-text'}"
                    >
                      {child.status === 'approved'
                        ? m.asso_deleg_child_approved_badge()
                        : m.asso_deleg_child_pending_badge()}
                    </span>
                  </div>
                  <div class="flex flex-wrap items-center gap-2">
                    {#if child.status === 'pending'}
                      <Button
                        variant="secondary"
                        size="compact"
                        onclick={() => void handleApprove(child.associationId)}
                        disabled={busyChildIds.has(child.associationId) || !canReceiveDelegation}
                      >
                        <Check size={14} />
                        {m.asso_deleg_approve_button()}
                      </Button>
                      <Button
                        variant="danger-outline"
                        size="compact"
                        onclick={() => void handleReject(child.associationId)}
                        disabled={busyChildIds.has(child.associationId)}
                      >
                        <X size={14} />
                        {m.asso_deleg_reject_button()}
                      </Button>
                    {:else}
                      {#if canReadPurchases}
                        <Button
                          variant="secondary"
                          size="compact"
                          onclick={() => void toggleAccounting(child.associationId)}
                        >
                          {#if expandedChildId === child.associationId}
                            <ChevronUp size={14} />
                            {m.asso_deleg_hide_accounting()}
                          {:else}
                            <ChevronDown size={14} />
                            {m.asso_deleg_view_accounting()}
                          {/if}
                        </Button>
                        <Button
                          variant="secondary"
                          size="compact"
                          onclick={() => void handleExportChild(child.associationId)}
                          disabled={busyChildIds.has(child.associationId)}
                        >
                          <Download size={14} />
                          {m.asso_deleg_export_button()}
                        </Button>
                      {/if}
                      <Button
                        variant="danger-outline"
                        size="compact"
                        onclick={() => void handleReject(child.associationId)}
                        disabled={busyChildIds.has(child.associationId)}
                      >
                        <X size={14} />
                        {m.asso_deleg_revoke_button()}
                      </Button>
                    {/if}
                  </div>
                </div>

                {#if expandedChildId === child.associationId}
                  {#if childLoading === child.associationId}
                    <div class="flex justify-center py-6">
                      <div
                        class="border-accent-icon h-5 w-5 animate-spin rounded-full border-4 border-t-transparent"
                      ></div>
                    </div>
                  {:else if (childPurchases[child.associationId]?.length ?? 0) === 0}
                    <EmptyState
                      layout="inline"
                      titleLevel="p"
                      title={m.asso_achats_no_purchases()}
                    />
                  {:else}
                    <div class="border-cn-border/70 overflow-x-auto rounded-lg border">
                      <table class="w-full text-sm">
                        <thead class="bg-cn-bg text-text-muted text-left text-xs font-bold">
                          <tr>
                            <th class="px-3 py-2">{m.asso_achats_col_date()}</th>
                            <th class="px-3 py-2">{m.asso_achats_col_buyer()}</th>
                            <th class="px-3 py-2">{m.asso_achats_col_item()}</th>
                            <th class="px-3 py-2">{m.asso_achats_col_payment()}</th>
                            <th class="px-3 py-2 text-right">{m.asso_achats_col_amount()}</th>
                          </tr>
                        </thead>
                        <tbody class="divide-cn-border/50 divide-y">
                          {#each childPurchases[child.associationId] as purchase (purchase.id)}
                            <tr class="bg-cn-bg/20">
                              <td class="text-text-muted px-3 py-2 whitespace-nowrap">
                                {new Date(purchase.paidAt).toLocaleString(intlLocale())}
                              </td>
                              <td class="text-text-main px-3 py-2 font-medium">
                                {purchaseBuyerName(purchase)}
                              </td>
                              <td class="text-text-main px-3 py-2">{purchase.productName}</td>
                              <td class="text-text-muted px-3 py-2">
                                {paymentMethodLabel(purchase.paymentMethod)}
                              </td>
                              <td class="px-3 py-2 text-right font-semibold tabular-nums">
                                {formatAmount(purchase.amountCents)}
                                {#if childRefunds[child.associationId]}
                                  <PurchaseRefundCell
                                    associationId={asso.id}
                                    {purchase}
                                    refundView={childRefunds[child.associationId]}
                                    buyer={purchaseBuyerName(purchase)}
                                    item={purchase.productName}
                                    onSettled={() => void reloadChild(child.associationId)}
                                  />
                                {/if}
                              </td>
                            </tr>
                          {/each}
                        </tbody>
                      </table>
                    </div>
                  {/if}
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    {/if}
  {/if}
</div>
