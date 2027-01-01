<script lang="ts">
  import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
  import { localizedWeekdays } from '$lib/calendar/monthGrid';
  import { dayMarks, weekDaysOf, squareOf } from '$lib/calendar/agendaPhoneList';
  import { getLocale } from '$lib/paraglide/runtime';
  import { m } from '$lib/paraglide/messages';
  import { intlLocale } from '$lib/utils/intlLocale';
  import { isToday } from '$lib/utils/dates';
  import Button from '$lib/components/ui/Button.svelte';

  /**
   * THE PHONE AGENDA'S WEEK: seven days, a number and up to three colour dots each (owner,
   * 2026-12-21). It is a remote control for the list under it, not a second view of the data: a
   * tap says "take me to that day", and the week arrows move the strip and the list together.
   * Which events fall on a day is the grid's own rule, through `dayMarks`.
   */
  interface Props {
    weekStart: Date;
    events: AssociationCalendarFeedEvent[];
    /** The day the reader tapped, tinted; null when none. */
    selectedDay: Date | null;
    onSelect: (day: Date) => void;
  }

  let { weekStart, events, selectedDay, onSelect }: Props = $props();

  const letters = $derived(localizedWeekdays(getLocale(), 'short').map((w) => w.slice(0, 1)));
  const days = $derived(weekDaysOf(weekStart));
  const fullDay = $derived(
    new Intl.DateTimeFormat(intlLocale(), { weekday: 'long', day: 'numeric', month: 'long' })
  );

  function isSelected(day: Date): boolean {
    return selectedDay !== null && squareOf(selectedDay).getTime() === squareOf(day).getTime();
  }
</script>

<div class="grid grid-cols-7" data-agenda-week-strip>
  {#each days as day, i (day.getTime())}
    {const marks = $derived(dayMarks(events, day))}
    {const today = $derived(isToday(day))}
    {const selected = $derived(isSelected(day))}
    <Button
      variant="bare"
      aria-pressed={selected}
      aria-label="{fullDay.format(day)}{marks.count > 0
        ? `, ${m.calendar_day_event_count({ count: marks.count })}`
        : ''}"
      onclick={() => onSelect(day)}
      class="flex flex-col items-center gap-1 rounded-xl py-1.5 transition-colors {selected
        ? 'bg-accent/15'
        : ''} {marks.isBreak ? 'opacity-70' : ''}"
      data-agenda-week-day
    >
      <span class="text-text-muted text-xs font-semibold">{letters[i]}</span>
      <span
        class="flex h-8 min-w-8 items-center justify-center rounded-full text-sm font-bold {today
          ? 'bg-accent text-on-accent'
          : 'text-text-main'}"
      >
        {day.getDate()}
      </span>
      <span class="flex h-1.5 items-center gap-0.5" aria-hidden="true">
        {#each marks.colours as colour, ci (ci)}
          <i class="block h-1.5 w-1.5 rounded-full" style="background:{colour};"></i>
        {/each}
      </span>
    </Button>
  {/each}
</div>
