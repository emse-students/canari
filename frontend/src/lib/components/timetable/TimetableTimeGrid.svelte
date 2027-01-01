<script lang="ts">
  /**
   * THE HOURLY GRID shared by the desktop WEEK (seven columns) and the phone's DAY (one): a column
   * per day, a block per lesson placed by its time, overlapping lessons side by side
   * (`layoutDay`), a line for now, and a strip of all-day lessons above. The phone has no hourly
   * WEEK (owner, 2026-12-18): this component is given one day there.
   */
  import { StickyNote } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import { blockLayout, readTypeScale } from '$lib/timetable/blockLayout';
  import { intlLocale } from '$lib/utils/intlLocale';
  import { subjectColor } from '$lib/timetable/subjectColor';
  import { colourOverrides, noteOfEvent } from '$lib/timetable/personalLayerStore.svelte';
  import {
    eventsOnDay,
    formatTime,
    hourBounds,
    layoutDay,
    minutesOfDay,
    sameDay,
    type CalEvent,
    type PlacedEvent,
  } from '$lib/timetable/timetableLogic';

  interface Props {
    days: Date[];
    events: CalEvent[];
    now: Date;
    /** A lesson was chosen (click, tap, Enter). */
    onOpen: (event: CalEvent, el: HTMLElement) => void;
    /** The pointer or focus is on a lesson (null when it left): the hover card of the desktop. */
    onHover?: (event: CalEvent | null, el: HTMLElement | null) => void;
    /** Hide the day headers (the phone draws its own strip above). */
    headerless?: boolean;
  }

  let { days, events, now, onOpen, onHover, headerless = false }: Props = $props();

  /** The height of one hour, in rem: the grid is drawn from it, never from pixels. */
  const HOUR_REM = 3.5;

  const columns = $derived(
    days.map((day) => ({
      day,
      allDay: eventsOnDay(events, day).filter((e) => e.allDay),
      placed: layoutDay(events, day),
    }))
  );
  const bounds = $derived(hourBounds(columns.flatMap((c) => c.placed)));
  const hours = $derived(
    Array.from({ length: bounds.last - bounds.first }, (_, i) => bounds.first + i)
  );
  const anyAllDay = $derived(columns.some((c) => c.allDay.length > 0));
  const todayIndex = $derived(days.findIndex((d) => sameDay(d, now)));
  const nowMin = $derived(minutesOfDay(now));
  const showNow = $derived(
    todayIndex >= 0 && nowMin >= bounds.first * 60 && nowMin <= bounds.last * 60
  );
  const template = $derived(`3.5rem repeat(${days.length}, minmax(0, 1fr))`);

  const weekday = (d: Date): string =>
    new Intl.DateTimeFormat(intlLocale(), { weekday: 'short' }).format(d).replace(/\.$/, '');
  const hourLabel = (h: number): string => formatTime(new Date(2000, 0, 1, h, 0));

  /** A block's height in rem, from its minutes. */
  function blockHeight(p: PlacedEvent): number {
    return ((p.endMin - p.startMin) / 60) * HOUR_REM;
  }

  /** What a block shows for its height: the title over the lines it has, then the time and teacher. */
  let typeScale = $state(readTypeScale());
  // `--type-scale` is published on the root's inline style (Dynamic Type, the text-size setting): follow it.
  $effect(() => {
    const observer = new MutationObserver(() => (typeScale = readTypeScale()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    return () => observer.disconnect();
  });
  function layoutOf(p: PlacedEvent) {
    return blockLayout(blockHeight(p), Boolean(p.event.teacher), typeScale);
  }

  function blockStyle(p: PlacedEvent): string {
    const top = ((p.startMin - bounds.first * 60) / 60) * HOUR_REM;
    const height = blockHeight(p);
    const width = 100 / p.columns;
    return `top:${top}rem;height:${height}rem;left:${p.column * width}%;width:${width}%`;
  }
</script>

<div class="border-cn-border bg-cn-surface overflow-hidden rounded-2xl border" data-timetable-grid>
  {#if !headerless}
    <div class="border-cn-border grid border-b" style:grid-template-columns={template}>
      <div></div>
      {#each columns as col (col.day.getTime())}
        <div class="px-2 py-2 text-center" data-day-header>
          <div class="text-text-muted text-xs font-medium">{weekday(col.day)}</div>
          <div
            class="mx-auto mt-0.5 flex h-8 w-8 items-center justify-center rounded-full text-base font-bold {sameDay(
              col.day,
              now
            )
              ? 'bg-accent text-on-accent'
              : 'text-text-main'}"
          >
            {col.day.getDate()}
          </div>
        </div>
      {/each}
    </div>
  {/if}

  {#if anyAllDay}
    <div
      class="border-cn-border grid border-b"
      style:grid-template-columns={template}
      data-all-day-row
    >
      <div class="text-text-muted text-2xs px-1 py-1 text-right">{m.timetable_all_day()}</div>
      {#each columns as col (col.day.getTime())}
        <div class="flex min-w-0 flex-col gap-1 p-1">
          {#each col.allDay as e (e.key)}
            <Button
              variant="bare"
              class="tt-block min-w-0 truncate rounded-lg px-2 py-0.5 text-left text-xs font-semibold"
              style="--ev:{e.color};--subject:{subjectColor(e.title, colourOverrides())}"
              data-timetable-lesson
              onclick={(ev: MouseEvent) => onOpen(e, ev.currentTarget as HTMLElement)}
            >
              {e.title}
            </Button>
          {/each}
        </div>
      {/each}
    </div>
  {/if}

  <div
    class="relative grid"
    style:grid-template-columns={template}
    style:height="{hours.length * HOUR_REM}rem"
  >
    <div class="relative">
      {#each hours as h (h)}
        <div
          class="text-text-muted text-2xs absolute right-1 -translate-y-1/2"
          style:top="{(h - bounds.first) * HOUR_REM}rem"
        >
          {hourLabel(h)}
        </div>
      {/each}
    </div>
    {#each columns as col, i (col.day.getTime())}
      <div class="border-cn-border relative border-l" data-day-column>
        {#each hours as h (h)}
          <div
            class="border-cn-border absolute inset-x-0 border-t"
            style:top="{(h - bounds.first) * HOUR_REM}rem"
          ></div>
        {/each}
        {#each col.placed as p (p.event.key)}
          <div class="absolute px-px py-px" style={blockStyle(p)}>
            <Button
              variant="bare"
              class="tt-block flex h-full w-full min-w-0 flex-col overflow-hidden rounded-lg px-2 py-1 text-left"
              style="--ev:{p.event.color};--subject:{subjectColor(
                p.event.title,
                colourOverrides()
              )}"
              aria-label="{p.event.title}, {formatTime(p.event.start)}"
              data-timetable-lesson
              onclick={(ev: MouseEvent) => onOpen(p.event, ev.currentTarget as HTMLElement)}
              onmouseenter={(ev: MouseEvent) => onHover?.(p.event, ev.currentTarget as HTMLElement)}
              onmouseleave={() => onHover?.(null, null)}
              onfocus={(ev: FocusEvent) => onHover?.(p.event, ev.currentTarget as HTMLElement)}
              onblur={() => onHover?.(null, null)}
            >
              {const look = $derived(layoutOf(p))}
              <span
                class="text-text-main overflow-hidden text-xs leading-tight font-bold wrap-anywhere"
                style="display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:{look.titleLines}"
                data-title-lines={look.titleLines}
                data-block-title
              >
                {p.event.title}
              </span>
              {#if look.showMeta}
                <span
                  class="text-text-muted text-2xs flex items-center gap-1 truncate"
                  data-block-meta
                >
                  {formatTime(p.event.start)}{p.event.room ? ` · ${p.event.room}` : ''}
                  {#if noteOfEvent(p.event)}
                    <StickyNote
                      size={11}
                      class="shrink-0"
                      aria-label={m.timetable_layer_note_marker()}
                      data-note-marker
                    />
                  {/if}
                </span>
              {/if}
              {#if look.showTeacher}
                <span class="text-text-muted text-2xs truncate" data-block-teacher>
                  {p.event.teacher}
                </span>
              {/if}
            </Button>
          </div>
        {/each}
        {#if showNow && i === todayIndex}
          <div
            class="bg-red-err pointer-events-none absolute inset-x-0 z-10 h-0.5"
            style:top="{((nowMin - bounds.first * 60) / 60) * HOUR_REM}rem"
            role="separator"
            aria-label={m.timetable_now_line()}
            data-now-line
          >
            <span class="bg-red-err absolute -top-1 -left-1 h-2.5 w-2.5 rounded-full"></span>
          </div>
        {/if}
      </div>
    {/each}
  </div>
</div>

<style>
  /* A lesson block: the SUBJECT's colour as a faint tint (`--subject`, `timetable/subjectColor.ts`;
     the link's own colour when a block has none) and the LINK's colour as the thick edge, so the
     text keeps the theme's own contrast in both themes. */
  :global(.tt-block) {
    background: color-mix(in srgb, var(--subject, var(--ev)) 18%, var(--color-cn-surface));
    border-left: 0.25rem solid var(--ev);
  }
  /* HOVER IS AN OUTLINE, NOT A DARKER TINT: at 28 % the muted text on a light subject colour fell to
     about 4.0:1; the tint stays at 18 % (>= 4.5:1 on every slot, both themes) and the edge says "this
     one". */
  :global(.tt-block:hover) {
    box-shadow: inset 0 0 0 0.125rem
      color-mix(in srgb, var(--subject, var(--ev)) 70%, var(--color-text-main));
  }
</style>
