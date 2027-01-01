<script lang="ts">
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import { onDestroy } from 'svelte';
  import { Info, LogOut, RefreshCw, ShieldAlert } from '@lucide/svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import DepositorLife from '$lib/components/vss/DepositorLife.svelte';
  import DemonstrationNotice from '$lib/components/vss/DemonstrationNotice.svelte';
  import EmergencyContacts from '$lib/components/vss/EmergencyContacts.svelte';
  import ExcludeReferent from '$lib/components/vss/ExcludeReferent.svelte';
  import ReplaceCode from '$lib/components/vss/ReplaceCode.svelte';
  import ReportAnswers from '$lib/components/vss/ReportAnswers.svelte';
  import Talk from '$lib/components/vss/Talk.svelte';
  import { guardUnsavedChanges } from '$lib/navigation/unsavedChanges';
  import { m } from '$lib/paraglide/messages';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { Log } from '$lib/utils/Log';
  import { isGone, OwnDossier } from '$lib/vss/ownDossier.svelte';
  import { failureMessage, referentName } from '$lib/vss/wording';

  /**
   * ONE'S OWN REPORT, behind its follow-up code. What is new is read when the screen comes back to the
   * front or on demand: a request at a steady beat would draw, for whoever watches the network,
   * somebody sitting at this page.
   */
  let typed = $state('');
  let own = $state.raw<OwnDossier | null>(null);
  let busy = $state(false);
  let failure = $state('');
  let draft = $state('');
  let codePending = $state(false);
  let gone = false;

  const unsent = $derived(own !== null && (draft.trim() !== '' || codePending));
  const leaveMessage = () =>
    own?.codeInDoubt ? m.vss_replace_in_doubt() : m.vss_follow_leave_confirm();

  guardUnsavedChanges(() => unsent, leaveMessage);

  const nameOf = (account: string) =>
    referentName(account, own?.scheme.form?.document, own?.document);

  onDestroy(() => {
    gone = true;
    own?.close();
  });

  async function act(change: () => Promise<void>): Promise<boolean> {
    if (busy) return false;
    busy = true;
    failure = '';
    const before = own;
    try {
      await change();
      return true;
    } catch (e) {
      // Closed under a reading the page started by itself: there is nobody left to tell.
      if (own !== before) return false;
      Log.d('VSS', 'nothing changed on the report', e);
      failure = isGone(e) ? m.vss_error_unknown_code() : failureMessage(e);
      return false;
    } finally {
      busy = false;
    }
  }

  async function open(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    await act(async () => {
      const opened = await OwnDossier.open(typed);
      // The page was left while it was read: nothing of it stays in memory.
      if (gone) opened.close();
      else own = opened;
      typed = '';
    });
  }

  const refresh = () => void act(async () => own?.refresh());

  async function close(): Promise<void> {
    if (unsent && !(await showConfirm(leaveMessage(), { danger: true }))) return;
    own?.close();
    own = null;
    draft = '';
    codePending = false;
    failure = '';
  }

  function onVisible(): void {
    if (own && document.visibilityState === 'visible') refresh();
  }
</script>

<svelte:document onvisibilitychange={onVisible} />

<PageContainer width="reading">
  <PageHeader title={own?.scheme.name ?? m.vss_follow_title()} backHref="/vss" />

  {#if !own}
    <form
      class="border-cn-border bg-cn-surface rounded-2xl border p-5"
      autocomplete="off"
      onsubmit={open}
    >
      <Input
        bind:value={typed}
        label={m.vss_code_label()}
        autocomplete="off"
        autocapitalize="characters"
        spellcheck="false"
        inputClass="font-mono"
        error={failure || undefined}
        disabled={busy}
      />
      <InfoTip label={m.vss_info_label()} text={m.vss_follow_hint()} />
      <Button type="submit" class="mt-4" loading={busy} disabled={!typed.trim()}>
        {m.vss_follow_open()}
      </Button>
    </form>
  {:else}
    {const dossier = $derived(own)}
    {#if dossier.scheme.demonstration}<DemonstrationNotice />{/if}
    {#if dossier.forked}
      <div
        class="border-red-err/40 bg-cn-surface mb-4 flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm"
        role="alert"
      >
        <ShieldAlert size={18} class="text-red-err mt-0.5 shrink-0" />
        <p class="text-text-main">{m.vss_forked()}</p>
      </div>
    {/if}

    {#if dossier.tailCut}
      <div
        class="border-cn-border bg-cn-surface text-text-muted mb-4 flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm"
        role="status"
      >
        <Info size={18} class="mt-0.5 shrink-0" />
        <p>{m.vss_tail_cut()}</p>
      </div>
    {/if}

    <div class="mb-4 flex flex-wrap gap-2">
      <Button variant="secondary" loading={busy} onclick={refresh}>
        <RefreshCw size={16} class="mr-1.5" />{m.common_refresh_button()}
      </Button>
      <Button variant="secondary" disabled={busy} onclick={() => void close()}>
        <LogOut size={16} class="mr-1.5" />{m.vss_follow_close()}
      </Button>
    </div>
    {#if failure}
      <p class="text-red-err mb-4 text-sm font-medium" role="alert">{failure}</p>
    {/if}

    <div class="space-y-4">
      <section class="border-cn-border bg-cn-surface rounded-2xl border p-5">
        <h2 class="text-text-main mb-4 text-lg font-bold">{m.vss_talk_title()}</h2>
        <Talk
          lines={dossier.talk}
          {nameOf}
          sending={busy}
          closed={dossier.forked ? m.vss_talk_closed_forked() : undefined}
          bind:text={draft}
          onSend={(text) => act(() => dossier.send(text))}
        />
      </section>

      <section class="border-cn-border bg-cn-surface rounded-2xl border p-5">
        <h2 class="text-text-main mb-4 text-lg font-bold">{m.vss_state_title()}</h2>
        <DepositorLife own={dossier} {nameOf} {act} {busy} />
      </section>

      <section class="border-cn-border bg-cn-surface rounded-2xl border p-5">
        <h2 class="text-text-main mb-4 text-lg font-bold">{m.vss_report_title()}</h2>
        {#if dossier.report}
          <p class="text-text-muted mb-4 text-sm">
            {dossier.report.identity ? m.vss_report_signed() : m.vss_report_anonymous()}
          </p>
          <ReportAnswers
            document={dossier.document}
            answers={dossier.report.answers}
            source={dossier.files}
            resume={(file, picked) => dossier.resume(file, picked)}
          />
        {:else}
          <p class="text-text-muted text-sm">{m.vss_error_update()}</p>
        {/if}
      </section>

      {#if !dossier.forked}
        <section class="border-cn-border bg-cn-surface rounded-2xl border p-5">
          <h2 class="text-text-main mb-4 text-lg font-bold">{m.vss_readers_now()}</h2>
          <ExcludeReferent own={dossier} {nameOf} {act} {busy} />
        </section>
      {/if}

      {#if !dossier.forked || codePending}
        <section class="border-cn-border bg-cn-surface rounded-2xl border p-5">
          <h2 class="text-text-main mb-2 text-lg font-bold">{m.vss_replace_title()}</h2>
          <ReplaceCode own={dossier} {act} {busy} bind:pending={codePending} />
        </section>
      {/if}

      <EmergencyContacts contacts={(dossier.scheme.form?.document ?? dossier.document).emergency} />
    </div>
  {/if}
</PageContainer>
