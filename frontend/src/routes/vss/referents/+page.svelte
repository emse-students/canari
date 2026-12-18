<script lang="ts">
  import { onMount } from 'svelte';
  import { ChevronRight, ScanLine } from '@lucide/svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { Log } from '$lib/utils/Log';
  import { resolveUserDisplayName } from '$lib/utils/users/displayName';
  import { dispositifHex } from '$lib/vss/engine';
  import { appendTeamEntry, listMySchemes, type MyScheme } from '$lib/vss/referent/api';
  import { writeGenesis } from '$lib/vss/referent/native';
  import { spaceFailure } from '$lib/vss/referent/wording';

  /**
   * THE SCHEMES THIS ACCOUNT SERVES, and those an administrator created naming it root: the root opens
   * one by signing its first entry from this phone.
   */
  let schemes = $state<MyScheme[] | null>(null);
  let failure = $state('');
  let opening = $state<string | null>(null);

  async function load(): Promise<void> {
    failure = '';
    try {
      schemes = await listMySchemes();
    } catch (e) {
      Log.d('VSS', 'the schemes served were not read', e);
      failure = spaceFailure(e);
    }
  }

  /** The root signs the first entry: the scheme exists from then on, with this phone in it. */
  async function openScheme(scheme: MyScheme): Promise<void> {
    // Everything the genesis signs is shown before it is signed: the server proposed all of it.
    const creator =
      (await resolveUserDisplayName(scheme.creator).catch(() => null)) ??
      m.vss_referent_unnamed({ ref: scheme.creator.slice(0, 6) });
    const message = m.vss_ref_open_confirm({
      name: scheme.name,
      mode: scheme.demonstration ? m.vss_ref_open_demonstration() : m.vss_ref_open_real(),
      creator,
    });
    const sure = await showConfirm(message, {
      confirmLabel: m.vss_ref_open_action(),
    });
    if (!sure) return;
    opening = scheme.id;
    failure = '';
    try {
      const entry = await writeGenesis(
        dispositifHex(scheme.id),
        scheme.name,
        scheme.demonstration,
        scheme.creator
      );
      await appendTeamEntry(scheme.id, entry);
      await goto(resolve('/vss/referents/[id]', { id: scheme.id }));
    } catch (e) {
      Log.d('VSS', 'the scheme was not opened', e);
      failure = spaceFailure(e);
      await load();
    } finally {
      opening = null;
    }
  }

  onMount(() => void load());
</script>

<PageContainer width="reading">
  <PageHeader title={m.vss_ref_title()} backHref="/" />
  {#if failure}<p class="text-red-err mb-4 text-sm" role="alert">{failure}</p>{/if}
  {#if schemes === null}
    {#if !failure}
      <p class="text-text-muted py-16 text-center text-sm" role="status">{m.common_loading()}</p>
    {/if}
  {:else if schemes.length === 0}
    <EmptyState title={m.vss_ref_none()} titleLevel="p" layout="inline" announce />
  {:else}
    <ul class="space-y-3">
      {#each schemes as scheme (scheme.id)}
        <li>
          {#if scheme.opened}
            <a
              href={resolve('/vss/referents/[id]', { id: scheme.id })}
              class="border-cn-border bg-cn-surface text-text-main flex items-center justify-between gap-3 rounded-2xl border p-5 font-bold"
            >
              {scheme.name}<ChevronRight size={18} class="text-text-muted shrink-0" />
            </a>
          {:else}
            <div class="border-cn-border bg-cn-surface space-y-3 rounded-2xl border p-5">
              <p class="text-text-main font-bold">{scheme.name}</p>
              <p class="text-text-muted text-sm">{m.vss_ref_waiting_root()}</p>
              <Button loading={opening === scheme.id} onclick={() => void openScheme(scheme)}>
                {m.vss_ref_open_action()}
              </Button>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
  <Button variant="secondary" class="mt-6" href={resolve('/vss/referents/join')}>
    <ScanLine size={16} class="mr-1.5" />{m.vss_ref_join()}
  </Button>
</PageContainer>
