<script lang="ts">
  /**
   * THE PHONE'S DAY (owner, 2026-12-18): a strip of the seven days of the week on top, then one
   * day's hourly grid. A horizontal swipe on the grid moves to the next or previous day; touching a
   * day of the strip goes to it. There is no hourly WEEK on a phone: it does not fit 390 px.
   *
   * The grid owns its horizontal stroke (`data-owns-horizontal-swipe`), so the app's tab swipe does
   * not also fire (section-navigation.md).
   */
  import { CalendarOff, ChevronLeft, ChevronRight } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import { intlLocale } from '$lib/utils/intlLocale';
  import {
    addDays,
    eventsOnDay,
    sameDay,
    weekDays,
    type CalEvent,
  } from '$lib/timetable/timetableLogic';
  import TimetableTimeGrid from './TimetableTimeGrid.svelte';

  interface Props {
    selected: Date;
    events: CalEvent[];
    now: Date;
    onSelect: (day: Date) => void;
    /** The week arrows on either side of the strip: one week back (-1) or forward (1). */
    onStep: (direction: 1 | -1) => void;
    onOpen: (event: CalEvent, el: HTMLElement) => void;
  }

  let { selected, events, now, onSelect, onStep, onOpen }: Props = $props();

  /** The horizontal travel, in CSS pixels, that counts as a swipe; a smaller one is a tap. */
  const SWIPE_DISTANCE = 48;

  const days = $derived(weekDays(selected));
  const dayEvents = $derived(eventsOnDay(events, selected));
  const initial = (d: Date): string =>
    new Intl.DateTimeFormat(intlLocale(), { weekday: 'narrow' }).format(d);

  let startX = 0;
  let startY = 0;

  function down(e: PointerEvent): void {
    startX = e.clientX;
    startY = e.clientY;
  }
  function up(e: PointerEvent): void {
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) < SWIPE_DISTANCE || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    onSelect(addDays(selected, dx < 0 ? 1 : -1));
  }
</script>

<div class="space-y-3" data-timetable-day-view>
  <!-- The week arrows flank the strip (owner, 2026-12-21): one tap moves a whole week. -->
  <div class="flex items-center gap-1" data-day-strip-row>
    <Button
      variant="ghost"
      icon
      class="shrink-0"
      aria-label={m.timetable_prev_week()}
      onclick={() => onStep(-1)}
      data-week-prev
    >
      <ChevronLeft size={18} />
    </Button>
    <div
      class="grid min-w-0 flex-1 grid-cols-7 gap-1"
      role="group"
      aria-label={m.timetable_day_strip()}
      data-day-strip
    >
      {#each days as day (day.getTime())}
        {const active = $derived(sameDay(day, selected))}
        <Button
          variant="bare"
          class="flex flex-col items-center gap-0.5 rounded-2xl py-2 {active
            ? 'bg-accent text-on-accent'
            : 'text-text-main'}"
          aria-pressed={active}
          onclick={() => onSelect(day)}
          data-strip-day={day.getDate()}
        >
          <span class="text-xs font-medium">{initial(day)}</span>
          <span class="text-base font-bold">{day.getDate()}</span>
          <span
            class="h-1.5 w-1.5 rounded-full {eventsOnDay(events, day).length > 0
              ? active
                ? 'bg-on-accent'
                : 'bg-accent'
              : 'bg-transparent'}"
          ></span>
        </Button>
      {/each}
    </div>
    <Button
      variant="ghost"
      icon
      class="shrink-0"
      aria-label={m.timetable_next_week()}
      onclick={() => onStep(1)}
      data-week-next
    >
      <ChevronRight size={18} />
    </Button>
  </div>

  <div
    data-owns-horizontal-swipe
    class="touch-pan-y"
    onpointerdown={down}
    onpointerup={up}
    role="presentation"
  >
    {#if dayEvents.length === 0}
      <div data-day-empty>
        <EmptyState
          layout="inline"
          icon={CalendarOff}
          titleLevel="p"
          title={m.timetable_day_empty()}
        />
      </div>
    {:else}
      <TimetableTimeGrid days={[selected]} {events} {now} {onOpen} headerless />
    {/if}
  </div>
</div>
