<script lang="ts">
  /** Stands in for `GroupAvatar`: the props it would draw from, nothing fetched. */
  let {
    id,
    imageMediaId = null,
    name = '',
  }: { id: string; imageMediaId?: string | null; name?: string } = $props();
</script>

<span data-group-avatar-stub data-id={id} data-image={imageMediaId ?? ''} data-name={name}></span>
