<script lang="ts">
  /** Test stand-in for the shared Avatar: records which user it was asked to draw. */
  let { userId }: { userId: string } = $props();
</script>

<span data-avatar-stub={userId}></span>
