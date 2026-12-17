<script lang="ts">
  import MinesweeperAchievementCard from './MinesweeperAchievementCard.svelte';
  import {
    familyLabel,
    listAchievements,
    type MinesweeperAchievementsView,
  } from '$lib/minesweeper/achievements';
  import {
    fetchMinesweeperUserAchievements,
    fetchMyMinesweeperAchievements,
  } from '$lib/minesweeper/api';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** Player whose achievements to show. */
    userId: string;
    /** True for one's own list (the own endpoint), false for someone else's (the public one). */
    self?: boolean;
  }

  let { userId, self = false }: Props = $props();

  let view = $state<MinesweeperAchievementsView | null>(null);
  let failed = $state(false);

  $effect(() => {
    const id = userId;
    const own = self;
    view = null;
    failed = false;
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
   * What another member sees is what was ACHIEVED: only the earned cards, and no placeholder for what is locked (owner,
   * 2026-12-17: never a "not yet"). The player's own list keeps every card, the greyed ones and the locked secrets.
   */
  const groups = $derived(
    view
      ? listAchievements(view.earned)
          .map((g) => (self ? g : { ...g, cards: g.cards.filter((c) => c.earned) }))
          .filter((g) => g.cards.length > 0)
      : []
  );
  const locked = $derived(self ? (view?.lockedSecrets ?? 0) : 0);
</script>

<!--
  THE FULL LIST (owner, 2026-12-16), on the Minesweeper profile: every public achievement, earned in colour and the
  others greyed with their condition, then the earned secret ones and a placeholder for each still locked. Nothing about
  a loss, no streak, no push.
-->
{#if failed}
  <p class="text-red-err text-sm font-semibold" role="alert">
    {m.minesweeper_ach_profile_failed()}
  </p>
{:else if view}
  <section class="flex flex-col gap-4" data-testid="minesweeper-achievements">
    {#each groups as group (group.family)}
      <div class="flex flex-col gap-2">
        <h3 class="text-text-muted text-xs font-bold">{familyLabel(group.family)}</h3>
        <ul class="grid gap-2 sm:grid-cols-2">
          {#each group.cards as card (card.id)}
            <MinesweeperAchievementCard {card} />
          {/each}
          {#if group.family === 'secret'}
            {#each Array.from({ length: locked }, (_, i) => i) as i (i)}
              <MinesweeperAchievementCard card={null} />
            {/each}
          {/if}
        </ul>
      </div>
    {/each}
    {#if locked > 0 && !groups.some((g) => g.family === 'secret')}
      <div class="flex flex-col gap-2">
        <h3 class="text-text-muted text-xs font-bold">{familyLabel('secret')}</h3>
        <ul class="grid gap-2 sm:grid-cols-2">
          {#each Array.from({ length: locked }, (_, i) => i) as i (i)}
            <MinesweeperAchievementCard card={null} />
          {/each}
        </ul>
      </div>
    {/if}
  </section>
{/if}
