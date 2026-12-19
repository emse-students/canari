<script lang="ts">
  /**
   * What a lesson shows: its time, its link, then the room, the teacher and the description ONLY
   * when the person's link gave them (nothing is invented or inferred, owner 2026-12-18).
   */
  import { MapPin, Clock, UserRound, AlignLeft } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import { subjectColor } from '$lib/timetable/subjectColor';
  import { formatDayLong, formatTime, type CalEvent } from '$lib/timetable/timetableLogic';

  interface Props {
    event: CalEvent;
    /** The hover card omits the description (the pinned card and the phone sheet show it). */
    compact?: boolean;
  }

  let { event, compact = false }: Props = $props();

  const when = $derived(
    event.allDay
      ? `${formatDayLong(event.start)} · ${m.timetable_all_day()}`
      : `${formatDayLong(event.start)} · ${formatTime(event.start)} - ${formatTime(event.end)}`
  );
</script>

<div
  class="tt-block rounded-2xl p-3"
  style="--ev:{event.color};--subject:{subjectColor(event.title)}"
  data-timetable-detail
>
  <p class="text-text-muted text-xs font-semibold">{event.linkName}</p>
  <h3 class="text-text-main mt-0.5 text-base font-bold">{event.title}</h3>
  <ul class="text-text-main mt-2 space-y-1.5 text-sm">
    <li class="flex items-start gap-2">
      <Clock size={16} class="text-text-muted mt-0.5 shrink-0" />
      <span>{when}</span>
    </li>
    {#if event.room}
      <li class="flex items-start gap-2" data-detail-room>
        <MapPin size={16} class="text-text-muted mt-0.5 shrink-0" />
        <span><span class="sr-only">{m.timetable_detail_room()} : </span>{event.room}</span>
      </li>
    {/if}
    {#if event.teacher}
      <li class="flex items-start gap-2" data-detail-teacher>
        <UserRound size={16} class="text-text-muted mt-0.5 shrink-0" />
        <span><span class="sr-only">{m.timetable_detail_teacher()} : </span>{event.teacher}</span>
      </li>
    {/if}
    {#if event.description && !compact}
      <li class="flex items-start gap-2" data-detail-description>
        <AlignLeft size={16} class="text-text-muted mt-0.5 shrink-0" />
        <span class="whitespace-pre-line"
          ><span class="sr-only"
            >{m.timetable_detail_description()} :
          </span>{event.description}</span
        >
      </li>
    {/if}
  </ul>
</div>
