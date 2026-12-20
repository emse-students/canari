<script lang="ts">
  import { onMount } from 'svelte';
  import { ChevronRight, FileText, RefreshCw, Users } from '@lucide/svelte';
  import { page } from '$app/state';
  import { resolve } from '$app/paths';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { Log } from '$lib/utils/Log';
  import { Desk, referentSession, Team } from '$lib/vss/referent/space.svelte';
  import type { DossierRow } from '$lib/vss/referent/api';

  /** The short state of a dossier as the server's column says it: a badge, never a decision. */
  function stateLabel(state: NonNullable<DossierRow['state']>): string {
    switch (state) {
      case 'received':
        return m.vss_state_short_received();
      case 'taken':
        return m.vss_state_short_taken();
      case 'closed':
        return m.vss_state_short_closed();
      case 'withdrawn':
        return m.vss_state_short_withdrawn();
    }
  }
  import { spaceFailure } from '$lib/vss/referent/wording';

  /**
   * ONE SCHEME: its dossiers. Opening it does the work its logs owe from this phone - a new key where a
   * referent left, the past handed to a newcomer - before the list is drawn (`Desk.walk`).
   */
  const id = $derived(page.params.id ?? '');
  const team = $derived(new Team(id));
  const desk = $derived(new Desk(team));

  type Stage = 'loading' | 'walking' | 'ready' | 'outside' | 'removed';
  let stage = $state<Stage>('loading');
  let failure = $state('');

  /** Whether this phone was ever admitted: one that was and is no longer in post was removed. */
  const wasAdmitted = $derived(
    team.view?.journal.some(
      (line) =>
        line.void === null &&
        line.action !== null &&
        'device' in line.action &&
        line.action.device === team.view?.me.device
    ) ?? false
  );

  async function load(): Promise<void> {
    failure = '';
    stage = 'loading';
    try {
      await team.sync();
      if (!team.inPost) {
        stage = wasAdmitted ? 'removed' : 'outside';
        return;
      }
      stage = 'walking';
      await desk.walk();
      stage = 'ready';
    } catch (e) {
      Log.d('VSS', 'the scheme was not read', e);
      failure = spaceFailure(e);
      stage = 'ready';
    }
  }

  /** The role ended: this phone forgets the key and what it held. */
  async function wipe(): Promise<void> {
    const account = referentSession.account;
    if (!account) return;
    if (!(await showConfirm(m.vss_ref_removed_confirm(), { danger: true }))) return;
    await referentSession.wipe(account);
  }

  onMount(() => void load());
</script>

<PageContainer width="reading">
  <PageHeader title={team.view?.name ?? m.vss_ref_title()} backHref="/vss/referents" />
  <div class="space-y-4">
    {#if team.view?.demonstration}
      <p class="bg-amber-warn/15 text-amber-warn-text rounded-2xl p-4 text-sm" role="note">
        {m.vss_ref_demonstration()}
      </p>
    {/if}
    {#if team.lost}
      <p class="text-red-err text-sm" role="alert">{m.vss_ref_server_lost()}</p>
    {/if}
    {#if failure}
      <p class="text-red-err text-sm" role="alert">{failure}</p>
      <Button variant="secondary" onclick={() => void load()}>
        <RefreshCw size={16} class="mr-1.5" />{m.common_retry_button()}
      </Button>
    {/if}

    {#if stage === 'loading'}
      <p class="text-text-muted py-16 text-center text-sm" role="status">{m.common_loading()}</p>
    {:else if stage === 'outside'}
      <p class="text-text-main text-sm">{m.vss_ref_not_yet()}</p>
      <Button variant="secondary" onclick={() => void load()}>
        <RefreshCw size={16} class="mr-1.5" />{m.common_retry_button()}
      </Button>
    {:else if stage === 'removed'}
      <p class="text-text-main text-sm">{m.vss_ref_removed()}</p>
      <Button variant="danger-outline" onclick={() => void wipe()}>{m.vss_ref_wipe()}</Button>
    {:else}
      <nav class="grid grid-cols-2 gap-3">
        <Button variant="secondary" href={resolve('/vss/referents/[id]/team', { id })}>
          <Users size={16} class="mr-1.5" />{m.vss_ref_team()}
        </Button>
        <Button variant="secondary" href={resolve('/vss/referents/[id]/document', { id })}>
          <FileText size={16} class="mr-1.5" />{m.vss_ref_document()}
        </Button>
      </nav>
      {#if team.view && !team.view.form}
        <p class="bg-amber-warn/15 text-amber-warn-text rounded-2xl p-4 text-sm" role="note">
          {m.vss_ref_no_document()}
        </p>
      {/if}
      {#if stage === 'walking'}
        <p class="text-text-muted text-sm" role="status">{m.vss_ref_walking()}</p>
      {/if}
      {#if desk.owing > 0}
        <p class="text-amber-warn-text text-sm" role="status">
          {m.vss_ref_owing({ count: desk.owing })}
        </p>
      {/if}
      {#if desk.rows.length === 0 && stage === 'ready'}
        <EmptyState title={m.vss_ref_no_dossier()} titleLevel="p" layout="inline" announce />
      {:else}
        <ul class="space-y-3" aria-label={m.vss_ref_dossiers()}>
          {#each desk.rows as row (row.id)}
            <li>
              <a
                href={resolve('/vss/referents/[id]/dossiers/[dossier]', { id, dossier: row.id })}
                class="border-cn-border bg-cn-surface text-text-main flex items-center justify-between gap-3 rounded-2xl border p-5"
              >
                <span>
                  <span class="block font-bold">{m.vss_ref_dossier_week({ week: row.week })}</span>
                  <span class="text-text-muted text-xs">
                    {m.vss_ref_dossier_entries({ count: row.length })}
                    {#if row.state}
                      · {m.vss_ref_state_filter({ state: stateLabel(row.state) })}
                    {/if}
                  </span>
                </span>
                <ChevronRight size={18} class="text-text-muted shrink-0" />
              </a>
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  </div>
</PageContainer>
