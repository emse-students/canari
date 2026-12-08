<script lang="ts">
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import PrinciplesDocument from '$lib/components/settings/PrinciplesDocument.svelte';
  import { settingsTrail } from '$lib/settings/settingsSections';
  import { m } from '$lib/paraglide/messages';

  // Settings > About > Nos principes: the page hangs under "About", where it is reached from.
  const crumbs = $derived([
    ...settingsTrail('about', m.settings_page_title()),
    { label: m.settings_principles_label(), href: '/settings/principes' },
  ]);
</script>

<PageHeader
  title={crumbs[crumbs.length - 1].label}
  backHref={crumbs[crumbs.length - 2].href}
  backLabel={m.common_back_to({ label: crumbs[crumbs.length - 2].label })}
/>

<div class="space-y-6 md:space-y-8">
  <PrinciplesDocument />
</div>
