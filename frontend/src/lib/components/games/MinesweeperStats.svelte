<script lang="ts">
  import { onMount } from 'svelte';
  import {
    fetchMinesweeperStats,
    fetchMyMinesweeperAchievements,
    formatDurationMs,
    type MinesweeperStats,
  } from '$lib/minesweeper/api';
  import {
    earnedCount,
    listAchievements,
    type AchievementCard,
  } from '$lib/minesweeper/achievements';
  import MinesweeperAchievementBadge from '$lib/components/profile/MinesweeperAchievementBadge.svelte';
  import { m } from '$lib/paraglide/messages';
  import { exactDate, shortDateTime } from '$lib/utils/time';
  import { Log } from '$lib/utils/Log';
  import { resolve } from '$app/paths';
  import { currentUserId } from '$lib/stores/userState.svelte';

  /**
   * The "Stats" tab of the Games page: the caller's own RANKED record. It leads with the personal record and
   * what it gained since the first ranked win (owner, 2026-12-16: no average, no median - they hid the
   * progress), the rank now beside the best rank ever, wins, played, rate and losses, the last wins as a chart
   * whose record is gold, and the achievements earned. Loads on mount, so the tab costs nothing until opened.
   */
  let stats = $state<MinesweeperStats | null>(null);
  let loading = $state(true);
  let failed = $state(false);
  /** The earned achievements and the size of the catalogue; null until read, or when the read failed (the strip is then absent, the stats are not). */
  let earnedCards = $state<AchievementCard[] | null>(null);
  let earnedTotal = $state(0);

  onMount(async () => {
    const achievements = fetchMyMinesweeperAchievements().then(
      (view) => {
        earnedCards = listAchievements(view.earned)
          .flatMap((g) => g.cards)
          .filter((c) => c.earned);
        earnedTotal = view.total;
        Log.d('games', `stats strip: ${earnedCount(view.earned)} of ${view.total}`);
      },
      (err) => Log.w('games', `stats achievements strip failed: ${String(err)}`)
    );
    try {
      stats = await fetchMinesweeperStats();
    } catch (err) {
      Log.d('games', `stats load failed: ${String(err)}`);
      stats = null;
      failed = true;
    } finally {
      loading = false;
    }
    await achievements;
  });

  /** What the record gained since the first ranked win; null when there is no first win, or no gain to show. */
  const gainMs = $derived.by(() => {
    if (stats?.firstMs == null || stats.bestMs === null) return null;
    const gain = stats.firstMs - stats.bestMs;
    return gain > 0 ? gain : null;
  });

  /** The visible date of a win; nothing for a date the server did not send, never "Invalid Date". */
  function dateOf(iso: string): string {
    return Number.isNaN(new Date(iso).getTime()) ? '' : shortDateTime(iso);
  }

  /** The bars of the sparkline: oldest win first, each as a share of the slowest shown. */
  const sparkBars = $derived.by(() => {
    const wins = [...(stats?.recent ?? [])].reverse();
    const slowest = Math.max(1, ...wins.map((w) => w.durationMs));
    return wins.map((w) => ({
      scoreId: w.scoreId,
      percent: Math.max(8, Math.round((w.durationMs / slowest) * 100)),
      // The gold bar is THE record, not merely the fastest of these twenty.
      best: stats?.bestMs != null && w.durationMs === stats.bestMs,
      label: formatDurationMs(w.durationMs),
    }));
  });
</script>

{#if loading}
  <p class="text-text-muted text-sm">…</p>
{:else if failed}
  <p class="text-red-err text-sm font-semibold" role="alert">{m.minesweeper_stats_failed()}</p>
{:else if stats}
  {@const cards = [
    {
      label: m.minesweeper_stats_rank_now(),
      value: stats.rank === null ? '-' : m.minesweeper_rank({ rank: String(stats.rank) }),
      sub:
        stats.bestRank === null
          ? null
          : m.minesweeper_stats_best_rank({
              rank: m.minesweeper_rank({ rank: String(stats.bestRank) }),
            }),
    },
    ...(stats.promoRank === null
      ? []
      : [
          {
            label: m.minesweeper_stats_promo_rank(),
            value: m.minesweeper_rank({ rank: String(stats.promoRank) }),
            sub:
              stats.promo === null
                ? null
                : m.minesweeper_stats_promo_of({ promo: String(stats.promo) }),
          },
        ]),
    { label: m.minesweeper_stats_won(), value: String(stats.won), sub: null },
    {
      label: m.minesweeper_stats_played(),
      value: String(stats.played),
      sub:
        stats.winRate === null
          ? null
          : m.minesweeper_stats_games_rate({ rate: String(Math.round(stats.winRate * 100)) }),
    },
    { label: m.minesweeper_stats_lost(), value: String(stats.lost), sub: null },
  ]}
  <section
    class="bg-cn-surface border-cn-border mb-2 rounded-lg border px-4 py-3"
    data-testid="games-stats-record"
  >
    <p class="text-text-muted flex items-center gap-2 text-xs">
      {m.minesweeper_stats_record_label()}
      <span class="bg-accent/15 text-accent-text text-2xs rounded-full px-2 py-0.5 font-bold"
        >{m.minesweeper_stats_ranked_pill()}</span
      >
    </p>
    <p class="text-text-main font-mono text-3xl font-bold tabular-nums">
      {stats.bestMs === null ? '-' : formatDurationMs(stats.bestMs)}
    </p>
    {#if gainMs !== null}
      <p class="text-accent-text text-xs font-semibold" data-testid="games-stats-gain">
        {m.minesweeper_stats_record_since({ time: formatDurationMs(gainMs) })}
      </p>
    {/if}
  </section>
  <dl class="grid grid-cols-2 gap-2" data-testid="games-stats">
    {#each cards as card (card.label)}
      <div class="bg-cn-surface border-cn-border rounded-lg border px-3 py-2.5">
        <dt class="text-text-muted text-xs">{card.label}</dt>
        <dd class="text-text-main font-mono text-lg font-bold tabular-nums">{card.value}</dd>
        {#if card.sub}
          <dd class="text-text-muted text-2xs">{card.sub}</dd>
        {/if}
      </div>
    {/each}
  </dl>

  {#if earnedCards !== null}
    <section class="mt-4" data-testid="games-stats-achievements">
      {#snippet stripHead()}
        <span>{m.minesweeper_ach_strip_title()}</span>
        <span
          >{m.minesweeper_ach_strip_of({
            earned: String(earnedCards?.length ?? 0),
            total: String(earnedTotal),
          })}</span
        >
      {/snippet}
      {#if currentUserId()}
        <a
          href={resolve('/games/player/[id]', { id: currentUserId() ?? '' })}
          class="text-text-muted text-2xs mb-1.5 flex items-baseline justify-between font-bold"
        >
          {@render stripHead()}
        </a>
      {:else}
        <p class="text-text-muted text-2xs mb-1.5 flex items-baseline justify-between font-bold">
          {@render stripHead()}
        </p>
      {/if}
      <ul class="flex flex-wrap gap-2">
        {#each earnedCards as card (card.id)}
          <li title={card.name} aria-label={card.name}>
            <MinesweeperAchievementBadge
              id={card.id}
              colour={card.colour}
              art={card.art}
              size={40}
            />
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if stats.recent.length === 0}
    <p class="text-text-muted mt-4 text-sm">{m.minesweeper_stats_empty()}</p>
  {:else}
    <h3 class="text-text-muted text-2xs mt-4 mb-1.5 font-bold">{m.minesweeper_stats_recent()}</h3>
    <div
      role="img"
      aria-label={m.minesweeper_stats_chart()}
      class="bg-cn-surface border-cn-border flex h-20 items-end gap-1 rounded-lg border px-3 py-2"
    >
      {#each sparkBars as bar (bar.scoreId)}
        <span
          title={bar.label}
          class="min-w-0 flex-1 rounded-sm {bar.best ? 'bg-pic-gold' : 'bg-accent/40'}"
          style="height: {bar.percent}%;"
        ></span>
      {/each}
    </div>
    <ul class="mt-2 space-y-1.5">
      {#each stats.recent as win (win.scoreId)}
        <li
          class="bg-cn-surface border-cn-border flex items-center justify-between gap-3 rounded-lg border px-3 py-2"
        >
          <span
            class="text-text-muted truncate text-xs"
            title={dateOf(win.verifiedAt) ? exactDate(win.verifiedAt) : undefined}
            >{dateOf(win.verifiedAt)}</span
          >
          <span class="text-text-main font-mono text-sm font-semibold">
            {formatDurationMs(win.durationMs)}
          </span>
        </li>
      {/each}
    </ul>
  {/if}
  <p class="text-text-muted mt-4 text-xs">{m.minesweeper_stats_note()}</p>
{/if}
