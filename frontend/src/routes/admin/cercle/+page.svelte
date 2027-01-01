<script lang="ts">
  import { intlLocale } from '$lib/utils/intlLocale';
  import { resolve } from '$app/paths';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { isGlobalAdmin } from '$lib/stores/user';
  import {
    listAssociations,
    listAssociationProductsForManage,
    createProduct,
    updateProduct,
    listWebhookFailures,
    listParkedDeliveries,
    parkedAgeDays,
    LONG_PARKED_DAYS,
    retryWebhookDelivery,
    deleteWebhookDelivery,
    type Association,
    type AssociationProduct,
    type WebhookDelivery,
  } from '$lib/associations/api';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { Wallet, TriangleAlert, RefreshCw, CircleCheck, Trash2, Hourglass } from '@lucide/svelte';
  import PayoutFeeHint from '$lib/components/payments/PayoutFeeHint.svelte';
  import { m } from '$lib/paraglide/messages';
  import { membersOnlySaveRefusalMessage } from '$lib/associations/paymentRefusal';
  import { adminElevationMessage } from '$lib/associations/adminElevationRefusal';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Picker from '$lib/components/ui/Picker.svelte';
  import type { PickerOption } from '$lib/components/ui/picker';
  import { associationPickerOptions } from '$lib/associations/selectGroups';

  /** Beneficiary preselected on arrival: in practice a Cercle balance belongs to Le Cercle. */
  const CERCLE_SLUG = 'cercle';

  let ready = $state(false);
  let loading = $state(true);
  let error = $state('');
  /** Set when the product list is refused for want of a seat: the rescue lists still render. */
  let productSeatHint = $state('');

  let associations = $state<Association[]>([]);
  let selectedAssoId = $state('');
  const asso = $derived(associations.find((a) => a.id === selectedAssoId) ?? null);
  const assoOptions = $derived<PickerOption[]>([
    { value: '', label: m.admin_cercle_asso_placeholder() },
    ...associationPickerOptions(associations),
  ]);
  /** The single `balance_topup` product. Null until it has been configured once. */
  let product = $state<AssociationProduct | null>(null);
  let webhookFailures = $state<WebhookDelivery[]>([]);
  /**
   * Top-ups Le Cercle holds for a member who has not signed in there yet (`parked`): shown so the
   * money waiting is SEEN, with its age - nothing here retries them.
   */
  let parkedDeliveries = $state<WebhookDelivery[]>([]);

  // Configuration form. The secret is write-only: the server never returns it, so an empty field
  // means "keep the current one" rather than "erase it".
  let minEuros = $state<number | ''>('');
  let maxEuros = $state<number | ''>('');
  let webhookUrl = $state('');
  let webhookSecret = $state('');
  /**
   * "Reserve aux cotisants" (owner, 2026-10-31): the product's `membersOnly`, which the server reads
   * as holding an ACTIVE TIER of the association (`assertCanPurchase`), never as a mere member row.
   * Unticked by default, as a recharge has always been open to everyone signed in.
   */
  let membersOnly = $state(false);
  let saving = $state(false);
  let saved = $state(false);

  let retryingDelivery = $state<string | null>(null);
  let deletingDelivery = $state<string | null>(null);
  /** What the last manual retry did. A retry that silently changes nothing reads as a broken button. */
  let retryOutcome = $state<{ delivered: boolean; message: string } | null>(null);

  onMount(() => {
    if (!isGlobalAdmin()) {
      console.error('[ADMIN][CERCLE] non-global-admin blocked client-side, redirecting');
      void goto(resolve('/admin'), { replace: true });
      return;
    }
    ready = true;
    void load();
  });

  /** Loads the beneficiary list and preselects Le Cercle, which is what this page is for. */
  async function load() {
    loading = true;
    error = '';
    console.log('[ADMIN][CERCLE] loading beneficiary associations');
    try {
      // Unsorted on purpose: the only two readers are `find` calls, and the picker below owns the
      // order for every association select in the app.
      associations = await listAssociations('association');
      selectedAssoId = associations.find((a) => a.slug === CERCLE_SLUG)?.id ?? '';
      if (selectedAssoId) await loadProduct();
    } catch (e) {
      console.error('[ADMIN][CERCLE] failed to load associations', e);
      error = m.admin_cercle_load_assoc_error();
    } finally {
      loading = false;
    }
  }

  /** Loads the selected association's single top-up product and its failed deliveries. */
  async function loadProduct() {
    if (!asso) {
      product = null;
      webhookFailures = [];
      parkedDeliveries = [];
      return;
    }
    error = '';
    saved = false;
    console.log(`[ADMIN][CERCLE] loading top-up product for association=${asso.id}`);
    productSeatHint = '';
    // THREE INDEPENDENT READS (owner, 2026-12-24): the rescue lists are platform acts an unseated
    // admin keeps, while the product list is product management, which asks a seat. One refusal
    // must not take the rescue screen down with it.
    const [products, failures, parked] = await Promise.allSettled([
      listAssociationProductsForManage(asso.id),
      listWebhookFailures(asso.id),
      listParkedDeliveries(asso.id),
    ]);
    if (products.status === 'fulfilled') {
      product = products.value.find((p) => p.type === 'balance_topup') ?? null;
    } else {
      product = null;
      const hint = adminElevationMessage(products.reason);
      console.warn('[ADMIN][CERCLE] product list refused or failed', products.reason);
      if (hint) productSeatHint = hint;
      else error = m.admin_cercle_load_error();
    }
    webhookFailures = failures.status === 'fulfilled' ? failures.value : [];
    parkedDeliveries = parked.status === 'fulfilled' ? parked.value : [];
    for (const [name, outcome] of [
      ['webhook failures', failures],
      ['parked deliveries', parked],
    ] as const) {
      if (outcome.status === 'rejected') {
        console.error(`[ADMIN][CERCLE] failed to load the ${name}`, outcome.reason);
        error = m.admin_cercle_load_error();
      }
    }
    syncFormFromProduct();
    console.log(
      `[ADMIN][CERCLE] loaded: product=${product?.id ?? 'none'} failures=${webhookFailures.length} parked=${parkedDeliveries.length} seatHint=${productSeatHint !== ''}`
    );
  }

  function syncFormFromProduct() {
    minEuros = product?.customAmountMinCents != null ? product.customAmountMinCents / 100 : '';
    maxEuros = product?.customAmountMaxCents != null ? product.customAmountMaxCents / 100 : '';
    webhookUrl = product?.webhookUrl ?? '';
    webhookSecret = '';
    membersOnly = product?.membersOnly ?? false;
  }

  /**
   * Creates or updates THE top-up product. The shape is fixed by what a recharge is: the buyer
   * chooses the amount (`allowCustomAmount`, no fixed price), and the server forces it repeatable
   * and uncapped - so this form only ever asks for the bounds and the webhook.
   */
  async function handleSave() {
    if (!asso) return;
    saving = true;
    saved = false;
    error = '';
    const payload = {
      allowCustomAmount: true,
      customAmountMinCents: minEuros !== '' ? Math.round(Number(minEuros) * 100) : null,
      customAmountMaxCents: maxEuros !== '' ? Math.round(Number(maxEuros) * 100) : null,
      membersOnly,
      ...(webhookUrl.trim() ? { webhookUrl: webhookUrl.trim() } : {}),
      ...(webhookSecret.trim() ? { webhookSecret: webhookSecret.trim() } : {}),
    };
    try {
      if (product) {
        console.log(
          `[ADMIN][CERCLE] updating top-up product=${product.id} membersOnly=${membersOnly}`
        );
        product = await updateProduct(asso.id, product.id, { ...payload, amountCents: null });
      } else {
        console.log(`[ADMIN][CERCLE] creating the top-up product membersOnly=${membersOnly}`);
        product = await createProduct(asso.id, {
          name: m.admin_cercle_product_name(),
          type: 'balance_topup',
          ...payload,
          customAmountMinCents: payload.customAmountMinCents ?? undefined,
          customAmountMaxCents: payload.customAmountMaxCents ?? undefined,
        });
      }
      syncFormFromProduct();
      saved = true;
    } catch (e) {
      console.error('[ADMIN][CERCLE] failed to save the top-up product', e);
      error =
        adminElevationMessage(e) ??
        membersOnlySaveRefusalMessage(e) ??
        m.admin_cercle_generic_error();
    } finally {
      saving = false;
    }
  }

  async function handleToggleActive() {
    if (!asso || !product) return;
    error = '';
    try {
      console.log(`[ADMIN][CERCLE] toggling active -> ${!product.isActive}`);
      product = await updateProduct(asso.id, product.id, { isActive: !product.isActive });
    } catch (e) {
      console.error('[ADMIN][CERCLE] failed to toggle the product', e);
      error = m.admin_cercle_generic_error();
    }
  }

  /** A member's name, falling back to the raw id when the account is gone. */
  function memberLabel(delivery: WebhookDelivery): string {
    const name = [delivery.firstName, delivery.lastName].filter(Boolean).join(' ');

    return name || m.admin_cercle_webhook_unknown_member({ id: delivery.userId.slice(0, 8) });
  }

  function formatMoment(iso: string): string {
    return new Date(iso).toLocaleString(intlLocale());
  }

  /**
   * Retries one delivery and says what happened.
   *
   * The retry updates the row in place now, so a success removes it from the list - which is what
   * makes this button visibly do something. It used to insert a second row and leave this one
   * behind, so the list never changed however many times it was pressed.
   */
  async function handleRetryDelivery(delivery: WebhookDelivery) {
    if (!asso) return;
    retryingDelivery = delivery.id;
    error = '';
    retryOutcome = null;
    try {
      console.log(`[ADMIN][CERCLE] retrying delivery=${delivery.id}`);
      const updated = await retryWebhookDelivery(asso.id, delivery.id);
      retryOutcome =
        updated.status === 'delivered'
          ? { delivered: true, message: m.admin_cercle_webhook_retry_delivered() }
          : updated.status === 'parked'
            ? { delivered: true, message: m.admin_cercle_webhook_retry_parked() }
            : {
                delivered: false,
                message: updated.lastError ?? m.admin_cercle_webhook_retry_failed(),
              };
      // A retry answered 202 moves the row from one list to the other.
      [webhookFailures, parkedDeliveries] = await Promise.all([
        listWebhookFailures(asso.id),
        listParkedDeliveries(asso.id),
      ]);
    } catch (e) {
      console.error('[ADMIN][CERCLE] failed to retry webhook delivery', e);
      error = m.admin_cercle_generic_error();
    } finally {
      retryingDelivery = null;
    }
  }

  /** Drops a failed delivery - for a top-up already settled by hand on the Cercle side. */
  async function handleDeleteDelivery(delivery: WebhookDelivery) {
    if (!asso) return;
    if (
      !(await showConfirm(
        m.admin_cercle_delivery_delete_confirm({
          amount: (delivery.amountCents / 100).toFixed(2),
        }),
        { danger: true, confirmLabel: m.common_delete_button() }
      ))
    )
      return;
    deletingDelivery = delivery.id;
    error = '';
    try {
      console.log(`[ADMIN][CERCLE] deleting failed delivery=${delivery.id}`);
      await deleteWebhookDelivery(asso.id, delivery.id);
      webhookFailures = webhookFailures.filter((d) => d.id !== delivery.id);
    } catch (e) {
      console.error('[ADMIN][CERCLE] failed to delete webhook delivery', e);
      error = m.admin_cercle_generic_error();
    } finally {
      deletingDelivery = null;
    }
  }
</script>

{#if ready}
  <div class="space-y-6">
    <header class="flex items-start gap-3">
      <span class="bg-accent/15 text-cn-dark flex h-10 w-10 items-center justify-center rounded-xl">
        <Wallet size={20} />
      </span>
      <div>
        <h2 class="text-text-main text-lg font-bold">{m.admin_cercle_title()}</h2>
        <p class="text-text-muted mt-0.5 text-sm">{m.admin_cercle_subtitle()}</p>
      </div>
    </header>

    {#if error}
      <div class="border-red-err/30 bg-red-err/10 text-red-err rounded-xl border px-4 py-3 text-sm">
        {error}
      </div>
    {/if}

    {#if loading}
      <div class="flex justify-center py-10">
        <div
          class="border-accent-icon h-6 w-6 animate-spin rounded-full border-4 border-t-transparent"
        ></div>
      </div>
    {:else}
      <div class="space-y-1.5">
        <label for="cercle-asso-select" class="text-text-main text-sm font-bold">
          {m.admin_cercle_asso_label()}
        </label>
        <Picker
          id="cercle-asso-select"
          value={selectedAssoId}
          options={assoOptions}
          label={m.admin_cercle_asso_label()}
          triggerClass="border-cn-border text-text-main focus-visible:ring-accent/40 flex w-full max-w-md items-center justify-between gap-2 rounded-xl border bg-transparent px-3 py-2 text-left text-sm focus-visible:ring-2 focus:outline-none"
          onValueChange={(v) => {
            selectedAssoId = v;
            void loadProduct();
          }}
        />
      </div>
    {/if}

    {#if !loading && !asso}
      <p class="text-text-muted text-sm">{m.admin_cercle_select_asso_hint()}</p>
    {:else if !loading && asso}
      {#if productSeatHint}
        <p
          class="border-amber-warn/30 bg-amber-warn/10 text-amber-warn-text rounded-xl border px-4 py-3 text-sm"
          data-testid="cercle-seat-hint"
        >
          {productSeatHint}
        </p>
      {/if}
      <div class="border-cn-border bg-cn-surface space-y-5 rounded-2xl border p-6 shadow-sm">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 class="text-text-main text-base font-bold">{m.admin_cercle_config_title()}</h3>
            <p class="text-text-muted mt-0.5 text-xs">
              {m.admin_cercle_config_hint({ name: asso.name })}
            </p>
          </div>
          {#if product}
            <div class="flex items-center gap-2">
              <span
                class="rounded-full px-2.5 py-1 text-xs font-semibold {product.isActive
                  ? 'bg-green-ok/15 text-green-ok'
                  : 'bg-cn-surface-alt text-text-muted'}"
              >
                {product.isActive
                  ? m.admin_cercle_product_active()
                  : m.admin_cercle_product_inactive()}
              </span>
              <Button
                variant="secondary"
                size="compact"
                type="button"
                onclick={() => void handleToggleActive()}
              >
                {product.isActive
                  ? m.admin_cercle_deactivate_button()
                  : m.admin_cercle_activate_button()}
              </Button>
            </div>
          {/if}
        </div>

        <form
          class="space-y-4"
          onsubmit={(e) => {
            e.preventDefault();
            void handleSave();
          }}
        >
          <div class="grid gap-4 sm:grid-cols-2">
            <Input
              id="cercle-min"
              label={m.admin_cercle_min_label()}
              type="number"
              min="0.01"
              step="0.01"
              bind:value={minEuros}
            />
            <Input
              id="cercle-max"
              label={m.admin_cercle_max_label()}
              type="number"
              min="0.01"
              step="0.01"
              bind:value={maxEuros}
            />
          </div>
          <p class="text-text-muted text-xs">{m.admin_cercle_amount_hint()}</p>
          <!-- A 5 EUR recharge credits the member 5 EUR but pays the association less: the Cercle's
               treasury has to know the gap before setting the bounds. -->
          <PayoutFeeHint grossEuros="" {minEuros} {maxEuros} />

          <div class="space-y-1">
            <label
              class="text-text-main flex cursor-pointer items-center gap-2 text-sm font-semibold"
            >
              <input
                id="cercle-members-only"
                type="checkbox"
                bind:checked={membersOnly}
                class="rounded"
              />
              {m.admin_cercle_members_only_label()}
            </label>
            <p class="text-text-muted text-xs">{m.admin_cercle_members_only_hint()}</p>
          </div>

          <Input
            id="cercle-webhook-url"
            label={m.admin_cercle_webhook_url_label()}
            type="url"
            bind:value={webhookUrl}
            placeholder={m.admin_cercle_webhook_url_placeholder()}
          />

          <div class="space-y-1">
            <Input
              id="cercle-webhook-secret"
              label={m.admin_cercle_webhook_secret_label()}
              type="password"
              autocomplete="off"
              bind:value={webhookSecret}
              placeholder={
                product?.webhookConfigured
                  ? m.admin_cercle_webhook_edit_hint()
                  : m.admin_cercle_webhook_secret_placeholder()
              }
            />
            <p class="text-text-muted text-xs">
              {product?.webhookConfigured
                ? m.admin_cercle_webhook_secret_set()
                : m.admin_cercle_webhook_secret_hint()}
            </p>
          </div>

          <div class="flex items-center gap-3 pt-1">
            <Button type="submit" disabled={saving}>
              {saving
                ? m.admin_cercle_saving()
                : product
                  ? m.common_save_button()
                  : m.admin_cercle_create_button()}
            </Button>
            {#if saved}
              <span class="text-green-ok inline-flex items-center gap-1.5 text-xs font-semibold">
                <CircleCheck size={14} />
                {m.admin_cercle_saved()}
              </span>
            {/if}
          </div>
        </form>
      </div>

      {#if webhookFailures.length > 0}
        <div class="border-cn-border bg-cn-surface space-y-3 rounded-2xl border p-6 shadow-sm">
          <h3 class="text-amber-warn-text flex items-center gap-2 text-sm font-bold">
            <TriangleAlert size={16} />
            {m.admin_cercle_webhook_failures_title({ count: webhookFailures.length })}
          </h3>
          <p class="text-text-muted text-xs">{m.admin_cercle_webhook_failures_hint()}</p>

          {#if retryOutcome}
            <p
              class="rounded-xl border px-3 py-2 text-xs font-semibold {retryOutcome.delivered
                ? 'border-green-ok/30 bg-green-ok/10 text-green-ok'
                : 'border-red-err/30 bg-red-err/10 text-red-err'}"
            >
              {retryOutcome.message}
            </p>
          {/if}

          <ul class="space-y-2">
            {#each webhookFailures as delivery (delivery.id)}
              <li
                class="border-amber-warn/30 bg-amber-warn/10 flex items-center gap-3 rounded-xl border px-4 py-3"
              >
                <div class="min-w-0 flex-1 space-y-0.5">
                  <p class="text-text-main text-xs font-semibold">
                    {memberLabel(delivery)} - {(delivery.amountCents / 100).toFixed(2)} €
                    {#if delivery.productName}
                      <span class="text-text-muted font-normal">· {delivery.productName}</span>
                    {/if}
                  </p>
                  <p class="text-text-muted text-xs">
                    {m.admin_cercle_webhook_attempts({ count: delivery.attemptCount })} ·
                    {delivery.lastAttemptAt ? formatMoment(delivery.lastAttemptAt) : '-'}
                  </p>
                  <!--
                    What happens NEXT without anyone doing anything: a row on the automatic ladder
                    needs no decision, an exhausted one is the only kind that does.
                  -->
                  <p
                    class="text-xs {delivery.nextAttemptAt
                      ? 'text-text-muted'
                      : 'text-amber-warn-text'}"
                  >
                    {delivery.nextAttemptAt
                      ? m.admin_cercle_webhook_next_attempt({
                          moment: formatMoment(delivery.nextAttemptAt),
                        })
                      : m.admin_cercle_webhook_retries_exhausted()}
                  </p>
                  {#if delivery.lastError}
                    <p class="text-red-err text-xs break-all">{delivery.lastError}</p>
                  {/if}
                  <p class="text-text-muted text-xs break-all">{delivery.paymentIntentId}</p>
                </div>
                <div class="flex shrink-0 items-center gap-2">
                  <Button
                    variant="secondary"
                    size="compact"
                    type="button"
                    disabled={retryingDelivery === delivery.id}
                    onclick={() => void handleRetryDelivery(delivery)}
                  >
                    <RefreshCw
                      size={13}
                      class={retryingDelivery === delivery.id ? 'animate-spin' : ''}
                    />
                    {m.common_retry_button()}
                  </Button>
                  <Button
                    variant="bare"
                    type="button"
                    disabled={deletingDelivery === delivery.id}
                    onclick={() => void handleDeleteDelivery(delivery)}
                    title={m.common_delete_button()}
                    class="ui-icon-button border-red-err/30 bg-red-err/10 text-red-err hover:bg-red-err/20 rounded-xl border transition-colors disabled:opacity-50"
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
              </li>
            {/each}
          </ul>
        </div>
      {/if}

      {#if parkedDeliveries.length > 0}
        <div class="border-cn-border bg-cn-surface space-y-3 rounded-2xl border p-6 shadow-sm">
          <h3 class="text-text-main flex items-center gap-2 text-sm font-bold">
            <Hourglass size={16} />
            {m.admin_cercle_parked_title({ count: parkedDeliveries.length })}
          </h3>
          <p class="text-text-muted text-xs">
            {m.admin_cercle_parked_hint({ days: LONG_PARKED_DAYS })}
          </p>
          <ul class="space-y-2">
            {#each parkedDeliveries as delivery (delivery.id)}
              {const days = $derived(parkedAgeDays(delivery, Date.now()))}
              <li class="border-cn-border flex items-center gap-3 rounded-xl border px-4 py-3">
                <div class="min-w-0 flex-1 space-y-0.5">
                  <p class="text-text-main text-xs font-semibold">
                    {memberLabel(delivery)} - {(delivery.amountCents / 100).toFixed(2)} €
                    {#if delivery.productName}
                      <span class="text-text-muted font-normal">· {delivery.productName}</span>
                    {/if}
                  </p>
                  <!-- A wait past the daily report's threshold reads as the report reads it. -->
                  <p
                    class="text-xs {days >= LONG_PARKED_DAYS
                      ? 'text-amber-warn-text'
                      : 'text-text-muted'}"
                  >
                    {m.admin_cercle_parked_age({
                      moment: formatMoment(delivery.createdAt),
                      days,
                    })}
                  </p>
                  <p class="text-text-muted text-xs break-all">{delivery.paymentIntentId}</p>
                </div>
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    {/if}
  </div>
{/if}
