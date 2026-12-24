<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { Log } from '$lib/utils/Log';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import { CARD_GRID } from '$lib/components/layout/cardGrid';
  import AssociationsHeader from '$lib/components/associations/AssociationsHeader.svelte';
  import { onMount } from 'svelte';
  import {
    listAssociationDirectory,
    listMyAssociations,
    type Association,
  } from '$lib/associations/api';
  import { currentUserId, isGlobalAdmin } from '$lib/stores/user';
  import MyMembershipsSection from '$lib/components/associations/MyMembershipsSection.svelte';
  import {
    associationDescriptions,
    groupAssociationsForSelect,
  } from '$lib/associations/selectGroups';
  import AssociationTile from '$lib/components/associations/AssociationTile.svelte';
  import { ChevronDown, Landmark } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';

  let institutions = $state<Association[]>([]);
  let myAssociations = $state<Association[]>([]);
  let loading = $state(true);
  let error = $state('');
  let showArchived = $state(false);
  let isLoggedIn = $derived(!!currentUserId());
  /** D20/D24: only a global admin creates an institution. */
  const canCreate = $derived(isGlobalAdmin());

  // The same directory as /associations and /lists, narrowed by type: a reader sees the
  // institutions whose rules reach their spaces plus those they belong to (D37). A new institution
  // has no rule, so it is listed for its members only until an admin ticks the /admin/spaces grid.
  onMount(async () => {
    try {
      const [all, mine] = await Promise.all([
        listAssociationDirectory('institution'),
        isLoggedIn ? listMyAssociations() : Promise.resolve([]),
      ]);
      institutions = all;
      myAssociations = mine;
    } catch (err) {
      Log.d('institutions.load failed', err);
      error = m.inst_load_error_fallback();
    } finally {
      loading = false;
    }
  });

  /** The small line telling homonyms apart, over everything this page lists (disambiguate.ts). */
  const labels = $derived(associationDescriptions(institutions));
  const myIds = $derived(new Set(myAssociations.map((a) => a.id)));
  const myInstitutions = $derived(groupAssociationsForSelect(myAssociations).institutions);
  const active = $derived(institutions.filter((a) => !a.archived));
  const archived = $derived(institutions.filter((a) => a.archived));
</script>

<PageContainer width="grid">
  <AssociationsHeader
    section="institutions"
    title={m.inst_heading()}
    subtitle={m.inst_subtitle()}
    {canCreate}
  />

  <div class="space-y-8">
    {#if loading}
      <div class="flex items-center justify-center py-20">
        <div
          class="border-accent-icon h-8 w-8 animate-spin rounded-full border-4 border-t-transparent"
        ></div>
      </div>
    {:else if error}
      <div class="bg-red-err/10 border-red-err/30 text-red-err rounded-xl border p-4 text-sm">
        {error}
      </div>
    {:else}
      <MyMembershipsSection
        heading={m.assoc_list_mine_institutions_heading()}
        items={myInstitutions}
        href={(a) => `/associations/${encodeURIComponent(a.slug)}`}
      />

      {#if active.length === 0}
        <EmptyState
          layout="inline"
          titleLevel="h3"
          icon={Landmark}
          title={m.inst_empty_title()}
          description={m.inst_empty_desc()}
          class="border-cn-border bg-cn-surface rounded-2xl border-2 border-dashed"
        />
      {:else}
        <div class={CARD_GRID}>
          {#each active as inst (inst.id)}
            <AssociationTile
              association={inst}
              sublabel={labels.get(inst.id)}
              href="/associations/{encodeURIComponent(inst.slug)}"
              isMember={myIds.has(inst.id)}
            />
          {/each}
        </div>
      {/if}

      {#if archived.length > 0}
        <section>
          <Button
            variant="bare"
            onclick={() => (showArchived = !showArchived)}
            class="text-text-muted hover:text-text-main flex w-full items-center gap-2 text-base font-bold transition-colors"
            aria-expanded={showArchived}
          >
            <ChevronDown
              size={18}
              class="transition-transform {showArchived ? 'rotate-180' : ''}"
            />
            {m.inst_archived_heading({ count: archived.length })}
          </Button>
          {#if showArchived}
            <div class="mt-3 {CARD_GRID}">
              {#each archived as inst (inst.id)}
                <AssociationTile
                  association={inst}
                  sublabel={labels.get(inst.id)}
                  href="/associations/{encodeURIComponent(inst.slug)}"
                />
              {/each}
            </div>
          {/if}
        </section>
      {/if}
    {/if}
  </div>
</PageContainer>
