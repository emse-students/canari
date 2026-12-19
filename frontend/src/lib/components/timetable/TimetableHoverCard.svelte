<script lang="ts">
  /**
   * THE HOVER CARD of a desktop pointer: a small card beside the lesson under it, never taking the
   * pointer (the lesson itself stays the target), placed from the lesson's own rectangle.
   */
  import TimetableEventDetail from './TimetableEventDetail.svelte';
  import type { CalEvent } from '$lib/timetable/timetableLogic';

  interface Props {
    event: CalEvent | null;
    anchor: HTMLElement | null;
  }

  let { event, anchor }: Props = $props();

  /** Room the card needs to the right of the lesson before it flips to the left. */
  const CARD_WIDTH = 288;
  const GAP = 8;

  const place = $derived.by(() => {
    if (!event || !anchor) return null;
    const r = anchor.getBoundingClientRect();
    const fitsRight = r.right + GAP + CARD_WIDTH <= window.innerWidth;
    const left = fitsRight ? r.right + GAP : Math.max(GAP, r.left - GAP - CARD_WIDTH);
    const top = Math.max(GAP, Math.min(r.top, window.innerHeight - 200));
    return { left, top };
  });
</script>

{#if event && place}
  <div
    class="bg-surface-elevated border-cn-border pointer-events-none fixed z-50 w-72 rounded-2xl border p-1 shadow-xl"
    style:left="{place.left}px"
    style:top="{place.top}px"
    role="tooltip"
    data-timetable-hover-card
  >
    <TimetableEventDetail {event} compact />
  </div>
{/if}
