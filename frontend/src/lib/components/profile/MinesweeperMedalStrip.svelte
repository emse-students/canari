<script lang="ts">
  import type { AchievementCard } from '$lib/minesweeper/achievements';
  import { m } from '$lib/paraglide/messages';
  import MinesweeperAchievementBadge from './MinesweeperAchievementBadge.svelte';

  interface Props {
    /** The medals of the strip, in order (at most five). */
    cards: AchievementCard[];
    /** Side of one medal, in px. */
    size?: number;
  }

  let { cards, size = 32 }: Props = $props();
</script>

<!-- THE STRIP OF FIVE (owner, 2026-12-19): the medals a player put forward, or their five rarest. Nothing when empty. -->
{#if cards.length > 0}
  <ul
    class="flex flex-wrap items-center justify-center gap-1.5"
    aria-label={m.minesweeper_medal_strip_label()}
    data-testid="medal-strip"
  >
    {#each cards as card (card.id)}
      <li title={card.name} data-achievement={card.id}>
        <MinesweeperAchievementBadge id={card.id} ring={card.ring} art={card.art} {size} />
        <span class="sr-only">{card.name}</span>
      </li>
    {/each}
  </ul>
{/if}
