<script lang="ts">
  import { CloudOff } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
</script>

<!-- The screen is drawing the device's saved copy: said, never silent (the server was unreachable). -->
<div
  role="status"
  data-saved-copy
  class="bg-cn-surface-alt text-text-muted flex items-center gap-2 rounded-xl px-4 py-3 text-sm"
>
  <CloudOff size={16} class="shrink-0" />
  <span>{m.offline_saved_copy_notice()}</span>
</div>
