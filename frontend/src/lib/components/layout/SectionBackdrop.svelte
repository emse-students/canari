<script lang="ts">
  /**
   * THE DECORATED BACKDROP BEHIND THE APP (owner, 2026-12-18): soft colour blobs and five small
   * outline patterns, tinted by section. Static: no animation, no filter, no blur.
   *
   * A DESKTOP-WIDTH window draws the tint AND the patterns and cross-fades (OPACITY, 200 ms) between
   * two sections, which needs a keyed layer. A PHONE (owner, 2026-12-19: the drawings blinked when
   * changing screens) draws the tint only, in ONE persistent layer whose `data-section` changes: no
   * node is created or destroyed on navigation, so nothing can blink. Under reduced motion the fade
   * is 0 and the same persistent layer is used.
   *
   * Everything visual is in `app.css` (`.section-backdrop`); this draws the nodes. It sits first in
   * the shell, `aria-hidden`, under every surface.
   */
  import { fade } from 'svelte/transition';
  import { MOTIF_PATHS, motifsOf } from '$lib/backdrop/backdropMotifs';
  import type { BackdropSection } from '$lib/backdrop/backdropSection';
  import { backdropState } from '$lib/backdrop/backdropStore.svelte';

  interface Props {
    /** The section whose backdrop is drawn. */
    section: BackdropSection;
  }

  let { section }: Props = $props();
  const motifs = $derived(backdropState.motifs ? motifsOf(section) : []);
</script>

{#snippet content()}
  <div class="section-backdrop-blobs"></div>
  {#each motifs as motif (motif.name)}
    <svg
      class="section-backdrop-motif"
      viewBox="0 0 24 24"
      style="--dx:{motif.desktop.x};--dy:{motif.desktop.y};--dr:{motif.desktop.rotate};--px:{motif
        .phone.x};--py:{motif.phone.y};--pr:{motif.phone.rotate}"
    >
      {#each MOTIF_PATHS[motif.name] as d (d)}
        <path {d} />
      {/each}
    </svg>
  {/each}
{/snippet}

{#if backdropState.fadeMs > 0}
  {#key section}
    <div
      class="section-backdrop"
      data-section={section}
      aria-hidden="true"
      transition:fade|global={{ duration: backdropState.fadeMs }}
    >
      {@render content()}
    </div>
  {/key}
{:else}
  <div class="section-backdrop" data-section={section} aria-hidden="true">
    {@render content()}
  </div>
{/if}
