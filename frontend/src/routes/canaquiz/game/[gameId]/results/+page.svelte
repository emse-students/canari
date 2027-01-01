<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { getGameResults } from '$lib/canaquiz/gameApi';
  import type { GameResults } from '$lib/canaquiz/gameTypes';
  import { averageText } from '$lib/canaquiz/scaleView';
  import { getLocale } from '$lib/paraglide/runtime';
  import { summaryLines, type SummaryLabels } from '$lib/canaquiz/resultsSummary';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';

  const gameId = $derived(page.params.gameId ?? '');
  let results = $state<GameResults | null>(null);
  let failed = $state(false);
  let pdfFailed = $state(false);

  // Derived so a language change re-renders the lines (the m.* calls read the locale).
  const labels: SummaryLabels = $derived({
    title: m.canaquiz_results_title(),
    ranking: m.canaquiz_results_ranking(),
    others: (count) => m.canaquiz_results_others({ count }),
    hiddenPlayers: (count) =>
      count === 1
        ? m.canaquiz_results_hidden_players_one()
        : m.canaquiz_results_hidden_players({ count }),
    question: (number) => m.canaquiz_results_question({ number }),
    answered: (count) =>
      count === 1 ? m.canaquiz_results_answered_one() : m.canaquiz_results_answered({ count }),
    correct: (count) =>
      count === 1 ? m.canaquiz_results_correct_one() : m.canaquiz_results_correct({ count }),
    typedHidden: (count) =>
      count === 1
        ? m.canaquiz_results_typed_hidden_one()
        : m.canaquiz_results_typed_hidden({ count }),
    brainstorm: (ideas, groups) => m.canaquiz_brainstorm_summary({ ideas, groups }),
    brainstormTop: (text, votes) => m.canaquiz_brainstorm_summary_top({ text, votes }),
    sliderRight: (value, margin) => m.canaquiz_results_slider_right({ value, margin }),
    pinInside: (inside, outside) => m.canaquiz_pin_results_inside({ inside, outside }),
    pinsDropped: (count) => m.canaquiz_pin_results_pins({ count }),
    scaleAverage: (average) =>
      m.canaquiz_results_scale_average({ average: averageText(average, getLocale()) }),
    nps: (nps) => m.canaquiz_results_nps(nps),
    points: (points) => m.canaquiz_results_points({ points }),
    hiddenName: m.canaquiz_game_name_hidden(),
  });

  onMount(async () => {
    Log.d('CANAQUIZ', 'results screen opened');
    try {
      results = await getGameResults(gameId);
    } catch (err) {
      Log.w('CANAQUIZ', 'the results could not be loaded', err);
      failed = true;
    }
  });

  async function downloadPdf(): Promise<void> {
    if (!results) return;
    pdfFailed = false;
    try {
      const { downloadSummaryPdf } = await import('$lib/pdf/canaquizSummaryPdf');
      await downloadSummaryPdf(summaryLines(results, labels), m.canaquiz_results_pdf_file());
    } catch (err) {
      Log.w('CANAQUIZ', 'the summary PDF could not be built', err);
      pdfFailed = true;
    }
  }
</script>

<PageContainer>
  <PageHeader
    title={m.canaquiz_results_title()}
    backHref="/canaquiz"
    backLabel={m.canaquiz_results_back()}
  />
  <div class="flex flex-col gap-1">
    {#if results}
      {#each summaryLines(results, labels).slice(1) as line, i (i)}
        <p class={{ heading: line.heading, 'mt-3': line.gap }}>{line.text}</p>
      {/each}
      <div class="mt-4 flex gap-2">
        <Button onclick={downloadPdf}>{m.canaquiz_results_pdf()}</Button>
      </div>
      {#if pdfFailed}<p role="alert">{m.canaquiz_results_pdf_failed()}</p>{/if}
    {:else if failed}
      <p role="alert">{m.canaquiz_results_failed()}</p>
    {:else}
      <p>{m.canaquiz_results_loading()}</p>
    {/if}
  </div>
</PageContainer>

<style>
  .heading {
    font-family: var(--font-display);
    font-weight: 700;
  }
</style>
