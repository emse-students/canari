<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import { CARD_GRID } from '$lib/components/layout/cardGrid';
  import AssociationsHeader from '$lib/components/associations/AssociationsHeader.svelte';
  import { onMount } from 'svelte';
  import { resolve } from '$app/paths';
  import {
    readAssociationDirectoryCopied,
    readMyAssociationsCopied,
  } from '$lib/associations/associationsCopy';
  import SavedCopyNotice from '$lib/components/layout/SavedCopyNotice.svelte';
  import { AssociationPermissionFlag, holdsBdeFlag, type Association } from '$lib/associations/api';
  import { currentUserId, isGlobalAdmin } from '$lib/stores/user';
  import MyMembershipsSection from '$lib/components/associations/MyMembershipsSection.svelte';
  import AssociationTile from '$lib/components/associations/AssociationTile.svelte';
  import {
    associationDescriptions,
    groupAssociationsForSelect,
  } from '$lib/associations/selectGroups';
  import { ChevronDown, House } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';

  let associations = $state<Association[]>([]);
  let myAssociations = $state<Association[]>([]);
  let loading = $state(true);
  /** True while a list drawn is the device's saved copy (the server was unreachable). */
  let fromCopy = $state(false);
  let error = $state('');
  let showArchived = $state(false);
  let isLoggedIn = $derived(!!currentUserId());
  /** Associations are created by global admins or BDE members holding MANAGE_ASSO. */
  const canCreate = $derived(
    isGlobalAdmin() || holdsBdeFlag(myAssociations, AssociationPermissionFlag.MANAGE_ASSO)
  );

  onMount(async () => {
    try {
      // Institutions and lists have their own tab (/institutions, /lists), each with its own "Mes ...".
      const [all, mine] = await Promise.all([
        readAssociationDirectoryCopied(),
        isLoggedIn
          ? readMyAssociationsCopied()
          : Promise.resolve({ value: [] as Association[], fromCopy: false }),
      ]);
      associations = all.value;
      myAssociations = mine.value;
      fromCopy = all.fromCopy || mine.fromCopy;
    } catch (err) {
      error = m.assoc_list_load_error_fallback();
    } finally {
      loading = false;
    }
  });

  /** The small line telling homonyms apart, over everything this page lists (disambiguate.ts). */
  const labels = $derived(associationDescriptions(associations));
  const myIds = $derived(new Set(myAssociations.map((a) => a.id)));
  /** Only the reader's associations: institutions and lists have their own tab's "Mes ..." block. */
  const myAssos = $derived(groupAssociationsForSelect(myAssociations).assos);
  const activeAssociations = $derived(associations.filter((a) => !a.archived));
  const archivedAssociations = $derived(associations.filter((a) => a.archived));
</script>

<PageContainer width="grid">
  <AssociationsHeader
    section="associations"
    title={m.assoc_list_heading()}
    subtitle={m.assoc_list_subtitle()}
    {canCreate}
  />

  {#if isLoggedIn && !canCreate}
    <!-- Any signed-in student may ASK for an association; the BDE of their space decides. -->
    <p class="mb-4">
      <a
        href={resolve('/associations/request')}
        class="text-accent-icon text-sm font-semibold"
        data-testid="assoc-request-cta"
      >
        {m.assoc_request_cta()}
      </a>
    </p>
  {/if}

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
      {#if fromCopy}
        <SavedCopyNotice />
      {/if}
      <MyMembershipsSection
        heading={m.assoc_list_mine_heading()}
        items={myAssos}
        href={(a) => `/associations/${encodeURIComponent(a.slug)}`}
      />

      <!-- All associations -->
      <section>
        <h2 class="text-text-main mb-3 text-base font-bold">{m.assoc_list_all_heading()}</h2>
        {#if activeAssociations.length === 0}
          <EmptyState
            layout="inline"
            titleLevel="h3"
            icon={House}
            title={m.assoc_list_empty_title()}
            description={m.assoc_list_empty_desc()}
            class="border-cn-border bg-cn-surface rounded-2xl border-2 border-dashed"
          />
        {:else}
          <div class={CARD_GRID}>
            {#each activeAssociations as asso (asso.id)}
              <AssociationTile
                association={asso}
                sublabel={labels.get(asso.id)}
                href="/associations/{asso.slug}"
                isMember={myIds.has(asso.id)}
              />
            {/each}
          </div>
        {/if}
      </section>

      <!-- Archived associations (collapsed by default) -->
      {#if archivedAssociations.length > 0}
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
            {m.assoc_list_archived_heading({ count: archivedAssociations.length })}
          </Button>
          {#if showArchived}
            <div class="mt-3 {CARD_GRID}">
              {#each archivedAssociations as asso (asso.id)}
                <AssociationTile
                  association={asso}
                  sublabel={labels.get(asso.id)}
                  href="/associations/{asso.slug}"
                />
              {/each}
            </div>
          {/if}
        </section>
      {/if}
    {/if}
  </div>
</PageContainer>
