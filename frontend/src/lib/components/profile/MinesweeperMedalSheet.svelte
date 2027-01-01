<script lang="ts">
  import { X } from '@lucide/svelte';
  import ModalOverlay from '$lib/components/shared/ModalOverlay.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { STRIP_SIZE, tierLabel, type AchievementCard } from '$lib/minesweeper/achievements';
  import { m } from '$lib/paraglide/messages';
  import { shortDateTime } from '$lib/utils/time';
  import MinesweeperAchievementBadge from './MinesweeperAchievementBadge.svelte';

  interface Props {
    /** The medal whose sheet this is. */
    card: AchievementCard;
    /** The share of players holding it, in percent; undefined when the server did not say. */
    rarity?: number;
    /** True on the player's own shelf: the choice (strip, hide) is theirs to make there. */
    self?: boolean;
    /** Whether the medal is on the player's strip right now. */
    onStrip?: boolean;
    /** How many medals the strip holds now (the sheet refuses a sixth). */
    stripCount?: number;
    /** Whether the medal is hidden from the other members. */
    masked?: boolean;
    /** A save is in flight: the controls do nothing meanwhile. */
    busy?: boolean;
    /** A save failed: the sheet says so. */
    failed?: boolean;
    onToggleStrip?: () => void;
    onToggleMask?: (hidden: boolean) => void;
    onClose: () => void;
  }

  let {
    card,
    rarity,
    self = false,
    onStrip = false,
    stripCount = 0,
    masked = false,
    busy = false,
    failed = false,
    onToggleStrip,
    onToggleMask,
    onClose,
  }: Props = $props();

  const full = $derived(!onStrip && stripCount >= STRIP_SIZE);
  /** The share as a sentence; "less than 0.1 %" below the figure's resolution, never a rank. */
  const rarityText = $derived(
    rarity === undefined
      ? null
      : rarity < 0.1
        ? m.minesweeper_medal_rarity_rare()
        : m.minesweeper_medal_rarity({ share: String(rarity).replace('.', ',') })
  );
  /** The switch's own state, kept in step with what the server holds (a refused save puts it back). */
  let hidden = $derived(masked);
</script>

<!--
  A MEDAL'S SHEET (owner, 2026-12-19): the medal large, its name, its condition, the tiers, when it was earned (or not
  yet, on one's own shelf), and its RARITY, the share of players holding it, never a ranking. On one's own shelf an earned
  medal can be put on the profile strip or hidden from the other members. No citation line (owner, 2026-12-18).
-->
<ModalOverlay
  open={true}
  {onClose}
  label={card.name}
  panelClass="border-cn-border w-full max-w-sm space-y-4 rounded-2xl border bg-(--cn-surface) p-5 shadow-2xl"
>
  <div class="flex items-start justify-between gap-3">
    <div class="flex min-w-0 items-center gap-3">
      <MinesweeperAchievementBadge
        id={card.id}
        ring={card.ring}
        art={card.art}
        locked={!card.earned}
        size={84}
      />
      <div class="min-w-0">
        <h2 class="text-cn-dark text-base font-bold wrap-break-word" data-testid="medal-sheet-name">
          {card.name}
        </h2>
        {#if card.earned && card.tier > 0}
          <p class="text-text-muted text-xs font-bold">{tierLabel(card.tier)}</p>
        {/if}
      </div>
    </div>
    <Button variant="bare" aria-label={m.minesweeper_medal_close()} onclick={onClose}>
      <X size={18} />
    </Button>
  </div>

  {#if card.description}
    <p class="text-text-main text-sm">{card.description}</p>
  {/if}
  {#if card.chips.length > 0}
    <span class="flex flex-wrap gap-1">
      {#each card.chips as chip (chip.tier)}
        <span
          class={[
            'text-2xs rounded-full px-2 py-0.5 font-bold',
            {
              'bg-accent': chip.earned,
              'text-on-accent': chip.earned,
              'bg-cn-surface': !chip.earned,
              'text-text-muted': !chip.earned,
            },
          ]}
          data-earned={chip.earned}
        >
          {chip.text}<span class="sr-only">
            {chip.earned ? m.minesweeper_ach_chip_earned() : m.minesweeper_ach_chip_locked()}
          </span>
        </span>
      {/each}
    </span>
  {/if}

  <p class="text-text-muted text-xs" data-testid="medal-sheet-date">
    {card.earnedAt
      ? m.minesweeper_ach_earned_on({ date: shortDateTime(card.earnedAt) })
      : m.minesweeper_ach_not_earned()}
  </p>
  {#if rarityText}
    <p class="text-cn-dark text-xs font-bold" data-testid="medal-sheet-rarity">{rarityText}</p>
  {/if}

  {#if self && card.earned}
    <div class="border-cn-border space-y-3 border-t pt-3">
      <Button
        variant="secondary"
        class="w-full"
        disabled={busy || full}
        onclick={() => onToggleStrip?.()}
        data-testid="medal-sheet-strip"
      >
        {onStrip ? m.minesweeper_medal_strip_remove() : m.minesweeper_medal_strip_add()}
      </Button>
      {#if full}
        <p class="text-text-muted text-xs">{m.minesweeper_medal_strip_full()}</p>
      {/if}
      <Toggle
        bind:checked={hidden}
        label={m.minesweeper_medal_mask()}
        hint={m.minesweeper_medal_mask_hint()}
        {busy}
        onchange={(value) => onToggleMask?.(value)}
      />
      {#if failed}
        <p class="text-red-err text-xs font-semibold" role="alert">
          {m.minesweeper_medal_save_failed()}
        </p>
      {/if}
    </div>
  {/if}
</ModalOverlay>
