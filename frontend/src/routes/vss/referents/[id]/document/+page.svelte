<script lang="ts">
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import { onMount } from 'svelte';
  import { Plus, Send, Trash2 } from '@lucide/svelte';
  import { page } from '$app/state';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import FormQuestionsSection from '$lib/components/forms/FormQuestionsSection.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Textarea from '$lib/components/ui/Textarea.svelte';
  import { guardUnsavedChanges } from '$lib/navigation/unsavedChanges';
  import { m } from '$lib/paraglide/messages';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { Log } from '$lib/utils/Log';
  import {
    DEFAULT_ERASE_DELAY_DAYS,
    DEFAULT_RETENTION_YEARS,
    EMPTY_DOCUMENT,
    encodeDocument,
    ERASE_DELAY_DAYS_RANGE,
    RETENTION_YEARS_RANGE,
    readSignedDocument,
    REPORT_QUESTION_TYPES,
    type EmergencyContact,
  } from '$lib/vss/document';
  import { VssError } from '$lib/vss/engine';
  import { sha256Hex } from '$lib/vss/hash';
  import { Team } from '$lib/vss/referent/space.svelte';
  import { serverName, spaceFailure } from '$lib/vss/referent/wording';

  /**
   * THE DOCUMENT THE REFERENTS SIGN: the welcome, the emergency contacts, the form, the acknowledgement
   * and their own names. Any referent in post publishes it; its hash enters the chain, so a server can
   * neither add a question nor swap two names (docs/wiki/vss-reporting.md, "The form"). A report keeps
   * the version it was filed under.
   */
  const id = $derived(page.params.id ?? '');
  const team = $derived(new Team(id));

  let names = $state<Record<string, string>>({});
  /** The profile names the server gives, shown beside a field and NEVER put in it: they are signed. */
  let serverNames = $state<Record<string, string>>({});
  let welcome = $state('');
  let emergency = $state<EmergencyContact[]>([]);
  let questions = $state<any[]>([]);
  let acknowledgement = $state('');
  /** Typed as text so an empty or half-typed field is not a number; read again in `draft`. */
  let retention = $state(String(DEFAULT_RETENTION_YEARS));
  let eraseDelay = $state(String(DEFAULT_ERASE_DELAY_DAYS));
  let requiresPayment = $state(false);
  let published = $state('');
  let loaded = $state(false);
  let busy = $state(false);
  let failure = $state('');
  let saved = $state(false);

  /** A contact as signed: an optional field left empty is no field. */
  const signedContact = ({ name, phone, url, note }: EmergencyContact): EmergencyContact => ({
    name: name.trim(),
    ...(phone?.trim() ? { phone: phone.trim() } : {}),
    ...(url?.trim() ? { url: url.trim() } : {}),
    ...(note?.trim() ? { note: note.trim() } : {}),
  });

  /**
   * A typed number kept as is, even out of bounds: `readSignedDocument` then refuses it before anything
   * is signed. An empty field falls back to the default, never to a silent 0.
   */
  function numberOf(typed: string, fallback: number, range: { min: number; max: number }): number {
    const value = typed.trim() === '' ? fallback : Number(typed);
    return Number.isFinite(value) ? value : range.min - 1;
  }

  const draft = $derived(
    encodeDocument({
      names,
      welcome,
      emergency: emergency.map(signedContact),
      questions: $state.snapshot(questions),
      acknowledgement,
      retentionYears: numberOf(retention, DEFAULT_RETENTION_YEARS, RETENTION_YEARS_RANGE),
      eraseDelayDays: numberOf(eraseDelay, DEFAULT_ERASE_DELAY_DAYS, ERASE_DELAY_DAYS_RANGE),
    })
  );

  guardUnsavedChanges(() => loaded && draft !== published, m.vss_ref_document_leave);

  async function load(): Promise<void> {
    failure = '';
    try {
      await team.sync();
      const from = team.document ?? EMPTY_DOCUMENT;
      const signed: Record<string, string> = {};
      const shown: Record<string, string> = {};
      for (const referent of team.view?.referents ?? []) {
        signed[referent.account] = from.names[referent.account] ?? '';
        const profile = await serverName(referent.account);
        if (profile) shown[referent.account] = profile;
      }
      names = signed;
      serverNames = shown;
      welcome = from.welcome;
      emergency = from.emergency.map((c) => ({ ...c }));
      questions = structuredClone(from.questions);
      acknowledgement = from.acknowledgement;
      retention = String(from.retentionYears);
      eraseDelay = String(from.eraseDelayDays);
      published = team.document ? encodeDocument(team.document) : '';
      loaded = true;
    } catch (e) {
      Log.d('VSS', 'the document was not read', e);
      failure = spaceFailure(e);
    }
  }

  async function publish(): Promise<void> {
    const text = draft;
    const hash = await sha256Hex(new TextEncoder().encode(text));
    failure = '';
    saved = false;
    try {
      // Judged as every depositor's app will judge it: a document they would refuse is never signed.
      await readSignedDocument(text, hash);
    } catch (e) {
      Log.d('VSS', 'the document would be refused', e);
      failure = e instanceof VssError ? m.vss_ref_document_refused() : spaceFailure(e);
      return;
    }
    if (!(await showConfirm(m.vss_ref_publish_confirm()))) return;
    busy = true;
    try {
      await team.act({ kind: 'publish-form', hash }, text);
      published = text;
      saved = true;
    } catch (e) {
      Log.d('VSS', 'the document was not published', e);
      failure = spaceFailure(e);
    } finally {
      busy = false;
    }
  }

  /** Sends again the publication whose answer was lost: its own text, whatever is typed since. */
  async function retry(): Promise<void> {
    const text = team.pending?.document;
    busy = true;
    failure = '';
    try {
      await team.retry();
      if (text !== undefined) published = text;
      saved = true;
    } catch (e) {
      Log.d('VSS', 'the document was not published again', e);
      failure = spaceFailure(e);
    } finally {
      busy = false;
    }
  }

  onMount(() => void load());
</script>

<PageContainer width="reading">
  <PageHeader title={m.vss_ref_document()} backHref={`/vss/referents/${id}`} />
  {#if !loaded}
    {#if failure}<p class="text-red-err text-sm" role="alert">{failure}</p>{/if}
    <p class="text-text-muted py-16 text-center text-sm" role="status">{m.common_loading()}</p>
  {:else}
    <div class="space-y-8">
      <section class="space-y-3">
        <h2 class="text-text-main font-bold">{m.vss_ref_doc_names()}</h2>
        <InfoTip label={m.vss_info_label()} text={m.vss_ref_doc_names_hint()} />
        {#each Object.keys(names) as account (account)}
          <Input
            bind:value={names[account]}
            label={
              serverNames[account]
                ? m.vss_ref_doc_name_label({ name: serverNames[account] })
                : account.slice(0, 8)
            }
            maxlength={80}
          />
        {/each}
      </section>

      <section class="space-y-3">
        <h2 class="text-text-main font-bold">{m.vss_ref_doc_welcome()}</h2>
        <Textarea bind:value={welcome} label={m.vss_ref_doc_welcome_hint()} rows={6} />
      </section>

      <section class="space-y-3">
        <h2 class="text-text-main font-bold">{m.vss_ref_doc_emergency()}</h2>
        {#each emergency as contact, index (index)}
          <div class="border-cn-border space-y-2 rounded-2xl border p-4">
            <Input bind:value={contact.name} label={m.vss_ref_doc_contact_name()} />
            <Input bind:value={contact.phone} label={m.vss_ref_doc_contact_phone()} />
            <Input bind:value={contact.url} label={m.vss_ref_doc_contact_url()} />
            <Input bind:value={contact.note} label={m.vss_ref_doc_contact_note()} />
            <Button
              variant="ghost"
              onclick={() => (emergency = emergency.filter((_, i) => i !== index))}
            >
              <Trash2 size={16} class="mr-1.5" />{m.vss_ref_doc_contact_remove()}
            </Button>
          </div>
        {/each}
        <Button variant="secondary" onclick={() => (emergency = [...emergency, { name: '' }])}>
          <Plus size={16} class="mr-1.5" />{m.vss_ref_doc_contact_add()}
        </Button>
      </section>

      <section class="space-y-3">
        <h2 class="text-text-main font-bold">{m.vss_ref_doc_questions()}</h2>
        <FormQuestionsSection
          bind:items={questions}
          bind:requiresPayment
          offerPricedGrid={false}
          offerChoiceNotes={false}
          onlyTypes={REPORT_QUESTION_TYPES}
          fileHint={m.vss_builder_file_hint()}
        />
      </section>

      <section class="space-y-3">
        <h2 class="text-text-main font-bold">{m.vss_ref_doc_acknowledgement()}</h2>
        <Textarea
          bind:value={acknowledgement}
          label={m.vss_ref_doc_acknowledgement_hint()}
          rows={4}
        />
      </section>

      <section class="space-y-3">
        <Input bind:value={retention} type="number" label={m.vss_ref_doc_retention()} />
        <InfoTip label={m.vss_info_label()} text={m.vss_ref_doc_retention_hint()} />
        <Input bind:value={eraseDelay} type="number" label={m.vss_ref_doc_erase_delay()} />
        <InfoTip label={m.vss_info_label()} text={m.vss_ref_doc_erase_delay_hint()} />
      </section>

      {#if failure}<p class="text-red-err text-sm" role="alert">{failure}</p>{/if}
      {#if saved}<p class="text-green-ok text-sm" role="status">{m.vss_ref_published()}</p>{/if}
      {#if team.pending}
        <Button variant="secondary" class="w-full" loading={busy} onclick={() => void retry()}>
          {m.common_retry_button()}
        </Button>
      {/if}
      <Button
        class="w-full"
        loading={busy}
        disabled={draft === published || team.pending !== null}
        onclick={() => void publish()}
      >
        <Send size={16} class="mr-1.5" />{m.vss_ref_publish()}
      </Button>
    </div>
  {/if}
</PageContainer>
