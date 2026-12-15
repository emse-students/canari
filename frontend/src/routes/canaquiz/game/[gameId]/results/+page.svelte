<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import Button from '$lib/components/ui/Button.svelte';
  import { getGameResults } from '$lib/canaquiz/gameApi';
  import type { GameResults } from '$lib/canaquiz/gameTypes';
  import { summaryLines, type SummaryLabels } from '$lib/canaquiz/resultsSummary';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';

  const gameId = $derived(page.params.gameId ?? '');
  let results = $state<GameResults | null>(null);
  let failed = $state(false);
  let pdfFailed = $state(false);

  const labels: SummaryLabels = {
    title: m.canaquiz_results_title(),
    ranking: m.canaquiz_results_ranking(),
    alsoPlayed: m.canaquiz_results_also_played(),
    hiddenPlayers: (count) => m.canaquiz_results_hidden_players({ count }),
    question: (number) => m.canaquiz_results_question({ number }),
    answered: (count) => m.canaquiz_results_answered({ count }),
    correct: (count) => m.canaquiz_results_correct({ count }),
    typedHidden: (count) => m.canaquiz_results_typed_hidden({ count }),
    points: (points) => m.canaquiz_results_points({ points }),
    hiddenName: m.canaquiz_game_name_hidden(),
  };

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

<div class="results">
  <h1>{m.canaquiz_results_title()}</h1>
  {#if results}
    {#each summaryLines(results, labels).slice(1) as line, i (i)}
      <p class:heading={line.heading} class:gap={line.gap}>{line.text}</p>
    {/each}
    <div class="bar">
      <Button onclick={downloadPdf}>{m.canaquiz_results_pdf()}</Button>
      <Button variant="secondary" onclick={() => goto(resolve('/canaquiz'))}
        >{m.canaquiz_results_back()}</Button
      >
    </div>
    {#if pdfFailed}<p role="alert">{m.canaquiz_results_pdf_failed()}</p>{/if}
  {:else if failed}
    <p role="alert">{m.canaquiz_results_failed()}</p>
    <Button variant="secondary" onclick={() => goto(resolve('/canaquiz'))}
      >{m.canaquiz_results_back()}</Button
    >
  {:else}
    <p>{m.canaquiz_results_loading()}</p>
  {/if}
</div>

<style>
  .results {
    max-width: 40rem;
    margin: 0 auto;
    padding: 1.2rem;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }
  .heading {
    font-family: var(--font-display);
    font-weight: 700;
  }
  .gap {
    margin-top: 0.8rem;
  }
  .bar {
    display: flex;
    gap: 0.6rem;
    margin-top: 1rem;
  }
</style>
