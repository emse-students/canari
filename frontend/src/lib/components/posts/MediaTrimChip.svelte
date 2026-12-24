<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { Scissors } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';

  /**
   * The "Raccourcir" chip stacked ABOVE the caption chip on the bottom-left of a VIDEO thumbnail in the post composer and
   * editor: it opens the trim sheet. It turns accent once the video carries a trim, as the caption
   * chip does for a caption.
   */
  interface Props {
    /** This video already carries a trim. */
    trimmed: boolean;
    onclick: () => void;
  }

  let { trimmed, onclick }: Props = $props();
</script>

<Button
  variant="bare"
  {onclick}
  aria-label={m.video_trim_action()}
  class="text-2xs focus-visible:ring-accent-icon absolute bottom-8 left-1 flex items-center gap-1 rounded-full px-2 py-1 font-bold outline-none before:absolute before:-inset-1.5 before:content-[''] focus-visible:ring-2 {trimmed
    ? 'bg-accent text-on-accent'
    : 'bg-black/60 text-white'}"
  data-trim-chip
>
  <Scissors size={12} strokeWidth={2.5} />
  {m.video_trim_action()}
</Button>
