<script lang="ts">
  /**
   * THE CLASSIC MONTH GRID (owner, 2026-12-18: not the poster style of the associations' Agenda):
   * seven columns, a cell per day with up to three lessons as coloured chips and "+N autres" past
   * that. Choosing a day's chip opens the lesson; choosing "+N" opens that day in the list.
   */
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import { localizedWeekdays } from '$lib/calendar/monthGrid';
  import { intlLocale } from '$lib/utils/intlLocale';
  import { subjectColor } from '$lib/timetable/subjectColor';
  import { colourOverrides } from '$lib/timetable/personalLayerStore.svelte';
  import {
    eventsOnDay,
    formatTime,
    monthGrid,
    sameDay,
    type CalEvent,
  } from '$lib/timetable/timetableLogic';

  interface Props {
    anchor: Date;
    events: CalEvent[];
    now: Date;
    onOpen: (event: CalEvent, el: HTMLElement) => void;
    onHover?: (event: CalEvent | null, el: HTMLElement | null) => void;
    /** "+N autres" was chosen: show that day in the list. */
    onMore: (day: Date) => void;
  }

  let { anchor, events, now, onOpen, onHover, onMore }: Props = $props();

  const MAX_CHIPS = 3;
  const weeks = $derived(monthGrid(anchor));
  const names = $derived(localizedWeekdays(intlLocale(), 'short'));
</script>

<div class="border-cn-border bg-cn-surface overflow-hidden rounded-2xl border" data-timetable-month>
  <div class="border-cn-border grid grid-cols-7 border-b">
    {#each names as name (name)}
      <div class="text-text-muted px-2 py-2 text-center text-xs font-medium">{name}</div>
    {/each}
  </div>
  {#each weeks as week (week[0].getTime())}
    <div class="border-cn-border grid grid-cols-7 border-b last:border-b-0">
      {#each week as day (day.getTime())}
        {const dayEvents = $derived(eventsOnDay(events, day))}
        <div
          class="border-cn-border min-h-28 min-w-0 border-l p-1 first:border-l-0 {day.getMonth() ===
          anchor.getMonth()
            ? ''
            : 'bg-cn-surface-alt'}"
          data-month-cell={day.getDate()}
        >
          <div
            class="ml-auto flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold {sameDay(
              day,
              now
            )
              ? 'bg-accent text-on-accent'
              : day.getMonth() === anchor.getMonth()
                ? 'text-text-main'
                : 'text-text-muted'}"
          >
            {day.getDate()}
          </div>
          <div class="mt-0.5 flex flex-col gap-0.5">
            {#each dayEvents.slice(0, MAX_CHIPS) as e (e.key)}
              <Button
                variant="bare"
                class="tt-block min-w-0 truncate rounded-md px-1.5 py-0.5 text-left text-xs font-semibold"
                style="--ev:{e.color};--subject:{subjectColor(e.title, colourOverrides())}"
                data-timetable-lesson
                onclick={(ev: MouseEvent) => onOpen(e, ev.currentTarget as HTMLElement)}
                onmouseenter={(ev: MouseEvent) => onHover?.(e, ev.currentTarget as HTMLElement)}
                onmouseleave={() => onHover?.(null, null)}
                onfocus={(ev: FocusEvent) => onHover?.(e, ev.currentTarget as HTMLElement)}
                onblur={() => onHover?.(null, null)}
              >
                {#if !e.allDay}
                  <span class="text-text-muted font-normal">
                    {formatTime(e.start)}
                  </span>
                {/if}
                {e.title}
              </Button>
            {/each}
            {#if dayEvents.length > MAX_CHIPS}
              <Button variant="link" class="px-1 text-left text-xs" onclick={() => onMore(day)}>
                {m.timetable_more({ count: dayEvents.length - MAX_CHIPS })}
              </Button>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  {/each}
</div>
