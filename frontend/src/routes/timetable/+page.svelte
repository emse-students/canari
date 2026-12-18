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
  import { onMount } from 'svelte';
  import { ChevronLeft, ChevronRight, Settings } from '@lucide/svelte';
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
  import { linkStatusText } from '$lib/timetable/api';
  import {
    ensureTimetableWindow,
    loadTimetableAccount,
    openTimetable,
    patchLink,
    switchTimetable,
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
  let selected = $state<CalEvent | null>(null);
  let hovered = $state<CalEvent | null>(null);
  let hoverEl = $state<HTMLElement | null>(null);

  const allowed = $derived<View[]>(desktop ? ['week', 'month', 'list'] : ['day', 'list']);
  const view = $derived<View>(
    chosen && allowed.includes(chosen) ? chosen : desktop ? 'week' : 'day'
  );

  const account = $derived(timetableAccount());
  const read = $derived(timetableRead());
  const status = $derived(timetableStatus());
  const events = $derived(account && read ? toCalEvents(read.links, account.links) : []);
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

  function step(direction: 1 | -1): void {
    if (view === 'week' || view === 'list') anchor = addDays(anchor, 7 * direction);
    else if (view === 'month')
      anchor = new Date(anchor.getFullYear(), anchor.getMonth() + direction, 1);
    else anchor = addDays(anchor, direction);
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
      await switchTimetable(true);
      await openTimetable(anchor);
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

  function open(event: CalEvent): void {
    Log.d('timetable', 'lesson opened');
    hovered = null;
    selected = event;
  }

  function hover(event: CalEvent | null, el: HTMLElement | null): void {
    // A desktop pointer only: a phone's tap opens the sheet directly.
    hovered = selected ? null : event;
    hoverEl = el;
  }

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
  <PageHeader title={m.timetable_page_title()}>
    {#snippet actions()}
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
    <div class="mb-3 flex flex-wrap items-center gap-2" data-timetable-toolbar>
      <h2 class="text-text-main mr-auto text-lg font-bold capitalize">{title}</h2>
      <Button
        variant="secondary"
        size="compact"
        icon
        aria-label={m.timetable_prev()}
        onclick={() => step(-1)}
      >
        <ChevronLeft size={16} />
      </Button>
      <Button variant="secondary" size="compact" onclick={goToday}>{m.timetable_today()}</Button>
      <Button
        variant="secondary"
        size="compact"
        icon
        aria-label={m.timetable_next()}
        onclick={() => step(1)}
      >
        <ChevronRight size={16} />
      </Button>
      <TimetableLinksMenu links={account.links} asSheet={!desktop} onToggle={toggleLink} />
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
        onOpen={open}
      />
    {:else}
      <TimetableList from={anchor} days={LIST_DAYS} {events} {now} onOpen={open} />
    {/if}
  {/if}
</PageContainer>

{#if desktop}<TimetableHoverCard event={hovered} anchor={hoverEl} />{/if}
<TimetableEventSheet event={selected} {desktop} onClose={() => (selected = null)} />
