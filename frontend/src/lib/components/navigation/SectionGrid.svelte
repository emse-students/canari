<script lang="ts">
  import type { HubRow } from './breadcrumb';
  import { guideAnchorWhen } from '$lib/guidance/guideAnchors.svelte';

  interface Props {
    /** Link rows only: a tile is a place, never an action. */
    rows: HubRow[];
    /** Names the list for assistive technology (Paraglide, from the caller). */
    label: string;
  }

  let { rows, label }: Props = $props();
</script>

<!--
  THE MENU'S GRID (owner, 2026-12-09, Facebook's Menu): each entry is an icon above a short label, three
  to a row on a phone and more on a wide screen. A tile is a real link, so Back, reload and sharing
  behave as in a `SectionHub` row; the card radius and the tokens are the hub's.
-->
<ul role="list" aria-label={label} class="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-5">
  {#each rows as row (row.key)}
    {#if row.href && row.icon}
      {@const Icon = row.icon}
      <li use:guideAnchorWhen={row.guideAnchor}>
        <a
          href={row.href}
          data-hub-tile={row.key}
          class="border-cn-border bg-cn-surface text-text-main hover:bg-cn-bg flex h-full flex-col items-start gap-2 rounded-2xl border p-3 shadow-sm transition-colors"
        >
          <Icon size={24} />
          <span class="text-sm font-bold hyphens-auto">{row.label}</span>
        </a>
      </li>
    {/if}
  {/each}
</ul>
