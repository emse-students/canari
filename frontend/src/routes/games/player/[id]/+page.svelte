<script lang="ts">
  /**
   * THE MINESWEEPER PROFILE OF ONE PLAYER, `/games/player/<userId>` (owner, 2026-12-16): the full list of their
   * achievements. Reached from the small "N succes" badge of the main profile. docs/wiki/frontend/modules/minesweeper.md.
   */
  import { page } from '$app/state';
  import { resolve } from '$app/paths';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import ProfileMinesweeperAchievements from '$lib/components/profile/ProfileMinesweeperAchievements.svelte';
  import { m } from '$lib/paraglide/messages';
  import { currentUserId } from '$lib/stores/user';

  const userId = $derived(page.params.id ?? '');
  const self = $derived(userId !== '' && userId === currentUserId());
</script>

<PageContainer width="reading">
  <PageHeader
    title={m.minesweeper_ach_profile_title()}
    backHref={resolve('/games')}
    backLabel={m.common_back()}
  />
  {#key userId}
    <ProfileMinesweeperAchievements {userId} {self} />
  {/key}
</PageContainer>
