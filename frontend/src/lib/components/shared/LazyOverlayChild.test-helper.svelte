<script lang="ts">
  /** A loaded overlay that counts how often what derives from its `list` prop is computed. */
  let { list, busy, onDerive }: { list: string; busy: boolean; onDerive: () => void } = $props();

  const built = $derived.by(() => {
    onDerive();
    return `list of ${list}`;
  });
</script>

<p data-child data-busy={busy}>{built}</p>
