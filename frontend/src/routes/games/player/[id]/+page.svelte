<script lang="ts">
  /**
   * THE MINESWEEPER PROFILE OF ONE PLAYER, `/games/player/<userId>` (owner, 2026-12-17): the face and the name, the ranking
   * badge, the record and the figures of their ranked wins, then their achievements by family. Reached from the ranking,
   * the small "N succes" counter of the Canari profile and the player's own Stats tab. The figures are the ONE component
   * the Stats tab draws too. What the server answers decides what is shown: another member never receives a count of defeats (the achievements of defeats are shown, they are earned).
   * docs/wiki/frontend/modules/minesweeper.md, "The player profile".
   */
  import { page } from '$app/state';
  import { resolve } from '$app/paths';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import UserName from '$lib/components/shared/UserName.svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import MinesweeperPlayerFigures from '$lib/components/games/MinesweeperPlayerFigures.svelte';
  import ProfileMinesweeperAchievements from '$lib/components/profile/ProfileMinesweeperAchievements.svelte';
  import {
    fetchMinesweeperPlayerProfile,
    type MinesweeperPlayerProfile,
  } from '$lib/minesweeper/api';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { currentUserId } from '$lib/stores/user';
  import { isAbsentUser } from '$lib/utils/users/absentUsers';
  import { profileHref } from '$lib/utils/users/profileHref';

  const userId = $derived(page.params.id ?? '');
  const self = $derived(userId !== '' && userId === currentUserId());

  let profile = $state<MinesweeperPlayerProfile | null>(null);
  let failed = $state(false);

  $effect(() => {
    const id = userId;
    profile = null;
    failed = false;
    if (!id) return;
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await fetchMinesweeperPlayerProfile(id);
        if (!cancelled) profile = loaded;
      } catch (error) {
        Log.w('games', `player profile failed to load: ${String(error)}`);
        if (!cancelled) failed = true;
      }
    })();
    return () => {
      cancelled = true;
    };
  });
</script>

<PageContainer width="reading">
  <PageHeader
    title={m.minesweeper_player_title()}
    backHref={resolve('/games')}
    backLabel={m.common_back()}
  />
  {#key userId}
    {#if failed}
      <p class="text-red-err text-sm font-semibold" role="alert">{m.minesweeper_player_failed()}</p>
    {:else if profile && !profile.visible}
      <EmptyState
        layout="inline"
        title={m.minesweeper_player_hidden()}
        titleLevel="p"
        data-testid="player-hidden"
      />
    {:else if profile?.visible}
      <header class="mb-4 flex flex-col items-center gap-2 text-center" data-testid="player-header">
        <Avatar {userId} size="xl" />
        <UserName
          {userId}
          link={false}
          class="text-cn-dark font-display max-w-full truncate text-xl font-bold"
        />
        <div class="flex flex-wrap items-center justify-center gap-2">
          {#if profile.rank !== null}
            <a
              href={resolve('/games')}
              class="border-accent/25 bg-accent/10 text-cn-dark text-2xs focus-visible:ring-accent-icon inline-flex items-center rounded-full border px-2.5 py-0.5 font-bold outline-none focus-visible:ring-2"
              data-testid="player-rank-badge"
            >
              {m.minesweeper_profile_badge({ rank: String(profile.rank) })}
            </a>
          {/if}
          {#if !isAbsentUser(userId)}
            <Button
              href={profileHref(userId)}
              variant="secondary"
              size="compact"
              data-testid="player-canari-link"
            >
              {m.minesweeper_player_canari_link()}
            </Button>
          {/if}
        </div>
      </header>
      {#if profile.won === 0}
        <EmptyState
          layout="inline"
          title={m.minesweeper_player_own_empty()}
          titleLevel="p"
          data-testid="player-own-empty"
        />
      {:else}
        <MinesweeperPlayerFigures {profile} />
      {/if}
      <!-- THE ACHIEVEMENTS BLOCK: heading plus ONE component, replaceable alone (the organisation of the achievements is
           being reconsidered by the owner); nothing above depends on it. -->
      <h2 class="text-cn-dark mt-6 mb-2 text-base font-bold">{m.minesweeper_player_ach_title()}</h2>
      <ProfileMinesweeperAchievements {userId} {self} />
    {/if}
  {/key}
</PageContainer>
