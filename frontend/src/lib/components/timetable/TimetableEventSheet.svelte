<script lang="ts">
  /**
   * A CHOSEN LESSON ON A PHONE: a BOTTOM sheet (`FloatingSurface` in its sheet shape, so Back closes
   * it and it sits on the overlay stack). A desktop has no sheet: a click there pins the hover card
   * beside the lesson (`TimetableHoverCard`, owner 2026-12-19, "Le clic fige la carte").
   */
  import FloatingSurface from '$lib/components/ui/FloatingSurface.svelte';
  import TimetableEventDetail from './TimetableEventDetail.svelte';
  import type { CalEvent } from '$lib/timetable/timetableLogic';

  interface Props {
    event: CalEvent | null;
    onClose: () => void;
  }

  let { event, onClose }: Props = $props();
</script>

{#if event}
  <FloatingSurface
    open={true}
    asSheet={true}
    anchor={null}
    label={event.title}
    onClose={() => onClose()}
  >
    <div class="px-2 pb-3" data-timetable-bottom-sheet>
      <TimetableEventDetail {event} />
    </div>
  </FloatingSurface>
{/if}
