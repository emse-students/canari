<script lang="ts">
  import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
  import { associationAccentHex } from '$lib/associations/accent';
  import { breaksOnDay, eventCardsOnDay, eventOwners } from '$lib/calendar/feedEvents';
  import { localizedWeekdays, monthGridDays } from '$lib/calendar/monthGrid';
  import { getLocale } from '$lib/paraglide/runtime';
  import { m } from '$lib/paraglide/messages';
  import { isToday } from '$lib/utils/dates';
  import Button from '$lib/components/ui/Button.svelte';

  /**
   * THE PHONE'S MONTH: the poster shrunk to what a thumb can use (owner, 2026-12-18). A cell is a
   * day number and up to three colour bars, "+N" past that; today is its number in an accent circle;
   * the selected day is tinted. The handle folds the month onto the week of the selected day to give
   * the list below the room. Which events fall on a day is the grid's own rule (`feedEvents`).
   */
  interface Props {
    focusDate: Date;
    events: AssociationCalendarFeedEvent[];
    selectedDay: number | null;
    folded: boolean;
    onSelect: (day: number) => void;
    onToggleFold: () => void;
  }

  let { focusDate, events, selectedDay, folded, onSelect, onToggleFold }: Props = $props();

  const MAX_BARS = 3;
  const weekdays = $derived(localizedWeekdays(getLocale(), 'short').map((w) => w.slice(0, 1)));
  const cells = $derived(monthGridDays(focusDate));
  /** The weeks, each seven cells; folded keeps the one holding the selected day (else the first). */
  const weeks = $derived.by(() => {
    const all: (number | null)[][] = [];
    for (let i = 0; i < cells.length; i += 7) all.push(cells.slice(i, i + 7));
    if (!folded) return all;
    const held = all.find((week) => selectedDay !== null && week.includes(selectedDay));
    return [held ?? all[0]];
  });

  function barColours(day: number): string[] {
    return eventCardsOnDay(events, focusDate, day).map((ev) =>
      associationAccentHex({
        id: eventOwners(ev)[0].associationId,
        color: eventOwners(ev)[0].color,
      })
    );
  }
</script>

<div data-agenda-mini-month>
  <div class="grid grid-cols-7">
    {#each weekdays as w, i (i)}
      <div class="text-text-muted py-1 text-center text-xs font-semibold">{w}</div>
    {/each}
  </div>
  <div class="grid grid-cols-7" role="grid" aria-label={m.calendar_month_grid_label()}>
    {#each weeks as week, wi (wi)}
      {#each week as day, di (di)}
        {#if day === null}
          <div aria-hidden="true"></div>
        {:else}
          {@const bars = barColours(day)}
          {@const today = isToday(new Date(focusDate.getFullYear(), focusDate.getMonth(), day))}
          {@const selected = selectedDay === day}
          {@const isBreak = breaksOnDay(events, focusDate, day).length > 0}
          <Button
            variant="bare"
            role="gridcell"
            aria-selected={selected}
            aria-label="{day}{bars.length > 0
              ? `, ${m.calendar_day_event_count({ count: bars.length })}`
              : ''}"
            onclick={() => onSelect(day)}
            class="flex h-16 flex-col items-center gap-1 rounded-xl pt-1.5 transition-colors {selected
              ? 'bg-accent/15'
              : di >= 5
                ? 'bg-cn-bg/50'
                : ''} {isBreak ? 'opacity-70' : ''}"
          >
            <span
              class="flex h-6 min-w-6 items-center justify-center rounded-full text-sm font-bold {today
                ? 'bg-accent text-on-accent'
                : 'text-text-main'}">{day}</span
            >
            <span class="flex w-full flex-col items-stretch gap-0.5 px-1.5">
              {#each bars.slice(0, MAX_BARS) as colour, bi (bi)}
                <i class="block h-1 rounded-full" style="background:{colour};"></i>
              {/each}
            </span>
            {#if bars.length > MAX_BARS}
              <span class="text-text-muted text-2xs -mt-0.5 leading-none font-bold"
                >+{bars.length - MAX_BARS}</span
              >
            {/if}
          </Button>
        {/if}
      {/each}
    {/each}
  </div>
  <Button
    variant="bare"
    class="mx-auto mt-1 flex h-6 w-16 items-center justify-center"
    aria-label={folded ? m.calendar_unfold_month() : m.calendar_fold_month()}
    aria-expanded={!folded}
    onclick={onToggleFold}
  >
    <span class="bg-text-muted/30 block h-1 w-10 rounded-full"></span>
  </Button>
</div>
