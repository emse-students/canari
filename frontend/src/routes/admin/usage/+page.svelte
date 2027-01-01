<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { RefreshCw } from '@lucide/svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { isGlobalAdmin } from '$lib/stores/user';
  import { apiFetch } from '$lib/utils/apiFetch';
  import { socialUrl } from '$lib/utils/apiUrl';
  import { intlLocale } from '$lib/utils/intlLocale';
  import { Log } from '$lib/utils/Log';
  import {
    ACTIVITY_METRICS,
    USAGE_CATEGORIES,
    activityByMonth,
    calendarDays,
    activityLabel,
    categoryLabel,
    hourMapMax,
    headline,
    peopleSeries,
    formatHllRange,
    versionsOf,
    USAGE_RANGES,
    type UsagePeriod,
    type UsageRange,
    type UsageView,
  } from '$lib/admin/usageDashboard';
  import { versionLabel } from '$lib/admin/presencePlatforms';
  import LineChart from '$lib/components/admin/LineChart.svelte';
  import BarChart, { type Bar } from '$lib/components/admin/BarChart.svelte';
  import { fetchAccountTotals, type AccountTotals } from '$lib/admin/accountTotals';
  import { monthLabel } from '$lib/admin/storageObservatory';
  import { campusBars } from '$lib/admin/campusBars';
  import { getLocale } from '$lib/paraglide/runtime';

  /**
   * THE USAGE DASHBOARD (owner, 2026-11-16 and 2026-11-19; docs/wiki/usage-dashboard.md): who uses
   * Canari, counted without keeping who - distinct people per day, week and month, by device type
   * and version, when in the week, and the platform's daily activity. Platform admins only, figures
   * only: no person is on the wire, so this page cannot show one.
   */
  let view = $state<UsageView | null>(null);
  let loading = $state(true);
  let failed = $state(false);

  /** The account totals, from core-service; `null` once read means NOT MEASURED, never zero. */
  let totals = $state<AccountTotals | null>(null);
  let totalsRead = $state(false);
  /** Accounts per campus, named in words; shaped ONCE per fetch so an unknown slug logs once. */
  let campusRows = $state<Bar[]>([]);

  async function loadTotals() {
    totals = await fetchAccountTotals();
    campusRows = campusBars(totals?.byCampus ?? []);
    totalsRead = true;
  }

  /** How many days the activity table shows; the charts take the reader's range. */
  const ACTIVITY_DAYS = 14;
  /** The window of the day charts, chosen by the reader. */
  let range = $state<UsageRange>(30);

  function chooseRange(days: UsageRange) {
    Log.d('admin.usage.range', days);
    range = days;
  }

  async function load() {
    Log.d('admin.usage.load');
    loading = view === null;
    try {
      const res = await apiFetch(`${socialUrl()}/api/admin/usage`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      view = (await res.json()) as UsageView;
      failed = false;
    } catch (e) {
      Log.w('admin.usage.load failed - the dashboard shows the error, not figures', e);
      failed = true;
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    if (!isGlobalAdmin()) {
      void goto(resolve('/admin'), { replace: true });
      return;
    }
    void load();
    void loadTotals();
  });

  const dayFmt = $derived(
    new Intl.DateTimeFormat(intlLocale(), { day: 'numeric', month: 'short', timeZone: 'UTC' })
  );
  const monthFmt = $derived(
    new Intl.DateTimeFormat(intlLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' })
  );
  const weekdayFmt = $derived(
    new Intl.DateTimeFormat(intlLocale(), { weekday: 'short', timeZone: 'UTC' })
  );
  /** A `YYYY-MM-DD` day as a calendar date, read at noon UTC so no zone moves it. */
  const asDate = (day: string) => new Date(`${day}T12:00:00Z`);

  const last = <T>(list: T[] | undefined): T | undefined => list?.[list.length - 1];
  const today = $derived(view?.days.find((d) => d.start === view?.today));
  const thisWeek = $derived(last(view?.weeks));
  const thisMonth = $derived(last(view?.months));
  const chartDays = $derived(view ? calendarDays(view.days, view.today, range) : []);
  const figures = $derived(view ? headline(view) : null);
  const byCategory = $derived(peopleSeries(chartDays, 'category'));
  const byVersion = $derived(peopleSeries(chartDays, 'version'));
  const chartMax = $derived(Math.max(1, ...chartDays.map((d) => d.period?.people.all ?? 0)));
  const activityDays = $derived(view ? view.days.slice(-ACTIVITY_DAYS).reverse() : []);
  const activityMonths = $derived(view ? activityByMonth(view.days, view.today).reverse() : []);
  const monthVersions = $derived(versionsOf(thisMonth));
  const hourMax = $derived(view ? hourMapMax(view.hours.cells) : 0);
  /** Monday first: 2026-11-23 is a Monday, so the week from it names the seven days in order. */
  const weekdays = $derived(
    Array.from({ length: 7 }, (_, i) => weekdayFmt.format(asDate(`2026-11-${23 + i}`)))
  );

  /** The single-hue scale of the hour map: the accent at a strength proportional to the cell. */
  const cellColor = (value: number) =>
    value <= 0 || hourMax <= 0
      ? 'var(--surface-elevated)'
      : `color-mix(in srgb, var(--chart-series-1) ${Math.round(15 + (85 * value) / hourMax)}%, var(--cn-surface))`;

  const notMeasured = $derived(m.admin_observatory_not_measured());
  /** New accounts per month: a measured month with no signup is a zero bar, a missing series is none. */
  const growthBars = $derived<Bar[]>(
    (totals?.monthly ?? []).map((row) => ({
      key: row.month,
      label: monthLabel(row.month, getLocale()),
      value: row.created,
      valueLabel: String(row.created),
    }))
  );

  /** A previous-period figure is an HLL count: a range, or "not counted" when the row is missing. */
  const rangeOrNone = (n: number | undefined) =>
    n === undefined ? m.admin_usage_headline_none() : formatHllRange(n);
  /** A mean of HLL counts is itself an estimate. */
  const approxOrNone = (n: number | undefined) =>
    n === undefined ? m.admin_usage_headline_none() : m.admin_usage_mean_estimate({ count: n });

  const categoryRows = $derived(
    [
      { label: m.admin_usage_period_today(), period: today },
      { label: m.admin_usage_period_week(), period: thisWeek },
      { label: m.admin_usage_period_month(), period: thisMonth },
    ].filter(
      (r): r is { label: (typeof r)['label']; period: UsagePeriod } => r.period !== undefined
    )
  );
</script>

<PageHeader title={m.admin_usage_title()} subtitle={m.admin_usage_subtitle()}>
  {#snippet actions()}
    <Button variant="secondary" size="compact" onclick={() => void load()}>
      <RefreshCw size={14} />
      {m.common_refresh_button()}
    </Button>
  {/snippet}
</PageHeader>

{#snippet lineChart(data: ReturnType<typeof peopleSeries>, axis: 'category' | 'version')}
  <LineChart
    times={data.times}
    series={data.series}
    total={data.total}
    labelOf={axis === 'category' ? categoryLabel : versionLabel}
    ariaLabel={
      axis === 'category'
        ? m.admin_usage_chart_aria_categories()
        : m.admin_usage_chart_aria_versions()
    }
    resolution={m.admin_usage_chart_resolution()}
    readingText={(i) =>
      data.total[i] === null
        ? m.admin_usage_day_gap_tooltip({ day: dayFmt.format(new Date(data.times[i] * 1000)) })
        : m.admin_usage_day_tooltip({
            day: dayFmt.format(new Date(data.times[i] * 1000)),
            range: formatHllRange(data.total[i] as number),
          })
    }
    stamp={(t) => dayFmt.format(new Date(t * 1000))}
    tick={(t) => dayFmt.format(new Date(t * 1000))}
    empty={data.total.every((v) => v === null)}
    emptyLabel={m.admin_usage_empty()}
    gapLabel={m.admin_usage_headline_none()}
    logName="usage {axis}"
  />
{/snippet}

<!-- THE ACCOUNTS (owner, 2026-12-06): totals from core-service, which owns the account table; the
     active figure is the usage service's calendar month. Each is its own source, so one failing says
     "not measured" without hiding the other. Aggregates only, never an account. -->
{#if totalsRead}
  <section class="mb-8" aria-labelledby="usage-accounts" data-testid="usage-accounts">
    <h2 id="usage-accounts" class="text-text-muted mb-3 text-xs font-semibold">
      {m.admin_usage_accounts_heading()}
    </h2>
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div class="border-cn-border rounded-xl border bg-(--cn-surface) p-4">
        <p class="text-text-muted text-sm">{m.admin_usage_accounts_total()}</p>
        <p
          class="text-text-main mt-1 text-4xl font-semibold tabular-nums"
          data-testid="usage-accounts-total"
        >
          {totals ? totals.total : notMeasured}
        </p>
      </div>
      <div class="border-cn-border rounded-xl border bg-(--cn-surface) p-4">
        <p class="text-text-muted text-sm">{m.admin_usage_accounts_active_30d()}</p>
        <p
          class="text-text-main mt-1 text-4xl font-semibold tabular-nums"
          data-testid="usage-accounts-active"
        >
          {loading
            ? m.common_loading_label()
            : view?.active30d
              ? formatHllRange(view.active30d.people)
              : notMeasured}
        </p>
        {#if view?.active30d}
          <p class="text-text-muted mt-1 text-xs" data-testid="usage-accounts-active-note">
            {m.admin_usage_accounts_active_estimate_note()}
          </p>
        {/if}
      </div>
    </div>
    <h3 class="text-text-main mt-5 mb-1 text-sm font-semibold">
      {m.admin_usage_accounts_growth_title()}
    </h3>
    <p class="text-text-muted mb-3 text-xs">{m.admin_usage_accounts_growth_hint()}</p>
    {#if totals}
      <BarChart
        bars={growthBars}
        orientation="columns"
        ariaLabel={m.admin_usage_accounts_growth_title()}
        notMeasuredLabel={notMeasured}
        emptyLabel={m.admin_usage_empty()}
        columnLabels={{
          name: m.admin_usage_accounts_col_month(),
          value: m.admin_usage_accounts_col_created(),
        }}
      />
    {:else}
      <p class="text-text-muted text-sm" data-testid="usage-accounts-unmeasured">{notMeasured}</p>
    {/if}
    <h3 class="text-text-main mt-5 mb-1 text-sm font-semibold">
      {m.admin_usage_accounts_campus_title()}
    </h3>
    <p class="text-text-muted mb-3 text-xs">{m.admin_usage_accounts_campus_hint()}</p>
    {#if totals}
      <div data-testid="usage-accounts-campus">
        <BarChart
          bars={campusRows}
          orientation="rows"
          ariaLabel={m.admin_usage_accounts_campus_title()}
          notMeasuredLabel={notMeasured}
          emptyLabel={m.admin_usage_empty()}
          columnLabels={{
            name: m.admin_usage_accounts_campus_col_campus(),
            value: m.admin_usage_accounts_campus_col_accounts(),
          }}
        />
      </div>
    {:else}
      <p class="text-text-muted text-sm" data-testid="usage-accounts-campus-unmeasured">
        {notMeasured}
      </p>
    {/if}
  </section>
{/if}

{#if failed}
  <div
    class="border-red-err/30 text-red-err mb-4 rounded-xl border bg-[color-mix(in_srgb,var(--red-err)_8%,var(--cn-surface))] px-4 py-3 text-sm"
    data-testid="usage-error"
  >
    {m.admin_usage_error()}
  </div>
{/if}

{#if loading}
  <div class="text-text-muted">{m.common_loading_label()}</div>
{:else if view}
  <p class="text-text-muted mb-6 text-sm">{m.admin_usage_explainer()}</p>

  <!-- Distinct people now: today, this week, this month -->
  <section class="mb-8" aria-labelledby="usage-people">
    <h2 id="usage-people" class="text-text-muted mb-3 text-xs font-semibold">
      {m.admin_usage_people_heading()}
    </h2>
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
      {#each
        [
          {
            label: m.admin_usage_period_today(),
            period: today,
            id: 'today',
            previous: m.admin_usage_headline_previous_day({
              count: rangeOrNone(figures?.previous.day),
            }),
          },
          {
            label: m.admin_usage_period_week(),
            period: thisWeek,
            id: 'week',
            previous: m.admin_usage_headline_previous_week({
              count: rangeOrNone(figures?.previous.week),
            }),
          },
          {
            label: m.admin_usage_period_month(),
            period: thisMonth,
            id: 'month',
            previous: m.admin_usage_headline_previous_month({
              count: rangeOrNone(figures?.previous.month),
            }),
          },
        ] as tile (tile.id)
      }
        <div class="border-cn-border rounded-xl border bg-(--cn-surface) p-4">
          <p class="text-text-muted text-sm">{tile.label}</p>
          <p
            class="text-text-main mt-1 text-4xl font-semibold tabular-nums"
            data-testid="usage-people-{tile.id}"
          >
            {formatHllRange(tile.period?.people.all ?? 0)}
          </p>
          <p
            class="text-text-muted border-cn-border mt-3 border-t pt-2 text-sm tabular-nums"
            data-testid="usage-previous-{tile.id}"
          >
            {tile.previous}
          </p>
        </div>
      {/each}
    </div>
    <p class="text-text-muted mt-3 text-sm" data-testid="usage-mean">
      {m.admin_usage_headline_mean({
        week: approxOrNone(figures?.mean[7]),
        month: approxOrNone(figures?.mean[30]),
      })}
    </p>
    <p class="text-text-muted mt-1 text-xs">{m.admin_usage_headline_hint()}</p>
    <p class="text-text-muted mt-1 text-xs" data-testid="usage-people-estimate">
      {m.admin_usage_people_estimate_hint()}
    </p>
  </section>

  <!-- People per day: one series, so the title names it and no legend is drawn -->
  <section class="mb-8" aria-labelledby="usage-days">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 id="usage-days" class="text-text-muted text-xs font-semibold">
        {m.admin_usage_days_heading({ days: range })}
      </h2>
      <div
        role="group"
        aria-label={m.admin_usage_range_label()}
        class="border-cn-border flex overflow-hidden rounded-lg border bg-(--cn-surface) text-sm"
      >
        {#each USAGE_RANGES as days (days)}
          <Button
            variant={range === days ? 'primary' : 'ghost'}
            size="compact"
            aria-pressed={range === days}
            data-testid="usage-range-{days}"
            onclick={() => chooseRange(days)}
          >
            {m.admin_usage_range_option({ days })}
          </Button>
        {/each}
      </div>
    </div>
    {#if chartDays.every((d) => d.period === undefined)}
      <p class="text-text-muted text-sm">{m.admin_usage_empty()}</p>
    {:else}
      <div
        class="border-cn-border flex h-40 items-end gap-0.5 rounded-xl border bg-(--cn-surface) p-3"
        role="img"
        aria-label={m.admin_usage_days_heading({ days: range })}
      >
        {#each chartDays as d (d.start)}
          {#if d.period}
            {const count = $derived(d.period.people.all)}
            <div
              class="group relative flex h-full flex-1 items-end"
              title={m.admin_usage_day_tooltip({
                day: dayFmt.format(asDate(d.start)),
                range: formatHllRange(count),
              })}
              data-testid="usage-day-bar"
            >
              <div
                class="w-full rounded-t-sm bg-(--chart-series-1) group-hover:opacity-80"
                style:height="{Math.max((count / chartMax) * 100, count > 0 ? 2 : 0)}%"
              ></div>
            </div>
          {:else}
            <!-- A day with no figure: a gap, never a zero it was not told -->
            <div
              class="h-full flex-1"
              title={m.admin_usage_day_gap_tooltip({ day: dayFmt.format(asDate(d.start)) })}
              data-testid="usage-day-gap"
            ></div>
          {/if}
        {/each}
      </div>
      <div class="text-text-muted mt-1 flex justify-between text-xs">
        <span>{dayFmt.format(asDate(chartDays[0].start))}</span>
        <span>{dayFmt.format(asDate(chartDays[chartDays.length - 1].start))}</span>
      </div>
      <p class="text-text-muted mt-1 text-xs" data-testid="usage-chart-estimate">
        {m.admin_usage_people_estimate_hint()}
      </p>
    {/if}
  </section>

  <!-- The earlier line charts of /admin/status, on people per day (owner, 2026-11-26) -->
  <section class="mb-8" aria-labelledby="usage-lines">
    <h2 id="usage-lines" class="text-text-main mb-1 text-sm font-medium">
      {m.admin_usage_chart_categories_heading()}
    </h2>
    {@render lineChart(byCategory, 'category')}
    <h2 class="text-text-main mt-6 mb-1 text-sm font-medium">
      {m.admin_usage_chart_versions_heading()}
    </h2>
    {@render lineChart(byVersion, 'version')}
    <p class="text-text-muted mt-3 text-xs">{m.admin_usage_chart_hint()}</p>
    <p class="text-text-muted mt-1 text-xs">{m.admin_usage_people_estimate_hint()}</p>
  </section>

  <!-- By device type -->
  <section class="mb-8" aria-labelledby="usage-categories">
    <h2 id="usage-categories" class="text-text-muted mb-1 text-xs font-semibold">
      {m.admin_usage_categories_heading()}
    </h2>
    <p class="text-text-muted mb-3 text-sm">{m.admin_usage_categories_hint()}</p>
    <p class="text-text-muted mb-3 text-xs">{m.admin_usage_people_estimate_hint()}</p>
    <div class="border-cn-border overflow-x-auto rounded-xl border bg-(--cn-surface)">
      <table class="w-full text-sm">
        <thead>
          <tr class="text-text-muted text-left text-xs">
            <th class="px-3 py-2 font-medium">{m.admin_usage_category_column()}</th>
            {#each categoryRows as r (r.label)}
              <th class="px-3 py-2 text-right font-medium">{r.label}</th>
            {/each}
          </tr>
        </thead>
        <tbody class="divide-cn-border divide-y">
          {#each USAGE_CATEGORIES as c (c)}
            <tr data-testid="usage-category">
              <td class="text-text-main px-3 py-2">{categoryLabel(c)}</td>
              {#each categoryRows as r (r.label)}
                <td class="text-text-main px-3 py-2 text-right tabular-nums">
                  {formatHllRange(r.period.people.categories[c] ?? 0)}
                </td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </section>

  <!-- Versions this month -->
  <section class="mb-8" aria-labelledby="usage-versions">
    <h2 id="usage-versions" class="text-text-muted mb-3 text-xs font-semibold">
      {m.admin_usage_versions_heading()}
    </h2>
    {#if monthVersions.length === 0}
      <p class="text-text-muted text-sm">{m.admin_usage_empty()}</p>
    {:else}
      <ul class="border-cn-border divide-cn-border divide-y rounded-xl border bg-(--cn-surface)">
        {#each monthVersions as v (v.version)}
          <li
            class="flex items-baseline justify-between px-4 py-2 text-sm"
            data-testid="usage-version"
          >
            <span class="text-text-main font-mono">{v.version}</span>
            <span class="text-text-muted tabular-nums">
              {formatHllRange(v.people)}
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <!-- Week by hour -->
  <section class="mb-8" aria-labelledby="usage-hours">
    <h2 id="usage-hours" class="text-text-muted mb-1 text-xs font-semibold">
      {m.admin_usage_hours_heading()}
    </h2>
    <p class="text-text-muted mb-3 text-sm">
      {m.admin_usage_hours_hint({
        from: dayFmt.format(asDate(view.hours.from)),
        to: dayFmt.format(asDate(view.hours.to)),
      })}
    </p>
    <div class="overflow-x-auto">
      <table class="border-separate border-spacing-0.5 text-xs" data-testid="usage-hour-map">
        <thead>
          <tr>
            <th></th>
            {#each Array.from({ length: 24 }, (_, h) => h) as h (h)}
              <th class="text-text-muted w-6 font-normal">{h % 3 === 0 ? h : ''}</th>
            {/each}
          </tr>
        </thead>
        <tbody>
          {#each view.hours.cells as row, d (d)}
            <tr>
              <th class="text-text-muted pr-2 text-left font-normal">{weekdays[d]}</th>
              {#each row as value, h (h)}
                <td
                  class="h-6 w-6 rounded-sm"
                  style:background-color={cellColor(value)}
                  title={m.admin_usage_hour_tooltip({ day: weekdays[d], hour: h, count: value })}
                ></td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <p class="text-text-muted mt-2 text-xs">{m.admin_usage_people_estimate_hint()}</p>
  </section>

  <!-- Activity, per day only -->
  <section class="mb-8" aria-labelledby="usage-activity">
    <h2 id="usage-activity" class="text-text-muted mb-1 text-xs font-semibold">
      {m.admin_usage_activity_heading()}
    </h2>
    <p class="text-text-muted mb-3 text-sm">{m.admin_usage_activity_hint()}</p>
    {#each
      [
        {
          id: 'days',
          rows: activityDays.map((d) => ({
            label: dayFmt.format(asDate(d.start)),
            activity: d.activity,
          })),
        },
        {
          id: 'months',
          rows: activityMonths.map((mo) => ({
            label: mo.partial
              ? m.admin_usage_partial_month({ month: monthFmt.format(asDate(mo.start)) })
              : monthFmt.format(asDate(mo.start)),
            activity: mo.activity,
          })),
        },
      ] as block (block.id)
    }
      <div class="border-cn-border mb-4 overflow-x-auto rounded-xl border bg-(--cn-surface)">
        <table class="w-full text-sm" data-testid="usage-activity-{block.id}">
          <thead>
            <tr class="text-text-muted text-left text-xs">
              <th class="px-3 py-2 font-medium">
                {block.id === 'days' ? m.admin_usage_day_column() : m.admin_usage_month_column()}
              </th>
              {#each ACTIVITY_METRICS as k (k)}
                <th class="px-3 py-2 text-right font-medium">{activityLabel(k)}</th>
              {/each}
            </tr>
          </thead>
          <tbody class="divide-cn-border divide-y">
            {#each block.rows as r (r.label)}
              <tr>
                <td class="text-text-main px-3 py-2">{r.label}</td>
                {#each ACTIVITY_METRICS as k (k)}
                  <td class="text-text-main px-3 py-2 text-right tabular-nums">
                    {r.activity?.[k] ?? 0}
                  </td>
                {/each}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/each}
  </section>

  <!-- People per month: the year-on-year comparison the history is kept for -->
  <section aria-labelledby="usage-months">
    <h2 id="usage-months" class="text-text-muted mb-3 text-xs font-semibold">
      {m.admin_usage_months_heading()}
    </h2>
    {#if view.months.length === 0}
      <p class="text-text-muted text-sm">{m.admin_usage_empty()}</p>
    {:else}
      <ul class="border-cn-border divide-cn-border divide-y rounded-xl border bg-(--cn-surface)">
        {#each [...view.months].reverse() as mo (mo.start)}
          <li
            class="flex items-baseline justify-between px-4 py-2 text-sm"
            data-testid="usage-month"
          >
            <span class="text-text-main">{monthFmt.format(asDate(mo.start))}</span>
            <span class="text-text-muted tabular-nums">
              {formatHllRange(mo.people.all)}
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}
