<script lang="ts">
  /**
   * THE DECORATED BACKDROP BEHIND THE APP (owner, 2026-12-18): soft colour blobs and five small
   * outline patterns, tinted by section. Static: no animation, no filter, no blur. The only motion is
   * the OPACITY cross-fade between two sections, 200 ms on a desktop-width window and none under
   * reduced motion (`backdropFadeMs`).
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
  const motifs = $derived(motifsOf(section));
</script>

{#key section}
  <div
    class="section-backdrop"
    data-section={section}
    aria-hidden="true"
    transition:fade|global={{ duration: backdropState.fadeMs }}
  >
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
  </div>
{/key}
