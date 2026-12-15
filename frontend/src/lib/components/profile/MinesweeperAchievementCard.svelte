<script lang="ts">
  import { Crown, Dices, Flag, Ghost, Lock, Medal, Moon, Sparkles, Timer } from '@lucide/svelte';
  import { tierLabel, type AchievementCard } from '$lib/minesweeper/achievements';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** The earned achievement to draw; null draws the SECRET placeholder (name and criterion are never known). */
    card: AchievementCard | null;
  }

  let { card }: Props = $props();

  const ICONS = { Dices, Flag, Timer, Ghost, Medal, Sparkles, Crown, Moon } as const;
  const Icon = $derived(card ? (ICONS[card.icon as keyof typeof ICONS] ?? Medal) : Lock);
  const chip = $derived(card ? tierLabel(card.tier) : null);
</script>

<!--
  ONE CARD, the minesweeper mock-ups' visual language: a raised tile (--ms-panel face, hard --ms-panel-edge bottom
  edge, --ms-border-w outline) holding a rounded icon tile, the name, the criterion and a tier chip. A locked secret
  is the same card with a lock, "Succès secret" and a hint - nothing else (owner, 2026-12-15).
-->
<li
  class="flex items-center gap-3 rounded-xl border-(length:--ms-border-w) border-(--ms-panel-edge) bg-(--ms-panel) p-3"
  class:opacity-70={!card}
  data-testid={card ? 'minesweeper-achievement' : 'minesweeper-achievement-locked'}
  data-achievement={card?.id}
  data-tier={card?.tier}
>
  <span
    class="bg-accent/10 text-accent-icon flex size-16 shrink-0 items-center justify-center rounded-2xl"
    aria-hidden="true"
  >
    <Icon size={28} strokeWidth={2.25} />
  </span>
  <div class="min-w-0 flex-1">
    {#if card}
      <p class="text-cn-dark flex flex-wrap items-center gap-1.5 text-sm font-bold">
        {card.name}
        {#if chip}
          <span class="bg-accent/10 text-cn-dark text-2xs rounded-full px-2 py-0.5 font-bold">
            {chip}
          </span>
        {/if}
        {#if card.secret}
          <span class="text-text-muted text-2xs font-semibold"
            >{m.minesweeper_ach_secret_tag()}</span
          >
        {/if}
      </p>
      <p class="text-text-muted text-xs">{card.description}</p>
    {:else}
      <p class="text-cn-dark text-sm font-bold">{m.minesweeper_ach_locked_title()}</p>
      <p class="text-text-muted text-xs">{m.minesweeper_ach_locked_hint()}</p>
    {/if}
  </div>
</li>
