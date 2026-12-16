<script lang="ts">
  import { answerShape } from '$lib/canaquiz/gameView';

  /** The glyph of answer `index`: triangle, diamond, circle or star, so colour is never the only cue. */
  let { index, class: className = '' }: { index: number; class?: string } = $props();
  const shape = $derived(answerShape(index));
</script>

<svg
  class="sh {className}"
  viewBox="0 0 24 24"
  fill="currentColor"
  aria-hidden="true"
  data-shape={shape}
>
  {#if shape === 'triangle'}
    <polygon points="12,3 22,20 2,20" />
  {:else if shape === 'diamond'}
    <polygon points="12,2 22,12 12,22 2,12" />
  {:else if shape === 'circle'}
    <circle cx="12" cy="12" r="9.5" />
  {:else}
    <polygon points="12,2 14.9,8.6 22,9.3 16.6,14 18.2,21 12,17.3 5.8,21 7.4,14 2,9.3 9.1,8.6" />
  {/if}
</svg>
