<script lang="ts">
  import { formatDurationMs, type VisibleMinesweeperProfile } from '$lib/minesweeper/api';
  import { formatPlayTime } from '$lib/minesweeper/playTime';
  import MinesweeperAchievementBadge from '$lib/components/profile/MinesweeperAchievementBadge.svelte';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** The profile to draw; its `self` decides the wording ("Ton record" / "Son record") and whether defeats exist at all. */
    profile: VisibleMinesweeperProfile;
  }

  let { profile }: Props = $props();

  /**
   * THE ONE FIGURES SCREEN OF A MINESWEEPER PLAYER (owner, 2026-12-17: it replaces every older block of player figures):
   * the Stats tab of the Games page and the player page draw it, nothing else does. A hero card with the record and what
   * it gained since the first ranked win, the tiles (ranks, wins, and - for the player alone - the games played and the
   * rate), the totals over the ranked wins, and the last wins as bars with the record in gold. No average, no median
   * (owner, 2026-12-16). What is drawn for another member is built only from keys the server sends them: nothing of a defeat.
   * docs/wiki/decisions/2026-12-17/minesweeper-player-profile.md.
   */
  const self = $derived(profile.self);
  const totals = $derived(profile.totals);

  /** What the record gained since the first ranked win; null when there is no first win, or no gain to show. */
  const gainMs = $derived.by(() => {
    if (profile.firstMs == null || profile.bestMs === null) return null;
    const gain = profile.firstMs - profile.bestMs;
    return gain > 0 ? gain : null;
  });

  /** The bars: oldest win first, each as a share of the slowest shown; the gold one is THE record, not the best of these. */
  const bars = $derived.by(() => {
    const wins = [...profile.recent].reverse();
    const slowest = Math.max(1, ...wins.map((w) => w.durationMs));
    return wins.map((w) => ({
      scoreId: w.scoreId,
      percent: Math.max(8, Math.round((w.durationMs / slowest) * 100)),
      best: profile.bestMs != null && w.durationMs === profile.bestMs,
      label: formatDurationMs(w.durationMs),
    }));
  });

  const rankTiles = $derived([
    {
      label: m.minesweeper_stats_rank_now(),
      value: profile.rank === null ? '-' : m.minesweeper_rank({ rank: String(profile.rank) }),
      sub:
        profile.bestRank === null
          ? null
          : m.minesweeper_stats_best_rank({
              rank: m.minesweeper_rank({ rank: String(profile.bestRank) }),
            }),
    },
    ...(profile.promoRank === null
      ? []
      : [
          {
            label: self ? m.minesweeper_stats_promo_rank() : m.minesweeper_stats_promo_rank_other(),
            value: m.minesweeper_rank({ rank: String(profile.promoRank) }),
            sub:
              profile.promo === null
                ? null
                : m.minesweeper_stats_promo_of({ promo: String(profile.promo) }),
          },
        ]),
    { label: m.minesweeper_stats_won(), value: String(profile.won), sub: null },
    // Only the player is ever told of their games played and their rate: the keys do not reach anyone else.
    ...(profile.played === undefined
      ? []
      : [
          {
            label: m.minesweeper_stats_played(),
            value: String(profile.played),
            sub:
              profile.winRate == null
                ? null
                : m.minesweeper_stats_games_rate({
                    rate: String(Math.round(profile.winRate * 100)),
                  }),
          },
        ]),
    ...(profile.lost === undefined
      ? []
      : [{ label: m.minesweeper_stats_lost(), value: String(profile.lost), sub: null }]),
  ]);

  const totalTiles = $derived([
    { label: m.minesweeper_totals_mines(), value: String(totals.minesFound), sub: null },
    { label: m.minesweeper_totals_cells(), value: String(totals.cellsCleared), sub: null },
    {
      label: m.minesweeper_totals_flags(),
      value: String(totals.flagsPlaced),
      sub: m.minesweeper_totals_flags_sub(),
    },
    {
      label: m.minesweeper_totals_time(),
      value: formatPlayTime(totals.playTimeMs),
      sub: m.minesweeper_totals_time_sub(),
    },
    {
      label: m.minesweeper_totals_guesses(),
      value: String(totals.guessesSurvived),
      sub: m.minesweeper_totals_guesses_sub(),
    },
    { label: m.minesweeper_totals_noflag(), value: String(totals.winsWithoutFlag), sub: null },
    ...(totals.fastestPace === null
      ? []
      : [
          {
            label: m.minesweeper_totals_pace(),
            value: m.minesweeper_totals_pace_value({ pace: String(totals.fastestPace) }),
            sub: null,
          },
        ]),
  ]);

  /** True while some wins' replays are not read yet: the three replay-derived tiles then say how many they cover. */
  const partial = $derived(totals.countedWins < totals.wins);
</script>

<!-- The hero is warm in both themes (the medal's own tokens, dark ink): a fixed surface, like the badges. -->
<section
  class="text-cn-ink mb-3 flex items-center gap-4 rounded-2xl px-4 py-4"
  style="background: linear-gradient(135deg, var(--color-ach-fam-debut-a), var(--color-ach-fam-endurance-b));"
  data-testid="player-record"
>
  <MinesweeperAchievementBadge id="kachow" colour="chrono" size={68} />
  <div class="min-w-0">
    <p class="text-2xs flex items-center gap-2 font-bold tracking-wide uppercase">
      {self ? m.minesweeper_stats_record_label() : m.minesweeper_stats_record_label_other()}
      <span class="bg-cn-ink/10 rounded-full px-2 py-0.5">{m.minesweeper_stats_ranked_pill()}</span>
    </p>
    <p class="font-mono text-4xl leading-none font-bold tabular-nums">
      {profile.bestMs === null ? '-' : formatDurationMs(profile.bestMs)}
    </p>
    {#if gainMs !== null}
      <p
        class="bg-green-solid text-2xs mt-2 inline-block rounded-full px-2.5 py-0.5 font-bold text-white"
        data-testid="player-gain"
      >
        {(self ? m.minesweeper_stats_record_since : m.minesweeper_stats_record_since_other)({
          time: formatDurationMs(gainMs),
        })}
      </p>
    {/if}
  </div>
</section>

<dl class="grid grid-cols-2 gap-2 sm:grid-cols-3" data-testid="player-tiles">
  {#each rankTiles as tile (tile.label)}
    <div class="bg-cn-surface border-cn-border rounded-lg border px-3 py-2.5">
      <dt class="text-text-muted text-xs">{tile.label}</dt>
      <dd class="text-text-main font-mono text-lg font-bold tabular-nums">{tile.value}</dd>
      {#if tile.sub}<dd class="text-text-muted text-2xs">{tile.sub}</dd>{/if}
    </div>
  {/each}
</dl>

<h3 class="text-text-muted text-2xs mt-4 mb-1.5 font-bold">
  {self ? m.minesweeper_totals_title_self() : m.minesweeper_totals_title_other()}
</h3>
<dl class="grid grid-cols-2 gap-2 sm:grid-cols-3" data-testid="player-totals">
  {#each totalTiles as tile (tile.label)}
    <div class="bg-cn-surface border-cn-border rounded-lg border px-3 py-2.5">
      <dt class="text-text-muted text-xs">{tile.label}</dt>
      <dd class="text-text-main font-mono text-lg font-bold tabular-nums">{tile.value}</dd>
      {#if tile.sub}<dd class="text-text-muted text-2xs">{tile.sub}</dd>{/if}
    </div>
  {/each}
</dl>
{#if partial}
  <p class="text-text-muted text-2xs mt-1.5" data-testid="player-partial">
    {(self ? m.minesweeper_totals_partial_self : m.minesweeper_totals_partial_other)({
      counted: String(totals.countedWins),
      wins: String(totals.wins),
    })}
  </p>
{/if}

{#if bars.length > 0}
  <h3 class="text-text-muted text-2xs mt-4 mb-1.5 font-bold">{m.minesweeper_stats_recent()}</h3>
  <div
    role="img"
    aria-label={m.minesweeper_stats_chart()}
    class="bg-cn-surface border-cn-border flex h-24 items-end gap-1 rounded-lg border px-3 py-2"
    data-testid="player-chart"
  >
    {#each bars as bar (bar.scoreId)}
      <span
        title={bar.label}
        class="min-w-0 flex-1 rounded-sm {bar.best ? 'bg-pic-gold' : 'bg-accent/40'}"
        style="height: {bar.percent}%;"
      ></span>
    {/each}
  </div>
{/if}
<p class="text-text-muted mt-3 text-xs">
  {self ? m.minesweeper_totals_note_self() : m.minesweeper_totals_note_other()}
</p>
