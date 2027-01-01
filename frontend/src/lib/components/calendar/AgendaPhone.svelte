<script lang="ts">
  import type { Snippet } from 'svelte';
  import { ChevronDown, ChevronLeft, ChevronRight } from '@lucide/svelte';
  import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
  import {
    ROLLING_HORIZON_MONTHS,
    rollingWindowEnd,
    type AgendaRollingWindow,
  } from '$lib/calendar/agendaMonth.svelte';
  import {
    canShowNextMonth,
    canShowNextWeek,
    canShowPreviousMonth,
    canShowPreviousWeek,
    dayHeadingLabel,
    dayKey,
    monthEndOf,
    planScrollToDay,
    shiftWeek,
    squareOf,
    weekNeedsData,
    weekStartOf,
    weekTitleMonth,
    withEmptyFirstDay,
  } from '$lib/calendar/agendaPhoneList';
  import {
    eventAccentColor,
    eventOwnersLabel,
    formatEventTimeRange,
    groupEventsByDayInRange,
    pendingRingStyle,
  } from '$lib/calendar/feedEvents';
  import { observeRollingSentinel } from '$lib/calendar/rollingSentinel';
  import { isToday } from '$lib/utils/dates';
  import { intlLocale } from '$lib/utils/intlLocale';
  import { Log } from '$lib/utils/Log';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import Modal from '$lib/components/shared/Modal.svelte';
  import AgendaMiniMonth from './AgendaMiniMonth.svelte';
  import AgendaWeekStrip from './AgendaWeekStrip.svelte';
  import { eventKey } from '$lib/calendar/eventKey';

  /**
   * THE AGENDA ON A PHONE, "LIST FIRST" (owner, 2026-12-21): a week strip on top, and under it the
   * days to come as a plain list that scrolls like the old planning, opening on TODAY.
   *
   * The month poster that used to fill this screen with mute colour bars is one tap away: the month
   * title opens it as a sheet. A tap on a day - in the strip or in the sheet - scrolls the list to
   * it; the week arrows move the strip and the list together. The data is the rolling window the
   * association's schedule list already uses (three months a request, twelve at most, never the
   * past), so a day far ahead simply asks the window for more and then scrolls.
   */
  interface Props {
    /** The window being drawn, and the only thing that knows how to grow it. */
    rolling: AgendaRollingWindow;
    /** What is drawn: already narrowed by the reader's filters, in start order. */
    events: AssociationCalendarFeedEvent[];
    onEventClick: (event: AssociationCalendarFeedEvent) => void;
    /** The page's own buttons (moderation, "..."), drawn at the right of the month row. */
    actions?: Snippet;
  }

  let { rolling, events, onEventClick, actions }: Props = $props();

  /**
   * WHERE THE STRIP IS, keyed on the window's reload generation: every `reload()` (a new filter, a new
   * space, a retry after an error) bumps it, so the strip restarts on today by that count and not
   * because the page happens to unmount this component while it loads.
   */
  let nav = $state<{ windowKey: number; weekStart: Date; selected: Date | null } | null>(null);
  const windowKey = $derived(rolling.generation);
  const weekStart = $derived(
    nav && nav.windowKey === windowKey ? nav.weekStart : weekStartOf(rolling.today)
  );
  const selectedDay = $derived(nav && nav.windowKey === windowKey ? nav.selected : null);

  const horizonEnd = $derived(rollingWindowEnd(rolling.from, ROLLING_HORIZON_MONTHS));
  const localeTag = $derived(intlLocale());
  const monthFormatter = $derived(
    new Intl.DateTimeFormat(localeTag, { month: 'long', year: 'numeric' })
  );
  const monthLabel = $derived(monthFormatter.format(weekTitleMonth(weekStart)));

  const visible = $derived(events.filter((event) => event.kind !== 'break'));
  const groups = $derived(
    withEmptyFirstDay(groupEventsByDayInRange(visible, rolling.today, rolling.to), rolling.today)
  );
  /** No event at all in the whole horizon: the only state that is genuinely empty. */
  const nothingAhead = $derived(
    rolling.complete && !rolling.loadingMore && groups.every((g) => g.events.length === 0)
  );

  let listEl = $state<HTMLElement | null>(null);
  let sentinel = $state<HTMLElement | null>(null);
  /** The strip and the month title stay on screen; a scroll lands BELOW them. */
  let stickyHeight = $state(0);
  let scrollTarget = $state<Date | null>(null);

  function go(week: Date, selected: Date | null, target: Date) {
    nav = { windowKey, weekStart: week, selected };
    scrollTarget = target;
  }

  function onSelectDay(day: Date) {
    Log.d(`calendar.phone: day ${dayKey(day)} tapped in the strip`);
    go(weekStart, day, day);
  }

  function moveWeek(weeks: number) {
    const next = shiftWeek(weekStart, weeks);
    Log.d(`calendar.phone: week moved by ${weeks} to ${dayKey(next)}`);
    go(next, null, next);
  }

  // ── The month sheet ───────────────────────────────────────────────────────
  let sheetOpen = $state(false);
  let sheetMonth = $state(new Date());

  function openSheet() {
    const title = weekTitleMonth(weekStart);
    sheetMonth = new Date(title.getFullYear(), title.getMonth(), 1);
    Log.d(
      `calendar.phone: month sheet opened on ${sheetMonth.getFullYear()}-${sheetMonth.getMonth() + 1}`
    );
    sheetOpen = true;
  }

  function moveSheet(months: number) {
    sheetMonth = new Date(sheetMonth.getFullYear(), sheetMonth.getMonth() + months, 1);
  }

  function onSelectSheetDay(day: number) {
    const date = new Date(sheetMonth.getFullYear(), sheetMonth.getMonth(), day);
    // The window has no past: a tapped day before today is today.
    const kept =
      date.getTime() < squareOf(rolling.today).getTime() ? squareOf(rolling.today) : date;
    Log.d(`calendar.phone: day ${dayKey(date)} picked in the month sheet`);
    sheetOpen = false;
    go(weekStartOf(kept), kept, kept);
  }

  /** The sheet draws the month it names, so the window must hold that month. Re-armed per step. */
  $effect(() => {
    if (!sheetOpen) return;
    void rolling.loadingMore;
    if (rolling.complete || rolling.stalled) return;
    if (rolling.to.getTime() < monthEndOf(sheetMonth).getTime()) rolling.loadMore();
  });

  // ── Keeping the page's other readers honest ───────────────────────────────
  /** The PDF export and a phone turned sideways read `focusDate`: it follows the strip's month. */
  $effect(() => {
    rolling.setVisibleMonth(weekTitleMonth(weekStart));
  });

  /** A week reaching past what is loaded asks for the rest, so its dots are not a half answer. */
  $effect(() => {
    void rolling.loadingMore;
    if (rolling.complete || rolling.stalled) return;
    if (weekNeedsData(weekStart, rolling.to)) rolling.loadMore();
  });

  /**
   * THE SCROLL, PLANNED BEFORE IT IS DONE. A day past what is loaded asks for more and plans again
   * when the rows arrive (this effect reads `groups`); one the window holds scrolls to its row, or
   * to the next day with events when it holds none.
   */
  $effect(() => {
    const target = scrollTarget;
    if (!target || !listEl) return;
    void rolling.loadingMore;
    const plan = planScrollToDay(groups, target, {
      to: rolling.to,
      complete: rolling.complete,
    });
    if (plan.kind === 'load') {
      if (rolling.stalled) {
        // A tap that cannot be honoured is forgotten: a later Retry must not jump to it.
        Log.d('calendar.phone: the window is stalled, the pending scroll is dropped');
        scrollTarget = null;
      } else rolling.loadMore();
      return;
    }
    scrollTarget = null;
    const anchor =
      plan.kind === 'scroll'
        ? listEl.querySelector(`[data-day="${dayKey(groups[plan.index].date)}"]`)
        : listEl.querySelector('[data-agenda-foot]');
    Log.d(
      `calendar.phone: scrolling to ${plan.kind === 'scroll' ? dayKey(groups[plan.index].date) : 'the foot'}`
    );
    anchor?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  });

  /** The scroll that asks for more, re-armed after every step (see `rollingSentinel`). */
  $effect(() => {
    const el = sentinel;
    if (!el || rolling.complete || rolling.stalled) return;
    void rolling.loadingMore;
    return observeRollingSentinel(el, () => rolling.loadMore());
  });
</script>

<div data-agenda-phone>
  <!-- THE WEEK STAYS ON SCREEN while the list scrolls under it. Opaque, so a row never shows through. -->
  <div class="bg-cn-bg sticky top-0 z-10 pb-2" bind:clientHeight={stickyHeight}>
    <div class="flex items-center justify-between gap-1" data-agenda-phone-head>
      <div class="flex min-w-0 items-center">
        <Button
          variant="ghost"
          icon
          disabled={!canShowPreviousWeek(weekStart, rolling.today)}
          onclick={() => moveWeek(-1)}
          aria-label={m.calendar_prev_week()}
        >
          <ChevronLeft size={20} />
        </Button>
        <Button
          variant="bare"
          class="text-text-main flex min-h-11 shrink-0 items-center gap-1 rounded-xl px-1 text-base font-bold whitespace-nowrap capitalize"
          onclick={openSheet}
          aria-label={m.calendar_phone_open_month({ month: monthLabel })}
          data-agenda-month-title
        >
          {monthLabel}
          <ChevronDown size={16} class="text-text-muted" />
        </Button>
        <Button
          variant="ghost"
          icon
          disabled={!canShowNextWeek(weekStart, horizonEnd)}
          onclick={() => moveWeek(1)}
          aria-label={m.calendar_next_week()}
        >
          <ChevronRight size={20} />
        </Button>
      </div>
      <div class="flex shrink-0 items-center">{@render actions?.()}</div>
    </div>
    <AgendaWeekStrip {weekStart} {events} {selectedDay} onSelect={onSelectDay} />
  </div>

  <div bind:this={listEl} style="--agenda-sticky:{stickyHeight}px;" data-agenda-phone-list>
    {#if nothingAhead}
      <EmptyState layout="inline" titleLevel="p" title={m.calendar_schedule_empty()} />
    {:else}
      <div class="flex flex-col gap-5">
        {#each groups as group (group.date.getTime())}
          {const today = $derived(isToday(group.date))}
          <section data-day={dayKey(group.date)} class="scroll-mt-(--agenda-sticky)">
            <h3
              class="text-text-muted mb-1 px-1 text-xs font-bold {today ? 'text-accent-text' : ''}"
            >
              {dayHeadingLabel(group.date, localeTag)}{#if today}
                <span class="ml-1 font-semibold normal-case">· {m.calendar_upcoming_today()}</span>
              {/if}
            </h3>
            {#if group.events.length === 0}
              <EmptyState layout="inline" titleLevel="p" title={m.calendar_phone_today_empty()} />
            {:else}
              <ul>
                {#each group.events as ev (eventKey(ev))}
                  {const owners = $derived(eventOwnersLabel(ev, null))}
                  {const pending = $derived(ev.status === 'pending')}
                  <li>
                    <Button
                      variant="bare"
                      class="hover:bg-cn-bg flex min-h-12 w-full items-start gap-3 rounded-xl px-1 py-2 text-left transition-colors {pending
                        ? 'opacity-60'
                        : ''}"
                      title={
                        pending ? m.calendar_event_pending_title({ title: ev.title }) : undefined
                      }
                      onclick={() => onEventClick(ev)}
                    >
                      <span
                        class="mt-1.5 h-3 w-3 shrink-0 rounded-full"
                        style={
                          pending
                            ? pendingRingStyle(eventAccentColor(ev))
                            : `background:${eventAccentColor(ev)};`
                        }
                        aria-hidden="true"
                      ></span>
                      <span class="min-w-0 flex-1">
                        <span class="text-text-main block text-sm font-semibold">{ev.title}</span>
                        <span class="text-text-muted block text-xs">
                          {formatEventTimeRange(ev)}{#if owners}
                            · {owners}
                          {/if}
                        </span>
                      </span>
                    </Button>
                  </li>
                {/each}
              </ul>
            {/if}
          </section>
        {/each}
      </div>

      <!-- THE FOOT SAYS WHICH OF THE THREE THINGS IS TRUE: more is coming, it failed, or it ended. -->
      <div data-agenda-foot>
        {#if rolling.stalled}
          <div class="flex justify-center py-4">
            <Button variant="secondary" onclick={rolling.retry}>{m.common_retry_button()}</Button>
          </div>
        {:else if rolling.complete}
          <p class="text-text-muted py-4 text-center text-xs">
            {m.calendar_schedule_horizon_end({ months: ROLLING_HORIZON_MONTHS })}
          </p>
        {:else}
          <div bind:this={sentinel} class="flex justify-center py-4" aria-live="polite">
            <span class="sr-only">{m.calendar_schedule_loading_more()}</span>
            <div
              class="border-accent-icon h-5 w-5 animate-spin rounded-full border-2 border-t-transparent"
              aria-hidden="true"
            ></div>
          </div>
        {/if}
      </div>
    {/if}
  </div>
</div>

<Modal
  open={sheetOpen}
  title={monthFormatter.format(sheetMonth)}
  maxWidth="max-w-md"
  onClose={() => (sheetOpen = false)}
>
  {#if sheetOpen}
    <div class="flex items-center justify-between pb-2" data-agenda-month-sheet>
      <Button
        variant="ghost"
        icon
        disabled={!canShowPreviousMonth(sheetMonth, rolling.today)}
        onclick={() => moveSheet(-1)}
        aria-label={m.calendar_prev_month()}
      >
        <ChevronLeft size={20} />
      </Button>
      <Button
        variant="ghost"
        icon
        disabled={!canShowNextMonth(sheetMonth, horizonEnd)}
        onclick={() => moveSheet(1)}
        aria-label={m.calendar_next_month()}
      >
        <ChevronRight size={20} />
      </Button>
    </div>
    <AgendaMiniMonth
      focusDate={sheetMonth}
      {events}
      selectedDay={
        selectedDay &&
        selectedDay.getFullYear() === sheetMonth.getFullYear() &&
        selectedDay.getMonth() === sheetMonth.getMonth()
          ? selectedDay.getDate()
          : null
      }
      onSelect={onSelectSheetDay}
    />
  {/if}
</Modal>
