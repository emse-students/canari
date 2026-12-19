<script lang="ts">
  import { onMount } from 'svelte';
  import {
    fetchMinesweeperPlayerProfile,
    fetchMyMinesweeperAchievements,
    type VisibleMinesweeperProfile,
  } from '$lib/minesweeper/api';
  import {
    earnedCount,
    listAchievements,
    type AchievementCard,
  } from '$lib/minesweeper/achievements';
  import MinesweeperAchievementBadge from '$lib/components/profile/MinesweeperAchievementBadge.svelte';
  import MinesweeperPlayerFigures from './MinesweeperPlayerFigures.svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { resolve } from '$app/paths';
  import { currentUserId } from '$lib/stores/userState.svelte';

  /**
   * The "Stats" tab of the Games page: the caller's own RANKED profile, drawn by the ONE figures component the player
   * page also uses (owner, 2026-12-17), then the strip of earned achievements. Loads on mount, so the tab costs nothing
   * until opened.
   */
  let profile = $state<VisibleMinesweeperProfile | null>(null);
  let loading = $state(true);
  let failed = $state(false);
  /** The earned achievements and the size of the catalogue; null until read, or when the read failed (the strip is then absent, the figures are not). */
  let earnedCards = $state<AchievementCard[] | null>(null);
  let earnedTotal = $state(0);

  onMount(async () => {
    const achievements = fetchMyMinesweeperAchievements().then(
      (view) => {
        earnedCards = listAchievements(view.earned)
          .flatMap((g) => g.cards)
          .filter((c) => c.earned);
        earnedTotal = view.total;
        Log.d('games', `stats strip: ${earnedCount(view.earned)} of ${view.total}`);
      },
      (err) => Log.w('games', `stats achievements strip failed: ${String(err)}`)
    );
    try {
      const id = currentUserId();
      if (!id) throw new Error('no signed-in account');
      const own = await fetchMinesweeperPlayerProfile(id);
      // The caller's own profile is always visible to them; anything else is a defect worth the failure screen.
      if (!own.visible) throw new Error('own profile reported hidden');
      profile = own;
    } catch (err) {
      Log.w('games', `stats load failed: ${String(err)}`);
      profile = null;
      failed = true;
    } finally {
      loading = false;
    }
    await achievements;
  });
</script>

{#if loading}
  <p class="text-text-muted text-sm">…</p>
{:else if failed}
  <p class="text-red-err text-sm font-semibold" role="alert">{m.minesweeper_stats_failed()}</p>
{:else if profile}
  <div data-testid="games-stats">
    {#if profile.won === 0}
      <p class="text-text-muted mb-3 text-sm">{m.minesweeper_stats_empty()}</p>
    {:else}
      <MinesweeperPlayerFigures {profile} />
    {/if}
  </div>

  {#if earnedCards !== null}
    <section
      class="bg-cn-surface border-cn-border mt-4 rounded-lg border px-3 py-3"
      data-testid="games-stats-achievements"
    >
      {#snippet stripHead()}
        <span>{m.minesweeper_ach_strip_title()}</span>
        <span
          >{m.minesweeper_ach_strip_of({
            earned: String(earnedCards?.length ?? 0),
            total: String(earnedTotal),
          })}</span
        >
      {/snippet}
      {#if currentUserId()}
        <a
          href={resolve('/games/player/[id]', { id: currentUserId() ?? '' })}
          class="text-text-muted text-2xs mb-1.5 flex items-baseline justify-between font-bold"
        >
          {@render stripHead()}
        </a>
      {:else}
        <p class="text-text-muted text-2xs mb-1.5 flex items-baseline justify-between font-bold">
          {@render stripHead()}
        </p>
      {/if}
      <ul class="flex flex-wrap gap-2">
        {#each earnedCards as card (card.id)}
          <li title={card.name} aria-label={card.name}>
            <MinesweeperAchievementBadge
              id={card.id}
              colour={card.colour}
              art={card.art}
              size={40}
            />
          </li>
        {/each}
      </ul>
    </section>
  {/if}
{/if}
