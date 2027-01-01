<script lang="ts">
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { Log } from '$lib/utils/Log';
  import type { SchemeDocument } from '$lib/vss/document';
  import { VssError } from '$lib/vss/engine';
  import { downloadExportPdf, exportLines } from '$lib/vss/exportPdf';
  import { eraseText, extensionProblem, stateText } from '$lib/vss/lifecycle';
  import { referentSession, type OpenDossier } from '$lib/vss/referent/space.svelte';
  import { spaceFailure } from '$lib/vss/referent/wording';

  /**
   * WHAT A REFERENT DOES WITH A DOSSIER'S LIFE: take charge, close, reopen, extend the retention, and
   * export it as a PDF built on this phone once the depositor consented. The state is judged from the
   * signed log by the phone's core; the server only draws the dates.
   */
  interface Props {
    dossier: OpenDossier;
    /** The form the report was filed under: its questions head the export. */
    document: SchemeDocument | null;
    nameOf: (account: string) => string;
    /** Tells a failure on the page. */
    onfailure: (why: string) => void;
  }

  let { dossier, document, nameOf, onfailure }: Props = $props();

  let busy = $state(false);
  // An `<input type="number">` binds a number, or an empty string when cleared.
  let extended = $state<string | number>('');
  let notice = $state('');

  const view = $derived(dossier.view?.case ?? null);
  const erase = $derived(view ? eraseText(view, dossier.weeks) : null);
  // The retention the dossier was FILED under, served with its log: a closure never guesses the years,
  // so Close waits for it, and never for the (possibly lost) document.
  const closing = $derived(dossier.filedYears);
  const mine = $derived(referentSession.account);
  const canTake = $derived(
    view !== null &&
      (view.state === 'received' || (view.state === 'taken' && view.by !== mine)) &&
      (dossier.view?.holdsKey ?? false)
  );
  // Why the typed extension cannot go, shown only once something is typed.
  const extendProblem = $derived(
    extended === '' || extended == null ? null : extensionProblem(extended, view?.years ?? null)
  );
  const canClose = $derived(view?.state === 'received' || view?.state === 'taken');

  async function run(change: () => Promise<void>): Promise<boolean> {
    if (busy) return false;
    busy = true;
    notice = '';
    onfailure('');
    try {
      await change();
      return true;
    } catch (e) {
      Log.d('VSS', 'a life cycle act failed', e);
      onfailure(spaceFailure(e));
      return false;
    } finally {
      busy = false;
    }
  }

  async function close(): Promise<void> {
    if (closing === null) return;
    if (!(await showConfirm(m.vss_ref_life_close_confirm({ years: closing }), { danger: true })))
      return;
    await run(async () => {
      await dossier.lifeAct({ kind: 'close', years: closing });
      await dossier.sync();
    });
  }

  async function extend(): Promise<void> {
    const problem = extensionProblem(extended, view?.years ?? null);
    if (problem !== null) {
      Log.d('VSS', 'an extension was refused before any confirmation', problem);
      return;
    }
    const years = Number(extended);
    if (!(await showConfirm(m.vss_ref_life_extend_confirm({ years }), { danger: true }))) return;
    if (
      await run(async () => {
        await dossier.lifeAct({ kind: 'extend-retention', years });
        await dossier.sync();
      })
    )
      extended = '';
  }

  /**
   * Records the export in the log FIRST (the server must accept it), then builds the PDF here and saves
   * it: a withdrawn or used consent, or a record that did not land, yields no file at all.
   */
  async function exportPdf(): Promise<void> {
    const filed = document;
    if (!filed) return;
    await run(async () => {
      await dossier.exportAfterRecord(m.vss_life_export_scope(), async () => {
        const current = dossier.view;
        const answers = dossier.report?.answers;
        if (!current || !answers) throw new VssError('would-be-void');
        const lines = exportLines({
          state: stateText(current.case, dossier.weeks, nameOf),
          document: filed,
          answers,
          talk: dossier.talk,
          nameOf,
        });
        await downloadExportPdf(lines);
        notice = m.vss_ref_life_export_done();
      });
    });
  }
</script>

{#if view}
  <section
    class="border-cn-border bg-cn-surface space-y-3 rounded-2xl border p-5"
    data-testid="vss-ref-life"
  >
    <h2 class="text-text-main font-bold">{m.vss_ref_life_title()}</h2>
    <p class="text-text-main text-sm font-medium">{stateText(view, dossier.weeks, nameOf)}</p>
    {#if view.state === 'closed' && view.years !== null}
      <p class="text-text-muted text-sm">
        {m.vss_ref_life_retention_closed({ years: view.years })}
      </p>
    {/if}
    {#if view.state === 'withdrawn'}
      <p class="text-red-err text-sm" role="note">{m.vss_ref_life_withdrawn()}</p>
    {/if}
    {#if erase}
      <p class="text-red-err text-sm" role="alert">{m.vss_ref_life_erase_warning()}</p>
      <p class="text-text-muted text-sm">{erase}</p>
    {/if}

    {#if view.state !== 'withdrawn'}
      <div class="flex flex-wrap gap-2">
        {#if canTake}
          <Button
            variant="secondary"
            disabled={busy}
            onclick={() =>
              void run(async () => {
                await dossier.lifeAct({ kind: 'take-charge' });
                await dossier.sync();
              })
            }
          >
            {m.vss_ref_life_take()}
          </Button>
        {/if}
        {#if canClose}
          <Button
            variant="secondary"
            disabled={busy || closing === null}
            onclick={() => void close()}
          >
            {m.vss_ref_life_close()}
          </Button>
        {/if}
        {#if view.state === 'closed'}
          <Button
            variant="secondary"
            disabled={busy}
            onclick={() =>
              void run(async () => {
                await dossier.lifeAct({ kind: 'reopen' });
                await dossier.sync();
              })
            }
          >
            {m.vss_ref_life_reopen()}
          </Button>
        {/if}
      </div>
      {#if view.state === 'closed'}
        <form
          class="flex flex-wrap items-end gap-2"
          onsubmit={(event) => {
            event.preventDefault();
            void extend();
          }}
        >
          <Input
            bind:value={extended}
            type="number"
            inputmode="numeric"
            label={m.vss_ref_life_extend_years()}
            disabled={busy}
          />
          <Button
            type="submit"
            variant="secondary"
            disabled={busy || !extended || extendProblem !== null}
          >
            {m.vss_ref_life_extend()}
          </Button>
        </form>
        {#if extendProblem}
          <p class="text-red-err text-sm" role="alert" data-testid="vss-ref-extend-problem">
            {extendProblem}
          </p>
        {/if}
      {/if}
    {/if}

    <div class="border-cn-border space-y-2 border-t pt-3">
      <InfoTip label={m.vss_info_label()} text={m.vss_ref_life_export_hint()} />
      {#if view.consentOpen}
        <Button disabled={busy || !document || !dossier.report} onclick={() => void exportPdf()}>
          {m.vss_ref_life_export()}
        </Button>
      {:else}
        <p class="text-text-muted text-sm">{m.vss_ref_life_export_needs_consent()}</p>
      {/if}
      {#if notice}<p class="text-text-main text-sm" role="status">{notice}</p>{/if}
    </div>
  </section>
{/if}
