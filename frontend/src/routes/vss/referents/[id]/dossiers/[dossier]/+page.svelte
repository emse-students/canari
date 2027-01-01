<script lang="ts">
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import { onMount } from 'svelte';
  import { RefreshCw } from '@lucide/svelte';
  import { page } from '$app/state';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import ReferentLife from '$lib/components/vss/ReferentLife.svelte';
  import ReportAnswers from '$lib/components/vss/ReportAnswers.svelte';
  import Talk from '$lib/components/vss/Talk.svelte';
  import { guardUnsavedChanges } from '$lib/navigation/unsavedChanges';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { readDocument } from '$lib/vss/anonymousApi';
  import { encodeMessage } from '$lib/vss/content';
  import { readSignedDocument, type SchemeDocument } from '$lib/vss/document';
  import type { ChunkSource } from '$lib/vss/attachments';
  import { readBlobChunk, readBlobs } from '$lib/vss/referent/api';
  import { judgeIdentity, signerNameOf, type IdentityVerdict } from '$lib/vss/referent/identity';
  import { DossierNotes, OpenDossier, referentSession, Team } from '$lib/vss/referent/space.svelte';
  import { referentName } from '$lib/vss/wording';
  import { spaceFailure } from '$lib/vss/referent/wording';

  /**
   * ONE DOSSIER, read on this phone with its key: the report under the form it was filed with, then the
   * talk. What this log owes from this phone (a new key, a newcomer's keys) is done before anything is
   * written in it.
   */
  const id = $derived(page.params.id ?? '');
  const dossierId = $derived(page.params.dossier ?? '');
  const team = $derived(new Team(id));
  const dossier = $derived(new OpenDossier(team, dossierId));
  const notes = $derived(new DossierNotes(dossier));

  let filed = $state<SchemeDocument | null>(null);
  let failure = $state('');
  let loaded = $state(false);
  let sending = $state(false);
  let text = $state('');
  let noting = $state(false);
  let note = $state('');
  let claimedName = $state<string | null>(null);
  let identity = $state<IdentityVerdict>({ kind: 'unchecked' });

  guardUnsavedChanges(
    () => text.trim().length > 0 || note.trim().length > 0,
    m.vss_ref_message_leave
  );

  const nameOf = (account: string) => referentName(account, team.document, filed);
  const files: ChunkSource = {
    held: () => readBlobs(dossierId),
    chunk: (blob, index) => readBlobChunk(dossierId, blob, index),
  };

  async function load(): Promise<void> {
    failure = '';
    try {
      await team.sync();
      await dossier.sync();
      await dossier.upkeep();
      // The notes are judged on the dossier just read; what they owe is done before anything else.
      // Their failure is told without hiding the dossier, which is read already.
      await notes.sync().then(
        () => notes.upkeep(),
        (e: unknown) => {
          Log.d('VSS', 'the notes were not read', e);
          failure = spaceFailure(e);
        }
      );
      const view = dossier.view;
      if (view) {
        filed =
          view.form === team.view?.form
            ? team.document
            : await readSignedDocument(await readDocument(id, view.form), view.form);
      }
      // Never through `/api/users`, whose access line would name the signer (identity.ts).
      claimedName = await signerNameOf(dossier).catch((e: unknown) => {
        Log.d('VSS', 'the name a report names was not read', e);
        return null;
      });
      identity = await judgeIdentity(dossier, notes).catch((e: unknown) => {
        Log.d('VSS', 'the identity was not checked', e);
        return { kind: 'unchecked' } as const;
      });
    } catch (e) {
      Log.d('VSS', 'the dossier was not read', e);
      failure = spaceFailure(e);
    } finally {
      loaded = true;
    }
  }

  async function send(wanted: string): Promise<boolean> {
    sending = true;
    failure = '';
    try {
      // The message in doubt is settled first; if it is the text still in the field, that is all.
      const held = dossier.pending;
      if (held) {
        await dossier.retry();
        if (held.act.kind === 'message' && held.act.text === encodeMessage(wanted)) return true;
      }
      await dossier.send(wanted);
      return true;
    } catch (e) {
      Log.d('VSS', 'the message was not sent', e);
      failure = spaceFailure(e);
      return false;
    } finally {
      sending = false;
    }
  }

  /** Writes a note for the team, settling first one whose answer was lost, like `send`. */
  async function addNote(wanted: string): Promise<boolean> {
    noting = true;
    failure = '';
    try {
      const held = notes.pending;
      if (held) {
        await notes.retry();
        if (held.act.kind === 'message' && held.act.text === encodeMessage(wanted)) return true;
      }
      await notes.add(wanted);
      return true;
    } catch (e) {
      Log.d('VSS', 'the note was not written', e);
      failure = spaceFailure(e);
      return false;
    } finally {
      noting = false;
    }
  }

  onMount(() => void load());
</script>

<PageContainer width="reading">
  <PageHeader title={m.vss_ref_dossier()} backHref={`/vss/referents/${id}`} />
  <div class="space-y-6">
    {#if failure}
      <p class="text-red-err text-sm" role="alert">{failure}</p>
      <Button variant="secondary" onclick={() => void load()}>
        <RefreshCw size={16} class="mr-1.5" />{m.common_retry_button()}
      </Button>
    {/if}
    {#if dossier.lost}
      <p class="text-red-err text-sm" role="alert">
        {m.vss_ref_server_lost()}
      </p>
    {/if}
    {#if dossier.view?.forked}
      <p class="text-red-err text-sm" role="alert">{m.vss_ref_forked()}</p>
    {/if}

    {#if !loaded}
      <p class="text-text-muted py-16 text-center text-sm" role="status">{m.common_loading()}</p>
    {:else if dossier.view}
      <section class="border-cn-border bg-cn-surface space-y-3 rounded-2xl border p-5">
        <h2 class="text-text-main font-bold">{m.vss_ref_report()}</h2>
        {#if dossier.report?.identity}
          {const name = $derived(claimedName ?? dossier.report.identity.account)}
          {#if identity.kind === 'verified' && identity.holds}
            <p class="bg-cn-bg text-text-main rounded-xl p-3 text-sm" role="note">
              {m.vss_ref_identity_checked({ name })}
            </p>
          {:else if identity.kind === 'verified'}
            <p class="text-red-err rounded-xl bg-red-500/10 p-3 text-sm" role="alert">
              {m.vss_ref_identity_refused({ name })}
            </p>
          {:else if identity.kind === 'recorded' && identity.holds === true}
            <p class="bg-cn-bg text-text-main rounded-xl p-3 text-sm" role="note">
              {m.vss_ref_identity_recorded({ name, by: nameOf(identity.by) })}
            </p>
          {:else if identity.kind === 'recorded' && identity.holds === false}
            <p class="text-red-err rounded-xl bg-red-500/10 p-3 text-sm" role="alert">
              {m.vss_ref_identity_check_broken({ name, by: nameOf(identity.by) })}
            </p>
          {:else if identity.kind === 'recorded'}
            <p class="text-red-err rounded-xl bg-red-500/10 p-3 text-sm" role="alert">
              {m.vss_ref_identity_recorded_refused({ name, by: nameOf(identity.by) })}
            </p>
          {:else}
            <p class="bg-amber-warn/15 text-amber-warn-text rounded-xl p-3 text-sm" role="note">
              {m.vss_ref_identity_claimed({ name })}
            </p>
          {/if}
          {#if identity.kind === 'verified' && identity.disputedBy !== null}
            <p class="text-red-err rounded-xl bg-red-500/10 p-3 text-sm" role="alert">
              {m.vss_ref_identity_disputed({ by: nameOf(identity.disputedBy) })}
            </p>
          {/if}
        {:else}
          <p class="text-text-muted text-sm">{m.vss_ref_anonymous()}</p>
        {/if}
        {#if dossier.report && filed}
          <ReportAnswers document={filed} answers={dossier.report.answers} source={files} />
        {:else}
          <p class="text-text-muted text-sm"><em>{m.vss_talk_unreadable()}</em></p>
        {/if}
      </section>

      <ReferentLife {dossier} document={filed} {nameOf} onfailure={(why) => (failure = why)} />

      {#if dossier.view.excluded.length > 0}
        <p class="text-text-muted text-sm">
          {m.vss_ref_excluded({ count: dossier.view.excluded.length })}
        </p>
      {/if}

      <section class="space-y-3">
        <h2 class="text-text-main font-bold">{m.vss_talk_title()}</h2>
        <Talk
          lines={dossier.talk}
          {nameOf}
          onSend={send}
          {sending}
          bind:text
          me={referentSession.account}
          viewer="referent"
          closed={dossier.view.holdsKey ? undefined : m.vss_ref_no_key()}
        />
      </section>

      <section
        class="border-cn-border bg-cn-bg space-y-3 rounded-2xl border border-dashed p-5"
        data-testid="vss-notes"
      >
        <h2 class="text-text-main font-bold">{m.vss_ref_notes_title()}</h2>
        <InfoTip label={m.vss_info_label()} text={m.vss_ref_notes_hint()} />
        {#if notes.lost}
          <p class="text-red-err text-sm" role="alert">
            {m.vss_ref_server_lost()}
          </p>
        {/if}
        {#if notes.view?.forked}
          <p class="text-red-err text-sm" role="alert">{m.vss_ref_forked()}</p>
        {/if}
        <Talk
          lines={notes.notes}
          {nameOf}
          onSend={addNote}
          sending={noting}
          bind:text={note}
          me={referentSession.account}
          closed={!notes.view?.open || notes.view.holdsKey ? undefined : m.vss_ref_notes_no_key()}
          wording={{
            title: m.vss_ref_notes_title(),
            empty: m.vss_ref_notes_empty(),
            field: m.vss_ref_notes_field(),
          }}
        />
      </section>
    {/if}
  </div>
</PageContainer>
