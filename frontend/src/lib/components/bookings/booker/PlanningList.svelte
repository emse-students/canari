<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import Button from '$lib/components/ui/Button.svelte';
  import { Plus } from '@lucide/svelte';
  import type { BookerResource, BookerSpace, SlotUnit } from '$lib/bookings/api';
  import {
    formatBookingRange,
    formatDay,
    formatTimeRange,
    isOfferedStart,
    unitText,
    isInvitedUnit,
  } from '$lib/bookings/grid';
  import type { GridRun } from '$lib/bookings/gridRuns';
  import type { PlanningDay } from '$lib/bookings/planning';
  import HolderAvatar from '$lib/components/bookings/booker/HolderAvatar.svelte';
  import { guideAnchorWhen } from '$lib/guidance/guideAnchors.svelte';
  import { m } from '$lib/paraglide/messages';

  /**
   * THE WEEK AS A LIST, FOR A PHONE (owner, 2026-11-01; supersedes D48 there): the seven days one
   * under the other, each a run of rows - a booking, a block, a free stretch, a stretch not offered
   * now - as the agenda's schedule list is. A taken row opens its reading (`onOpen`, the same sheet
   * the grid opens); a FREE row opens the range form prefilled with its stretch (`onFree`); the
   * button at the bottom opens it blank (`onAdd`), held ABOVE the bottom bar (`--bottom-nav-reserve`). Nothing is painted with a finger. The list is the
   * week the grid would draw, read once: `days` come from `planningDays`.
   */
  interface Props {
    days: PlanningDay[];
    space: BookerSpace;
    resource: BookerResource;
    nowMs: number;
    lastRefusedStart: number | null;
    /** The organiser's dashboard: free rows are blockable whatever the window says. */
    blockMode: boolean;
    /** The day the strip selected: the list scrolls to it. */
    focusDate: string;
    today: string;
    /** The first-time hint's anchor id for the "+" button, or undefined when no hint points at it. */
    guideAnchorId?: string;
    onOpen: (unit: SlotUnit) => void;
    onFree: (run: GridRun) => void;
    onAdd: () => void;
  }

  let {
    days,
    space,
    resource,
    nowMs,
    lastRefusedStart,
    blockMode,
    focusDate,
    today,
    guideAnchorId,
    onOpen,
    onFree,
    onAdd,
  }: Props = $props();

  const offered = (unit: SlotUnit) =>
    isOfferedStart(space, unit, nowMs, lastRefusedStart, blockMode);

  let list = $state<HTMLElement | null>(null);
  /** The day the list has honoured: null until the first draw, which already sits at the top. */
  let honoured: string | null = null;
  $effect(() => {
    const date = focusDate;
    // `days` is read so the effect runs again when a week moved to is drawn: a day of a week not
    // read yet has no section to scroll to, and is honoured once it has.
    void days;
    if (!list) return;
    if (honoured === null) {
      honoured = date;
      return;
    }
    if (date === honoured) return;
    const section = list.querySelector<HTMLElement>(`[data-day="${date}"]`);
    if (!section) return;
    honoured = date;
    section.scrollIntoView?.();
  });

  const rowClass = (run: GridRun, takeable: boolean) =>
    run.kind === 'booked'
      ? run.units[0].state === 'booked' && run.units[0].booking.mine
        ? 'border-accent/60 bg-accent/25 text-text-main'
        : 'border-cn-border bg-control-fill text-text-main'
      : run.kind === 'blocked'
        ? 'border-red-err/30 bg-red-err/10 text-red-err'
        : takeable
          ? 'border-green-ok/30 bg-green-ok/10 text-green-ok'
          : 'border-cn-border/60 bg-cn-bg/60 text-text-muted';
</script>

<div bind:this={list} class="space-y-1" data-planning>
  {#each days as day (day.date)}
    <section data-day={day.date} aria-label={formatDay(day.date)} class="scroll-mt-2">
      <h3
        class="px-1 pt-3 pb-1.5 text-xs font-bold {day.date === today
          ? 'text-text-main'
          : 'text-text-muted'}"
      >
        {formatDay(day.date)}{day.state === 'closed' ? ` - ${m.bookings_day_closed()}` : ''}
      </h3>
      <ul class="space-y-1.5">
        {#each day.rows as run (`${run.startMs}-${run.endMs}-${run.lane}`)}
          {const unit = $derived(run.units[0])}
          {const takeable = $derived(run.kind === 'free' && offered(unit))}
          {const text = $derived(unitText(unit, run.kind !== 'closed'))}
          {const time = $derived(formatTimeRange(run.startMs, run.endMs, space.timeZone))}
          <li>
            {#if run.kind === 'closed'}
              <div
                class="flex items-center gap-3 rounded-xl border px-3 py-2.5 text-sm {rowClass(
                  run,
                  false
                )}"
              >
                <span class="w-28 shrink-0 text-xs font-bold tabular-nums">{time}</span>
                <span class="min-w-0 truncate">{text}</span>
              </div>
            {:else}
              <Button
                variant="bare"
                data-row={run.kind}
                aria-label={m.bookings_cell_label({
                  resource: resource.name,
                  time: formatBookingRange(run.startMs, run.endMs, space.timeZone),
                  state: text,
                })}
                disabled={run.kind === 'free' && !takeable}
                onclick={() => (run.kind === 'free' ? onFree(run) : onOpen(unit))}
                class="focus-visible:ring-accent-icon flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left text-sm outline-none focus-visible:ring-2 disabled:cursor-default {rowClass(
                  run,
                  takeable
                )}"
              >
                <span class="w-28 shrink-0 text-xs font-bold tabular-nums">{time}</span>
                {#if run.kind === 'booked'}
                  <HolderAvatar {unit} />
                {/if}
                <span class="min-w-0 flex-1 truncate font-semibold">{text}</span>
                {#if isInvitedUnit(unit)}
                  <span class="text-text-muted text-2xs shrink-0" data-invited>
                    {m.bookings_cell_invited()}
                  </span>
                {/if}
                {#if takeable}
                  <Plus size={18} aria-hidden="true" />
                {/if}
              </Button>
            {/if}
          </li>
        {/each}
      </ul>
    </section>
  {/each}
</div>

<Button
  variant="bare"
  onclick={onAdd}
  {@attach fromAction(guideAnchorWhen, () => guideAnchorId)}
  aria-label={blockMode ? m.bookings_planning_add_block() : m.bookings_planning_add()}
  class="bg-accent text-on-accent hover:bg-accent-hover focus-visible:ring-accent-icon sticky bottom-[calc(var(--bottom-nav-reserve)+1rem)] z-20 mt-4 ml-auto flex h-14 w-14 items-center justify-center rounded-full shadow-lg outline-none focus-visible:ring-2"
>
  <Plus size={28} aria-hidden="true" />
</Button>
