<script lang="ts">
  import { Settings } from '@lucide/svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import { m } from '$lib/paraglide/messages';
</script>

<!-- The hub itself is drawn by the layout, as the master of the master-detail shell. This is what
     the DETAIL side shows on a wide window while no section is open; a phone never shows it (the
     shell hides the detail until a section opens). -->
<EmptyState
  icon={Settings}
  title={m.settings_detail_empty_title()}
  description={m.settings_detail_empty_description()}
/>
