<script lang="ts">
  import { associationLogoSrc } from '$lib/associations/api';

  /**
   * The picture of ONE answer choice in a live game: the whole image, never cropped, small enough to
   * leave the text and the shape of the tile visible. `imageUrl` is the public media route the author
   * stored; `alt` is the answer's own text (the author's alternative, owner 2026-12-29), so a screen
   * reader hears the same words the sighted player reads.
   */
  let {
    imageUrl,
    alt = '',
    large = false,
  }: { imageUrl: string | null | undefined; alt?: string; large?: boolean } = $props();
  const src = $derived(associationLogoSrc(imageUrl));
</script>

{#if src}
  <img
    class="ci"
    class:large
    {src}
    {alt}
    loading="eager"
    decoding="async"
    data-testid="canaquiz-choice-image"
  />
{/if}

<style>
  .ci {
    display: block;
    width: auto;
    height: auto;
    max-width: 100%;
    max-height: 12vh;
    object-fit: contain;
    border-radius: var(--radius-lg);
  }
  .ci.large {
    max-height: 18vh;
  }
</style>
