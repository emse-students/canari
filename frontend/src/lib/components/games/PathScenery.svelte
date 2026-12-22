<script lang="ts">
  /**
   * THE SCENERY OF THE LEARNING PATH (owner mockup, 2026-11-28): a mine cart, a headframe and a heap of ore, drawn flat in
   * ONE tone (the muted text colour, faded) and spread along the path, one per family. Pure decoration: `aria-hidden`,
   * no text, nothing to read. The tone is a token, so both themes follow.
   */
  interface Props {
    kind: 'cart' | 'headframe' | 'ore';
    class?: string;
  }

  let { kind, class: className = '' }: Props = $props();
</script>

{#if kind === 'cart'}
  <svg
    aria-hidden="true"
    viewBox="0 0 70 46"
    class="text-text-muted pointer-events-none w-16 opacity-25 {className}"
    data-scenery="cart"
  >
    <polygon points="4,6 66,6 58,34 12,34" fill="currentColor" />
    <polygon points="10,0 26,0 22,6 14,6" fill="currentColor" class="shade-1" />
    <polygon points="28,0 50,2 46,6 30,6" fill="currentColor" class="shade-1" />
    <circle cx="20" cy="38" r="6" fill="currentColor" />
    <circle cx="50" cy="38" r="6" fill="currentColor" />
  </svg>
{:else if kind === 'headframe'}
  <svg
    aria-hidden="true"
    viewBox="0 0 80 150"
    class="text-text-muted pointer-events-none w-20 opacity-25 {className}"
    data-scenery="headframe"
  >
    <polygon points="12,150 34,10 46,10 68,150 58,150 40,30 22,150" fill="currentColor" />
    <polygon points="22,110 58,110 56,118 24,118" fill="currentColor" />
    <polygon points="28,70 52,70 51,77 29,77" fill="currentColor" />
    <circle cx="40" cy="14" r="11" fill="none" stroke="currentColor" stroke-width="5" />
    <polygon points="0,150 80,150 80,140 0,140" fill="currentColor" />
  </svg>
{:else}
  <svg
    aria-hidden="true"
    viewBox="0 0 80 50"
    class="text-text-muted pointer-events-none w-16 opacity-25 {className}"
    data-scenery="ore"
  >
    <polygon points="2,50 20,14 36,50" fill="currentColor" />
    <polygon points="26,50 46,4 66,50" fill="currentColor" class="shade-1" />
    <polygon points="52,50 66,24 80,50" fill="currentColor" class="shade-2" />
  </svg>
{/if}

<style>
  /* DEPTH BY SHADE, NEVER BY ALPHA: the whole svg fades as one layer (`opacity-25`), so a shape that
     sits behind another is an OPAQUE lighter tone of the same ink, mixed toward the page ground. A
     per-shape alpha would show a darker seam where two shapes overlap. */
  .shade-1 {
    fill: color-mix(in srgb, currentColor 78%, var(--cn-bg));
  }
  .shade-2 {
    fill: color-mix(in srgb, currentColor 62%, var(--cn-bg));
  }
</style>
