<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import AnnouncementSection from '$lib/components/admin/platform/AnnouncementSection.svelte';
  import CampusesSection from '$lib/components/admin/platform/CampusesSection.svelte';
  import DataSection from '$lib/components/admin/platform/DataSection.svelte';
  import FeaturesSection from '$lib/components/admin/platform/FeaturesSection.svelte';
  import MaintenanceSection from '$lib/components/admin/platform/MaintenanceSection.svelte';
  import ProviderSection from '$lib/components/admin/platform/ProviderSection.svelte';
  import CredentialsSection from '$lib/components/admin/platform/CredentialsSection.svelte';
  import LydiaContractPanel from '$lib/components/admin/LydiaContractPanel.svelte';
  import VssSchemePanel from '$lib/components/admin/VssSchemePanel.svelte';
  import PlatformConfigJournal from '$lib/components/admin/PlatformConfigJournal.svelte';
  import SectionHub from '$lib/components/navigation/SectionHub.svelte';
  import { isGlobalAdmin } from '$lib/stores/user';
  import { platformChildRows, platformSectionLabel } from '$lib/admin/platformSections';
  import { loadLydiaCredentialsState } from '$lib/admin/lydiaCredentialsState.svelte';
  import { loadPlatformConfig, platformConfigState } from '$lib/admin/platformConfig.svelte';

  /** One section of the platform page: the route names it, the table of `platformSections.ts` guards it. */
  let { data } = $props();

  const section = $derived(data.section);
  const title = $derived(platformSectionLabel(section));

  onMount(() => {
    if (!isGlobalAdmin()) {
      void goto(resolve('/admin'), { replace: true });
      return;
    }
    // The hub of a section (Paiements) reads the config for its lines; the settings sections load
    // it themselves, a second load is a no-op answer from the same route.
    if (section === 'payments') {
      void loadPlatformConfig();
      void loadLydiaCredentialsState();
    }
  });
</script>

{#if section === 'maintenance'}
  <MaintenanceSection {title} />
{:else if section === 'payments'}
  <section class="space-y-4">
    <h2 class="text-text-main text-lg font-bold">{title}</h2>
    <SectionHub rows={platformChildRows('payments', platformConfigState.config)} label={title} />
  </section>
{:else if section === 'payments/provider'}
  <ProviderSection {title} />
{:else if section === 'payments/contract'}
  <section class="space-y-4">
    <LydiaContractPanel />
  </section>
{:else if section === 'payments/credentials'}
  <CredentialsSection />
{:else if section === 'features'}
  <FeaturesSection {title} />
{:else if section === 'data'}
  <DataSection {title} />
{:else if section === 'campuses'}
  <CampusesSection {title} />
{:else if section === 'announcement'}
  <AnnouncementSection {title} />
{:else if section === 'schemes'}
  <section class="space-y-4">
    <VssSchemePanel />
  </section>
{:else if section === 'journal'}
  <PlatformConfigJournal revision={platformConfigState.revision} />
{/if}
