<script lang="ts">
  import type { AchievementCard } from '$lib/minesweeper/achievements';
  import { m } from '$lib/paraglide/messages';
  import MinesweeperAchievementBadge from './MinesweeperAchievementBadge.svelte';

  interface Props {
    /** The medal to draw: earned, or (on one's own shelf) still to earn, greyed. */
    card: AchievementCard;
    /** Opens the medal's sheet. */
    onOpen: () => void;
  }

  let { card, onOpen }: Props = $props();
</script>

<!-- ONE TILE OF THE SHELF (owner, 2026-12-19): the medal and its name; the rarity is on the sheet, never here. -->
<li
  data-testid={card.earned ? 'minesweeper-achievement' : 'minesweeper-achievement-locked-public'}
  data-achievement={card.id}
  data-tier={card.tier}
>
  <button
    type="button"
    class="hover:bg-cn-surface focus-visible:ring-accent-icon flex w-full flex-col items-center gap-1.5 rounded-xl p-2 outline-none focus-visible:ring-2"
    aria-label={card.earned ? card.name : `${card.name} (${m.minesweeper_ach_not_earned()})`}
    onclick={onOpen}
  >
    <MinesweeperAchievementBadge
      id={card.id}
      ring={card.ring}
      art={card.art}
      locked={!card.earned}
      size={64}
    />
    <span class="text-cn-dark text-2xs line-clamp-2 text-center font-bold" aria-hidden="true"
      >{card.name}</span
    >
  </button>
</li>
