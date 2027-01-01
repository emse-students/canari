<script lang="ts">
  import { associationLogoSrc } from '$lib/associations/api';

  /**
   * The picture of a live question: the whole image, never cropped (a plan or a map is often what
   * the question asks about), sized to leave room for the answers on a phone and for the prompt on a
   * projected screen. `imageUrl` is the public media route the author stored; the src goes through
   * the public media base, so a native shell reaches the API. The alternative text is the author's
   * (empty: the picture is decorative to a screen reader, the prompt carries the question).
   */
  let {
    imageUrl,
    alt = '',
    large = false,
  }: { imageUrl: string | null | undefined; alt?: string | null; large?: boolean } = $props();
  const src = $derived(associationLogoSrc(imageUrl));
</script>

{#if src}
  <figure class={['qi', { large }]} data-testid="canaquiz-question-image">
    <img {src} alt={alt ?? ''} loading="eager" decoding="async" />
  </figure>
{/if}

<style>
  .qi {
    margin: 0;
    display: flex;
    justify-content: center;
    min-height: 0;
    max-width: 100%;
  }
  .qi img {
    display: block;
    width: auto;
    height: auto;
    max-width: 100%;
    max-height: 28vh;
    object-fit: contain;
    border-radius: var(--radius-lg);
  }
  .qi.large img {
    max-height: 42vh;
  }
</style>
