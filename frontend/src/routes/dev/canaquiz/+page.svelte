<script lang="ts">
  /** DEV ONLY (`+page.ts` answers 404 in every build): the game screens on invented data. */
  import type { Component } from 'svelte';
  import { Log } from '$lib/utils/Log';

  let Preview = $state<Component | null>(null);

  if (import.meta.env.DEV) {
    void import('../../../test/canaquizPreview/CanaquizPreview.svelte').then(
      (mod) => (Preview = mod.default as Component),
      (err) => Log.w('CANAQUIZ', 'ERROR: the preview did not load', err)
    );
  }
</script>

{#if Preview}
  <Preview />
{/if}
