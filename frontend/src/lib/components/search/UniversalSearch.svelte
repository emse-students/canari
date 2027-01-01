<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  /**
   * THE ONE SEARCH OF THE APP (owner, 2026-11-26), drawn by the `/search` PAGE since 2026-12-08: a
   * field and results grouped by section like LinkedIn's - the top 3 of each with "Tout afficher", a
   * chip per section, and inside Posts the person and association filters of 1.8.2. Where each
   * section answers from, and why a message never leaves the device, is on
   * `docs/wiki/frontend/universal-search.md`.
   *
   * The search's state lives while the page is open: it is built on the first focus, and dropped -
   * the decrypted message index with it - when the page is left (Escape on an empty field, or any
   * navigation: `onDestroy`).
   *
   * KEYBOARD. Enter asks every section at once; Escape clears the words, then leaves the page; the
   * down arrow leaves the field for the first result and the arrows walk the results
   * (`rovingTarget`); "/" or Ctrl/Cmd+K reaches the field (desktop).
   */
  import { onDestroy, untrack, type Snippet, type Component } from 'svelte';
  import {
    Building2,
    PartyPopper,
    ClipboardList,
    Cloud,
    DoorOpen,
    ListFilter,
    LoaderCircle,
    MessageCircle,
    MessageSquareText,
    Newspaper,
    Search,
    Settings,
    Smartphone,
    Users,
    UsersRound,
    X,
  } from '@lucide/svelte';
  import { resolve } from '$app/paths';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import Button from '$lib/components/ui/Button.svelte';
  import SearchRow from './SearchRow.svelte';
  import { isSearchShortcut } from '$lib/search/shortcut';
  import PostSearchFilters from '$lib/components/posts/PostSearchFilters.svelte';
  import CalendarEventDetailModal from '$lib/components/calendar/CalendarEventDetailModal.svelte';
  import SearchHitRow from './SearchHitRow.svelte';
  import { rovingTarget } from '$lib/components/ui/rovingFocus';
  import { createUniversalSearch, type UniversalSearch } from '$lib/search/universalSearch.svelte';
  import { wireUniversalSearch, type UniversalSearchWiring } from '$lib/search/wiring';
  import { postSearchHit } from '$lib/search/providers';
  import {
    clearRecentSearches,
    deleteRecentSearch,
    readRecentSearches,
    recordRecentSearch,
  } from '$lib/search/recentSearches';
  import { currentUserId } from '$lib/stores/user';
  import {
    SEARCH_CHIP_SECTIONS,
    SEARCH_SECTIONS,
    type SearchSectionId,
    type SearchSource,
  } from '$lib/search/types';
  import { onActivated } from '$lib/actions/onActivated';
  import type { PostEntity } from '$lib/posts/api';
  import type { AssociationCalendarFeedEvent } from '$lib/associations/api';

  interface Props {
    /** The field's words, given by the page when it arrives with `?q=`. */
    initialQuery?: string;
    /** Leaves the page: Escape on an empty field. */
    onClose: () => void;
    /** The page's back arrow, drawn left of the field. */
    leading?: Snippet;
    /** Draws one post exactly as the feed does; `onRemoved` drops it from the answer. */
    post: Snippet<[PostEntity, () => void]>;
    /** Builds the sections' sources; the real ones unless a test hands its own. */
    wire?: typeof wireUniversalSearch;
  }

  let { initialQuery = '', onClose, leading, post, wire = wireUniversalSearch }: Props = $props();

  const INPUT_ID = 'universal-search-input';

  const ICONS: Record<SearchSectionId, Component<{ size?: number }>> = {
    people: Users,
    discussions: MessageCircle,
    communities: UsersRound,
    associations: Building2,
    posts: Newspaper,
    comments: MessageSquareText,
    events: PartyPopper,
    rooms: DoorOpen,
    forms: ClipboardList,
    settings: Settings,
  };

  const TITLES: Record<SearchSectionId, () => string> = {
    people: m.search_section_people,
    discussions: m.search_section_discussions,
    communities: m.search_section_communities,
    associations: m.search_section_associations,
    posts: m.search_section_posts,
    comments: m.search_section_comments,
    events: m.search_section_events,
    rooms: m.search_section_rooms,
    forms: m.search_section_forms,
    settings: m.search_section_settings,
  };

  /**
   * The sections whose server counts nothing: they offer "more" while they filled their page, and
   * their button carries no number.
   */
  const UNCOUNTED: ReadonlySet<SearchSectionId> = new Set(['posts', 'comments']);

  /**
   * WHERE A SECTION ANSWERS FROM, SAID UNDER ITS HEADING (charter principle 1 is a promise a reader
   * can check): an icon and a short label that fit one phone line, the whole sentence as the
   * tooltip and as what a screen reader says.
   */
  const SOURCES: Record<SearchSource, { icon: Component<{ size?: number }>; full: () => string }> =
    {
      device: { icon: Smartphone, full: m.search_source_device },
      list: { icon: ListFilter, full: m.search_source_list },
      server: { icon: Cloud, full: m.search_source_server },
    };

  let search = $state<UniversalSearch | null>(null);
  let wiring: UniversalSearchWiring | null = null;
  let words = $state('');
  let openEvent = $state<AssociationCalendarFeedEvent | null>(null);
  let resultsEl = $state<HTMLElement | null>(null);

  /**
   * THE MEMBER'S OWN LAST SEARCHES (owner, 2026-12-09), kept on this device for this account and drawn
   * only while nothing is typed. Nothing else is ever offered there: no trend, no suggestion
   * (charter principles 1 and 3).
   */
  const userId = $derived(currentUserId());
  let recents = $derived(readRecentSearches(userId));

  /** A search was submitted or one of its results opened: remember its words. */
  function remember(asked: string) {
    recents = recordRecentSearch(userId, asked);
  }

  /** A recent search was tapped: it runs now, as if typed and submitted. */
  function runRecent(asked: string) {
    Log.d('SEARCH', 'a recent search is run again');
    words = asked;
    const s = ensureSearch();
    s.setQuery(asked);
    s.submit();
    remember(asked);
  }

  /** A type shortcut: scopes the search to one section, then hands the reader the field. */
  function scopeTo(id: SearchSectionId | null) {
    Log.d('SEARCH', `scope ${id ?? 'all'} chosen`);
    ensureSearch().setFocus(id);
    document.getElementById(INPUT_ID)?.focus();
  }

  /** Nothing typed and nothing asked: the page offers the member's own history and the scopes. */
  const resting = $derived(words.trim().length === 0 && !(search && search.active));

  /** Builds the search on first use: nothing is read before the reader reaches the bar. */
  function ensureSearch(): UniversalSearch {
    if (search) return search;
    Log.d('SEARCH', 'the search opens: its sections are wired');
    wiring = wire({
      onStoreChanged: () => search?.rerunDiscussions(),
      onOpenEvent: (event) => (openEvent = event),
    });
    search = createUniversalSearch({ providers: wiring.providers, posts: wiring.posts });
    return search;
  }

  /** Drops the search and everything it read - the message index first. */
  function closeSearch() {
    Log.d('SEARCH', 'the search closes: what it read is dropped');
    search?.dispose();
    wiring?.close();
    search = null;
    wiring = null;
    words = '';
    onClose();
  }

  onDestroy(() => {
    search?.dispose();
    wiring?.close();
  });

  // `?q=` (the site's declared search URL) arrives once, handed down by the search page.
  // ONLY `initialQuery` IS TRACKED: the run reads the search's state (the sections, the words), and
  // an effect tracking it re-ran at every answer that landed - asking every section again, the
  // server ones included, for as long as the page stayed open.
  $effect(() => {
    const asked = initialQuery;
    if (!asked) return;
    untrack(() => {
      words = asked;
      const s = ensureSearch();
      s.setQuery(asked);
      s.submit();
      remember(asked);
    });
  });

  function onInput(e: Event & { currentTarget: HTMLInputElement }) {
    words = e.currentTarget.value;
    ensureSearch().setQuery(words);
  }

  /**
   * Svelte action: calls `onReach` each time the node ENTERS the viewport. Placed at the end of a
   * focused section, it resumes the section's scan when the reader scrolls to the end ("afficher au
   * fur et a mesure", owner, 2026-12-08). An IntersectionObserver, never a scroll position or a
   * timer; none in this engine is logged and the "Afficher plus" button still works.
   */
  function reachEnd(node: HTMLElement, onReach: () => void) {
    if (typeof IntersectionObserver === 'undefined') {
      console.warn('[SEARCH] no IntersectionObserver - only the "show more" button reads on');
      return {};
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        console.debug('[SEARCH] the end of the section is on screen - reading on');
        onReach();
      }
    });
    io.observe(node);
    return { destroy: () => io.disconnect() };
  }

  function hitElements(): HTMLElement[] {
    return resultsEl ? [...resultsEl.querySelectorAll<HTMLElement>('[data-search-hit]')] : [];
  }

  function onFieldKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      ensureSearch().submit();
      remember(words);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (words) {
        words = '';
        search?.setQuery('');
      } else closeSearch();
    } else if (e.key === 'ArrowDown') {
      const first = hitElements()[0];
      if (first) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  function onResultsKeydown(e: KeyboardEvent) {
    const hits = hitElements();
    const index = hits.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      document.getElementById(INPUT_ID)?.focus();
      return;
    }
    if (e.key === 'ArrowUp' && index === 0) {
      e.preventDefault();
      document.getElementById(INPUT_ID)?.focus();
      return;
    }
    const next = rovingTarget(e.key, index, hits.length);
    if (next < 0 || e.key === 'ArrowLeft' || e.key === 'ArrowRight') return;
    e.preventDefault();
    hits[next].focus();
  }

  /** "/" or Ctrl/Cmd+K reaches the field, unless the reader is typing somewhere else. */
  function onWindowKeydown(e: KeyboardEvent) {
    if (!isSearchShortcut(e)) return;
    e.preventDefault();
    document.getElementById(INPUT_ID)?.focus();
  }

  /** The sections drawn now: the chip's alone, else each one that has or may have something. */
  const shownSections = $derived.by(() => {
    const s = search;
    if (!s) return [];
    if (s.focus) return [s.focus];
    return SEARCH_SECTIONS.filter((id) => {
      const state = id === 'posts' ? s.posts : s.sections[id];
      return (
        state.status === 'loading' ||
        state.status === 'failed' ||
        state.hits.length > 0 ||
        state.partial
      );
    });
  });

  /** Every section asked has answered, and none found anything. */
  const nothingFound = $derived.by(() => {
    const s = search;
    if (!s || !s.active || s.focus) return false;
    const asked = SEARCH_SECTIONS.map((id) => (id === 'posts' ? s.posts : s.sections[id])).filter(
      (state) => state.status !== 'idle'
    );
    return (
      asked.length > 0 &&
      asked.every((st) => st.status === 'done' && st.hits.length === 0 && !st.partial)
    );
  });

  function stateOf(id: SearchSectionId) {
    const s = search!;
    return id === 'posts' ? s.posts : s.sections[id];
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

<!-- ONE FIXED LAYOUT (owner, 2026-12-09, Android keyboard open): the page is a column exactly as tall as
     the screen, so NOTHING above the results ever scrolls. The header (back arrow, field, chips) is the
     column's first row, pinned by being outside the scroller and padded by the top safe-area inset; the
     results are the ONLY scroller, `flex-1 min-h-0`, and stop at the keyboard through
     `--keyboard-layout-inset-bottom` (the Android WebView is covered, not resized; elsewhere the shell
     itself shrinks and the term is 0). The shell's wrapper is `overflow-hidden` on a full-screen place,
     so a page taller than the screen used to be CLIPPED, and focusing the field scrolled the wrapper
     itself, sliding the header under the status bar. `search/page.svelte.test.ts` pins the structure. -->
<div class="flex h-full min-h-0 flex-col" data-search-layout>
  <div
    id="universal-search-header"
    class="z-20 shrink-0 pt-(--safe-area-inset-top,0px)"
    role="search"
  >
    <SearchRow
      placeholder={m.search_placeholder()}
      value={words}
      {leading}
      oninput={onInput}
      onkeydown={onFieldKeydown}
      onfocus={() => ensureSearch()}
      onclear={() => {
        words = '';
        search?.setQuery('');
      }}
      id={INPUT_ID}
      aria-controls="universal-search-results"
      focusOnOpen
    />

    {#if (search && search.active) || resting}
      <div
        class="flex gap-2 overflow-x-auto px-4 pb-2"
        role="group"
        aria-label={m.search_chips_label()}
        data-search-chips
      >
        <Button
          size="compact"
          variant={(search?.focus ?? null) === null ? 'primary' : 'secondary'}
          class="shrink-0 rounded-full"
          aria-pressed={(search?.focus ?? null) === null}
          onclick={() => scopeTo(null)}
        >
          {m.search_chip_all()}
        </Button>
        {#each SEARCH_CHIP_SECTIONS as id (id)}
          <Button
            size="compact"
            variant={search?.focus === id ? 'primary' : 'secondary'}
            class="shrink-0 rounded-full"
            aria-pressed={search?.focus === id}
            data-search-chip={id}
            onclick={() => scopeTo(id)}
          >
            {TITLES[id]()}
          </Button>
        {/each}
      </div>
    {:else if search && words.trim().length > 0}
      <p class="text-text-muted px-5 pb-2 text-xs">{m.search_type_more()}</p>
    {/if}
  </div>

  <div
    class="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-(--safe-area-inset-bottom,0px)"
    data-search-scroll
  >
    {#if resting && recents.length > 0}
      <section class="px-4 pt-2 pb-8" aria-labelledby="search-recents" data-search-recents>
        <header class="mb-1 flex items-baseline justify-between gap-2 px-2">
          <h2 id="search-recents" class="text-text-main text-base font-bold">
            {m.search_recent_title()}
          </h2>
          <Button
            variant="link"
            size="compact"
            data-search-recents-clear
            onclick={() => {
              Log.d('SEARCH', 'recent searches cleared by the member');
              clearRecentSearches(userId);
              recents = [];
            }}
          >
            {m.search_recent_clear_all()}
          </Button>
        </header>
        <ul>
          {#each recents as asked (asked)}
            <li class="flex items-center gap-1">
              <Button
                variant="bare"
                class="tap-target text-text-main flex min-w-0 flex-1 items-center gap-3 px-2 py-2 text-left text-sm"
                data-search-recent
                onclick={() => runRecent(asked)}
              >
                <Search size={16} class="text-text-muted shrink-0" />
                <span class="truncate">{asked}</span>
              </Button>
              <Button
                variant="bare"
                class="tap-target text-text-muted hover:text-text-main shrink-0"
                aria-label={m.search_recent_remove({ query: asked })}
                data-search-recent-remove
                onclick={() => (recents = deleteRecentSearch(userId, asked))}
              >
                <X size={16} />
              </Button>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    {#if search && search.active}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <section
        id="universal-search-results"
        bind:this={resultsEl}
        aria-label={m.search_results_label()}
        aria-live="polite"
        aria-busy={shownSections.some((id) => {
          const st = stateOf(id);
          return st.status === 'loading' || st.partial;
        })}
        class="space-y-4 px-4 pt-2 pb-8"
        onkeydown={onResultsKeydown}
      >
        {#if nothingFound}
          <p class="text-text-muted py-12 text-center text-sm">
            {m.search_no_results({ query: search.query.trim() })}
          </p>
        {/if}
        {#each shownSections as id (id)}
          {const state = $derived(stateOf(id))}
          {const Icon = $derived(ICONS[id])}
          {const source = $derived(SOURCES[search.sourceOf(id)])}
          {const SourceIcon = $derived(source.icon)}
          <section
            aria-labelledby="search-section-{id}"
            class="bg-cn-surface rounded-2xl p-3"
            data-search-section={id}
          >
            <header class="mb-1 flex items-baseline justify-between gap-2 px-2">
              <h2 id="search-section-{id}" class="text-text-main shrink-0 text-base font-bold">
                {TITLES[id]()}
              </h2>
              <span
                class="text-text-muted text-2xs inline-flex shrink-0 items-center"
                role="img"
                data-search-source={search.sourceOf(id)}
                aria-label={source.full()}
                title={source.full()}
              >
                <SourceIcon size={12} />
              </span>
            </header>

            {#if id === 'posts' && search.focus === 'posts'}
              <div class="px-2 pb-2">
                <PostSearchFilters
                  author={search.author}
                  association={search.association}
                  onAuthor={(pick) => search?.setAuthor(pick)}
                  onAssociation={(pick) => search?.setAssociation(pick)}
                />
              </div>
            {/if}

            {#if state.status === 'loading' && state.hits.length === 0 && !state.partial}
              <ul class="space-y-1" aria-hidden="true" data-search-skeleton>
                {#each [0, 1] as i (i)}
                  <li class="flex items-center gap-3 px-2 py-2">
                    <div
                      class="bg-cn-surface-alt h-10 w-10 shrink-0 animate-pulse rounded-full"
                    ></div>
                    <div class="bg-cn-surface-alt h-3.5 w-1/2 animate-pulse rounded-full"></div>
                  </li>
                {/each}
              </ul>
            {:else if state.status === 'failed'}
              <p class="text-red-err px-2 py-2 text-sm" role="alert">{m.search_section_failed()}</p>
            {:else if state.hits.length === 0 && !state.partial}
              <p class="text-text-muted px-2 py-2 text-sm">{m.search_section_empty()}</p>
            {:else if id === 'posts' && search.focus === null}
              <!-- The overview draws a post as a row like every other section; the chip, the feed's card. -->
              <ul class="space-y-0.5">
                {#each search.posts.hits as p (p.id)}
                  <SearchHitRow
                    hit={postSearchHit(p, search.query)}
                    icon={Icon}
                    onFollowed={() => remember(search?.query ?? '')}
                  />
                {/each}
              </ul>
            {:else if id === 'posts'}
              <div class="space-y-5">
                {#each search.posts.hits as p (p.id)}
                  <!-- A click anywhere on a feed card is opening a result: the search is remembered. -->
                  <div {@attach fromAction(onActivated, () => () => remember(search?.query ?? ''))}>
                    {@render post(p, () => search?.removePost(p.id))}
                  </div>
                {/each}
              </div>
            {:else}
              <ul class="space-y-0.5">
                {#each search.sections[id].hits as hit (hit.key)}
                  <SearchHitRow
                    {hit}
                    icon={Icon}
                    onFollowed={() => remember(search?.query ?? '')}
                  />
                {/each}
              </ul>
            {/if}
            {#if state.partial}
              <p
                class="text-text-muted flex items-center gap-2 px-2 py-1 text-xs"
                data-search-partial
              >
                <span
                  class="inline-flex animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                >
                  <LoaderCircle size={12} />
                </span>
                {m.search_discussions_reading()}
              </p>
            {/if}

            {#if id === 'discussions' && state.complete && !state.partial && state.hits.length > 0}
              <p class="text-text-muted px-2 py-1 text-xs" data-search-complete>
                {m.search_discussions_all_read()}
              </p>
            {/if}

            {#if
              search.focus === null &&
              (state.total > state.hits.length ||
                state.more ||
                (UNCOUNTED.has(id) && state.hits.length >= state.limit))
            }
              <div class="mt-1 px-2">
                <Button
                  variant="link"
                  size="compact"
                  data-search-show-all={id}
                  onclick={() => search?.setFocus(id)}
                >
                  {UNCOUNTED.has(id) || state.more
                    ? m.search_show_all()
                    : m.search_show_all_count({ count: state.total })}
                </Button>
              </div>
            {:else if
              search.focus === id &&
              (state.total > state.hits.length ||
                state.more ||
                (UNCOUNTED.has(id) && state.hits.length >= state.limit))
            }
              <div class="mt-1 px-2">
                <Button variant="secondary" size="compact" onclick={() => search?.showMore(id)}>
                  {m.search_show_more()}
                </Button>
              </div>
              <div
                data-search-end
                {@attach fromAction(reachEnd, () => () => search?.showMore(id))}
              ></div>
            {/if}
            {#if id === 'people' && search.focus === 'people'}
              <div class="mt-1 px-2">
                <Button
                  variant="link"
                  size="compact"
                  href={resolve(`/directory?q=${encodeURIComponent(search.query.trim())}`)}
                >
                  {m.search_directory_refine()}
                </Button>
              </div>
            {/if}
          </section>
        {/each}
      </section>
    {/if}
  </div>
</div>

<CalendarEventDetailModal
  open={openEvent !== null}
  event={openEvent}
  onClose={() => (openEvent = null)}
/>
