<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import { Log } from '$lib/utils/Log';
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
    /**
     * Identifies the open detail (the route id): when it CHANGES, focus moves to the detail's heading, so
     * a keyboard or screen-reader reader who picked a row lands on what it opened, not on the row.
     */
    detailKey: string;
  }

  let { master, detail, detailOpen, detailKey }: Props = $props();

  let detailPane = $state<HTMLElement | null>(null);
  /** The key the focus was last moved for; the first run only records it (a page load is not a pick). */
  let lastKey: string | null = null;

  $effect(() => {
    const key = detailKey;
    const open = detailOpen;
    if (lastKey === null || key === lastKey) {
      lastKey = key;
      return;
    }
    lastKey = key;
    if (!open) return;
    void tick().then(() => {
      const heading = detailPane?.querySelector<HTMLElement>('h1, h2');
      if (!heading) {
        Log.d('MasterDetail', `no heading in the detail of ${key}: focus left where it is`);
        return;
      }
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      Log.d('MasterDetail', `focus moved to the heading of the detail ${key}`);
    });
  });
</script>

<!--
  THE MASTER-DETAIL SHELL (owner, 2026-12-08, item 4: "a list and its detail side by side where the
  page has both"). It sits INSIDE a `PageContainer` of width `grid` and carries the one rule of
  the shape, so no page invents its own: a master of a fixed width (20rem) at the left, the detail
  at the reading measure (`PAGE_WIDTHS.reading`, never a number written here) beside it, the pair
  centred; the master pins at the column's top (`--page-column-top`, the token a sticky aside must
  pin at) so a long detail does not scroll the list away.

  The master is a plain block, NOT a landmark: the list inside it already carries the one name.

  Below `lg` it is the phone's page-by-page navigation, unchanged: the list OR the detail, chosen by
  the route (`detailOpen`), never by a width read in script - two renderings of one tree, no
  `matchMedia`, so a resize cannot desynchronise them (section-navigation.md stays as decided).
-->
<div
  class="lg:grid lg:grid-cols-[20rem_minmax(0,42.5rem)] lg:items-start lg:justify-center lg:gap-8"
  data-master-detail
>
  <div
    data-master
    class="{detailOpen
      ? 'hidden lg:block'
      : ''} lg:sticky lg:top-(--page-column-top) lg:max-h-[calc(100dvh-var(--page-column-top)*2)] lg:overflow-y-auto"
  >
    {@render master()}
  </div>
  <div
    bind:this={detailPane}
    data-detail
    class="min-w-0 [&_h1:focus]:outline-none [&_h2:focus]:outline-none {PAGE_WIDTHS.reading} {detailOpen
      ? ''
      : 'hidden lg:block'}"
  >
    {@render detail()}
  </div>
</div>
