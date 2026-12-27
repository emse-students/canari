<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import Textarea from '$lib/components/ui/Textarea.svelte';
  import { resolve } from '$app/paths';
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { UserPlus } from '@lucide/svelte';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import {
    acceptAssociationRequest,
    listPendingAssociationRequests,
    refuseAssociationRequest,
    type AssociationCreationRequest,
  } from '$lib/associations/api';
  import { requestRefusalText } from '$lib/associations/requestRefusal';

  /**
   * THE DECISION QUEUE OF THE ASSOCIATION CREATION REQUESTS (owner, 2026-12-24): what a BDE's
   * `MANAGE_ASSO` holders (and a platform admin, for a BDE with none) accept or refuse, beside the pending-events queue.
   * A caller the server says decides nothing is sent back to the dashboard, as the agenda queue does.
   */
  let requests = $state<AssociationCreationRequest[]>([]);
  let loading = $state(true);
  let error = $state('');
  let actingId = $state<string | null>(null);
  /** The request whose refusal reason is being typed. */
  let refusing = $state<string | null>(null);
  let reason = $state('');

  async function load() {
    Log.d('assoc-request-queue.load');
    try {
      const res = await listPendingAssociationRequests();
      if (!res.canDecide) {
        void goto(resolve('/dashboard'), { replace: true });
        return;
      }
      requests = res.requests;
    } catch (err) {
      Log.d('assoc-request-queue.load failed', err);
      error = m.assoc_request_loading_error();
      requests = [];
    } finally {
      loading = false;
    }
  }

  onMount(load);

  async function accept(id: string) {
    actingId = id;
    error = '';
    Log.d('assoc-request-queue.accept', { id });
    try {
      await acceptAssociationRequest(id);
      await load();
    } catch (err) {
      Log.d('assoc-request-queue.accept failed', err);
      error = requestRefusalText(err);
    } finally {
      actingId = null;
    }
  }

  async function confirmRefuse(id: string) {
    actingId = id;
    error = '';
    Log.d('assoc-request-queue.refuse', { id, withReason: reason.trim().length > 0 });
    try {
      await refuseAssociationRequest(id, reason);
      refusing = null;
      reason = '';
      await load();
    } catch (err) {
      Log.d('assoc-request-queue.refuse failed', err);
      error = requestRefusalText(err);
    } finally {
      actingId = null;
    }
  }
</script>

{#if error}
  <p class="text-red-err mb-3 text-sm" role="alert" data-testid="assoc-request-queue-error">
    {error}
  </p>
{/if}

{#if loading}
  <div class="flex items-center justify-center py-20">
    <div
      class="border-accent-icon h-8 w-8 animate-spin rounded-full border-4 border-t-transparent"
    ></div>
  </div>
{:else if requests.length === 0}
  <EmptyState
    layout="inline"
    titleLevel="h3"
    icon={UserPlus}
    title={m.admin_assoc_requests_empty()}
    description=""
  />
{:else}
  <ul class="space-y-3" data-testid="assoc-request-queue">
    {#each requests as r (r.id)}
      <li class="border-cn-border bg-cn-surface space-y-2 rounded-2xl border p-4">
        <div>
          <p class="text-text-main font-semibold">{r.name}</p>
          <p class="text-text-muted text-sm">
            {m.admin_assoc_requests_by({ name: r.requesterName })} ·
            {m.assoc_request_for_bde({
              bde: r.bdeName,
            })}
          </p>
          {#if r.description}
            <p class="text-text-main mt-1 text-sm">{r.description}</p>
          {/if}
        </div>
        {#if refusing === r.id}
          <Textarea
            label={m.admin_assoc_requests_reason_label()}
            bind:value={reason}
            placeholder={m.admin_assoc_requests_reason_placeholder()}
            rows={2}
          />
          <div class="flex gap-2">
            <Button
              variant="danger"
              requiresServer
              disabled={actingId === r.id}
              onclick={() => confirmRefuse(r.id)}
            >
              {m.admin_assoc_requests_refuse_confirm()}
            </Button>
            <Button variant="secondary" onclick={() => (refusing = null)}>
              {m.admin_assoc_requests_cancel()}
            </Button>
          </div>
        {:else}
          <div class="flex gap-2">
            <Button requiresServer disabled={actingId === r.id} onclick={() => accept(r.id)}>
              {m.admin_assoc_requests_accept()}
            </Button>
            <Button
              variant="danger-outline"
              disabled={actingId === r.id}
              onclick={() => {
                refusing = r.id;
                reason = '';
              }}
            >
              {m.admin_assoc_requests_refuse()}
            </Button>
          </div>
        {/if}
      </li>
    {/each}
  </ul>
{/if}
