<script lang="ts">
  /**
   * A CHOSEN LESSON: a SIDE sheet on a desktop (the grid stays usable beside it), a BOTTOM sheet on a
   * phone (`FloatingSurface` in its sheet shape, so Back closes it and it sits on the overlay stack).
   */
  import { X } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import FloatingSurface from '$lib/components/ui/FloatingSurface.svelte';
  import TimetableEventDetail from './TimetableEventDetail.svelte';
  import type { CalEvent } from '$lib/timetable/timetableLogic';

  interface Props {
    event: CalEvent | null;
    desktop: boolean;
    onClose: () => void;
  }

  let { event, desktop, onClose }: Props = $props();

  function onKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && event && desktop) onClose();
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if event && desktop}
  <aside
    class="border-cn-border bg-surface-elevated fixed inset-y-0 right-0 z-40 flex w-96 max-w-full flex-col border-l shadow-2xl"
    aria-label={event.title}
    data-timetable-side-sheet
  >
    <div class="flex items-center justify-end p-2">
      <Button variant="ghost" icon aria-label={m.timetable_detail_close()} onclick={onClose}>
        <X size={18} />
      </Button>
    </div>
    <div class="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
      <TimetableEventDetail {event} />
    </div>
  </aside>
{:else if event}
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
