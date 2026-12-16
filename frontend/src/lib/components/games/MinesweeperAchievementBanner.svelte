<script lang="ts">
  import { Award } from '@lucide/svelte';
  import {
    achievementCard,
    highestTiers,
    type UnlockedAchievement,
  } from '$lib/minesweeper/achievements';
  import MinesweeperAchievementBadge from '$lib/components/profile/MinesweeperAchievementBadge.svelte';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** What the verified win just unlocked, as the submit answered. */
    unlocked: readonly UnlockedAchievement[];
  }

  let { unlocked }: Props = $props();

  /** The highest tier per id (a gold win announces the gold, not the bronze and silver it also holds). */
  const cards = $derived(
    highestTiers(unlocked)
      .map((item) => achievementCard(item))
      .filter((c): c is NonNullable<typeof c> => c !== null)
  );
</script>

<!--
  THE ONLY PLACE AN ACHIEVEMENT IS ANNOUNCED (owner, 2026-12-15, charter principle 3): a small banner on the end of
  the game, in the screen the player is already looking at. No push. (The list lives on the minesweeper profile.)
-->
{#if cards.length > 0}
  <div
    class="border-accent/25 bg-accent/10 text-cn-dark flex max-w-full flex-col gap-1 rounded-xl border px-3 py-2 text-left"
    role="status"
    data-testid="minesweeper-achievement-banner"
  >
    <p class="text-accent-icon flex items-center gap-1.5 text-xs font-bold">
      <Award size={14} strokeWidth={2.5} />
      {cards.length === 1 ? m.minesweeper_ach_banner_one() : m.minesweeper_ach_banner_many()}
    </p>
    <ul class="flex flex-col gap-0.5">
      {#each cards as card (card.id)}
        <li class="flex items-center gap-2 text-sm font-bold" data-achievement={card.id}>
          <MinesweeperAchievementBadge id={card.id} colour={card.colour} art={card.art} size={28} />
          <span>
            {card.name}
            {#if card.description}
              <span class="text-text-muted text-xs font-medium">{card.description}</span>
            {/if}
          </span>
        </li>
      {/each}
    </ul>
  </div>
{/if}
