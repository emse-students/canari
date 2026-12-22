<script lang="ts">
  /**
   * THE MEMBER DIRECTORY, OPEN TO EVERY SIGNED-IN MEMBER (owner, 2026-11-13), drawn like Google
   * Contacts (owner, 2026-12-08).
   *
   * One search field, a view toggle, ONE row of filter chips (each opens its small menu), and the
   * people: an A-Z LIST with letter sections and a side letter bar, or a GRID of photo cards, the
   * choice remembered per account. A tap on a person opens the contact card. Before any search the
   * reader's own class shows (the same query anyone may make). The server's answer does not depend on
   * who asks beyond the review-cohort rule it already applies; this page only draws it
   * (docs/wiki/profiles-and-access.md, D18).
   *
   * EVERY PAGE IS ASKED IN A-Z ORDER (`sort=name`, even with a name query), so letter sections and
   * paging agree; a letter not loaded yet is reached by loading on until it appears or is passed
   * (`grouping.ts`).
   *
   * THE NAME FILTERS WHILE TYPING (owner, 2026-12-15): a search leaves once the typing pauses
   * (`SERVER_PACE_MS`, `lib/search/pacing.ts`, shared with the conversation filter and the universal
   * search), so the list follows the typist without one request per letter. Enter (the phone's search
   * key) and a picked filter still ask AT ONCE and cancel the pause. The pause is only a traffic
   * debounce: which answer is shown is decided by a ticket (`createLatest`), a response that is not
   * the LAST one asked for is dropped, so the order the network answers in never decides it. A name
   * too short for the server clears the list without a request.
   */
  import { resolve } from '$app/paths';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import { goto } from '$app/navigation';
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { page } from '$app/state';
  import { LayoutGrid, List, Search, X } from '@lucide/svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import type { PickerOption } from '$lib/components/ui/picker';
  import DirectoryRow from '$lib/components/directory/DirectoryRow.svelte';
  import DirectoryCard from '$lib/components/directory/DirectoryCard.svelte';
  import DirectoryContactCard from '$lib/components/directory/DirectoryContactCard.svelte';
  import DirectoryFilterChip from '$lib/components/directory/DirectoryFilterChip.svelte';
  import { Log } from '$lib/utils/Log';
  import { createLatest, createPacer } from '$lib/search/pacing';
  import { refusalCode } from '$lib/utils/apiRefusal';
  import { describeRefusalCode } from '$lib/utils/refusalCodes';
  import { searchDirectory, type DirectoryUserRow } from '$lib/profile/api';
  import { searchDirectoryCopied } from '$lib/profile/directoryCopy';
  import SavedCopyNotice from '$lib/components/layout/SavedCopyNotice.svelte';
  import { listAssociationDirectory, type Association } from '$lib/associations/api';
  import { currentUserId, fetchMyProfile } from '$lib/stores/user';
  import { m } from '$lib/paraglide/messages';
  import {
    CAMPUSES,
    FORMATIONS,
    POSTS,
    campusLabel,
    formationLabel,
    postLabel,
    type Campus,
    type Post,
  } from '$lib/profile/miconnectProfile';
  import {
    LETTER_TARGET_PX,
    MAX_JUMP_PAGES,
    OTHER_LETTER,
    arrivedInLetterOrder,
    groupByLetter,
    letterStates,
    needsMorePagesFor,
    visibleLetters,
  } from '$lib/directory/grouping';
  import {
    readDirectoryView,
    rememberDirectoryView,
    type DirectoryView,
  } from '$lib/directory/viewPreference';
  import {
    activeFilterCount,
    emptyFilters,
    filterIssues,
    hasCriteria,
    effectiveName,
    promoOf,
    withoutFilters,
    type DirectoryFilters,
  } from '$lib/directory/filters';

  const PAGE_SIZE = 30;
  /** What "load on until the letter shows up" asks per page: the most the server answers. */
  const JUMP_PAGE_SIZE = 50;
  const SUGGESTION_SIZE = 12;
  /** The promo menu: the next classes down to 1980, newest first. */
  const PROMO_FIRST_YEAR = 1980;
  const PROMO_YEARS_AHEAD = 5;

  /**
   * What the last SUBMITTED search used; the chips and "load more" follow it. The search field
   * edits `queryDraft`, copied here only by a submit or the sheet's apply, so a half-typed name never
   * changes what "Voir plus" asks for.
   */
  let filters = $state<DirectoryFilters>(emptyFilters());
  let queryDraft = $state('');
  /** The search field's <input>: focus returns to it after the cross, which unmounts itself. */
  let queryEl = $state<HTMLInputElement | null>(null);
  /** The view this reader chose, remembered per account (read once the account is known). */
  let view = $state<DirectoryView>('list');
  /** The person whose contact card is open. */
  let contact = $state<DirectoryUserRow | null>(null);

  let associations = $state<Association[]>([]);
  let results = $state<DirectoryUserRow[]>([]);
  let total = $state(0);
  let loading = $state(false);
  let loadingMore = $state(false);
  let error = $state('');
  /** True while the results drawn are the device's saved copy (the server was unreachable). */
  let fromCopy = $state(false);
  /** A failed "Voir plus": its own line under the button, the list stays on screen. */
  let moreError = $state('');
  /** The last search was emptied of every criterion: say why the list went away. */
  let cleared = $state(false);
  let searched = $state(false);
  let suggestions = $state<DirectoryUserRow[]>([]);
  const latest = createLatest();
  const pacer = createPacer();
  /** False once the page is torn down: a letter jump in flight stops there, never scrolling a gone page. */
  let alive = true;
  /** A letter jump that stopped at its page cap: its own line under the list, said not silently dropped. */
  let jumpNote = $state('');
  /** The window height, which sets how many letters the side bar can give a full tap target. */
  let viewportHeight = $state(typeof window === 'undefined' ? 900 : window.innerHeight);

  const associationOptions = $derived<PickerOption[]>([
    { value: '', label: m.directory_filter_any() },
    ...associations.map((a) => ({ value: a.id, label: a.name })),
  ]);
  const campusOptions = $derived<PickerOption[]>([
    { value: '', label: m.directory_filter_any() },
    ...CAMPUSES.map((c) => ({ value: c, label: campusLabel(c) })),
  ]);
  const promoOptions = $derived<PickerOption[]>([
    { value: '', label: m.directory_filter_any() },
    ...Array.from(
      { length: new Date().getFullYear() + PROMO_YEARS_AHEAD - PROMO_FIRST_YEAR + 1 },
      (_, i) => String(new Date().getFullYear() + PROMO_YEARS_AHEAD - i)
    ).map((year) => ({ value: year, label: m.directory_user_promo({ year: Number(year) }) })),
  ]);
  const formationOptions = $derived<PickerOption[]>([
    { value: '', label: m.directory_filter_any() },
    ...FORMATIONS.map((f) => ({ value: f, label: formationLabel(f) })),
  ]);
  const postOptions = $derived<PickerOption[]>([
    { value: '', label: m.directory_filter_any() },
    ...POSTS.map((p) => ({ value: p, label: postLabel(p) })),
  ]);
  const queryIssue = $derived(
    filterIssues({ ...emptyFilters(), query: queryDraft }).query === true
  );
  const filterCount = $derived(activeFilterCount(filters));
  const groups = $derived(groupByLetter(results, (u) => u.displayName));
  const hasMore = $derived(total > results.length);
  const ordered = $derived(arrivedInLetterOrder(results, (u) => u.displayName));
  const states = $derived(letterStates(groups, hasMore, ordered));
  /** The bar is `100dvh - 8rem` tall (its max-height); each shown letter needs LETTER_TARGET_PX of it. */
  const bar = $derived(visibleLetters(viewportHeight - 128));

  onDestroy(() => {
    alive = false;
    pacer.cancel();
  });

  /**
   * The name field moved: ask once typing pauses. A draft equal to what is already searched (after
   * a submit, a pick, the cross, or the arrival words) asks nothing. A draft the server would
   * refuse as too long waits for the reader (the field is flagged invalid); a draft too short for
   * the server clears the list, through the same `runSearch` (no request leaves, `hasCriteria`).
   */
  $effect(() => {
    const draft = queryDraft;
    untrack(() => {
      const wanted = effectiveName(draft);
      if (!alive || wanted === filters.query) {
        pacer.cancel();
        return;
      }
      if (queryIssue) {
        Log.d('directory', 'typed name refused by the limits: no paced search');
        pacer.cancel();
        return;
      }
      pacer.schedule(() => {
        // A name too short for the server is `''` here (`effectiveName`): a first letter never earns a 400.
        Log.d('directory', 'paced search', { chars: wanted.length });
        void runSearch({ ...filters, query: wanted });
      });
    });
  });

  onMount(() => {
    void start();
  });

  async function start() {
    const me = currentUserId();
    if (!me) {
      await goto(resolve('/login?returnTo=/directory'), { replace: true });
      return;
    }
    view = readDirectoryView(me);
    void loadAssociations();
    void loadSuggestions(me);
    // The universal search's "Filtrer dans l'annuaire" arrives with the words it was showing.
    const arrived = page.url.searchParams.get('q')?.trim() ?? '';
    if (arrived) {
      queryDraft = arrived;
      void runSearch({ ...filters, query: effectiveName(arrived) });
    }
  }

  /** The toggle: draws the other view and remembers it for this account. */
  function chooseView(next: DirectoryView) {
    if (next === view) return;
    Log.d('directory', 'view chosen', { view: next });
    view = next;
    rememberDirectoryView(currentUserId(), next);
  }

  async function loadAssociations() {
    try {
      associations = await listAssociationDirectory();
    } catch (err) {
      Log.d('directory', 'association list failed, the filter offers none', err);
    }
  }

  /** The reader's own class (first cursus entry, else the profile promo): a cheap, allowed query. */
  async function loadSuggestions(me: string) {
    try {
      const profile = await fetchMyProfile();
      const entry = profile.cursus?.[0];
      const promo = entry?.promo ?? profile.promo ?? undefined;
      if (promo == null) return;
      const res = await searchDirectory({
        promo,
        formation: entry?.formation,
        limit: SUGGESTION_SIZE + 1,
      });
      suggestions = res.users.filter((u) => u.id !== me).slice(0, SUGGESTION_SIZE);
      Log.d('directory', 'class suggestions', { promo, n: suggestions.length });
    } catch (err) {
      Log.d('directory', 'class suggestions unavailable', err);
    }
  }

  function paramsOf(f: DirectoryFilters) {
    return {
      q: f.query.trim() || undefined,
      promo: promoOf(f),
      formation: f.formation.trim() || undefined,
      campus: f.campus || undefined,
      post: f.post || undefined,
      associationId: f.associationId || undefined,
      sort: 'name' as const,
    };
  }

  /** Runs `next` as the current search, replacing the results. */
  async function runSearch(next: DirectoryFilters) {
    pacer.cancel();
    filters = next;
    const mine = latest.next();
    error = '';
    moreError = '';
    jumpNote = '';
    if (!hasCriteria(next)) {
      cleared = searched;
      searched = false;
      results = [];
      total = 0;
      fromCopy = false;
      loading = false;
      return;
    }
    loading = true;
    searched = true;
    cleared = false;
    try {
      const read = await searchDirectoryCopied({ ...paramsOf(next), limit: PAGE_SIZE });
      if (!latest.isCurrent(mine)) return;
      results = read.value.users;
      total = read.value.total;
      fromCopy = read.fromCopy;
    } catch (err) {
      if (!latest.isCurrent(mine)) return;
      Log.d('directory', 'search failed', err);
      error = describeRefusalCode(refusalCode(err)) ?? m.directory_search_error_fallback();
      results = [];
      total = 0;
      fromCopy = false;
    } finally {
      if (latest.isCurrent(mine)) loading = false;
    }
  }

  async function loadMore(limit = PAGE_SIZE) {
    if (loadingMore || loading) return;
    const mine = latest.current;
    loadingMore = true;
    moreError = '';
    try {
      const res = await searchDirectory({
        ...paramsOf(filters),
        limit,
        offset: results.length,
      });
      if (!latest.isCurrent(mine)) return;
      const known = new Set(results.map((u) => u.id));
      results = [...results, ...res.users.filter((u) => !known.has(u.id))];
      total = res.total;
    } catch (err) {
      Log.d('directory', 'load more failed', err);
      moreError = describeRefusalCode(refusalCode(err)) ?? m.directory_more_error();
    } finally {
      loadingMore = false;
    }
  }

  function submit(e: Event) {
    e.preventDefault();
    if (queryIssue) return;
    void runSearch({ ...filters, query: effectiveName(queryDraft) });
  }

  /** A filter picked from its chip's menu: an explicit act, so it searches at once with the name as typed. */
  function pick(patch: Partial<DirectoryFilters>) {
    Log.d('directory', 'filter picked', Object.keys(patch));
    if (queryIssue) return;
    void runSearch({ ...filters, query: effectiveName(queryDraft), ...patch });
  }

  /** The field's own cross (grey like /search's): empties the name, and re-asks if a name was in force. */
  function clearQuery() {
    Log.d('directory', 'query cleared', { hadSubmitted: filters.query !== '' });
    queryDraft = '';
    queryEl?.focus({ preventScroll: true });
    if (filters.query !== '') void runSearch({ ...filters, query: '' });
  }

  function clearAll() {
    Log.d('directory', 'filters cleared');
    void runSearch(withoutFilters(filters));
  }

  /** The anchor of a letter's section: the side bar's target. */
  const sectionId = (letter: string) => `dir-letter-${letter === OTHER_LETTER ? 'other' : letter}`;

  /**
   * Scrolls to a letter's section, first loading on while the pages are A-Z and have not reached it,
   * at most {@link MAX_JUMP_PAGES} pages (then it stops and says so: an empty letter must not walk the
   * whole directory). A page that fails or adds nothing ends the loop, said in the log, never
   * retried. A new search or leaving the page ends the jump before it scrolls.
   */
  async function jumpTo(letter: string) {
    Log.d('directory', 'letter jump', { letter, loaded: results.length, total });
    const mine = latest.current;
    jumpNote = '';
    let pages = 0;
    while (needsMorePagesFor(letter, groups, total > results.length, ordered)) {
      if (pages >= MAX_JUMP_PAGES) {
        Log.d('directory', 'letter jump stopped: page cap', { letter, pages });
        jumpNote = m.directory_jump_capped({ letter });
        break;
      }
      const before = results.length;
      pages += 1;
      await loadMore(JUMP_PAGE_SIZE);
      if (!alive || !latest.isCurrent(mine)) {
        Log.d('directory', 'letter jump stopped: the search changed or the page left', { letter });
        return;
      }
      if (results.length === before) {
        Log.d('directory', 'letter jump stopped: no new page', { letter });
        break;
      }
    }
    await tick();
    if (!alive || !latest.isCurrent(mine)) return;
    document.getElementById(sectionId(letter))?.scrollIntoView({ block: 'start' });
  }
</script>

<svelte:window bind:innerHeight={viewportHeight} />

<PageContainer>
  <PageHeader title={m.directory_heading()} subtitle={m.directory_subtitle()} />

  <div class="space-y-4">
    <form class="flex items-center gap-2" role="search" onsubmit={submit}>
      <Input
        type="search"
        enterkeyhint="search"
        autocomplete="off"
        aria-label={m.directory_search_aria()}
        placeholder={m.directory_name_placeholder()}
        invalid={queryIssue}
        bind:value={queryDraft}
        bind:el={queryEl}
        class="ui-search-own-clear min-w-0 flex-1"
      >
        {#snippet leading()}<Search size={18} aria-hidden="true" />{/snippet}
        {#snippet trailing()}
          {#if queryDraft}
            <Button
              variant="bare"
              icon
              class="text-text-muted hover:text-text-main rounded-full"
              aria-label={m.chat_clear_search_label()}
              data-directory-query-clear
              onclick={clearQuery}
            >
              <X size={16} />
            </Button>
          {/if}
        {/snippet}
      </Input>
      <div class="flex shrink-0 gap-1" role="group" aria-label={m.directory_view_label()}>
        <Button
          icon
          variant={view === 'list' ? 'soft' : 'secondary'}
          aria-label={m.directory_view_list()}
          aria-pressed={view === 'list'}
          data-directory-view="list"
          onclick={() => chooseView('list')}
        >
          <List size={18} />
        </Button>
        <Button
          icon
          variant={view === 'grid' ? 'soft' : 'secondary'}
          aria-label={m.directory_view_grid()}
          aria-pressed={view === 'grid'}
          data-directory-view="grid"
          onclick={() => chooseView('grid')}
        >
          <LayoutGrid size={18} />
        </Button>
      </div>
    </form>

    <div
      class="-mx-1 flex items-center gap-2 overflow-x-auto px-1 pb-1"
      role="group"
      aria-label={m.directory_filters_title()}
      data-directory-filterbar
    >
      <DirectoryFilterChip
        filterKey="promo"
        label={m.directory_filter_promo_any()}
        value={promoOf(filters)?.toString() ?? ''}
        options={promoOptions}
        onValueChange={(v) => pick({ promo: v ? Number(v) : '' })}
      />
      <DirectoryFilterChip
        filterKey="formation"
        label={m.directory_filter_formation_any()}
        value={filters.formation}
        options={formationOptions}
        onValueChange={(v) => pick({ formation: v })}
      />
      <DirectoryFilterChip
        filterKey="campus"
        label={m.directory_filter_campus_any()}
        value={filters.campus}
        options={campusOptions}
        onValueChange={(v) => pick({ campus: v as Campus | '' })}
      />
      <DirectoryFilterChip
        filterKey="post"
        label={m.directory_filter_post_any()}
        value={filters.post}
        options={postOptions}
        onValueChange={(v) => pick({ post: v as Post | '' })}
      />
      <DirectoryFilterChip
        filterKey="associationId"
        label={m.directory_filter_association_any()}
        value={filters.associationId}
        options={associationOptions}
        onValueChange={(v) => pick({ associationId: v })}
      />
      {#if filterCount > 0}
        <Button
          variant="link"
          class="shrink-0 whitespace-nowrap"
          data-directory-clear
          onclick={clearAll}
        >
          {m.directory_filters_clear()}
        </Button>
      {/if}
    </div>

    {#if queryIssue}
      <p class="text-red-err text-xs" role="alert">{m.directory_issue_query()}</p>
    {/if}

    {#snippet people(users: DirectoryUserRow[])}
      {#if view === 'grid'}
        <ul class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {#each users as user (user.id)}
            <DirectoryCard {user} onOpen={(u) => (contact = u)} />
          {/each}
        </ul>
      {:else}
        <ul class="space-y-0.5">
          {#each users as user (user.id)}
            <DirectoryRow {user} onOpen={(u) => (contact = u)} />
          {/each}
        </ul>
      {/if}
    {/snippet}

    {#if fromCopy && !error && !loading}
      <SavedCopyNotice />
    {/if}
    {#if error}
      <p class="text-red-err text-sm" role="alert">{error}</p>
    {:else if loading}
      <ul
        class="space-y-1"
        data-loading-skeleton
        aria-busy="true"
        aria-label={m.directory_loading_label()}
      >
        {#each [0, 1, 2, 3, 4] as i (i)}
          <li class="flex items-center gap-4 px-3 py-2" data-directory-skeleton>
            <div class="bg-cn-surface-alt h-14 w-14 shrink-0 animate-pulse rounded-full"></div>
            <div class="flex-1 space-y-2">
              <div class="bg-cn-surface-alt h-3.5 w-1/3 animate-pulse rounded-full"></div>
              <div class="bg-cn-surface-alt h-3 w-1/2 animate-pulse rounded-full"></div>
            </div>
          </li>
        {/each}
      </ul>
    {:else if searched}
      <p class="text-text-muted text-xs">
        {total !== 1
          ? m.directory_results_count_many({ count: total })
          : m.directory_results_count_one({ count: total })}
      </p>
      {#if results.length === 0}
        <EmptyState layout="inline" titleLevel="p" title={m.directory_empty_result()} />
      {:else}
        {#if view === 'list'}
          <div class="flex items-start gap-2" data-directory-list>
            <div class="min-w-0 flex-1 space-y-2">
              {#each groups as group (group.letter)}
                <section
                  aria-labelledby={sectionId(group.letter)}
                  data-directory-section={group.letter}
                >
                  <h2
                    id={sectionId(group.letter)}
                    class="text-accent-text scroll-mt-4 px-3 py-1 text-base font-semibold"
                  >
                    {group.letter}
                  </h2>
                  <ul class="space-y-0.5">
                    {#each group.items as user (user.id)}
                      <DirectoryRow {user} onOpen={(u) => (contact = u)} />
                    {/each}
                  </ul>
                </section>
              {/each}
            </div>
            <nav
              class="sticky top-4 flex max-h-[calc(100dvh-8rem)] shrink-0 flex-col self-start"
              aria-label={m.directory_letters_label()}
              data-directory-letters
            >
              {#each bar.letters as letter (letter)}
                <Button
                  variant="bare"
                  class="text-text-muted hover:text-text-main text-2xs min-h-0 flex-none flex-col px-1.5 font-semibold disabled:opacity-30"
                  style="height: {LETTER_TARGET_PX}px"
                  aria-label={m.directory_letter_jump({ letter })}
                  disabled={states[letter] === 'absent'}
                  data-directory-letter={letter}
                  onclick={() => void jumpTo(letter)}
                >
                  {letter}
                  {#if bar.step > 1}<span aria-hidden="true" data-directory-letter-dot>·</span>{/if}
                </Button>
              {/each}
            </nav>
          </div>
        {:else}
          {@render people(results)}
        {/if}
        {#if jumpNote}
          <p
            class="text-text-muted pt-2 text-center text-xs"
            role="status"
            data-directory-jump-note
          >
            {jumpNote}
          </p>
        {/if}
        {#if hasMore}
          <div class="flex justify-center pt-2">
            <Button variant="secondary" loading={loadingMore} onclick={() => void loadMore()}>
              {m.directory_load_more()}
            </Button>
          </div>
          {#if moreError}
            <p class="text-red-err pt-2 text-center text-xs" role="alert">{moreError}</p>
          {/if}
        {/if}
      {/if}
    {:else if suggestions.length > 0}
      {#if cleared}
        <p class="text-text-muted px-2 text-xs" data-directory-cleared>{m.directory_cleared()}</p>
      {/if}
      <section aria-labelledby="dir-suggest">
        <h2 id="dir-suggest" class="text-text-muted mb-1 px-2 text-xs font-semibold">
          {m.directory_suggest_heading()}
        </h2>
        {@render people(suggestions)}
      </section>
    {:else}
      <p
        class="text-text-muted px-4 py-12 text-center text-sm"
        data-directory-cleared={cleared || undefined}
      >
        {cleared ? m.directory_cleared() : m.directory_hint()}
      </p>
    {/if}
  </div>
</PageContainer>

<DirectoryContactCard user={contact} onClose={() => (contact = null)} />
