<script lang="ts">
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import SettingsPreferencesSection from '$lib/components/settings/SettingsPreferencesSection.svelte';
  import SettingsNotificationsSection from '$lib/components/settings/SettingsNotificationsSection.svelte';
  import SettingsTimetableSection from '$lib/components/settings/SettingsTimetableSection.svelte';
  import SettingsSecuritySection from '$lib/components/settings/SettingsSecuritySection.svelte';
  import SettingsBackupSection from '$lib/components/settings/SettingsBackupSection.svelte';
  import SettingsAboutSection from '$lib/components/settings/SettingsAboutSection.svelte';
  import SettingsStorageSection from '$lib/components/settings/SettingsStorageSection.svelte';
  import SettingsBlockedSection from '$lib/components/settings/SettingsBlockedSection.svelte';
  import SettingsDangerZone from '$lib/components/settings/SettingsDangerZone.svelte';
  import { settingsTrail } from '$lib/settings/settingsSections';
  import { m } from '$lib/paraglide/messages';

  // `+page.ts` has already refused an unknown segment, so `data.section` is always a real key.
  let { data } = $props();
  const section = $derived(data.section);
  const trail = $derived(settingsTrail(section, m.settings_page_title()));
</script>

<PageHeader
  title={trail[trail.length - 1].label}
  backHref={trail[0].href}
  backLabel={m.common_back_to({ label: trail[0].label })}
/>

<div class="space-y-6 md:space-y-8">
  {#if section === 'preferences'}
    <SettingsPreferencesSection />
  {:else if section === 'notifications'}
    <SettingsNotificationsSection />
  {:else if section === 'timetable'}
    <SettingsTimetableSection />
  {:else if section === 'security'}
    <SettingsSecuritySection />
  {:else if section === 'backup'}
    <SettingsBackupSection />
  {:else if section === 'blocked'}
    <SettingsBlockedSection />
  {:else if section === 'about'}
    <SettingsAboutSection />
  {:else if section === 'storage'}
    <SettingsStorageSection />
  {:else if section === 'danger'}
    <SettingsDangerZone />
  {/if}
</div>
