<script lang="ts">
  /**
   * THE LIST: lessons grouped by day, from `from` for `days` days (a week on a phone's strip, the
   * month or the window elsewhere). Days with nothing are left out; the whole being empty says so.
   */
  import { StickyNote } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import { subjectColor } from '$lib/timetable/subjectColor';
  import { colourOverrides, noteOfEvent } from '$lib/timetable/personalLayerStore.svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import {
    addDays,
    dayKey,
    eventsOnDay,
    formatDayLong,
    formatTime,
    sameDay,
    startOfDay,
    type CalEvent,
  } from '$lib/timetable/timetableLogic';

  interface Props {
    from: Date;
    days: number;
    events: CalEvent[];
    now: Date;
    onOpen: (event: CalEvent, el: HTMLElement) => void;
  }

  let { from, days, events, now, onOpen }: Props = $props();

  const groups = $derived(
    Array.from({ length: days }, (_, i) => addDays(startOfDay(from), i))
      .map((day) => ({ day, items: eventsOnDay(events, day) }))
      .filter((g) => g.items.length > 0)
  );
</script>

{#if groups.length === 0}
  <div data-timetable-list-empty>
    <EmptyState layout="inline" titleLevel="p" title={m.timetable_list_empty()} />
  </div>
{:else}
  <div class="space-y-4" data-timetable-list>
    {#each groups as g (dayKey(g.day))}
      <section>
        <h3
          class="mb-1.5 px-1 text-sm font-bold capitalize {sameDay(g.day, now)
            ? 'text-accent-text'
            : 'text-text-main'}"
        >
          {formatDayLong(g.day)}
        </h3>
        <ul
          class="border-cn-border bg-cn-surface divide-cn-border divide-y overflow-hidden rounded-2xl border"
        >
          {#each g.items as e (e.key)}
            <li>
              <Button
                variant="bare"
                class="tt-block flex w-full items-start gap-3 px-3 py-2.5 text-left"
                style="--ev:{e.color};--subject:{subjectColor(e.title, colourOverrides())}"
                data-timetable-lesson
                onclick={(ev: MouseEvent) => onOpen(e, ev.currentTarget as HTMLElement)}
              >
                <span class="text-text-muted w-24 shrink-0 text-xs font-medium">
                  {e.allDay
                    ? m.timetable_all_day()
                    : `${formatTime(e.start)} - ${formatTime(e.end)}`}
                </span>
                <span class="min-w-0">
                  <span class="text-text-main flex items-center gap-1 text-sm font-bold">
                    <span class="truncate">{e.title}</span>
                    {#if noteOfEvent(e)}
                      <StickyNote
                        size={13}
                        class="text-text-muted shrink-0"
                        aria-label={m.timetable_layer_note_marker()}
                        data-note-marker
                      />
                    {/if}
                  </span>
                  {#if e.room}
                    <span class="text-text-muted block truncate text-xs">
                      {e.room}
                    </span>
                  {/if}
                </span>
              </Button>
            </li>
          {/each}
        </ul>
      </section>
    {/each}
  </div>
{/if}
