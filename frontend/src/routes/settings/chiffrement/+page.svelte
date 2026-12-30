<script lang="ts">
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import EncryptionGuideDocument from '$lib/components/settings/EncryptionGuideDocument.svelte';
  import { settingsTrail } from '$lib/settings/settingsSections';
  import { m } from '$lib/paraglide/messages';

  // Settings > About > Comprendre le chiffrement: hangs under "About" like "Nos principes".
  const trail = $derived([
    ...settingsTrail('about', m.settings_page_title()),
    { label: m.settings_encryption_guide_label(), href: '/settings/chiffrement' },
  ]);
</script>

<PageHeader
  title={trail[trail.length - 1].label}
  backHref={trail[trail.length - 2].href}
  backLabel={m.common_back_to({ label: trail[trail.length - 2].label })}
/>

<div class="space-y-6 md:space-y-8">
  <EncryptionGuideDocument />
</div>
