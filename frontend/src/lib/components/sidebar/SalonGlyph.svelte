<script lang="ts">
  /**
   * The `#` or lock in front of a salon row, as a static inline SVG. It is the one icon the
   * communities sidebar draws once PER ROW, and a `@lucide/svelte` icon costs a component, a
   * derived attribute spread and one `<svelte:element>` per path at every mount, where this is a
   * template clone (docs/wiki/frontend/community-open-budget.md). The paths are Lucide's `hash` and
   * `lock` (ISC); every other icon stays a `@lucide/svelte` component.
   */
  interface Props {
    /** A private salon draws the lock, an open one the `#`. */
    isPrivate: boolean;
  }

  let { isPrivate }: Props = $props();
</script>

<svg
  width="16"
  height="16"
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="2"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  data-salon-glyph={isPrivate ? 'lock' : 'hash'}
>
  {#if isPrivate}
    <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  {:else}
    <line x1="4" x2="20" y1="9" y2="9" />
    <line x1="4" x2="20" y1="15" y2="15" />
    <line x1="10" x2="8" y1="3" y2="21" />
    <line x1="16" x2="14" y1="3" y2="21" />
  {/if}
</svg>
