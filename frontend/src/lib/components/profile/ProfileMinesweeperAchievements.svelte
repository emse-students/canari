<script lang="ts">
  import MinesweeperAchievementCard from './MinesweeperAchievementCard.svelte';
  import {
    familyLabel,
    groupAchievements,
    type MinesweeperAchievementsView,
  } from '$lib/minesweeper/achievements';
  import {
    fetchMinesweeperUserAchievements,
    fetchMyMinesweeperAchievements,
  } from '$lib/minesweeper/api';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** Profile owner whose achievements to show. */
    userId: string;
    /** True on one's own profile (the own endpoint), false on someone else's (the public one). */
    self?: boolean;
  }

  let { userId, self = false }: Props = $props();

  let view = $state<MinesweeperAchievementsView | null>(null);

  $effect(() => {
    const id = userId;
    const own = self;
    view = null;
    if (!id) return;
    let cancelled = false;
    void (async () => {
      try {
        const loaded = own
          ? await fetchMyMinesweeperAchievements()
          : await fetchMinesweeperUserAchievements(id);
        if (!cancelled) view = loaded;
      } catch (error) {
        // Optional section: a failed load draws nothing, and says why in the log.
        console.warn('[minesweeper] achievements failed to load', id, error);
      }
    })();
    return () => {
      cancelled = true;
    };
  });

  const groups = $derived(view ? groupAchievements(view.earned) : []);
  const locked = $derived(view?.lockedSecrets ?? 0);
</script>

<!--
  THE SECTION APPEARS ONLY ONCE SOMETHING IS EARNED (owner, 2026-12-15): earned ones, by family, then the locked
  secrets as placeholders. Nothing about a loss, nothing to chase: no counter, no streak, no "x of y".
-->
{#if groups.length > 0}
  <section class="flex flex-col gap-4" data-testid="minesweeper-achievements">
    <h2 class="text-cn-dark text-base font-bold">{m.minesweeper_ach_title()}</h2>
    {#each groups as group (group.family)}
      <div class="flex flex-col gap-2">
        <h3 class="text-text-muted text-xs font-bold">{familyLabel(group.family)}</h3>
        <ul class="grid gap-2 sm:grid-cols-2">
          {#each group.cards as card (card.id)}
            <MinesweeperAchievementCard {card} />
          {/each}
        </ul>
      </div>
    {/each}
    {#if locked > 0}
      <ul class="grid gap-2 sm:grid-cols-2">
        {#each Array.from({ length: locked }, (_, i) => i) as i (i)}
          <MinesweeperAchievementCard card={null} />
        {/each}
      </ul>
    {/if}
  </section>
{/if}
