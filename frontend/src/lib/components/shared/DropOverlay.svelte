<script lang="ts">
  /**
   * The drop feedback of a `composerDropZone`: a dashed frame over the zone, drawn while a drag
   * carrying something droppable is over it. The zone's host must be `relative`; the overlay never
   * takes the pointer, so the drop still lands on what is underneath.
   */
  import { CloudUpload } from '@lucide/svelte';

  interface Props {
    /** The sentence the frame carries (localized by the caller). */
    label: string;
  }
  let { label }: Props = $props();
</script>

<div
  class="border-accent-icon bg-cn-surface/80 pointer-events-none absolute inset-1 z-20 flex items-center justify-center rounded-lg border-2 border-dashed"
  data-drop-overlay
>
  <span class="text-cn-ink flex items-center gap-2 text-sm font-bold">
    <CloudUpload size={18} strokeWidth={2.5} />
    {label}
  </span>
</div>
