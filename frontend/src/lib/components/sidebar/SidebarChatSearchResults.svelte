<script lang="ts">
  /**
   * THE RESULTS OF THE CHAT LIST'S FILTER FIELD, drawn in place of the conversation tiles while
   * words are typed: conversation names first, then message contents (the order the shared
   * Discussions provider answers in), then the members with no conversation yet ("Personnes"). A row is the universal search's own `SearchHitRow`.
   */
  import { MessageSquare, Search, User } from '@lucide/svelte';
  import { resolve } from '$app/paths';
  import { m } from '$lib/paraglide/messages';
  import SearchHitRow from '$lib/components/search/SearchHitRow.svelte';
  import type { ChatListSearch } from '$lib/search/chatListSearch.svelte';

  interface Props {
    search: ChatListSearch;
    /** Called once a result was followed (the drawer closes behind it). */
    onFollowed?: () => void;
  }

  let { search, onFollowed }: Props = $props();
</script>

<!-- Opaque panel: the Discussions list never shows through the results (owner, 2026-12-09). -->
<div data-chat-search-results class="bg-cn-surface">
  {#if search.failed}
    <p class="text-text-muted px-4 py-8 text-center text-sm">{m.search_section_failed()}</p>
  {:else if
    search.hits.length === 0 &&
    search.people.length === 0 &&
    !search.partial &&
    !search.peopleLoading
  }
    <p class="text-text-muted px-4 py-8 text-center text-sm font-medium">
      {m.search_no_results({ query: search.query.trim() })}
    </p>
  {:else}
    <ul class="flex flex-col gap-0.5">
      {#each search.hits as hit (hit.key)}
        <SearchHitRow {hit} icon={MessageSquare} {onFollowed} tile />
      {/each}
    </ul>
    {#if search.partial}
      <p class="text-text-muted px-4 py-3 text-center text-xs" aria-live="polite">
        {m.search_discussions_reading()}
      </p>
    {/if}
  {/if}
  {#if search.people.length > 0 && !search.failed}
    <!-- Members with no conversation yet: a tap starts the direct conversation (owner, 2026-12-09). -->
    <section data-chat-search-people aria-label={m.search_section_people()}>
      <h3 class="text-text-muted px-3 pt-3 pb-1 text-xs font-semibold">
        {m.search_section_people()}
      </h3>
      <ul class="flex flex-col gap-0.5">
        {#each search.people as hit (hit.key)}
          <SearchHitRow {hit} icon={User} {onFollowed} tile />
        {/each}
      </ul>
    </section>
  {/if}
  <!-- The last row of every answer, even an empty one: the same words in the whole app. -->
  <a
    href={resolve(`/search?q=${encodeURIComponent(search.query.trim())}`)}
    onclick={() => onFollowed?.()}
    class="hover:bg-cn-surface-alt text-text-main mt-1 flex h-18 min-w-0 items-center gap-3 rounded-2xl px-3 text-sm font-semibold"
    data-chat-search-everywhere
  >
    <span
      class="bg-cn-surface-alt flex h-14 w-14 shrink-0 items-center justify-center rounded-full"
    >
      <Search size={18} />
    </span>
    <span class="text-fade min-w-0">
      {m.chat_list_search_everywhere({ query: search.query.trim() })}
    </span>
  </a>
</div>
