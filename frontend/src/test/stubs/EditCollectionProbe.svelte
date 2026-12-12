<script lang="ts">
  /** Test stub for EditCollectionTab: exposes the props a route passed, as data attributes. */
  let { showLydia, showDelegation }: { showLydia: boolean; showDelegation: boolean } = $props();
</script>

<div
  data-probe="collection"
  data-lydia={String(showLydia)}
  data-delegation={String(showDelegation)}
></div>
