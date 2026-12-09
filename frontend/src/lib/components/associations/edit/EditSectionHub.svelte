<script lang="ts">
  import SectionHub from '$lib/components/navigation/SectionHub.svelte';
  import type { EditHubView } from '$lib/associations/editSectionView';

  interface Props {
    view: EditHubView;
    /** Names every list for assistive technology (Paraglide, from the caller). */
    label: string;
  }

  let { view, label }: Props = $props();
</script>

<!--
  THE MANAGEMENT HUB (owner, 2026-12-09): five HEADED groups of rows, then the bottom zone (archive
  or delete) apart. Shared by the association and the list routes; the groups come from the registry
  (`editHubLayout`), never from the route.
-->
<div class="space-y-6" data-edit-hub>
  {#each view.groups as group (group.key)}
    <section data-hub-group={group.key} class="space-y-2">
      <h2 class="text-text-muted px-1 text-xs font-bold tracking-wide uppercase">{group.label}</h2>
      <SectionHub rows={group.rows} label={`${label} - ${group.label}`} />
    </section>
  {/each}
  {#if view.bottom.length > 0}
    <div data-hub-bottom class="border-cn-border border-t pt-6">
      <SectionHub rows={view.bottom} {label} />
    </div>
  {/if}
</div>
