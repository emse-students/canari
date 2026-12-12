<script lang="ts">
  import { onMount } from 'svelte';
  import { resolve } from '$app/paths';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Card from '$lib/components/ui/Card.svelte';
  import { fetchMinesweeperProfile, formatDurationMs } from '$lib/minesweeper/api';
  import type { MinesweeperProfile, MinesweeperProfileMetric } from '$lib/minesweeper/api';
  import type { DeviceClass, DominantPointer } from '$lib/minesweeper/playContext';
  import { m } from '$lib/paraglide/messages';
  import { refusalStatus } from '$lib/utils/apiRefusal';
  import { Log } from '$lib/utils/Log';

  /**
   * THE RHYTHM OF ONE GAME AGAINST THE OTHERS (owner, 2026-12-09: "pouvoir voir les distributions d'une partie par
   * rapport a d'autres joueurs pour mieux determiner la triche"). A global admin's page: the gaps between the moves of
   * the game as a histogram on a log axis, over the same player's other games and everybody else's, the
   * Kolmogorov-Smirnov distance to each, and a table of features with the rank among the other players' games. A LEAD
   * for a moderator, never a verdict. docs/wiki/frontend/modules/minesweeper.md, "The profile".
   */
  interface Props {
    scoreId: string;
  }

  let { scoreId }: Props = $props();

  type Phase = 'loading' | 'ready' | 'missing' | 'failed';
  let phase = $state<Phase>('loading');
  let data = $state.raw<MinesweeperProfile | null>(null);

  /** The chart's drawing space; the SVG scales to its container. */
  const W = 640;
  const H = 220;
  const PAD = { left: 8, right: 8, top: 8, bottom: 26 };
  const AXIS_TICKS_MS = [100, 1000, 10_000] as const;

  const bins = $derived(data ? data.edges.length - 1 : 0);
  const top = $derived.by(() => {
    if (!data) return 1;
    const all = [...data.game, ...(data.own ?? []), ...(data.others ?? [])];
    return Math.max(...all, 0.001);
  });

  const x = (bin: number) => PAD.left + (bin / Math.max(bins, 1)) * (W - PAD.left - PAD.right);
  const y = (share: number) => PAD.top + (1 - share / top) * (H - PAD.top - PAD.bottom);

  /** A histogram as a step outline over the bins, closed to the axis for a filled area. */
  function steps(shares: number[], close: boolean): string {
    const base = H - PAD.bottom;
    let d = close ? `M ${x(0)} ${base}` : '';
    shares.forEach((s, i) => {
      d += `${d === '' ? 'M' : ' L'} ${x(i)} ${y(s)} L ${x(i + 1)} ${y(s)}`;
    });
    return close ? `${d} L ${x(shares.length)} ${base} Z` : d;
  }

  /** Where `ms` falls on the shared log axis, as an x position. */
  function tickX(ms: number): number {
    if (!data) return 0;
    const lo = Math.log(data.edges[0]);
    const hi = Math.log(data.edges[data.edges.length - 1]);
    return x(((Math.log(ms) - lo) / (hi - lo)) * bins);
  }

  const tickLabel = (ms: number) => (ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`);

  /** A value as the table shows it: counts and ms whole, shares as percentages, the rest to two places. */
  function format(key: MinesweeperProfileMetric['key'], v: number | null): string {
    if (v === null || Number.isNaN(v)) return '-';
    if (key === 'medianGapMs' || key === 'p95GapMs') return String(Math.round(v));
    if (key === 'longShare' || key === 'fastShare' || key === 'gapTail')
      return `${(v * 100).toFixed(1)} %`;
    return v.toFixed(2);
  }

  const spreadText = (
    key: MinesweeperProfileMetric['key'],
    s: MinesweeperProfileMetric['others']
  ) => (s ? `${format(key, s.p5)} / ${format(key, s.p50)} / ${format(key, s.p95)}` : '-');

  /** A rank is the share of the other games below this one; the extremes are the ones worth a look. */
  const rankText = (r: number | null) => (r === null ? '-' : `${Math.round(r * 100)} %`);
  const extreme = (r: number | null) => r !== null && (r <= 0.02 || r >= 0.98);

  const label = (key: MinesweeperProfileMetric['key']) => {
    const names = {
      medianGapMs: m.minesweeper_profile_metric_median_gap_ms(),
      p95GapMs: m.minesweeper_profile_metric_p95_gap_ms(),
      longShare: m.minesweeper_profile_metric_long_share(),
      fastShare: m.minesweeper_profile_metric_fast_share(),
      peakRate: m.minesweeper_profile_metric_peak_rate(),
      travelRho: m.minesweeper_profile_metric_travel_rho(),
      gapTail: m.minesweeper_profile_metric_gap_tail(),
    };
    return names[key];
  };

  /** The pointer a game was played with, as a moderator reads it. */
  const pointerLabel = (p: DominantPointer) =>
    ({
      mouse: m.minesweeper_profile_pointer_mouse(),
      touch: m.minesweeper_profile_pointer_touch(),
      pen: m.minesweeper_profile_pointer_pen(),
      mixed: m.minesweeper_profile_pointer_mixed(),
    })[p];

  /** The kind of device a game was played on, as a moderator reads it. */
  const deviceLabel = (d: DeviceClass) =>
    ({
      'android-app': m.minesweeper_profile_device_android_app(),
      'ios-app': m.minesweeper_profile_device_ios_app(),
      'desktop-app': m.minesweeper_profile_device_desktop_app(),
      'web-mobile': m.minesweeper_profile_device_web_mobile(),
      'web-desktop': m.minesweeper_profile_device_web_desktop(),
    })[d];

  onMount(() => {
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await fetchMinesweeperProfile(scoreId);
        if (cancelled) return;
        data = loaded;
        phase = 'ready';
        Log.d(
          'games',
          `profile loaded score=${scoreId} own=${loaded.ownGames} others=${loaded.otherGames}`
        );
      } catch (e) {
        if (cancelled) return;
        phase = refusalStatus(e) === 404 ? 'missing' : 'failed';
        Log.d('games', `profile not loaded score=${scoreId}: ${String(e)}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  });
</script>

<PageContainer width="reading">
  <PageHeader
    title={data
      ? m.minesweeper_profile_title({ name: data.displayName })
      : m.minesweeper_profile_open()}
    backHref={resolve('/games')}
    backLabel={m.common_back()}
  />

  {#if phase === 'loading'}
    <p class="text-text-muted text-sm" role="status">{m.minesweeper_profile_loading()}</p>
  {:else if phase === 'missing'}
    <p class="text-text-muted text-sm" role="status">{m.minesweeper_profile_missing()}</p>
  {:else if phase === 'failed' || !data}
    <p class="text-red-err text-sm font-semibold" role="alert">
      {m.minesweeper_profile_failed()}
    </p>
  {:else}
    <div class="space-y-4">
      <p class="text-text-muted text-sm" data-testid="profile-summary">
        {m.minesweeper_profile_summary({
          moves: String(data.moveCount),
          time: formatDurationMs(data.durationMs),
          ownGames: String(data.ownGames),
          otherGames: String(data.otherGames),
        })}
        {#if data.tooShort}
          <span class="text-red-err font-semibold">{m.minesweeper_profile_too_short()}</span>
        {/if}
      </p>

      <Card>
        <section class="space-y-1" data-testid="profile-context">
          <h2 class="text-text-main text-sm font-semibold">
            {m.minesweeper_profile_context_title()}
          </h2>
          <ul class="text-text-main text-sm">
            <li>
              {m.minesweeper_profile_context_pointer({
                pointer: data.pointerType
                  ? pointerLabel(data.pointerType)
                  : m.minesweeper_profile_unknown(),
              })}
            </li>
            <li>
              {m.minesweeper_profile_context_device({
                device: data.deviceClass
                  ? deviceLabel(data.deviceClass)
                  : m.minesweeper_profile_unknown(),
              })}
            </li>
            <li data-testid="profile-win-rate">
              {m.minesweeper_profile_context_win_rate({
                won: String(data.account.won),
                started: String(data.account.started),
                rate:
                  data.account.winRate === null
                    ? '-'
                    : `${Math.round(data.account.winRate * 100)} %`,
              })}
            </li>
          </ul>
          <p class="text-text-muted text-xs">{m.minesweeper_profile_context_note()}</p>
        </section>
      </Card>

      <Card>
        <figure>
          <svg
            viewBox="0 0 {W} {H}"
            class="w-full"
            role="img"
            aria-label={m.minesweeper_profile_chart_label()}
            data-testid="profile-chart"
          >
            {#if data.others}
              <path
                d={steps(data.others, false)}
                fill="none"
                class="stroke-text-muted"
                stroke-width="1.5"
              />
            {/if}
            {#if data.own}
              <path
                d={steps(data.own, false)}
                fill="none"
                class="stroke-amber-warn"
                stroke-width="1.5"
              />
            {/if}
            <path
              d={steps(data.game, true)}
              class="fill-accent/35 stroke-accent"
              stroke-width="1.5"
            />
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={H - PAD.bottom}
              y2={H - PAD.bottom}
              class="stroke-cn-border"
            />
            {#each AXIS_TICKS_MS as ms (ms)}
              <line
                x1={tickX(ms)}
                x2={tickX(ms)}
                y1={H - PAD.bottom}
                y2={H - PAD.bottom + 4}
                class="stroke-cn-border"
              />
              <text
                x={tickX(ms)}
                y={H - 8}
                text-anchor="middle"
                class="fill-text-muted text-[10px]"
              >
                {tickLabel(ms)}
              </text>
            {/each}
          </svg>
          <figcaption class="text-text-muted flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <span class="flex items-center gap-1">
              <span class="bg-accent inline-block h-2 w-3 rounded-sm"></span>
              {m.minesweeper_profile_legend_game()}
            </span>
            {#if data.own}
              <span class="flex items-center gap-1">
                <span class="bg-amber-warn inline-block h-0.5 w-3"></span>
                {m.minesweeper_profile_legend_own()}
              </span>
            {/if}
            {#if data.others}
              <span class="flex items-center gap-1">
                <span class="bg-text-muted inline-block h-0.5 w-3"></span>
                {m.minesweeper_profile_legend_others()}
              </span>
            {/if}
            <span class="ml-auto">{m.minesweeper_profile_axis()}</span>
          </figcaption>
        </figure>
      </Card>

      <Card>
        <section class="space-y-1" data-testid="profile-ks">
          <h2 class="text-text-main text-sm font-semibold">{m.minesweeper_profile_ks_title()}</h2>
          <ul class="text-text-main text-sm">
            {#if data.ks.vsOwn !== null}
              <li>{m.minesweeper_profile_ks_own({ d: data.ks.vsOwn.toFixed(2) })}</li>
            {/if}
            {#if data.ks.vsOthers !== null}
              <li>{m.minesweeper_profile_ks_others({ d: data.ks.vsOthers.toFixed(2) })}</li>
            {/if}
          </ul>
          <p class="text-text-muted text-xs">{m.minesweeper_profile_ks_note()}</p>
        </section>
      </Card>

      <Card>
        <section class="space-y-1">
          <h2 class="text-text-main text-sm font-semibold">
            {m.minesweeper_profile_table_title()}
          </h2>
          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs" data-testid="profile-table">
              <thead class="text-text-muted">
                <tr>
                  <th class="py-1 pr-2 font-medium"></th>
                  <th class="px-2 py-1 font-medium">{m.minesweeper_profile_col_value()}</th>
                  <th class="px-2 py-1 font-medium">{m.minesweeper_profile_col_others()}</th>
                  <th class="px-2 py-1 font-medium">{m.minesweeper_profile_col_own()}</th>
                  <th class="px-2 py-1 font-medium">{m.minesweeper_profile_col_rank()}</th>
                </tr>
              </thead>
              <tbody class="text-text-main">
                {#each data.metrics as metric (metric.key)}
                  <tr class="border-cn-border border-t" data-testid="profile-row-{metric.key}">
                    <td class="py-1 pr-2">{label(metric.key)}</td>
                    <td class="px-2 py-1 font-mono">{format(metric.key, metric.value)}</td>
                    <td class="px-2 py-1 font-mono">{spreadText(metric.key, metric.others)}</td>
                    <td class="px-2 py-1 font-mono"
                      >{format(metric.key, metric.own?.p50 ?? null)}</td
                    >
                    <td
                      class="px-2 py-1 font-mono {extreme(metric.rank)
                        ? 'text-red-err font-bold'
                        : ''}"
                      data-extreme={extreme(metric.rank)}
                    >
                      {rankText(metric.rank)}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </section>
      </Card>

      <p class="text-text-muted text-xs">{m.minesweeper_profile_evidence()}</p>
    </div>
  {/if}
</PageContainer>
