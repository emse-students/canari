<script lang="ts">
  /** A caller of `LazyOverlay` whose `busy` and `list` change under the open overlay. */
  import LazyOverlay from './LazyOverlay.svelte';
  import Child from './LazyOverlayChild.test-helper.svelte';

  interface Props {
    load: () => Promise<{ default: typeof Child }>;
    onClose: () => void;
    onDerive: () => void;
  }

  let { load, onClose, onDerive }: Props = $props();

  let busy = $state(false);
  let list = $state('reels');

  export function set(next: { busy?: boolean; list?: string }) {
    busy = next.busy ?? busy;
    list = next.list ?? list;
  }
</script>

<LazyOverlay name="test" {load} {onClose}>
  {#snippet children(Loaded)}
    <Loaded {list} {busy} {onDerive} />
  {/snippet}
</LazyOverlay>
