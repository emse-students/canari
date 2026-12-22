<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  /** A test stand-in for `CreatePostForm`: one button that chooses "En direct". */
  let {
    onGoLive,
  }: {
    onGoLive: (t: { associationId: string | null; associationName: string | null }) => void;
  } = $props();
</script>

<Button
  variant="bare"
  type="button"
  data-stub="composer-go-live"
  onclick={() => onGoLive({ associationId: null, associationName: null })}
>
  go live
</Button>
