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
    holdsBdeFlag,
    AssociationPermissionFlag,
    type Association,
  } from '$lib/associations/api';
  import { buildCampaignShelves } from '$lib/associations/listShelves';
  import { currentUserId, isGlobalAdmin } from '$lib/stores/user';
  import MyMembershipsSection from '$lib/components/associations/MyMembershipsSection.svelte';
  import {
    associationDescriptions,
    groupAssociationsForSelect,
  } from '$lib/associations/selectGroups';
  import AssociationTile from '$lib/components/associations/AssociationTile.svelte';
  import { ChevronDown, ClipboardList } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';

  let lists = $state<Association[]>([]);
  let myAssociations = $state<Association[]>([]);
  let loading = $state(true);
  let error = $state('');
  let showArchived = $state(false);
  let isLoggedIn = $derived(!!currentUserId());

  onMount(async () => {
    try {
      const [all, mine] = await Promise.all([
        listAssociationDirectory('list'),
        isLoggedIn ? listMyAssociations() : Promise.resolve([]),
      ]);
      lists = all;
      myAssociations = mine;
    } catch (err) {
      Log.d('lists.load failed', err);
      error = m.list_load_error_fallback();
    } finally {
      loading = false;
    }
  });

  /** The small line telling homonyms apart, over everything this page lists (disambiguate.ts). */
  const labels = $derived(associationDescriptions(lists));
  const myIds = $derived(new Set(myAssociations.map((a) => a.id)));
  const myLists = $derived(groupAssociationsForSelect(myAssociations).lists);
  const activeLists = $derived(lists.filter((a) => !a.archived));
  const archivedLists = $derived(lists.filter((a) => a.archived));

  /**
   * Active lists as per-campaign-year "shelves". Pure page sections (no accordion) so the whole
   * directory reads like trophy shelves. ONE grid per year, with the lists of an association next
   * to one another because they are SORTED that way and not because a sub-section boxes them in -
   * the ordering, and what a second grouping level cost, are in `listShelves.ts`, where it is
   * also tested.
   */
  const shelves = $derived(buildCampaignShelves(activeLists));

  /** Lists are created by global admins or BDE members holding MANAGE_ASSO. */
  const canCreate = $derived(
    isGlobalAdmin() || holdsBdeFlag(myAssociations, AssociationPermissionFlag.MANAGE_ASSO)
  );
</script>

<PageContainer width="grid">
  <AssociationsHeader
    section="lists"
    title={m.list_heading()}
    subtitle={m.list_subtitle()}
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
        heading={m.assoc_list_mine_lists_heading()}
        items={myLists}
        href={(a) => `/lists/${encodeURIComponent(a.slug)}`}
      />

      {#if activeLists.length === 0}
        <EmptyState
          layout="inline"
          titleLevel="h3"
          icon={ClipboardList}
          title={m.list_empty_title()}
          description={m.list_empty_desc()}
          class="border-cn-border bg-cn-surface rounded-2xl border-2 border-dashed"
        />
      {:else}
        {#each shelves as shelf (shelf.year)}
          <section class="space-y-3">
            <h2 class="text-text-muted flex items-center gap-3 text-sm font-bold">
              <span class="whitespace-nowrap">
                {shelf.year === 0
                  ? m.list_misc_heading()
                  : m.list_campaigns_heading({ year: shelf.year })}
              </span>
              <span class="bg-cn-border h-px flex-1"></span>
            </h2>
            <div class={CARD_GRID}>
              {#each shelf.items as list (list.id)}
                <AssociationTile
                  association={list}
                  sublabel={labels.get(list.id)}
                  href="/lists/{list.slug}"
                  isMember={myIds.has(list.id)}
                />
              {/each}
            </div>
          </section>
        {/each}
      {/if}

      <!-- Archived lists (collapsed by default) -->
      {#if archivedLists.length > 0}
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
            {m.list_archived_heading({ count: archivedLists.length })}
          </Button>
          {#if showArchived}
            <div class="mt-3 {CARD_GRID}">
              {#each archivedLists as list (list.id)}
                <AssociationTile
                  association={list}
                  sublabel={labels.get(list.id)}
                  href="/lists/{list.slug}"
                />
              {/each}
            </div>
          {/if}
        </section>
      {/if}
    {/if}
  </div>
</PageContainer>
