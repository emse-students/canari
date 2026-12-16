<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import MinesweeperAchievementBadge from './MinesweeperAchievementBadge.svelte';
  import type { AchievementCard } from '$lib/minesweeper/achievements';
  import { m } from '$lib/paraglide/messages';
  import { shortDateTime } from '$lib/utils/time';

  interface Props {
    /** The achievement to draw; null draws the generic SECRET placeholder (nothing about it is known). */
    card: AchievementCard | null;
  }

  let { card }: Props = $props();

  let open = $state(false);
</script>

<!--
  ONE CARD (owner, 2026-12-16): the badge, the name, the condition line and the tier chips; a tap shows the date it was
  earned. An EARNED secret one shows its image and name only, a LOCKED secret one the generic placeholder.
-->
{#if card}
  <li
    class="rounded-xl border-(length:--ms-border-w) border-(--ms-panel-edge) bg-(--ms-panel)"
    class:opacity-80={!card.earned}
    data-testid={card.earned ? 'minesweeper-achievement' : 'minesweeper-achievement-locked-public'}
    data-achievement={card.id}
    data-tier={card.tier}
  >
    <Button
      variant="bare"
      class="flex w-full items-center gap-3 p-3 text-left"
      aria-expanded={open}
      onclick={() => (open = !open)}
    >
      <MinesweeperAchievementBadge
        id={card.id}
        colour={card.colour}
        art={card.art}
        locked={!card.earned}
      />
      <span class="min-w-0 flex-1">
        <span class="text-cn-dark block text-sm font-bold">{card.name}</span>
        {#if card.description}
          <span class="text-text-muted block text-xs">{card.description}</span>
        {/if}
        {#if card.chips.length > 0}
          <span class="mt-1 flex flex-wrap gap-1">
            {#each card.chips as chip (chip.tier)}
              <span
                class="text-2xs rounded-full px-2 py-0.5 font-bold"
                class:bg-accent={chip.earned}
                class:text-on-accent={chip.earned}
                class:bg-cn-surface={!chip.earned}
                class:text-text-muted={!chip.earned}
                data-earned={chip.earned}
                >{chip.text}<span class="sr-only"
                  >{chip.earned
                    ? m.minesweeper_ach_chip_earned()
                    : m.minesweeper_ach_chip_locked()}</span
                ></span
              >
            {/each}
          </span>
        {/if}
      </span>
    </Button>
    {#if open}
      <p class="text-text-muted px-3 pb-2 text-xs" data-testid="minesweeper-achievement-date">
        {card.earnedAt
          ? m.minesweeper_ach_earned_on({ date: shortDateTime(card.earnedAt) })
          : m.minesweeper_ach_not_earned()}
      </p>
    {/if}
  </li>
{:else}
  <li
    class="flex items-center gap-3 rounded-xl border-(length:--ms-border-w) border-(--ms-panel-edge) bg-(--ms-panel) p-3 opacity-80"
    data-testid="minesweeper-achievement-locked"
  >
    <MinesweeperAchievementBadge colour="secret" locked={false} />
    <span class="min-w-0 flex-1">
      <span class="text-cn-dark block text-sm font-bold">{m.minesweeper_ach_locked_title()}</span>
      <span class="text-text-muted block text-xs">{m.minesweeper_ach_locked_hint()}</span>
    </span>
  </li>
{/if}
