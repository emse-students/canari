<script lang="ts">
  import MinesweeperMedalSheet from './MinesweeperMedalSheet.svelte';
  import MinesweeperMedalStrip from './MinesweeperMedalStrip.svelte';
  import MinesweeperMedalTile from './MinesweeperMedalTile.svelte';
  import MinesweeperAchievementBadge from './MinesweeperAchievementBadge.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import {
    familyLabel,
    listAchievements,
    stripCards,
    type MinesweeperAchievementsView,
  } from '$lib/minesweeper/achievements';
  import {
    fetchMinesweeperUserAchievements,
    fetchMyMinesweeperAchievements,
    saveMedalChoice,
  } from '$lib/minesweeper/api';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** Player whose achievements to show. */
    userId: string;
    /** True for one's own shelf (the own endpoint), false for someone else's (the public one). */
    self?: boolean;
  }

  let { userId, self = false }: Props = $props();

  let view = $state<MinesweeperAchievementsView | null>(null);
  let failed = $state(false);
  let openId = $state<string | null>(null);
  let busy = $state(false);
  let saveFailed = $state(false);

  $effect(() => {
    const id = userId;
    const own = self;
    view = null;
    failed = false;
    openId = null;
    if (!id) return;
    let cancelled = false;
    void (async () => {
      try {
        const loaded = own
          ? await fetchMyMinesweeperAchievements()
          : await fetchMinesweeperUserAchievements(id);
        if (!cancelled) view = loaded;
      } catch (error) {
        console.warn('[minesweeper] achievements failed to load', id, error);
        if (!cancelled) failed = true;
      }
    })();
    return () => {
      cancelled = true;
    };
  });

  /**
   * What another member sees is what was ACHIEVED: only the earned medals, and no placeholder for what is locked (owner,
   * 2026-12-17: never a "not yet"). The player's own shelf keeps every medal, the greyed ones and the locked secrets.
   */
  const groups = $derived(
    view
      ? listAchievements(view.earned)
          .map((g) => (self ? g : { ...g, cards: g.cards.filter((c) => c.earned) }))
          .filter((g) => g.cards.length > 0)
      : []
  );
  const locked = $derived(self ? (view?.lockedSecrets ?? 0) : 0);
  const open = $derived(
    openId ? (groups.flatMap((g) => g.cards).find((c) => c.id === openId) ?? null) : null
  );
  const myStrip = $derived(view ? stripCards(view) : []);

  /** Writes the choice and takes the refreshed view; a refusal keeps the old one and says so on the sheet. */
  async function save(strip: string[] | null, masked: string[]): Promise<void> {
    if (busy) return;
    busy = true;
    saveFailed = false;
    try {
      view = await saveMedalChoice(strip, masked);
    } catch (error) {
      console.warn('[minesweeper] medal choice failed to save', error);
      saveFailed = true;
    } finally {
      busy = false;
    }
  }

  function toggleStrip(id: string): void {
    if (!view) return;
    const next = view.strip.includes(id) ? view.strip.filter((s) => s !== id) : [...view.strip, id];
    void save(next, view.masked);
  }

  function toggleMask(id: string, hidden: boolean): void {
    if (!view) return;
    const masked = hidden
      ? [...new Set([...view.masked, id])]
      : view.masked.filter((s) => s !== id);
    void save(view.chosen ? view.strip : null, masked);
  }
</script>

<!--
  THE SHELF (owner, 2026-12-19): a grid of medals, every public one (earned in colour, and on one's own shelf the others
  greyed), then the earned secret ones and, on one's own shelf, a placeholder for each still locked. A tap opens the
  medal's sheet. On one's own shelf the strip of five sits on top. Nothing about a loss, no streak, no push.
-->
{#if failed}
  <p class="text-red-err text-sm font-semibold" role="alert">
    {m.minesweeper_ach_profile_failed()}
  </p>
{:else if view}
  <section
    class="flex flex-col gap-4"
    aria-label={m.minesweeper_medal_shelf_label()}
    data-testid="minesweeper-achievements"
  >
    {#if self}
      <div class="flex flex-col gap-2" data-testid="medal-own-strip">
        <h3 class="text-text-muted text-xs font-bold">{m.minesweeper_medal_strip_title()}</h3>
        <div class="flex flex-wrap items-center gap-3">
          <MinesweeperMedalStrip cards={myStrip} size={44} />
          {#if view.chosen}
            <Button
              variant="secondary"
              disabled={busy}
              onclick={() => view && save(null, view.masked)}
              data-testid="medal-strip-reset"
            >
              {m.minesweeper_medal_strip_reset()}
            </Button>
          {/if}
        </div>
      </div>
    {/if}
    {#each groups as group (group.family)}
      <div class="flex flex-col gap-1">
        <h3 class="text-text-muted text-xs font-bold">{familyLabel(group.family)}</h3>
        <ul class="grid grid-cols-3 gap-1 sm:grid-cols-5">
          {#each group.cards as card (card.id)}
            <MinesweeperMedalTile {card} onOpen={() => (openId = card.id)} />
          {/each}
          {#if group.family === 'secret'}
            {#each Array.from({ length: locked }, (_, i) => i) as i (i)}
              {@render placeholder()}
            {/each}
          {/if}
        </ul>
      </div>
    {/each}
    {#if locked > 0 && !groups.some((g) => g.family === 'secret')}
      <div class="flex flex-col gap-1">
        <h3 class="text-text-muted text-xs font-bold">{familyLabel('secret')}</h3>
        <ul class="grid grid-cols-3 gap-1 sm:grid-cols-5">
          {#each Array.from({ length: locked }, (_, i) => i) as i (i)}
            {@render placeholder()}
          {/each}
        </ul>
      </div>
    {/if}
  </section>
  {#if open}
    <MinesweeperMedalSheet
      card={open}
      rarity={view.rarity[open.id]}
      {self}
      onStrip={view.strip.includes(open.id)}
      stripCount={view.strip.length}
      masked={view.masked.includes(open.id)}
      {busy}
      failed={saveFailed}
      onToggleStrip={() => toggleStrip(open.id)}
      onToggleMask={(hidden) => toggleMask(open.id, hidden)}
      onClose={() => {
        openId = null;
        saveFailed = false;
      }}
    />
  {/if}
{/if}

{#snippet placeholder()}
  <li
    class="flex flex-col items-center gap-1.5 p-2"
    data-testid="minesweeper-achievement-locked"
    title={m.minesweeper_ach_locked_hint()}
  >
    <MinesweeperAchievementBadge mystery size={64} />
    <span class="text-text-muted text-2xs text-center font-bold">
      {m.minesweeper_ach_locked_title()}
    </span>
    <span class="sr-only">{m.minesweeper_ach_locked_hint()}</span>
  </li>
{/snippet}
