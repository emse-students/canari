<script lang="ts">
  import { intlLocale } from '$lib/utils/intlLocale';
  import { resolve } from '$app/paths';
  import Button from '$lib/components/ui/Button.svelte';
  import { Log } from '$lib/utils/Log';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import PresenceLineChart from '$lib/components/admin/PresenceLineChart.svelte';
  import BarChart, { type Bar } from '$lib/components/admin/BarChart.svelte';
  import { onMount, onDestroy } from 'svelte';
  import { goto } from '$app/navigation';
  import { isGlobalAdmin } from '$lib/stores/user';
  import { apiFetch } from '$lib/utils/apiFetch';
  import { isAppOnScreen, onAppScreenChange } from '$lib/utils/appForeground';
  import { gatewayUrl } from '$lib/utils/apiUrl';
  import { RefreshCw } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import {
    devicesByPlatform,
    layersOf,
    versionShares,
    HISTORY_WINDOWS,
    type Census,
    type CensusHistory,
    type HistoryWindow,
  } from '$lib/admin/presenceMonitor';
  import {
    fetchServiceHealth,
    serviceLabel,
    type ServiceHealthRow,
  } from '$lib/admin/serviceHealth';
  import { platformColor, platformLabel, versionLabel } from '$lib/admin/presencePlatforms';

  /**
   * THE PAGE IS COUNTS ONLY (owner, 2026-11-02): how many people and devices are connected, by
   * platform and app version, and 24 hours, 7 days or 30 days of it, one line per platform and one
   * per version. It once listed every connected user and
   * device; neither id is on the wire any more, so this page cannot show one.
   */
  let census = $state<Census | null>(null);
  let history = $state<CensusHistory | null>(null);
  let lastUpdated = $state<Date | null>(null);
  /** The per-service rows; `null` once read means NOT MEASURED (never a green tile nobody asked for). */
  let services = $state<ServiceHealthRow[] | null>(null);
  let servicesRead = $state(false);
  let loading = $state(true);
  // ONE failure flag per source: a success of one must never clear the failure of the other.
  let nowFailed = $state(false);
  let historyFailed = $state(false);
  const error = $derived(nowFailed || historyFailed ? m.admin_status_unknown_error() : null);
  let nowTimer: ReturnType<typeof setInterval>;
  let historyTimer: ReturnType<typeof setInterval>;

  const NOW_REFRESH_MS = 10_000;
  /** The 24 h series gains a point a minute; the 5-minute and 30-minute series gain one far less often. */
  const historyRefreshMs = (w: HistoryWindow) => (w === '24h' ? 60_000 : 300_000);

  let period = $state<HistoryWindow>('24h');

  async function getJson<T>(path: string): Promise<T> {
    const res = await apiFetch(`${gatewayUrl()}${path}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  async function fetchNow() {
    try {
      census = await getJson<Census>('/api/admin/presence');
      lastUpdated = new Date();
      nowFailed = false;
    } catch (e) {
      Log.d('admin.status.fetchNow failed', e);
      nowFailed = true;
    } finally {
      loading = false;
    }
  }

  async function fetchHistory() {
    const asked = period;
    try {
      const answer = await getJson<CensusHistory>(`/api/admin/presence/history?window=${asked}`);
      // A slower answer for a period the reader has since left must not replace the one on screen.
      if (asked !== period) return;
      history = answer;
      historyFailed = false;
    } catch (e) {
      Log.d(`admin.status.fetchHistory failed (${asked})`, e);
      if (asked === period) historyFailed = true;
    }
  }

  /** Switches the period: the old window's curves are dropped (not shown under a new label) and the new one is read at once. */
  function choosePeriod(next: HistoryWindow) {
    if (next === period) return;
    Log.d(`admin.status.period ${period} -> ${next}`);
    period = next;
    history = null;
    void fetchHistory();
    if (isAppOnScreen()) startPolling();
  }

  async function fetchServices() {
    services = await fetchServiceHealth();
    servicesRead = true;
  }

  function refreshAll() {
    void fetchServices();
    void fetchNow();
    void fetchHistory();
  }

  onMount(() => {
    if (!isGlobalAdmin()) {
      void goto(resolve('/admin'), { replace: true });
      return;
    }
    refreshAll();
    // Mounted off screen (a tab opened in the background): nothing polls until it is shown.
    if (isAppOnScreen()) startPolling();
    stopScreenChange = onAppScreenChange(onScreenChange);
  });

  /** The screen edges' subscription, set at mount. */
  let stopScreenChange = () => {};

  onDestroy(() => {
    stopPolling();
    stopScreenChange();
  });

  /** Both pollers, started together. A tab off screen polls nothing: see {@link onScreenChange}. */
  function startPolling() {
    stopPolling();
    nowTimer = setInterval(() => void fetchNow(), NOW_REFRESH_MS);
    historyTimer = setInterval(() => void fetchHistory(), historyRefreshMs(period));
  }

  function stopPolling() {
    clearInterval(nowTimer);
    clearInterval(historyTimer);
  }

  /**
   * A tab nobody is looking at stops asking the gateway (each request scans the presence keys); the
   * moment it is shown again it reads once at once and resumes - the page never shows a number a
   * hidden tab left stale. The SCREEN fact (`onAppScreenChange`), not the visibility API: an Android
   * activity can be paused with its WebView still `visible`.
   */
  function onScreenChange(onScreen: boolean) {
    if (!onScreen) {
      stopPolling();
      return;
    }
    refreshAll();
    startPolling();
  }

  const platforms = $derived(census ? [...devicesByPlatform(census).entries()] : []);
  const platformOrder = $derived(census ? layersOf([{ t: 0, ...census }]) : ([] as string[]));
  const orderedPlatforms = $derived(
    platformOrder.map((p) => ({ platform: p, devices: platforms.find(([k]) => k === p)?.[1] ?? 0 }))
  );
  const versions = $derived(census ? versionShares(census) : []);
  const notMeasured = $derived(m.admin_observatory_not_measured());
  /** Devices per platform on the shared bar chart, in the platform's own colour. */
  const platformBars = $derived<Bar[]>(
    orderedPlatforms.map((p) => ({
      key: p.platform,
      label: platformLabel(p.platform),
      value: p.devices,
      valueLabel: String(p.devices),
      color: platformColor(p.platform),
    }))
  );
  const percent = (share: number) =>
    new Intl.NumberFormat(intlLocale(), {
      style: 'percent',
      maximumFractionDigits: 0,
    }).format(share);
</script>

<PageHeader
  title={m.admin_status_title()}
  subtitle={m.admin_status_subtitle_monitor({ sec: NOW_REFRESH_MS / 1000 })}
>
  {#snippet actions()}
    {#if lastUpdated}
      <span class="text-text-muted text-xs">
        {m.admin_status_last_updated_label({
          time: lastUpdated.toLocaleTimeString(intlLocale()),
        })}
      </span>
    {/if}
    <Button variant="secondary" size="compact" onclick={refreshAll}>
      <RefreshCw size={14} />
      {m.common_refresh_button()}
    </Button>
  {/snippet}
</PageHeader>

{#if error}
  <div
    class="border-red-err/30 text-red-err mb-4 rounded-xl border bg-[color-mix(in_srgb,var(--red-err)_8%,var(--cn-surface))] px-4 py-3 text-sm"
  >
    {error}
  </div>
{/if}

{#if loading}
  <div class="text-text-muted">{m.common_loading_label()}</div>
{:else}
  <!-- Per service: measured by core-service's probe of each liveness route; a failed read says "not measured" -->
  <section class="mb-8" aria-labelledby="status-services" data-testid="status-services">
    <h2 id="status-services" class="text-text-muted mb-3 text-xs font-semibold">
      {m.admin_status_services_heading()}
    </h2>
    {#if !servicesRead}
      <div class="text-text-muted text-sm">{m.common_loading_label()}</div>
    {:else if !services}
      <p class="text-text-muted text-sm" data-testid="status-services-unmeasured">
        {m.admin_status_services_not_measured()}
      </p>
    {:else}
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {#each services as svc (svc.id)}
          <div
            class="border-cn-border rounded-xl border bg-(--cn-surface) p-4"
            data-testid="status-service-{svc.id}"
            data-ok={svc.ok}
          >
            <p class="text-text-muted text-sm">{serviceLabel(svc.id)}</p>
            <p class="mt-1 text-sm font-semibold {svc.ok ? 'text-text-main' : 'text-red-err'}">
              {svc.ok
                ? m.admin_status_service_ok({ ms: svc.ms ?? 0 })
                : m.admin_status_service_down()}
            </p>
          </div>
        {/each}
      </div>
    {/if}
  </section>

  <!-- Right now: a service that did not answer is "not measured", never a zero and never a hidden page -->
  <section class="mb-8" aria-labelledby="status-now">
    <h2 id="status-now" class="text-text-muted mb-3 text-xs font-semibold">
      {m.admin_status_now_heading()}
    </h2>
    <div class="grid grid-cols-2 gap-3">
      <div class="border-cn-border rounded-xl border bg-(--cn-surface) p-4">
        <p class="text-text-main text-3xl font-semibold" data-testid="status-users">
          {census ? census.users : notMeasured}
        </p>
        <p class="text-text-muted text-sm">{m.admin_status_total_users()}</p>
      </div>
      <div class="border-cn-border rounded-xl border bg-(--cn-surface) p-4">
        <p class="text-text-main text-3xl font-semibold" data-testid="status-devices">
          {census ? census.devices : notMeasured}
        </p>
        <p class="text-text-muted text-sm">{m.admin_status_total_devices()}</p>
      </div>
    </div>
    {#if !census}
      <p class="text-text-muted mt-3 text-sm" data-testid="status-unmeasured">
        {m.admin_status_not_measured_hint()}
      </p>
    {:else if orderedPlatforms.length > 0}
      <div class="mt-3" data-testid="status-platforms">
        <BarChart
          bars={platformBars}
          orientation="rows"
          ariaLabel={m.admin_status_total_devices()}
          notMeasuredLabel={notMeasured}
          emptyLabel={m.admin_status_versions_chart_empty()}
          columnLabels={{
            name: m.admin_status_chart_col_platform(),
            value: m.admin_status_chart_col_devices(),
          }}
        />
      </div>
    {/if}
  </section>

  <!-- History: one line per platform, one per version -->
  <section class="mb-8" aria-labelledby="status-history">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 id="status-history" class="text-text-muted text-xs font-semibold">
        {m.admin_status_history_heading()}
      </h2>
      <div
        role="group"
        aria-label={m.admin_status_period_label()}
        class="border-cn-border flex overflow-hidden rounded-lg border bg-(--cn-surface) text-sm"
      >
        {#each HISTORY_WINDOWS as w (w)}
          <Button
            variant="bare"
            type="button"
            aria-pressed={period === w}
            data-testid="period-{w}"
            onclick={() => choosePeriod(w)}
            class="px-3 py-1.5 transition-colors {period === w
              ? 'bg-accent text-on-accent'
              : 'text-text-muted hover:text-text-main'}"
          >
            {w === '24h'
              ? m.admin_status_period_24h()
              : w === '7d'
                ? m.admin_status_period_7d()
                : m.admin_status_period_30d()}
          </Button>
        {/each}
      </div>
    </div>
    <p class="text-text-muted mb-3 text-sm">{m.admin_status_history_hint()}</p>
    {#if history}
      <h3 class="text-text-main mb-1 text-sm font-medium">
        {m.admin_status_chart_platforms_heading()}
      </h3>
      <PresenceLineChart {history} axis="platform" />
      <h3 class="text-text-main mt-6 mb-1 text-sm font-medium">
        {m.admin_status_chart_versions_heading()}
      </h3>
      <PresenceLineChart {history} axis="version" />
      <p class="text-text-muted mt-3 text-xs">{m.admin_status_chart_gap_hint()}</p>
    {:else if historyFailed}
      <p class="text-text-muted text-sm" data-testid="status-history-unmeasured">{notMeasured}</p>
    {:else}
      <div class="text-text-muted text-sm">{m.common_loading_label()}</div>
    {/if}
  </section>

  <!-- Versions live right now -->
  <section aria-labelledby="status-versions">
    <h2 id="status-versions" class="text-text-muted mb-1 text-xs font-semibold">
      {m.admin_status_versions_heading()}
    </h2>
    <p class="text-text-muted mb-3 text-sm">{m.admin_status_versions_hint()}</p>
    {#if versions.some((v) => v.version === 'unknown')}
      <p class="text-text-muted mb-3 text-sm" data-testid="status-unknown-explainer">
        {m.admin_status_versions_unknown_explainer()}
      </p>
    {/if}
    {#if !census}
      <p class="text-text-muted text-sm">{notMeasured}</p>
    {:else if versions.length === 0}
      <p class="text-text-muted text-sm">{m.admin_status_versions_empty()}</p>
    {:else}
      <ul class="border-cn-border divide-cn-border divide-y rounded-xl border bg-(--cn-surface)">
        {#each versions as v (v.version)}
          <li class="px-4 py-3" data-testid="status-version">
            <div class="flex items-baseline justify-between gap-3">
              <span class="text-text-main font-mono text-sm font-medium">
                {versionLabel(v.version)}
              </span>
              <span class="text-text-muted text-sm">
                {m.admin_status_version_count({ count: v.devices })} - {percent(v.share)}
              </span>
            </div>
            <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-(--surface-elevated)">
              <div class="flex h-full gap-0.5" style:width="{Math.max(v.share * 100, 1)}%">
                {#each v.platforms as p (p.platform)}
                  <div
                    class="h-full"
                    style:flex-grow={p.devices}
                    style:background-color={platformColor(p.platform)}
                  ></div>
                {/each}
              </div>
            </div>
            <ul class="text-text-muted mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
              {#each v.platforms as p (p.platform)}
                <li class="flex items-center gap-1.5" data-testid="status-version-platform">
                  <span
                    class="inline-block size-2 rounded-full"
                    style:background-color={platformColor(p.platform)}
                    aria-hidden="true"
                  ></span>
                  {platformLabel(p.platform)}
                  {p.devices}
                </li>
              {/each}
            </ul>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}
