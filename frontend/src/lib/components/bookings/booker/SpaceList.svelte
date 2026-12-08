<script lang="ts">
  import { CalendarClock, ChevronRight, Search } from '@lucide/svelte';
  import SpacePoster from '$lib/components/bookings/SpacePoster.svelte';
  import { controlClass } from '$lib/components/ui/controlClasses';
  import type { ListedSpace } from '$lib/bookings/api';
  import { resourcesLabel } from '$lib/bookings/bookingRow';
  import { groupSpaces } from '$lib/bookings/groupSpaces';
  import { listAssociations } from '$lib/associations/api';
  import AssociationAvatar from '$lib/components/shared/AssociationAvatar.svelte';
  import { spaceHref } from '$lib/bookings/routes';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  /**
   * THE SPACES ONE MAY BOOK (D16, D45): ONE card PER OWNING ENTITY (owner, 2026-12-08), each a header (logo or initials + name) over
   * divider-separated rows, as the mockup draws it.
   * Each row is a 48px tile - the poster when the space has one (decrypted only when near the
   * viewport, `SpacePoster cover`), the calendar glyph in the same box otherwise - then the name and
   * a muted "N resources" line from two columns (one says nothing, D44; the entity is the header's), then a chevron. The
   * whole row is one real link. A search narrows every section and hides the emptied ones, once the list is long enough to need one.
   */
  interface Props {
    spaces: ListedSpace[];
    /** Names the list for assistive technology. */
    label: string;
  }

  let { spaces, label }: Props = $props();

  /** Under this many spaces a search is more furniture than help. */
  const SEARCH_FROM = 4;

  let query = $state('');
  /** Association id -> logo URL, from the cached directory; empty (initials) until it arrives. */
  let logos = $state<Record<string, string | null>>({});

  $effect(() => {
    let cancelled = false;
    listAssociations()
      .then((all) => {
        if (!cancelled) logos = Object.fromEntries(all.map((a) => [a.id, a.logoUrl]));
      })
      .catch((err) =>
        Log.w('BOOKINGS', 'SpaceList: logo directory unavailable, initials kept', err)
      );
    return () => {
      cancelled = true;
    };
  });

  const groups = $derived(groupSpaces(spaces, query));
</script>

<div class="space-y-3">
  {#if spaces.length >= SEARCH_FROM}
    <div class="relative">
      <Search
        size={16}
        class="text-text-muted pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2"
        aria-hidden="true"
      />
      <input
        type="search"
        bind:value={query}
        placeholder={m.bookings_spaces_search_placeholder()}
        aria-label={m.bookings_spaces_search_placeholder()}
        class="{controlClass(false, 'compact')} pl-10"
      />
    </div>
  {/if}
  {#if groups.length === 0}
    <p class="text-text-muted py-4 text-center text-sm">{m.bookings_spaces_no_match()}</p>
  {:else}
    <div role="group" aria-label={label} class="space-y-4">
      {#each groups as group (group.key)}
        <section
          data-space-group={group.key}
          aria-labelledby="space-group-{group.key}"
          class="space-y-2"
        >
          <h3
            id="space-group-{group.key}"
            class="text-text-muted flex items-center gap-2 px-1 text-sm font-semibold"
          >
            {#if group.name}
              <AssociationAvatar
                id={group.key}
                name={group.name}
                logoUrl={logos[group.key] ?? null}
                size="sm"
              />
              <span class="truncate">{group.name}</span>
            {:else}
              <CalendarClock size={16} aria-hidden="true" />
              <span class="truncate">{m.bookings_spaces_group_personal()}</span>
            {/if}
          </h3>
          <ul
            class="border-cn-border bg-cn-surface divide-cn-border divide-y overflow-hidden rounded-2xl border shadow-sm"
          >
            {#each group.spaces as space (space.id)}
              <li>
                <a
                  href={spaceHref(space.id)}
                  data-hub-row={space.id}
                  class="text-text-main hover:bg-cn-border/20 flex items-center gap-3 p-4 transition-colors"
                >
                  <div
                    class="bg-accent/15 text-text-muted relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl"
                  >
                    {#if space.poster}
                      <SpacePoster poster={space.poster} alt="" cover />
                    {:else}
                      <CalendarClock size={22} aria-hidden="true" />
                    {/if}
                  </div>
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-base font-semibold">{space.name}</p>
                    {#if resourcesLabel(space.resourceCount)}
                      <p class="text-text-muted truncate text-sm">
                        {resourcesLabel(space.resourceCount)}
                      </p>
                    {/if}
                  </div>
                  <ChevronRight size={18} class="text-text-muted shrink-0" aria-hidden="true" />
                </a>
              </li>
            {/each}
          </ul>
        </section>
      {/each}
    </div>
  {/if}
</div>
