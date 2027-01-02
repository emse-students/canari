<script lang="ts">
  import AdminPageHeader from '$lib/components/admin/AdminPageHeader.svelte';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { Wrench } from '@lucide/svelte';
  import SectionHub from '$lib/components/navigation/SectionHub.svelte';
  import { isGlobalAdmin } from '$lib/stores/user';
  import { m } from '$lib/paraglide/messages';
  import { platformHubGroups } from '$lib/admin/platformSections';
  import { loadPlatformConfig, platformConfigState } from '$lib/admin/platformConfig.svelte';

  /**
   * THE HUB OF THE PLATFORM PAGE (owner, 2026-12-23: "il y a vraiment beaucoup de choses dessus"):
   * a few grouped rows, each one line of state read from the ONE config load, and every setting one
   * level down. Design: docs/wiki/frontend/admin-platform-redesign.md.
   */
  const groups = $derived(platformHubGroups(platformConfigState.config));

  onMount(() => {
    if (!isGlobalAdmin()) {
      void goto(resolve('/admin'), { replace: true });
      return;
    }
    void loadPlatformConfig();
  });
</script>

<div class="space-y-6">
  <AdminPageHeader
    icon={Wrench}
    title={m.admin_platform_label()}
    description={m.admin_platform_subtitle()}
  />

  {#each groups as group (group.key)}
    <section class="space-y-2" aria-labelledby="platform-group-{group.key}">
      <h3 id="platform-group-{group.key}" class="text-text-muted px-1 text-xs font-bold">
        {group.label}
      </h3>
      <SectionHub rows={group.rows} label={group.label} />
    </section>
  {/each}
</div>
