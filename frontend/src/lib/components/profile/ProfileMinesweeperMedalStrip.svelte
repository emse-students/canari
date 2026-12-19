<script lang="ts">
  import { resolve } from '$app/paths';
  import { stripCards, type MinesweeperAchievementsView } from '$lib/minesweeper/achievements';
  import {
    fetchMinesweeperUserAchievements,
    fetchMyMinesweeperAchievements,
  } from '$lib/minesweeper/api';
  import { m } from '$lib/paraglide/messages';
  import MinesweeperMedalStrip from './MinesweeperMedalStrip.svelte';

  interface Props {
    /** Profile owner whose strip to show. */
    userId: string;
    /** True on one's own profile (the own endpoint), false on someone else's (the public one). */
    self?: boolean;
  }

  let { userId, self = false }: Props = $props();

  let cards = $state<ReturnType<typeof stripCards>>([]);

  $effect(() => {
    const id = userId;
    const own = self;
    cards = [];
    if (!id) return;
    let cancelled = false;
    void (async () => {
      try {
        const view: MinesweeperAchievementsView = own
          ? await fetchMyMinesweeperAchievements()
          : await fetchMinesweeperUserAchievements(id);
        if (!cancelled) cards = stripCards(view);
      } catch (error) {
        // Optional block: a failed load draws nothing, and says why in the log.
        console.warn('[minesweeper] medal strip failed to load', id, error);
      }
    })();
    return () => {
      cancelled = true;
    };
  });
</script>

<!-- THE PROFILE STRIP, a link to the Minesweeper profile where the whole shelf is (owner, 2026-12-19). -->
{#if cards.length > 0}
  <a
    href={resolve('/games/player/[id]', { id: userId })}
    class="focus-visible:ring-accent-icon mt-2 inline-flex rounded-full outline-none focus-visible:ring-2"
    title={m.minesweeper_ach_count_badge_title()}
    data-testid="profile-medal-strip"
  >
    <MinesweeperMedalStrip {cards} />
  </a>
{/if}
