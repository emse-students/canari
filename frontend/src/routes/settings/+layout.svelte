<script lang="ts">
  import { resolve } from '$app/paths';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import MasterDetail from '$lib/components/layout/MasterDetail.svelte';
  import SettingsHub from '$lib/components/settings/SettingsHub.svelte';
  import { m } from '$lib/paraglide/messages';
  import { currentUserId } from '$lib/stores/user';

  let { children } = $props();

  /** A section is open when the route is anything under /settings but the hub itself. */
  const detailOpen = $derived(page.route.id !== '/settings');

  // The guard tests for an ACCOUNT session, not `session.isLoggedIn` (which means "MLS is
  // ready"). Those two diverge whenever the OIDC session is valid but MLS init failed, and
  // bouncing to /login there produced an endless ping-pong: the login page saw a live refresh
  // cookie and sent the user straight back. Sections that need MLS handle its absence
  // themselves. It lives in the layout so the hub and every section share the ONE guard.
  onMount(() => {
    if (!currentUserId()) {
      const back = encodeURIComponent(page.url.pathname);
      void goto(resolve(`login?returnTo=${back}`), { replace: true });
    }
  });
</script>

<!-- THE SETTINGS ARE A MASTER-DETAIL (owner, 2026-12-08): the hub at the left and the open section
     beside it from `lg` up, one or the other on a phone. -->
<PageContainer width="grid">
  <MasterDetail {detailOpen} masterLabel={m.settings_page_title()}>
    {#snippet master()}
      <SettingsHub />
    {/snippet}
    {#snippet detail()}
      {@render children?.()}
    {/snippet}
  </MasterDetail>
</PageContainer>
