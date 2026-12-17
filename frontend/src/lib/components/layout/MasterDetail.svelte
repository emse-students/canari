<script lang="ts">
  import type { Snippet } from 'svelte';
  import { PAGE_WIDTHS } from './pageWidth';

  interface Props {
    /** The list: sections, rows, the thing one picks from. Already carries its own heading. */
    master: Snippet;
    /** What the pick opens (the current child route). */
    detail: Snippet;
    /**
     * Whether a detail is open. On a phone ONE of the two shows: the detail when this is true, the
     * master otherwise. From `lg` up both show, side by side.
     */
    detailOpen: boolean;
    /** Names the two regions for assistive technology (Paraglide, from the caller). */
    masterLabel: string;
  }

  let { master, detail, detailOpen, masterLabel }: Props = $props();
</script>

<!--
  THE MASTER-DETAIL SHELL (owner, 2026-12-08, item 4: "a list and its detail side by side where the
  page has both"). It sits INSIDE a `PageContainer` of width `grid` and carries the one rule of
  the shape, so no page invents its own: a master of a fixed width (20rem) at the left, the detail
  at the reading measure (`PAGE_WIDTHS.reading`, never a number written here) beside it, the pair
  centred; the master pins at the column's top (`--page-column-top`, the token a sticky aside must
  pin at) so a long detail does not scroll the list away.

  Below `lg` it is the phone's page-by-page navigation, unchanged: the list OR the detail, chosen by
  the route (`detailOpen`), never by a width read in script - two renderings of one tree, no
  `matchMedia`, so a resize cannot desynchronise them (section-navigation.md stays as decided).
-->
<div
  class="lg:grid lg:grid-cols-[20rem_minmax(0,42.5rem)] lg:items-start lg:justify-center lg:gap-8"
  data-master-detail
>
  <section
    aria-label={masterLabel}
    data-master
    class="{detailOpen
      ? 'hidden lg:block'
      : ''} lg:sticky lg:top-(--page-column-top) lg:max-h-[calc(100dvh-var(--page-column-top)*2)] lg:overflow-y-auto"
  >
    {@render master()}
  </section>
  <div data-detail class="min-w-0 {PAGE_WIDTHS.reading} {detailOpen ? '' : 'hidden lg:block'}">
    {@render detail()}
  </div>
</div>
