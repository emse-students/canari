<script lang="ts">
  import { onMount } from 'svelte';
  import { ChevronRight, KeyRound } from '@lucide/svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { ApiRefusalError } from '$lib/utils/apiRefusalError';
  import { Log } from '$lib/utils/Log';
  import { listSchemes, type SchemeRow } from '$lib/vss/anonymousApi';
  import { failureMessage } from '$lib/vss/wording';

  /**
   * THE REPORTING SCHEMES OF THIS ESTATE. Open to anybody, with or without an account; while there is
   * only one, it is the page.
   */
  let schemes = $state<SchemeRow[] | null>(null);
  let failure = $state('');

  async function load(): Promise<void> {
    failure = '';
    try {
      const found = await listSchemes();
      if (found.length === 1) {
        await goto(resolve('/vss/[id]', { id: found[0].id }), { replace: true });
        return;
      }
      schemes = found;
    } catch (e) {
      Log.d('VSS', 'the schemes were not read', e);
      // A closed feature answers 404: there is no scheme here, which is not a failure.
      if (e instanceof ApiRefusalError && e.status === 404) schemes = [];
      else failure = failureMessage(e);
    }
  }

  onMount(() => void load());
</script>

<PageContainer width="reading">
  <PageHeader title={m.vss_title()} backHref="/" />
  {#if failure}
    <div class="border-cn-border bg-cn-surface rounded-2xl border p-6 text-center" role="alert">
      <p class="text-red-err text-sm font-medium">{failure}</p>
      <Button variant="secondary" class="mt-4" onclick={() => void load()}>
        {m.common_retry_button()}
      </Button>
    </div>
  {:else if schemes === null}
    <p class="text-text-muted py-16 text-center text-sm" role="status">{m.common_loading()}</p>
  {:else if schemes.length === 0}
    <EmptyState title={m.vss_none()} titleLevel="p" layout="inline" announce />
  {:else}
    <ul class="space-y-3">
      {#each schemes as scheme (scheme.id)}
        <li>
          <a
            href={resolve('/vss/[id]', { id: scheme.id })}
            class="border-cn-border bg-cn-surface text-text-main flex items-center justify-between gap-3 rounded-2xl border p-5 font-bold"
          >
            {scheme.name}<ChevronRight size={18} class="text-text-muted shrink-0" />
          </a>
        </li>
      {/each}
    </ul>
    <Button variant="secondary" class="mt-6" href={resolve('/vss/follow-up')}>
      <KeyRound size={16} class="mr-1.5" />{m.vss_have_code()}
    </Button>
  {/if}
</PageContainer>
