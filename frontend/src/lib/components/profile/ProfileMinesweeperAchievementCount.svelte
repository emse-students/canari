<script lang="ts">
  import { resolve } from '$app/paths';
  import { earnedCount, type MinesweeperAchievementsView } from '$lib/minesweeper/achievements';
  import {
    fetchMinesweeperUserAchievements,
    fetchMyMinesweeperAchievements,
  } from '$lib/minesweeper/api';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** Profile owner whose count to show. */
    userId: string;
    /** True on one's own profile (the own endpoint), false on someone else's (the public one). */
    self?: boolean;
  }

  let { userId, self = false }: Props = $props();

  let count = $state(0);

  $effect(() => {
    const id = userId;
    const own = self;
    count = 0;
    if (!id) return;
    let cancelled = false;
    void (async () => {
      try {
        const view: MinesweeperAchievementsView = own
          ? await fetchMyMinesweeperAchievements()
          : await fetchMinesweeperUserAchievements(id);
        if (!cancelled) count = earnedCount(view.earned);
      } catch (error) {
        // Optional badge: a failed load draws nothing, and says why in the log.
        console.warn('[minesweeper] achievements count failed to load', id, error);
      }
    })();
    return () => {
      cancelled = true;
    };
  });
</script>

<!-- ONE SMALL COUNTER, "N succes", OPENING THE MINESWEEPER PROFILE (owner, 2026-12-16); nothing before the first one. -->
{#if count > 0}
  <a
    href={resolve('/games/player/[id]', { id: userId })}
    class="border-accent/25 bg-accent/10 text-cn-dark text-2xs focus-visible:ring-accent-icon mt-2 inline-flex items-center rounded-full border px-2.5 py-0.5 font-bold outline-none focus-visible:ring-2"
    title={m.minesweeper_ach_count_badge_title()}
    data-testid="minesweeper-achievement-count"
  >
    {m.minesweeper_ach_count_badge({ count: String(count) })}
  </a>
{/if}
