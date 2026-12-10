<script lang="ts">
  /**
   * A test stand-in for `PostCard` that can be deleted: it draws its `post.id` and a button calling
   * `onDelete`, the way the real card does for an editor of the publisher.
   */
  import Button from '$lib/components/ui/Button.svelte';

  let { post, onDelete }: { post?: { id: string }; onDelete?: () => void } = $props();
</script>

<div data-stub="deletable-card">
  <span>{post?.id ?? ''}</span>
  <Button data-stub-delete onclick={() => onDelete?.()}>delete</Button>
</div>
