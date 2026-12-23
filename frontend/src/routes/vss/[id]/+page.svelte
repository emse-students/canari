<script lang="ts">
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import { onDestroy, onMount, tick } from 'svelte';
  import { ArrowLeft, ArrowRight, Check, KeyRound, Lock, Send } from '@lucide/svelte';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import FormBlock from '$lib/components/forms/FormBlock.svelte';
  import FormQuestion from '$lib/components/forms/FormQuestion.svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import ProfileBioMarkdown from '$lib/components/profile/ProfileBioMarkdown.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import DemonstrationNotice from '$lib/components/vss/DemonstrationNotice.svelte';
  import EmergencyContacts from '$lib/components/vss/EmergencyContacts.svelte';
  import FollowUpCode from '$lib/components/vss/FollowUpCode.svelte';
  import ReaderList from '$lib/components/vss/ReaderList.svelte';
  import ReaderChoice from '$lib/components/vss/ReaderChoice.svelte';
  import { commentKey, otherKey } from '$lib/forms/answerText';
  import {
    firstMissingAnswer,
    initialSelections,
    isItemAnswered,
    missingAnswerMessage,
    visibleAnswers,
    visibleItems,
    type MissingAnswer,
    type Selections,
  } from '$lib/forms/fillAnswers';
  import { isFormBlock, questionNumbers } from '$lib/forms/formBlocks';
  import { guardUnsavedChanges } from '$lib/navigation/unsavedChanges';
  import { m } from '$lib/paraglide/messages';
  import { ApiRefusalError } from '$lib/utils/apiRefusalError';
  import { Log } from '$lib/utils/Log';
  import { isTauriRuntime } from '$lib/utils/tauriRuntime';
  import { accessOf, heldBlobs, putBlobChunk } from '$lib/vss/anonymousApi';
  import {
    ATTACHMENT_MAX_BYTES,
    forgetStaged,
    sealStagedAnswers,
    sendAttachments,
    stageAttachment,
    type SealedAttachment,
  } from '$lib/vss/attachments';
  import { fileReport, isStale, sealReport, type Filing } from '$lib/vss/deposit';
  import { judged, vssEngine, VssError } from '$lib/vss/engine';
  import { canSignAsMember, signAsMember } from '$lib/vss/identity';
  import { loadScheme, type Scheme } from '$lib/vss/scheme';
  import { failureMessage, referentName } from '$lib/vss/wording';
  import type { VssCode } from '$lib/wasm/mls_wasm.js';

  /**
   * FILING A REPORT, one step after the other: what the scheme is and who to call at once; the form; who
   * reads it and whether it is signed; the follow-up code, kept BEFORE anything is sent; the receipt.
   *
   * NOTHING OF IT IS WRITTEN ON THE DEVICE, so leaving loses it, and the page asks first.
   */
  type Step = 'welcome' | 'form' | 'readers' | 'code' | 'filed';

  const schemeId = $derived(page.params.id ?? '');

  let step = $state<Step>('welcome');
  let scheme = $state.raw<Scheme | null>(null);
  let failure = $state('');
  let selections = $state<Selections>({});
  let missing = $state<MissingAnswer | null>(null);
  let excluded = $state<string[]>([]);
  let kept = $state<string[]>([]);
  /** Filed under the member's own name, signed by their device; anonymous unless asked. */
  let signed = $state(false);
  let codeText = $state('');
  let codeKept = $state(false);
  let sending = $state(false);
  /** The referents changed while the report was written: it went back to an earlier step. */
  let changed = $state(false);
  /** Somebody kept out became the salaried referent meanwhile, and can no longer be. */
  let nowRoot = $state<string | null>(null);
  /** The session closed on somebody who had asked to sign. */
  let sessionLost = $state(false);
  /**
   * The sealed report, from the first send on. The same one is sent again when the answer is lost, so
   * that it is filed once; while it may have arrived, nothing of it can be changed.
   */
  let filing = $state<Filing | null>(null);
  /** Another report is on the server under this very code. */
  let taken = $state(false);
  /** The files of the sealed report, kept until the server holds every chunk of them. */
  let files = $state.raw<SealedAttachment[]>([]);
  /** The share of the files' chunks sent, while they travel. */
  let filesShare = $state<number | null>(null);
  let filesFailure = $state('');

  let code: VssCode | null = null;
  const left = new AbortController();

  const form = $derived(scheme?.form ?? null);
  const items = $derived(form ? visibleItems(form.document.questions, selections) : []);
  const numbers = $derived(questionNumbers(items));
  const nameOf = (account: string) => referentName(account, form?.document);
  const memberHere = $derived(canSignAsMember());

  guardUnsavedChanges(
    () => (step !== 'welcome' && step !== 'filed') || files.length > 0,
    () => (sending || taken || filing?.inDoubt ? m.vss_leave_in_doubt() : m.vss_leave_confirm())
  );

  onDestroy(() => {
    left.abort();
    code?.free();
    forgetStaged();
  });

  /**
   * Sends the files of the filed report, resuming after what the server holds. The report is filed
   * whatever happens here: a failure says so and offers to resume while the page is open.
   */
  async function sendFiles(): Promise<void> {
    if (!code || files.length === 0) return;
    const access = accessOf(code);
    filesFailure = '';
    filesShare = 0;
    try {
      await sendAttachments(
        files,
        {
          held: () => heldBlobs(access),
          put: (blob, count, index, data) => putBlobChunk(access, { blob, count, index, data }),
        },
        (share) => (filesShare = share)
      );
      files = [];
      forgetStaged();
    } catch (e) {
      Log.d('VSS', 'the files were not all sent', e);
      filesFailure = failureMessage(e);
    } finally {
      filesShare = null;
    }
  }

  async function load(): Promise<void> {
    failure = '';
    try {
      scheme = await loadScheme(schemeId);
      if (scheme.form) selections = initialSelections(scheme.form.document.questions);
    } catch (e) {
      Log.d('VSS', 'the scheme was not read', e);
      failure = failureMessage(e);
    }
  }

  onMount(() => void load());

  async function go(to: Step): Promise<void> {
    step = to;
    failure = '';
    await tick();
    // A new step is a new page for whoever listens to it, or scrolled down the last one.
    const title = document.getElementById('vss-step');
    title?.scrollIntoView({ block: 'start' });
    title?.focus({ preventScroll: true });
  }

  function questionError(item: { id: string }): string | null {
    if (!missing || missing.itemId !== item.id) return null;
    const shown = items.find(({ id }) => id === item.id);
    return shown && isItemAnswered(shown, selections[item.id])
      ? null
      : missingAnswerMessage(missing);
  }

  async function finishForm(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    missing = firstMissingAnswer(items, selections);
    if (missing) {
      document
        .getElementById(`q-${missing.itemId}`)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    await go('readers');
  }

  async function finishReaders(): Promise<void> {
    changed = false;
    nowRoot = null;
    sessionLost = false;
    // What this screen said is what is sent: without a session it said anonymous.
    signed &&= memberHere;
    try {
      const engine = await vssEngine();
      // Drawn once: going back to change something does not make a code already written down wrong.
      code ??= judged(() => engine.VssCode.generate());
      codeText = code.text();
    } catch (e) {
      Log.d('VSS', 'no code was drawn', e);
      failure = failureMessage(e);
      return;
    }
    await go('code');
  }

  /** The referents changed: shows the list again, and the form when its questions are others. */
  async function readAgain(): Promise<void> {
    const before = form?.hash;
    scheme = await loadScheme(schemeId, scheme);
    // Somebody who left stays kept out, in case they come back; only the salaried referent cannot be.
    const root = scheme.people.find((person) => person.root)?.account ?? null;
    nowRoot = root !== null && excluded.includes(root) ? root : null;
    excluded = excluded.filter((account) => account !== nowRoot);
    kept = [];
    changed = true;
    const fresh = scheme.form;
    if (fresh && fresh.hash !== before) {
      selections = { ...initialSelections(fresh.document.questions), ...selections };
      await go('form');
    } else {
      await go('readers');
    }
  }

  async function send(): Promise<void> {
    if (!scheme || !code || sending) return;
    sending = true;
    failure = '';
    try {
      if (filing === null) {
        const sealed = await sealStagedAnswers(visibleAnswers(items, selections));
        const identity = signed ? await signAsMember(scheme.id, code) : undefined;
        const entry = await sealReport(
          scheme,
          code,
          { answers: sealed.answers, ...(identity ? { identity } : {}) },
          { excluded, kept }
        );
        filing = { entry, inDoubt: false };
        files = sealed.files;
      }
      await fileReport(scheme.id, filing, code, left.signal);
      selections = {};
      await go('filed');
      void sendFiles();
    } catch (e) {
      if (left.signal.aborted) return;
      Log.d('VSS', 'the report was not filed', e);
      if (!filing?.inDoubt) filing = null;
      taken ||= e instanceof ApiRefusalError && e.code === 'taken';
      try {
        if (isStale(e)) await readAgain();
        else if (e instanceof VssError && e.code === 'no-session') {
          signed = false;
          sessionLost = true;
          await go('readers');
        } else failure = failureMessage(e);
      } catch (again) {
        failure = failureMessage(again);
      }
    } finally {
      sending = false;
    }
  }
</script>

{#snippet stepTitle(text: string)}
  <h2 id="vss-step" tabindex="-1" class="text-text-main mb-4 text-xl font-bold outline-none">
    {text}
  </h2>
{/snippet}

{#snippet problem()}
  {#if failure}
    <p class="text-red-err mt-4 text-sm font-medium" role="alert">{failure}</p>
  {/if}
{/snippet}

{#snippet notice(text: string)}
  <p
    class="border-accent/40 bg-accent/20 text-accent-text mb-4 rounded-2xl border px-4 py-3 text-sm font-semibold"
    role="alert"
  >
    {text}
  </p>
{/snippet}

{#snippet listChanged()}
  {#if changed}{@render notice(m.vss_list_changed())}{/if}
  {#if nowRoot}{@render notice(m.vss_now_root({ name: nameOf(nowRoot) }))}{/if}
{/snippet}

<PageContainer width="reading">
  <PageHeader title={scheme?.name ?? m.vss_title()} backHref="/" />
  {#if !scheme}
    {#if failure}
      <div class="border-cn-border bg-cn-surface rounded-2xl border p-6 text-center" role="alert">
        <p class="text-red-err text-sm font-medium">{failure}</p>
        <Button variant="secondary" class="mt-4" onclick={() => void load()}>
          {m.common_retry_button()}
        </Button>
      </div>
    {:else}
      <p class="text-text-muted py-16 text-center text-sm" role="status">{m.common_loading()}</p>
    {/if}
  {:else if !form}
    <p class="text-text-muted py-16 text-center text-sm">{m.vss_not_ready()}</p>
  {:else}
    {#if scheme.demonstration}<DemonstrationNotice />{/if}

    {#if step === 'welcome'}
      <div class="space-y-5">
        <section class="border-cn-border bg-cn-surface rounded-2xl border p-5">
          <ProfileBioMarkdown source={form.document.welcome} />
          <div class="mt-5 flex flex-wrap gap-3">
            <Button onclick={() => void go('form')}>{m.vss_start()}</Button>
            <Button variant="secondary" href={resolve('/vss/follow-up')}>
              <KeyRound size={16} class="mr-1.5" />{m.vss_have_code()}
            </Button>
          </div>
        </section>
        <EmergencyContacts contacts={form.document.emergency} />
        <section class="border-cn-border bg-cn-surface rounded-2xl border p-5">
          <h2 class="text-text-main flex items-center gap-2 text-lg font-bold">
            <Lock size={18} class="shrink-0" />{m.vss_privacy_title()}
            <InfoTip
              label={m.vss_privacy_title()}
              text={[
                m.vss_privacy_readers(),
                m.vss_privacy_anonymous(),
                m.vss_privacy_code(),
                ...(isTauriRuntime() ? [] : [m.vss_privacy_web()]),
              ].join(' ')}
            />
          </h2>
          <!-- What must be read to act safely stays visible, one short line each (charter, principle 1). -->
          <ul class="text-text-main mt-3 list-disc space-y-1 pl-5 text-sm">
            <li>{m.vss_privacy_identify()}</li>
            {#if !isTauriRuntime()}<li>{m.vss_privacy_device()}</li>{/if}
          </ul>
          <div class="border-cn-border mt-5 border-t pt-4">
            <ReaderList people={scheme.people} {nameOf} title={m.vss_referents()} />
          </div>
        </section>
      </div>
    {:else if step === 'form'}
      {@render stepTitle(m.vss_step_form())}
      {@render listChanged()}
      <form autocomplete="off" novalidate onsubmit={finishForm}>
        <div class="space-y-3 sm:space-y-4">
          {#each items as item (item.id)}
            {#if isFormBlock(item)}
              <FormBlock {item} formTitle={scheme.name} />
            {:else}
              <FormQuestion
                {item}
                index={(numbers.get(item.id) ?? 1) - 1}
                bind:value={selections[item.id]}
                bind:other={selections[otherKey(item.id)]}
                bind:comment={selections[commentKey(item.id)]}
                disabled={false}
                formId="vss"
                error={questionError(item)}
                uploadFile={(_question, file) => stageAttachment(file)}
                fileMaxBytes={ATTACHMENT_MAX_BYTES}
                fileHint={m.vss_file_hint()}
              />
            {/if}
          {/each}
        </div>
        <div class="mt-6 flex justify-end">
          <Button type="submit">{m.vss_next()}<ArrowRight size={16} class="ml-1.5" /></Button>
        </div>
      </form>
    {:else if step === 'readers'}
      {@render stepTitle(m.vss_step_readers())}
      {@render listChanged()}
      <section class="border-cn-border bg-cn-surface rounded-2xl border p-5">
        <InfoTip label={m.vss_info_label()} text={m.vss_readers_hint()} />
        <ReaderChoice {scheme} {nameOf} bind:excluded bind:kept />
        <p class="text-text-muted mt-4 text-sm">{m.vss_readers_later()}</p>
      </section>
      <section class="border-cn-border bg-cn-surface mt-4 rounded-2xl border p-5">
        <h3 class="text-text-main mb-3 text-lg font-bold">{m.vss_author_title()}</h3>
        {#if sessionLost || (signed && !memberHere)}
          {@render notice(m.vss_author_session_lost())}
        {/if}
        {#if memberHere}
          <Toggle bind:checked={signed} label={m.vss_author_member()} layout="row" />
          <p class="text-text-muted mt-3 text-sm">
            {signed ? m.vss_author_member_hint() : m.vss_author_anonymous_hint()}
          </p>
        {:else}
          <p class="text-text-main text-sm">{m.vss_author_anonymous_hint()}</p>
          <p class="text-text-muted mt-2 text-sm">{m.vss_author_locked_hint()}</p>
        {/if}
      </section>
      {@render problem()}
      <div class="mt-6 flex justify-between gap-3">
        <Button variant="secondary" onclick={() => void go('form')}>
          <ArrowLeft size={16} class="mr-1.5" />{m.vss_previous()}
        </Button>
        <Button onclick={() => void finishReaders()}>
          {m.vss_next()}<ArrowRight size={16} class="ml-1.5" />
        </Button>
      </div>
    {:else if step === 'code'}
      {@render stepTitle(m.vss_step_code())}
      <section class="border-cn-border bg-cn-surface rounded-2xl border p-5">
        <p class="text-text-main mb-4 text-sm">{m.vss_code_intro()}</p>
        <FollowUpCode code={codeText} />
        <div class="border-cn-border mt-5 border-t pt-4">
          <Toggle bind:checked={codeKept} label={m.vss_code_kept()} disabled={sending} />
        </div>
        <p class="text-text-muted mt-4 text-sm">
          {signed ? m.vss_author_member_hint() : m.vss_author_anonymous_hint()}
        </p>
      </section>
      {@render problem()}
      {#if filing?.inDoubt && !sending}
        <p class="text-text-main mt-2 text-sm">{m.vss_in_doubt()}</p>
      {/if}
      <div class="mt-6 flex flex-wrap justify-between gap-3">
        <Button
          variant="secondary"
          disabled={sending || filing !== null}
          onclick={() => void go('readers')}
        >
          <ArrowLeft size={16} class="mr-1.5" />{m.vss_previous()}
        </Button>
        <Button disabled={!codeKept} loading={sending} onclick={() => void send()}>
          <Send size={16} class="mr-1.5" />{filing !== null && !sending
            ? m.common_retry_button()
            : m.vss_send()}
        </Button>
      </div>
      {#if sending}
        <p class="text-text-muted mt-3 text-right text-sm" role="status">{m.vss_sending()}</p>
      {:else if failure}
        <!-- A report that does not go through must not leave its author with nobody to turn to. -->
        <div class="mt-5"><EmergencyContacts contacts={form.document.emergency} /></div>
      {/if}
    {:else}
      {@render stepTitle(m.vss_step_filed())}
      <section class="border-cn-border bg-cn-surface rounded-2xl border p-5">
        <div class="bg-green-ok/15 text-green-ok mb-4 w-fit rounded-full p-3">
          <Check size={24} />
        </div>
        <ProfileBioMarkdown source={form.document.acknowledgement} />
        <p class="text-text-muted mt-3 text-sm" data-testid="vss-ack-erase-delay">
          {m.vss_life_ack_erase_delay({ days: form.document.eraseDelayDays })}
        </p>
        <div class="border-cn-border mt-5 border-t pt-5">
          <p class="text-text-main mb-3 text-sm font-bold">{m.vss_filed_code()}</p>
          <FollowUpCode code={codeText} />
        </div>
        {#if filesShare !== null}
          <p class="text-text-muted mt-4 text-sm" role="status">
            {m.vss_files_sending({ percent: Math.round(filesShare * 100) })}
          </p>
        {:else if files.length > 0}
          <div class="mt-4 space-y-3" role="alert">
            <p class="text-red-err text-sm font-medium">{m.vss_files_unsent()}</p>
            {#if filesFailure}<p class="text-text-muted text-sm">{filesFailure}</p>{/if}
            <Button variant="secondary" onclick={() => void sendFiles()}>
              {m.vss_files_retry()}
            </Button>
          </div>
        {/if}
      </section>
      <div class="mt-5"><EmergencyContacts contacts={form.document.emergency} /></div>
    {/if}
  {/if}
</PageContainer>
