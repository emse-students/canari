<script lang="ts">
  /** Stands in for `MailSenderAvatar` in the row faces test: whose face would be drawn. */
  let { address }: { address: string | null } = $props();
</script>

<span data-sender-stub={address}></span>
