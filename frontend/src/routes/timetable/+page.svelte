<script lang="ts">
  /**
   * "CALENDRIER" - THE PERSON'S OWN TIMETABLE, read from their ICS links (owner decisions of
   * 2026-12-18, docs/wiki/decisions/2026-12-18/calendrier-ics.md). Separate from the associations'
   * Agenda (`/calendar`): no association event is ever mixed in.
   *
   * Desktop: Semaine (hourly grid, now-line, overlap columns) by default, Mois (classic grid), Liste.
   * Phone: Jour by default (a 7-day strip, swipe between days), Liste. It is READ at every opening
   * with no refresh button: the last read this device kept shows at once and offline, replaced when
   * the fresh one lands.
   */
  import { onMount, untrack } from 'svelte';
  import { ChevronLeft, ChevronRight, Plus, Settings } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import TimetableTimeGrid from '$lib/components/timetable/TimetableTimeGrid.svelte';
  import TimetableMonth from '$lib/components/timetable/TimetableMonth.svelte';
  import TimetableList from '$lib/components/timetable/TimetableList.svelte';
  import TimetableDayView from '$lib/components/timetable/TimetableDayView.svelte';
  import TimetableEventSheet from '$lib/components/timetable/TimetableEventSheet.svelte';
  import TimetableHoverCard from '$lib/components/timetable/TimetableHoverCard.svelte';
  import TimetableLinksMenu from '$lib/components/timetable/TimetableLinksMenu.svelte';
  import TimetableSlotForm from '$lib/components/timetable/TimetableSlotForm.svelte';
  import { applyLayer } from '$lib/timetable/personalLayer';
  import { personalLayer } from '$lib/timetable/personalLayerStore.svelte';
  import { linkStatusText } from '$lib/timetable/api';
  import {
    activateTimetable,
    ensureTimetableWindow,
    loadTimetableAccount,
    openTimetable,
    patchLink,
    timetableAccount,
    timetableFromCache,
    timetableRead,
    timetableReadAt,
    timetableStatus,
  } from '$lib/timetable/timetableStore.svelte';
  import {
    addDays,
    formatDayLong,
    formatMonthTitle,
    formatWeekTitle,
    monthGrid,
    startOfDay,
    stepAnchor,
    toCalEvents,
    weekDays,
    type CalEvent,
  } from '$lib/timetable/timetableLogic';
  import { createDesktopFlag } from '$lib/timetable/viewport.svelte';
  import { Log } from '$lib/utils/Log';
  import { showToast } from '$lib/stores/toast.svelte';
  import { timetableErrorText } from '$lib/timetable/api';
  import { intlLocale } from '$lib/utils/intlLocale';

  type View = 'week' | 'month' | 'day' | 'list';

  /** Days the list view shows from its anchor. */
  const LIST_DAYS = 30;

  const viewport = createDesktopFlag();
  const desktop = $derived(viewport.desktop);

  let now = $state(new Date());
  let anchor = $state(startOfDay(new Date()));
  /** The view the person chose, or null: then the device's default (Semaine on a desktop, Jour on a phone). */
  let chosen = $state<View | null>(null);
  /** The lesson whose bottom sheet is open (a phone only). */
  let selected = $state<CalEvent | null>(null);
  let hovered = $state<CalEvent | null>(null);
  let hoverEl = $state<HTMLElement | null>(null);
  /** The lesson whose card a desktop click pinned beside it, and the lesson button it sits by. */
  let pinned = $state<CalEvent | null>(null);
  let pinnedEl = $state<HTMLElement | null>(null);

  const allowed = $derived<View[]>(desktop ? ['week', 'month', 'list'] : ['day', 'list']);
  const view = $derived<View>(
    chosen && allowed.includes(chosen) ? chosen : desktop ? 'week' : 'day'
  );

  const account = $derived(timetableAccount());
  const read = $derived(timetableRead());
  const status = $derived(timetableStatus());
  const schoolEvents = $derived(account && read ? toCalEvents(read.links, account.links) : []);
  /**
   * THE PERSONAL LAYER OVER THE LESSONS (`applyLayer`): a hidden session leaves every view, the member's
   * own slots join them. Every view below draws from this one list.
   */
  const events = $derived(
    applyLayer(schoolEvents, personalLayer(), 'var(--color-accent)').shown.map((a) => a.event)
  );
  let addingSlot = $state(false);
  const problems = $derived(
    read && account
      ? read.links
          .filter((l) => l.status !== 'ok')
          .map((l) => ({
            id: l.linkId,
            text: m.timetable_link_problem({
              name: account.links.find((k) => k.id === l.linkId)?.name ?? '',
              reason: linkStatusText(l.status),
            }),
          }))
      : []
  );

  /** The days the current view shows: what the window must cover. */
  const range = $derived.by(() => {
    if (view === 'week') {
      const days = weekDays(anchor);
      return { from: days[0], to: addDays(days[6], 1) };
    }
    if (view === 'month') {
      const weeks = monthGrid(anchor);
      return { from: weeks[0][0], to: addDays(weeks[weeks.length - 1][6], 1) };
    }
    if (view === 'day') return { from: anchor, to: addDays(anchor, 1) };
    return { from: anchor, to: addDays(anchor, LIST_DAYS) };
  });

  const title = $derived(
    view === 'week'
      ? formatWeekTitle(weekDays(anchor))
      : view === 'month'
        ? formatMonthTitle(anchor)
        : view === 'day'
          ? formatDayLong(anchor)
          : formatWeekTitle([anchor, addDays(anchor, LIST_DAYS - 1)])
  );

  /** The arrows: one week (the month view: one month), see `stepAnchor`. */
  function step(direction: 1 | -1): void {
    Log.d('timetable', `step ${direction} in the ${view} view`);
    anchor = stepAnchor(view, anchor, direction);
  }

  function goToday(): void {
    anchor = startOfDay(new Date());
  }

  onMount(() => {
    Log.d('timetable', 'page opened');
    void (async () => {
      await loadTimetableAccount();
      if (timetableAccount()?.enabled) await openTimetable(anchor);
    })();
    // The now-line follows the clock: a display refresh, nothing is decided from it.
    const tick = setInterval(() => (now = new Date()), 60_000);
    return () => clearInterval(tick);
  });

  // Moving the view outside the window held asks for a new one (a read, never a guess).
  $effect(() => {
    const { from, to } = range;
    if (account?.enabled && read) void ensureTimetableWindow(from, to);
  });

  async function activate(): Promise<void> {
    try {
      await activateTimetable(anchor);
    } catch (err) {
      Log.w('timetable', `activation failed: ${String(err)}`);
      showToast(timetableErrorText(err), 'error');
    }
  }

  async function toggleLink(id: string, hidden: boolean): Promise<void> {
    try {
      await patchLink(id, { hidden });
    } catch (err) {
      showToast(timetableErrorText(err), 'error');
    }
  }

  /**
   * A click on a lesson. A desktop PINS the hover card beside it (a click on another lesson moves the
   * pin); a phone opens the bottom sheet. Owner, 2026-12-19, "Le clic fige la carte".
   */
  function open(event: CalEvent, el: HTMLElement): void {
    hovered = null;
    if (desktop) {
      Log.d(
        'timetable',
        `lesson card pinned (moved: ${pinned !== null && pinned.key !== event.key})`
      );
      pinned = event;
      pinnedEl = el;
      return;
    }
    Log.d('timetable', 'lesson sheet opened');
    selected = event;
  }

  /** Releases the pin; `refocus` hands the focus back to the lesson it belonged to (Escape). */
  function unpin(why: string, refocus = false): void {
    if (!pinned) return;
    Log.d('timetable', `lesson card unpinned (${why})`);
    const el = pinnedEl;
    pinned = null;
    pinnedEl = null;
    if (refocus && el?.isConnected) {
      el.focus();
      // Focus alone is a hover (the lesson's onfocus): the tooltip must not replace the closed card.
      hovered = null;
      hoverEl = null;
    }
  }

  function hover(event: CalEvent | null, el: HTMLElement | null): void {
    // A desktop pointer only: a phone's tap opens the sheet directly, and a pinned card stays put.
    hovered = selected || pinned ? null : event;
    hoverEl = el;
  }

  function onWindowKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && pinned) unpin('escape', true);
  }

  /** A press anywhere but the card or a lesson (a lesson moves the pin by itself) lets it go. */
  function onWindowPointerdown(e: PointerEvent): void {
    if (!pinned) return;
    const target = e.target as Element | null;
    if (target?.closest('[data-timetable-hover-card], [data-timetable-lesson]')) return;
    unpin('click elsewhere');
  }

  // What the pin was beside no longer exists once the view, the day shown or the device changes.
  $effect(() => {
    void view;
    void anchor;
    void desktop;
    untrack(() => unpin('view changed'));
  });
  $effect(() => {
    if (desktop) selected = null;
  });
  // A lesson the member just hid (or an own slot just deleted) leaves its sheet with it.
  $effect(() => {
    const shown = events;
    untrack(() => {
      if (selected && !shown.some((e) => e.key === selected!.key)) selected = null;
    });
  });
  // A pinned lesson that left the grid (its link hidden in "Mes liens", a fresh read without it) has
  // no lesson to sit beside any more.
  $effect(() => {
    const shown = events;
    untrack(() => {
      if (pinned && !shown.some((e) => e.key === pinned!.key)) unpin('lesson left the grid');
    });
  });

  const readTime = $derived(
    timetableReadAt()
      ? new Intl.DateTimeFormat(intlLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(
          timetableReadAt() as number
        )
      : ''
  );
  const viewItems = $derived(
    allowed.map((key) => ({
      key,
      label:
        key === 'week'
          ? m.timetable_view_week()
          : key === 'month'
            ? m.timetable_view_month()
            : key === 'day'
              ? m.timetable_view_day()
              : m.timetable_view_list(),
    }))
  );
</script>

<PageContainer width="grid">
  <PageHeader title={m.timetable_page_title()} inlineActions>
    {#snippet actions()}
      {#if account?.enabled && account.links.length > 0}
        <TimetableLinksMenu links={account.links} asSheet={!desktop} onToggle={toggleLink} />
      {/if}
      {#if account?.enabled}
        <Button
          variant="ghost"
          icon
          aria-label={m.timetable_add_slot()}
          onclick={() => (addingSlot = true)}
          data-timetable-add-slot
        >
          <Plus size={18} />
        </Button>
      {/if}
      <Button
        variant="ghost"
        icon
        href="/settings/timetable"
        aria-label={m.timetable_open_settings()}
        data-timetable-settings
      >
        <Settings size={18} />
      </Button>
    {/snippet}
  </PageHeader>

  {#if account === null}
    <p class="text-text-muted py-10 text-center text-sm" role="status">{m.timetable_reading()}</p>
  {:else if !account.enabled}
    <div
      class="border-cn-border bg-cn-surface rounded-2xl border p-6 text-center"
      data-timetable-off
    >
      <h2 class="text-text-main text-lg font-bold">{m.timetable_off_title()}</h2>
      <p class="text-text-muted mt-1 text-sm">{m.timetable_off_body()}</p>
      <Button class="mt-4" onclick={() => void activate()}>{m.timetable_off_action()}</Button>
    </div>
  {:else if account.links.length === 0}
    <div
      class="border-cn-border bg-cn-surface rounded-2xl border p-6 text-center"
      data-timetable-empty
    >
      <h2 class="text-text-main text-lg font-bold">{m.timetable_empty_title()}</h2>
      <p class="text-text-muted mx-auto mt-1 max-w-md text-sm">{m.timetable_empty_body()}</p>
      <Button class="mt-4" href="/settings/timetable">{m.timetable_empty_action()}</Button>
    </div>
  {:else}
    <div class="mb-3 flex items-center gap-2" data-timetable-toolbar>
      <h2 class="text-text-main min-w-0 flex-1 text-lg font-bold capitalize">{title}</h2>
      <div class="flex shrink-0 items-center gap-2" data-timetable-stepper>
        {#if view !== 'day'}
          <Button
            variant="secondary"
            size="compact"
            icon
            aria-label={view === 'month' ? m.timetable_prev() : m.timetable_prev_week()}
            onclick={() => step(-1)}
          >
            <ChevronLeft size={16} />
          </Button>
        {/if}
        <Button variant="secondary" size="compact" onclick={goToday}>{m.timetable_today()}</Button>
        {#if view !== 'day'}
          <Button
            variant="secondary"
            size="compact"
            icon
            aria-label={view === 'month' ? m.timetable_next() : m.timetable_next_week()}
            onclick={() => step(1)}
          >
            <ChevronRight size={16} />
          </Button>
        {/if}
      </div>
    </div>
    <div class="mb-3">
      <SegmentedControl
        items={viewItems}
        value={view}
        label={m.timetable_view_label()}
        onSelect={(key) => (chosen = key)}
      />
    </div>

    {#if status === 'reading'}
      <p class="text-text-muted mb-2 text-xs" role="status" data-timetable-reading>
        {m.timetable_reading()}
      </p>
    {:else if status === 'failed'}
      <p class="text-amber-warn-text mb-2 text-xs" role="status" data-timetable-failed>
        {read && timetableFromCache()
          ? m.timetable_read_failed_cached({ when: readTime })
          : m.timetable_read_failed()}
      </p>
    {/if}
    {#each problems as p (p.id)}
      <p class="text-amber-warn-text mb-2 text-xs" data-link-problem>{p.text}</p>
    {/each}

    {#if view === 'week'}
      <TimetableTimeGrid days={weekDays(anchor)} {events} {now} onOpen={open} onHover={hover} />
    {:else if view === 'month'}
      <TimetableMonth
        {anchor}
        {events}
        {now}
        onOpen={open}
        onHover={hover}
        onMore={(day) => {
          anchor = day;
          chosen = 'list';
        }}
      />
    {:else if view === 'day'}
      <TimetableDayView
        selected={anchor}
        {events}
        {now}
        onSelect={(day) => (anchor = day)}
        onStep={step}
        onOpen={open}
      />
    {:else}
      <TimetableList from={anchor} days={LIST_DAYS} {events} {now} onOpen={open} />
    {/if}
  {/if}
</PageContainer>

<svelte:window onkeydown={onWindowKeydown} onpointerdown={onWindowPointerdown} />

{#if desktop}
  {#if pinned}
    <TimetableHoverCard event={pinned} anchor={pinnedEl} pinned />
  {:else}
    <TimetableHoverCard event={hovered} anchor={hoverEl} />
  {/if}
{/if}
<TimetableEventSheet event={selected} onClose={() => (selected = null)} />
<TimetableSlotForm open={addingSlot} day={anchor} onClose={() => (addingSlot = false)} />
