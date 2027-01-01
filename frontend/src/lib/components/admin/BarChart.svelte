<script lang="ts">
  import { barPercents } from '$lib/admin/storageObservatory';

  /**
   * THE BAR CHART of the admin observatory: one measure, bars anchored on a zero baseline, a value
   * above or beside each bar and a table twin for screen readers. Colours are tokens
   * (`--chart-series-N`), so light and dark come from `app.css`.
   *
   * A bar with `value: null` is NOT MEASURED and is drawn as a dashed empty slot with the caller's
   * label, never as a zero-height bar: zero and unknown are different facts.
   */
  export interface Bar {
    key: string;
    label: string;
    /** `null` means not measured. */
    value: number | null;
    /** The text of the value, already formatted. */
    valueLabel: string;
    /** A CSS colour (token reference); defaults to the first series. */
    color?: string;
  }

  interface Props {
    bars: readonly Bar[];
    /** `columns` grow upward (time, histograms); `rows` grow rightward (a ranking of kinds). */
    orientation: 'columns' | 'rows';
    ariaLabel: string;
    /** Shown in place of a bar nobody measured. */
    notMeasuredLabel: string;
    /** Shown when there are no bars at all. */
    emptyLabel: string;
    /** What the table twin calls its two columns. */
    columnLabels: { name: string; value: string };
  }

  let { bars, orientation, ariaLabel, notMeasuredLabel, emptyLabel, columnLabels }: Props =
    $props();

  const percents = $derived(barPercents(bars.map((b) => b.value ?? 0)));
</script>

{#if bars.length === 0}
  <p class="text-text-muted text-sm">{emptyLabel}</p>
{:else}
  <!-- A group, not an img: an img has presentational children and would hide the table twin. The
       drawn bars are aria-hidden; the table below carries the same figures to assistive tech. -->
  <div role="group" aria-label={ariaLabel}>
    <div aria-hidden="true">
      {#if orientation === 'columns'}
        <div class="flex h-36 items-end gap-1.5" data-testid="bar-chart-columns">
          {#each bars as bar, i (bar.key)}
            <div
              class="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
              title="{bar.label}: {bar.value === null ? notMeasuredLabel : bar.valueLabel}"
            >
              <span class="text-text-main text-2xs max-w-full truncate font-bold">
                {bar.value === null ? notMeasuredLabel : bar.valueLabel}
              </span>
              {#if bar.value === null}
                <div class="border-cn-border h-3 w-full rounded-t-lg border border-dashed"></div>
              {:else}
                <div
                  class="w-full rounded-t-lg"
                  style="height: {percents[i]}%; background-color: {bar.color ??
                  'var(--chart-series-1)'}"
                ></div>
              {/if}
            </div>
          {/each}
        </div>
        <div class="border-cn-border flex items-start gap-1.5 border-t pt-1">
          {#each bars as bar (bar.key)}
            <span
              class="text-text-muted text-2xs min-w-0 flex-1 text-center leading-tight break-words"
              data-bar-label
            >
              {bar.label}
            </span>
          {/each}
        </div>
      {:else}
        <ul class="space-y-2" data-testid="bar-chart-rows">
          {#each bars as bar, i (bar.key)}
            <li class="space-y-1">
              <div class="flex items-baseline justify-between gap-3 text-sm">
                <span class="text-text-main font-semibold">{bar.label}</span>
                <span class="text-text-muted">
                  {bar.value === null ? notMeasuredLabel : bar.valueLabel}
                </span>
              </div>
              <div class="bg-cn-border/40 h-2 w-full rounded-full">
                {#if bar.value !== null}
                  <div
                    class="h-full rounded-full"
                    style="width: {percents[i]}%; background-color: {bar.color ??
                    'var(--chart-series-1)'}"
                  ></div>
                {/if}
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
    <table class="sr-only">
      <thead>
        <tr>
          <th>{columnLabels.name}</th>
          <th>{columnLabels.value}</th>
        </tr>
      </thead>
      <tbody>
        {#each bars as bar (bar.key)}
          <tr>
            <td>{bar.label}</td>
            <td>{bar.value === null ? notMeasuredLabel : bar.valueLabel}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}
