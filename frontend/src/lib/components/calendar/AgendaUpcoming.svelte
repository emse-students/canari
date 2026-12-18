<script lang="ts">
  import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
  import {
    eventAccentColor,
    eventOwnersLabel,
    formatEventTimeRange,
    groupEventsByDayInRange,
  } from '$lib/calendar/feedEvents';
  import { m } from '$lib/paraglide/messages';
  import { intlLocale } from '$lib/utils/intlLocale';
  import { isToday } from '$lib/utils/dates';
  import Button from '$lib/components/ui/Button.svelte';

  /**
   * THE AGENDA'S LIST OF DAYS - "A venir" in the column and the drawer, the selected day on a phone.
   *
   * PLAIN ROWS, NO BOXES (owner, 2026-12-18): a colour dot, the title, the time and the organisers,
   * grouped under the day. It is the ONLY list on the desktop agenda; the grid beside it is the
   * poster. Which events fall on which day is `groupEventsByDayInRange`, the rule the grid and the
   * phone's schedule already share.
   */
  interface Props {
    events: AssociationCalendarFeedEvent[];
    /** First day listed. */
    fromDay: Date;
    /** Last day listed, inclusive. */
    toDay: Date;
    onEventClick: (event: AssociationCalendarFeedEvent) => void;
    /** Said when no day in the range has an event. */
    emptyText: string;
  }

  let { events, fromDay, toDay, onEventClick, emptyText }: Props = $props();

  const groups = $derived(
    groupEventsByDayInRange(
      events.filter((event) => event.kind !== 'break'),
      fromDay,
      toDay
    )
  );

  function dayLabel(date: Date): string {
    const label = new Intl.DateTimeFormat(intlLocale(), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }).format(date);
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
</script>

{#if groups.length === 0}
  <p class="text-text-muted px-1 py-6 text-sm">{emptyText}</p>
{:else}
  <div class="flex flex-col gap-5" data-agenda-upcoming>
    {#each groups as group (group.date.getTime())}
      <section>
        <h3
          class="text-text-muted mb-1 px-1 text-xs font-bold {isToday(group.date)
            ? 'text-accent-text'
            : ''}"
        >
          {dayLabel(group.date)}{#if isToday(group.date)}
            <span class="ml-1 font-semibold normal-case">· {m.calendar_upcoming_today()}</span>{/if}
        </h3>
        <ul>
          {#each group.events as ev (ev.id)}
            {@const owners = eventOwnersLabel(ev, null)}
            <li>
              <Button
                variant="bare"
                class="hover:bg-cn-bg flex w-full items-start gap-3 rounded-lg px-1 py-2 text-left transition-colors {ev.status ===
                'pending'
                  ? 'opacity-60'
                  : ''}"
                title={ev.status === 'pending'
                  ? m.calendar_event_pending_title({ title: ev.title })
                  : undefined}
                onclick={() => onEventClick(ev)}
              >
                <span
                  class="mt-1.5 h-3 w-3 shrink-0 rounded-full"
                  style="background:{eventAccentColor(ev)};"
                  aria-hidden="true"
                ></span>
                <span class="min-w-0 flex-1">
                  <span class="text-text-main block text-sm font-semibold">{ev.title}</span>
                  <span class="text-text-muted block text-xs">
                    {formatEventTimeRange(ev)}{#if owners}
                      · {owners}{/if}
                  </span>
                </span>
              </Button>
            </li>
          {/each}
        </ul>
      </section>
    {/each}
  </div>
{/if}
