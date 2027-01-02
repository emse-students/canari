<script lang="ts">
  import { needsConnectionNow } from '$lib/utils/needsConnection';
  import { resolve } from '$app/paths';
  import Button from '$lib/components/ui/Button.svelte';
  import { Log } from '$lib/utils/Log';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { isGlobalAdmin } from '$lib/stores/user';
  import {
    getBackendStorageUsage,
    classifyRetention,
    unreachableBytes,
    type BackendStorageUsage,
  } from '$lib/utils/backendStorage';
  import { formatFileSize } from '$lib/utils/fileSize';
  import { HardDrive, Database, Server, RefreshCw, TriangleAlert } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import { getLocale } from '$lib/paraglide/runtime';
  import BarChart, { type Bar } from '$lib/components/admin/BarChart.svelte';
  import {
    kindColor,
    monthLabel,
    type ExpiryBucketId,
    type MediaKind,
  } from '$lib/admin/storageObservatory';

  // WP-DEVICESTORAGE-1's backend counterpart: display-only, no clear/delete action here - none of
  // these four numbers are safe to act on from a button.
  let usage = $state<BackendStorageUsage | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);

  async function load() {
    loading = true;
    error = null;
    try {
      usage = await getBackendStorageUsage();
    } catch (e) {
      Log.d('admin.storage.load failed', e);
      error = m.common_generic_error_label();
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
  });

  const diskUsedPercent = $derived(
    usage?.diskTotalBytes && usage?.diskUsedBytes !== null && usage?.diskUsedBytes !== undefined
      ? Math.min(100, Math.round((usage.diskUsedBytes / usage.diskTotalBytes) * 100))
      : null
  );

  const DAY_MS = 24 * 60 * 60 * 1000;
  const media = $derived(usage?.media ?? null);
  /** The one sentence the overdue counters are worth: a schedule, a wait, or a fault. */
  const retention = $derived(media ? classifyRetention(media) : null);
  const retentionDays = $derived(media ? Math.round(media.retentionMs / DAY_MS) : 0);
  const sweepHours = $derived(media ? Math.round(media.sweepIntervalMs / (60 * 60 * 1000)) : 0);
  const unreachable = $derived(media ? unreachableBytes(media) : 0);
  const unreachableCount = $derived(media ? media.untrackedCount + media.tombstonedCount : 0);
  /**
   * The weekly bars, reversed so the row reads left to right as time passes and the rightmost bar
   * is the current week. Heights are relative to the tallest bar: the panel answers "is the slope
   * rising", never "how many bytes is this pixel", which the label already says exactly.
   */
  const mls = $derived(usage?.mls ?? null);

  /**
   * Table bars, largest first, sized against the largest - the question is which table dominates.
   *
   * Each bar carries a SECOND, darker fill for the live data inside it, on the same scale. That is
   * what makes "73 Mo of file holding 1 Mo of queue" visible rather than arithmetic: the bar is long
   * because the table costs that much disk, and almost empty because almost none of it is data.
   * `liveBytes` is an estimate and `bytes` is exact, so the inner fill is clamped - a statistic that
   * overshoots its container would draw a table as MORE than full.
   */
  const tableBars = $derived.by(() => {
    if (!mls || mls.tables.length === 0) return [];
    const largest = Math.max(1, ...mls.tables.map((t) => t.bytes));
    return mls.tables.map((t) => {
      const percent = Math.max(t.bytes > 0 ? 2 : 0, Math.round((t.bytes / largest) * 100));
      const liveShare = t.bytes > 0 ? Math.min(1, t.liveBytes / t.bytes) : 0;
      return { ...t, percent, livePercent: Math.round(percent * liveShare) };
    });
  });

  /** The queue's weekly bars, reversed like the media ones so time reads left to right. */
  const queueBars = $derived.by(() => {
    if (!mls?.queue) return [];
    const tallest = Math.max(1, ...mls.queue.rowsByWeek);
    return mls.queue.rowsByWeek
      .map((rows, index) => ({
        index,
        rows,
        percent: Math.max(rows > 0 ? 2 : 0, Math.round((rows / tallest) * 100)),
      }))
      .reverse();
  });

  const observatory = $derived(media?.observatory ?? null);
  const notMeasured = $derived(m.admin_storage_not_measured());

  const KIND_LABEL: Record<MediaKind, () => string> = {
    ephemeral: () => m.admin_storage_kind_ephemeral(),
    reel: () => m.admin_storage_kind_reel(),
    archive: () => m.admin_storage_kind_archive(),
    public: () => m.admin_storage_kind_public(),
    association: () => m.admin_storage_kind_association(),
    other: () => m.admin_storage_kind_other(),
    unclassified: () => m.admin_storage_kind_unclassified(),
  };
  const EXPIRY_LABEL: Record<ExpiryBucketId, () => string> = {
    overdue: () => m.admin_storage_expiry_overdue(),
    day1: () => m.admin_storage_expiry_day1(),
    day3: () => m.admin_storage_expiry_day3(),
    week1: () => m.admin_storage_expiry_week1(),
    week2: () => m.admin_storage_expiry_week2(),
    later: () => m.admin_storage_expiry_later(),
    unknown: () => m.admin_storage_expiry_unknown(),
  };

  /** Bytes by kind: a kind with no object is absent from the answer, so it is absent here. */
  const kindBars = $derived<Bar[]>(
    (observatory?.byKind ?? []).map((k) => ({
      key: k.kind,
      label: KIND_LABEL[k.kind](),
      value: k.bytes,
      valueLabel: m.admin_storage_bar_value({ size: formatFileSize(k.bytes), count: k.count }),
      color: kindColor(k.kind),
    }))
  );
  const ownerBars = $derived<Bar[]>(
    (observatory?.owners.histogram ?? []).map((bucket, i, all) => {
      const lower = i === 0 ? null : all[i - 1].upToBytes;
      const label =
        bucket.upToBytes === null
          ? m.admin_storage_owners_bucket_over({ size: formatFileSize(lower ?? 0) })
          : m.admin_storage_owners_bucket_under({ size: formatFileSize(bucket.upToBytes) });
      return { key: String(i), label, value: bucket.owners, valueLabel: String(bucket.owners) };
    })
  );
  const monthBars = $derived<Bar[]>(
    (observatory?.monthly ?? []).map((month) => ({
      key: month.month,
      label: monthLabel(month.month, getLocale()),
      value: month.bytes,
      valueLabel: formatFileSize(month.bytes),
    }))
  );
  const expiryBars = $derived<Bar[]>(
    (observatory?.expiry ?? []).map((e) => ({
      key: e.bucket,
      label: EXPIRY_LABEL[e.bucket](),
      value: e.bytes,
      valueLabel: m.admin_storage_bar_value({ size: formatFileSize(e.bytes), count: e.count }),
      color: e.bucket === 'overdue' ? 'var(--chart-series-8)' : undefined,
    }))
  );
</script>

<div class="space-y-4">
  <div class="flex items-center justify-between">
    <p class="text-text-muted text-sm">{m.admin_storage_desc()}</p>
    <Button
      variant="secondary"
      size="compact"
      type="button"
      onclick={() => void load()}
      disabled={loading || needsConnectionNow()}
    >
      <RefreshCw size={14} class={loading ? 'animate-spin' : ''} />
      {m.common_refresh_button()}
    </Button>
  </div>

  {#if loading && !usage}
    <div class="flex justify-center py-16">
      <div
        class="border-accent-icon h-8 w-8 animate-spin rounded-full border-4 border-t-transparent"
      ></div>
    </div>
  {:else if error}
    <div
      class="flex items-center gap-2 rounded-2xl border border-red-500/20 bg-red-500/5 p-4 text-sm font-semibold text-red-500"
    >
      <TriangleAlert size={16} />
      {error}
    </div>
  {:else if usage}
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div class="border-cn-border space-y-3 rounded-2xl border bg-(--cn-surface) p-5">
        <div class="flex items-center gap-2.5">
          <span
            class="bg-accent/10 text-cn-dark flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
          >
            <HardDrive size={18} />
          </span>
          <h2 class="text-text-main min-w-0 font-bold break-words hyphens-auto">
            {m.admin_storage_disk_label()}
          </h2>
        </div>
        {#if usage.diskTotalBytes !== null && usage.diskUsedBytes !== null}
          <div class="bg-cn-border h-2 overflow-hidden rounded-full">
            <div class="bg-accent h-full" style="width: {diskUsedPercent}%"></div>
          </div>
          <p class="text-text-muted text-sm">
            {m.admin_storage_disk_used({
              used: formatFileSize(usage.diskUsedBytes),
              total: formatFileSize(usage.diskTotalBytes),
              percent: diskUsedPercent ?? 0,
            })}
          </p>
        {:else}
          <p class="text-text-muted text-sm">{m.admin_storage_unavailable()}</p>
        {/if}
      </div>

      <div class="border-cn-border space-y-3 rounded-2xl border bg-(--cn-surface) p-5">
        <div class="flex items-center gap-2.5">
          <span
            class="bg-accent/10 text-cn-dark flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
          >
            <Database size={18} />
          </span>
          <h2 class="text-text-main min-w-0 font-bold break-words hyphens-auto">
            {m.admin_storage_postgres_label()}
          </h2>
        </div>
        {#if usage.postgresBytes !== null}
          <p class="text-text-main text-2xl font-bold">
            {formatFileSize(usage.postgresBytes)}
          </p>
        {:else}
          <p class="text-text-muted text-sm">{m.admin_storage_unavailable()}</p>
        {/if}
      </div>

      <div class="border-cn-border space-y-3 rounded-2xl border bg-(--cn-surface) p-5">
        <div class="flex items-center gap-2.5">
          <span
            class="bg-accent/10 text-cn-dark flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
          >
            <HardDrive size={18} />
          </span>
          <h2 class="text-text-main min-w-0 font-bold break-words hyphens-auto">
            {m.admin_storage_redis_label()}
          </h2>
        </div>
        {#if usage.redisBytes !== null}
          <p class="text-text-main text-2xl font-bold">
            {formatFileSize(usage.redisBytes)}
          </p>
        {:else}
          <p class="text-text-muted text-sm">{m.admin_storage_unavailable()}</p>
        {/if}
      </div>

      <!-- THE OBSERVATORY (owner, 2026-12-06): the bucket as aggregates, drawn. Every series comes
           from ONE server-side pass over the live media index; an aggregate absent from an older
           server is "not measured", never a zero. Nothing here names or ranks an account. -->
      <div
        class="border-cn-border space-y-4 rounded-2xl border bg-(--cn-surface) p-5 sm:col-span-2"
      >
        <div class="flex items-center gap-2.5">
          <span
            class="bg-accent/10 text-cn-dark flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
          >
            <Server size={18} />
          </span>
          <h2 class="text-text-main min-w-0 font-bold break-words hyphens-auto">
            {m.admin_storage_garage_label()}
          </h2>
        </div>
        {#if media}
          <div>
            <p class="text-text-main text-2xl font-bold">
              {formatFileSize(media.totalBytes)}
            </p>
            <p class="text-text-muted text-sm">
              {m.admin_storage_garage_object_count({ count: media.objectCount })}
            </p>
          </div>
        {:else}
          <p class="text-text-muted text-sm">{m.admin_storage_unavailable()}</p>
        {/if}
      </div>

      {#if media}
        {#if !observatory}
          <div
            class="border-cn-border space-y-4 rounded-2xl border bg-(--cn-surface) p-5 sm:col-span-2"
          >
            <p class="text-text-muted text-sm">{m.admin_storage_observatory_unavailable()}</p>
          </div>
        {:else}
          <div
            class="border-cn-border space-y-4 rounded-2xl border bg-(--cn-surface) p-5 sm:col-span-2"
          >
            <h3 class="text-text-main font-bold">{m.admin_storage_kinds_title()}</h3>
            <p class="text-text-muted text-sm">{m.admin_storage_kinds_desc()}</p>
            <BarChart
              bars={kindBars}
              orientation="rows"
              ariaLabel={m.admin_storage_kinds_title()}
              notMeasuredLabel={notMeasured}
              emptyLabel={m.admin_storage_chart_empty()}
              columnLabels={{
                name: m.admin_storage_chart_col_name(),
                value: m.admin_storage_chart_col_bytes(),
              }}
            />
          </div>

          <div
            class="border-cn-border space-y-4 rounded-2xl border bg-(--cn-surface) p-5 sm:col-span-2"
          >
            <h3 class="text-text-main font-bold">{m.admin_storage_owners_title()}</h3>
            <p class="text-text-muted text-sm">{m.admin_storage_owners_desc()}</p>
            {#if observatory.owners.percentiles}
              {const pct = $derived(observatory.owners.percentiles)}
              <p class="text-text-main text-sm font-semibold">
                {m.admin_storage_owners_percentiles({
                  p50: formatFileSize(pct.p50),
                  p90: formatFileSize(pct.p90),
                  p99: formatFileSize(pct.p99),
                  max: formatFileSize(pct.max),
                })}
              </p>
              <p class="text-text-muted text-sm">
                {m.admin_storage_owners_count({ count: observatory.owners.count })}
              </p>
              <BarChart
                bars={ownerBars}
                orientation="columns"
                ariaLabel={m.admin_storage_owners_title()}
                notMeasuredLabel={notMeasured}
                emptyLabel={m.admin_storage_chart_empty()}
                columnLabels={{
                  name: m.admin_storage_chart_col_name(),
                  value: m.admin_storage_chart_col_owners(),
                }}
              />
            {:else}
              <p class="text-text-muted text-sm">
                {observatory.owners.count === 0
                  ? m.admin_storage_owners_none()
                  : m.admin_storage_owners_too_few({ min: observatory.owners.minCohort })}
              </p>
            {/if}
            {#if observatory.owners.unattributedCount > 0}
              <p class="text-text-muted text-sm">
                {m.admin_storage_owners_unattributed({
                  count: observatory.owners.unattributedCount,
                  size: formatFileSize(observatory.owners.unattributedBytes),
                })}
              </p>
            {/if}
          </div>

          <div
            class="border-cn-border space-y-4 rounded-2xl border bg-(--cn-surface) p-5 sm:col-span-2"
          >
            <h3 class="text-text-main font-bold">{m.admin_storage_months_title()}</h3>
            <p class="text-text-muted text-sm">{m.admin_storage_months_desc()}</p>
            <BarChart
              bars={monthBars}
              orientation="columns"
              ariaLabel={m.admin_storage_months_title()}
              notMeasuredLabel={notMeasured}
              emptyLabel={m.admin_storage_chart_empty()}
              columnLabels={{
                name: m.admin_storage_chart_col_name(),
                value: m.admin_storage_chart_col_bytes(),
              }}
            />
          </div>

          <div
            class="border-cn-border space-y-4 rounded-2xl border bg-(--cn-surface) p-5 sm:col-span-2"
          >
            <h3 class="text-text-main font-bold">{m.admin_storage_expiry_title()}</h3>
            <p class="text-text-muted text-sm">{m.admin_storage_expiry_desc()}</p>
            <BarChart
              bars={expiryBars}
              orientation="columns"
              ariaLabel={m.admin_storage_expiry_title()}
              notMeasuredLabel={notMeasured}
              emptyLabel={m.admin_storage_chart_empty()}
              columnLabels={{
                name: m.admin_storage_chart_col_name(),
                value: m.admin_storage_chart_col_bytes(),
              }}
            />
            <div class="space-y-1">
              <h3 class="text-text-muted text-xs font-bold">
                {m.admin_storage_media_retention_title()}
              </h3>
              {#if retention?.kind === 'stalled'}
                <p class="flex items-start gap-2 text-sm font-semibold text-red-500">
                  <TriangleAlert size={16} class="mt-0.5 shrink-0" />
                  {m.admin_storage_media_retention_stalled({
                    count: retention.count,
                    size: formatFileSize(retention.bytes),
                    age: Math.round(retention.oldestMs / DAY_MS),
                    days: retentionDays,
                  })}
                </p>
              {:else if retention?.kind === 'pending'}
                <p class="text-text-muted text-sm">
                  {m.admin_storage_media_retention_pending({
                    count: retention.count,
                    size: formatFileSize(retention.bytes),
                    days: retentionDays,
                  })}
                </p>
              {:else}
                <p class="text-text-muted text-sm">
                  {m.admin_storage_media_retention_healthy({
                    days: retentionDays,
                    hours: sweepHours,
                  })}
                </p>
              {/if}
            </div>

            <div class="space-y-1">
              <h3 class="text-text-muted text-xs font-bold">
                {m.admin_storage_media_unreachable_title()}
              </h3>
              {#if unreachableCount === 0}
                <p class="text-text-muted text-sm">{m.admin_storage_media_unreachable_none()}</p>
              {:else}
                <p class="text-text-main text-sm font-semibold">
                  {m.admin_storage_media_unreachable_some({
                    count: unreachableCount,
                    size: formatFileSize(unreachable),
                  })}
                </p>
                {#if media.untrackedCount > 0}
                  <p class="text-text-muted text-sm">
                    {m.admin_storage_media_untracked({
                      count: media.untrackedCount,
                      size: formatFileSize(media.untrackedBytes),
                    })}
                  </p>
                {/if}
                {#if media.tombstonedCount > 0}
                  <p class="text-text-muted text-sm">
                    {m.admin_storage_media_tombstoned({
                      count: media.tombstonedCount,
                      size: formatFileSize(media.tombstonedBytes),
                    })}
                  </p>
                {/if}
              {/if}
            </div>
          </div>
        {/if}
      {/if}

      <div
        class="border-cn-border space-y-4 rounded-2xl border bg-(--cn-surface) p-5 sm:col-span-2"
      >
        <div class="flex items-center gap-2.5">
          <span
            class="bg-accent/10 text-cn-dark flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
          >
            <Server size={18} />
          </span>
          <h2 class="text-text-main min-w-0 font-bold break-words hyphens-auto">
            {m.admin_storage_infra_title()}
          </h2>
        </div>
        <!--
          The reel worker's verdict on itself. Shown even at zero overdue: a counter that only
          appears when it is non-zero is one nobody believes the first time it does.
        -->
        {#if usage.reels}
          <p class="text-text-muted text-sm">
            {m.admin_storage_reels({
              live: usage.reels.live,
              overdue: usage.reels.overdue,
            })}
          </p>
        {:else}
          <p class="text-text-muted text-sm">{m.admin_storage_unavailable()}</p>
        {/if}
        <!-- Live replays and the total cap (docs/wiki/live-replays.md, D5): the eviction count is
             the admins' signal, shown at zero for the same reason as the reels' overdue count. -->
        {#if usage.replays}
          <p class="text-text-muted text-sm">
            {m.admin_storage_replays({
              live: usage.replays.live,
              size: formatFileSize(usage.replays.bytes),
              evictions: usage.replays.evictions,
            })}
          </p>
        {/if}
      </div>

      <!-- The MLS half. Postgres and Redis are bare totals above; this says what they are MADE of,
           and it is display only - the user's call of 2026-08-17 was a panel and no alert. Nothing
           here classifies: a threshold nobody has measured against the population would be a line
           its reader learns to skip. -->
      <div
        class="border-cn-border space-y-5 rounded-2xl border bg-(--cn-surface) p-5 sm:col-span-2"
      >
        <div class="flex items-center gap-2.5">
          <span
            class="bg-accent/10 text-cn-dark flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
          >
            <Database size={18} />
          </span>
          <h2 class="text-text-main min-w-0 font-bold break-words hyphens-auto">
            {m.admin_storage_mls_title()}
          </h2>
        </div>
        <p class="text-text-muted text-sm">{m.admin_storage_mls_desc()}</p>

        {#if mls}
          {#if mls.tables.length > 0}
            <div class="space-y-2">
              <h3 class="text-text-muted text-xs font-bold">
                {m.admin_storage_mls_tables_title()}
              </h3>
              <!-- Why two sizes. "72.9 Mo, 817 lignes" was read here on 2026-08-19 as a 90 kB
                   average message; the average is under 1 kB, and the gap is the high-water mark of
                   an incident three weeks past. Both figures are always shown: a number that
                   appears only when it disagrees is one nobody trusts when it does. -->
              <p class="text-text-muted text-xs">{m.admin_storage_mls_tables_hint()}</p>
              {#each tableBars as row (row.table)}
                <div class="space-y-1">
                  <div class="flex items-baseline justify-between gap-3">
                    <span class="text-text-main text-sm font-semibold">{row.table}</span>
                    <span class="text-text-muted text-sm">
                      {formatFileSize(row.bytes)} &middot;
                      {m.admin_storage_mls_table_live({
                        size: formatFileSize(row.liveBytes),
                      })}
                      &middot;
                      {m.admin_storage_mls_table_rows({ rows: row.rows })}
                    </span>
                  </div>
                  <!-- Pale fill: what the table occupies. Solid fill: what is actually in it. -->
                  <div class="bg-cn-border/40 relative h-1.5 w-full rounded-full">
                    <div
                      class="bg-accent/30 absolute inset-y-0 left-0 rounded-full"
                      style="width: {row.percent}%"
                    ></div>
                    <div
                      class="bg-accent/80 absolute inset-y-0 left-0 rounded-full"
                      style="width: {row.livePercent}%"
                    ></div>
                  </div>
                </div>
              {/each}
            </div>
          {/if}

          <div class="space-y-2">
            <h3 class="text-text-muted text-xs font-bold">
              {m.admin_storage_mls_queue_title()}
            </h3>
            {#if !mls.queue}
              <p class="text-text-muted text-sm">{m.admin_storage_unavailable()}</p>
            {:else if mls.queue.rows === 0}
              <p class="text-text-muted text-sm">{m.admin_storage_mls_queue_empty()}</p>
            {:else}
              <p class="text-text-main text-sm">
                {m.admin_storage_mls_queue_summary({
                  rows: mls.queue.rows,
                  devices: mls.queue.devices,
                })}
              </p>
              <!-- The number a total cannot show: forty devices with twenty messages and one device
                   with eight hundred read the same until this line. -->
              <p class="text-text-muted text-sm">
                {m.admin_storage_mls_queue_deepest({ count: mls.queue.deepest })}
              </p>
              {#if mls.queue.oldestMs !== null}
                <p class="text-text-muted text-sm">
                  {m.admin_storage_mls_queue_oldest({
                    days: Math.round(mls.queue.oldestMs / DAY_MS),
                  })}
                </p>
              {/if}
              <h4 class="text-text-muted pt-2 text-xs font-bold">
                {m.admin_storage_mls_queue_growth()}
              </h4>
              <div class="flex h-20 items-end gap-2">
                {#each queueBars as bar (bar.index)}
                  <div class="flex h-full flex-1 flex-col items-center justify-end gap-1.5">
                    <span class="text-text-main text-2xs font-bold">{bar.rows}</span>
                    <div
                      class="bg-accent/70 w-full rounded-t-lg"
                      style="height: {bar.percent}%"
                    ></div>
                    <span class="text-text-muted text-2xs text-center">
                      {bar.index === 0
                        ? m.admin_storage_media_week_current()
                        : m.admin_storage_media_week_range({
                            from: bar.index * 7,
                            to: (bar.index + 1) * 7,
                          })}
                    </span>
                  </div>
                {/each}
              </div>
            {/if}
          </div>

          <div class="space-y-1">
            <h3 class="text-text-muted text-xs font-bold">
              {m.admin_storage_mls_ghosts_title()}
            </h3>
            {#if !mls.ghosts}
              <p class="text-text-muted text-sm">{m.admin_storage_unavailable()}</p>
            {:else if mls.ghosts.devicesWithoutKeyPackage === 0}
              <!-- The zero is shown on purpose: a counter that only appears when it is non-zero is
                   a counter nobody believes the first time it does. -->
              <p class="text-text-muted text-sm">
                {m.admin_storage_mls_ghosts_none({ devices: mls.ghosts.devicesWithMemberships })}
              </p>
            {:else}
              <p class="text-text-main text-sm font-semibold">
                {m.admin_storage_mls_ghosts_some({
                  count: mls.ghosts.devicesWithoutKeyPackage,
                  devices: mls.ghosts.devicesWithMemberships,
                  memberships: mls.ghosts.orphanMemberships,
                })}
              </p>
            {/if}
          </div>

          <div class="space-y-1">
            <h3 class="text-text-muted text-xs font-bold">
              {m.admin_storage_mls_redis_title()}
            </h3>
            {#if !mls.redisKeyspace}
              <p class="text-text-muted text-sm">{m.admin_storage_unavailable()}</p>
            {:else}
              <p class="text-text-main text-sm">
                {m.admin_storage_mls_redis_summary({
                  keys: mls.redisKeyspace.keys,
                  sampled: mls.redisKeyspace.sampled,
                })}
              </p>
              <ul class="flex flex-wrap gap-x-4 gap-y-1">
                {#each mls.redisKeyspace.byPrefix as entry (entry.prefix)}
                  <li class="text-text-muted text-sm">
                    {m.admin_storage_mls_redis_prefix({
                      prefix: entry.prefix,
                      keys: entry.keys,
                    })}
                  </li>
                {/each}
              </ul>
            {/if}
          </div>
        {:else}
          <p class="text-text-muted text-sm">{m.admin_storage_unavailable()}</p>
        {/if}
      </div>
    </div>
  {/if}
</div>
