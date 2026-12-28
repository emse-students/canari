<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Textarea from '$lib/components/ui/Textarea.svelte';
  import Picker from '$lib/components/ui/Picker.svelte';
  import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
  import AssociationAvatar from '$lib/components/shared/AssociationAvatar.svelte';
  import SquareImageCropper from '$lib/components/associations/SquareImageCropper.svelte';
  import { uploadRequestLogo } from '$lib/associations/requestLogo';
  import { uploadFailureText } from '$lib/utils/mediaRequestLimits';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import { onMount } from 'svelte';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import { showToast } from '$lib/stores/toast.svelte';
  import {
    fileAssociationRequest,
    getAssociationRequestOptions,
    listMyAssociationRequests,
    withdrawAssociationRequest,
    type AssociationCreationRequest,
    type AssociationRequestKind,
    type AssociationRequestOptions,
  } from '$lib/associations/api';
  import { requestRefusalText } from '$lib/associations/requestRefusal';

  /**
   * ANY STUDENT ASKS, THE BDE DECIDES (owner, 2026-12-24): the form that files an association or a
   * list request, and the list of the reader's own requests with what became of each. The BDE
   * defaults to the only one governing the reader's space and is picked when several do.
   */
  let options = $state<AssociationRequestOptions | null>(null);
  let mine = $state<AssociationCreationRequest[]>([]);
  let loadError = $state('');
  let error = $state('');
  let submitting = $state(false);

  let kind = $state<AssociationRequestKind>('association');
  let name = $state('');
  let description = $state('');
  let bdeId = $state('');
  /** The own-media address of the logo uploaded while filing; '' when none was chosen. */
  let logoUrl = $state('');
  let cropping = $state(false);
  let logoBusy = $state(false);
  let logoError = $state('');

  const placesLeft = $derived(options ? Math.max(options.limit - options.pending, 0) : 0);
  const noBde = $derived(options !== null && options.bdes.length === 0);
  const full = $derived(options !== null && placesLeft === 0);
  const canSubmit = $derived(
    !submitting && !logoBusy && !noBde && !full && name.trim().length > 0 && bdeId !== ''
  );
  const bdeOptions = $derived((options?.bdes ?? []).map((b) => ({ value: b.id, label: b.name })));

  const STATUS_LABEL = {
    pending: () => m.assoc_request_status_pending(),
    accepted: () => m.assoc_request_status_accepted(),
    refused: () => m.assoc_request_status_refused(),
    withdrawn: () => m.assoc_request_status_withdrawn(),
  } as const;

  async function load() {
    Log.d('assoc-request.load');
    try {
      const [opts, list] = await Promise.all([
        getAssociationRequestOptions(),
        listMyAssociationRequests(),
      ]);
      options = opts;
      mine = list;
      // The default BDE: the one governing the reader's space (the first when several do).
      if (!bdeId) bdeId = opts.bdes[0]?.id ?? '';
    } catch (err) {
      Log.d('assoc-request.load failed', err);
      loadError = m.assoc_request_loading_error();
    }
  }

  onMount(load);

  /** The cropped square goes up as a public image BEFORE the request exists; its address rides along. */
  async function onLogoExported(blob: Blob) {
    logoBusy = true;
    logoError = '';
    try {
      logoUrl = await uploadRequestLogo(blob);
      cropping = false;
    } catch (err) {
      Log.d('assoc-request.logo failed', err);
      logoError = uploadFailureText(err, m.assoc_request_logo_upload_error());
    } finally {
      logoBusy = false;
    }
  }

  function removeLogo() {
    Log.d('assoc-request.logo removed');
    logoUrl = '';
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    submitting = true;
    error = '';
    Log.d('assoc-request.submit', { kind, bdeId });
    try {
      await fileAssociationRequest({
        name: name.trim(),
        description: description.trim() || undefined,
        type: kind,
        ...(logoUrl ? { logoUrl } : {}),
        bdeId,
      });
      showToast(m.assoc_request_sent(), 'info');
      name = '';
      description = '';
      logoUrl = '';
      cropping = false;
      await load();
    } catch (err) {
      Log.d('assoc-request.submit failed', err);
      error = requestRefusalText(err);
    } finally {
      submitting = false;
    }
  }

  async function withdraw(id: string) {
    Log.d('assoc-request.withdraw', { id });
    try {
      await withdrawAssociationRequest(id);
      await load();
    } catch (err) {
      Log.d('assoc-request.withdraw failed', err);
      error = requestRefusalText(err);
    }
  }
</script>

<PageContainer width="reading">
  <PageHeader
    title={m.assoc_request_heading()}
    subtitle={m.assoc_request_intro()}
    backHref="/associations"
  />

  {#if loadError}
    <p class="text-red-err text-sm" role="alert">{loadError}</p>
  {:else if options}
    {#if noBde}
      <p class="text-text-muted text-sm" data-testid="assoc-request-no-bde">
        {m.assoc_request_no_bde()}
      </p>
    {:else if full}
      <p class="text-text-muted text-sm" data-testid="assoc-request-full">
        {m.assoc_request_limit_reached({ limit: options.limit })}
      </p>
    {:else}
      <form class="space-y-4" onsubmit={submit}>
        <SegmentedControl
          label={m.assoc_request_kind_label()}
          items={[
            { key: 'association', label: m.assoc_request_kind_association() },
            { key: 'list', label: m.assoc_request_kind_list() },
          ]}
          value={kind}
          onSelect={(key) => (kind = key)}
        />

        <Input
          label={m.assoc_request_name_label()}
          bind:value={name}
          placeholder={m.assoc_request_name_placeholder()}
          required
        />
        <Textarea
          label={m.assoc_request_desc_label()}
          bind:value={description}
          placeholder={m.assoc_request_desc_placeholder()}
          rows={3}
        />

        <div class="space-y-2" data-testid="assoc-request-logo">
          <p class="text-text-main ml-1 text-sm font-bold">{m.assoc_request_logo_label()}</p>
          <div class="flex flex-wrap items-center gap-4">
            <AssociationAvatar
              id="new-request"
              name={name || '?'}
              logoUrl={logoUrl || null}
              size="lg"
            />
            <div class="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                onclick={() => (cropping = !cropping)}
                disabled={logoBusy}
              >
                {cropping ? m.asso_edit_logo_close_cropper() : m.asso_edit_logo_change()}
              </Button>
              {#if logoUrl}
                <Button type="button" variant="secondary" onclick={removeLogo} disabled={logoBusy}>
                  {m.asso_edit_logo_remove()}
                </Button>
              {/if}
            </div>
          </div>
          <p class="text-text-muted text-xs">{m.assoc_request_logo_hint()}</p>
          {#if logoError}
            <p class="text-red-err text-sm" role="alert" data-testid="assoc-request-logo-error">
              {logoError}
            </p>
          {/if}
          {#if cropping}
            <SquareImageCropper onExport={onLogoExported} onCancel={() => (cropping = false)} />
          {/if}
        </div>

        {#if options.bdes.length > 1}
          <Picker
            id="assoc-request-bde"
            value={bdeId}
            options={bdeOptions}
            label={m.assoc_request_bde_label()}
            variant="field"
            density="default"
            onValueChange={(v) => (bdeId = v)}
          />
        {/if}

        {#if error}
          <p class="text-red-err text-sm" role="alert" data-testid="assoc-request-error">{error}</p>
        {/if}
        <p class="text-text-muted text-xs">{m.assoc_request_places_left({ left: placesLeft })}</p>
        <Button type="submit" requiresServer disabled={!canSubmit}>
          {m.assoc_request_submit()}
        </Button>
      </form>
    {/if}

    {#if mine.length > 0}
      <section class="mt-8" data-testid="assoc-request-mine">
        <h2 class="text-text-main mb-3 text-base font-bold">{m.assoc_request_mine_heading()}</h2>
        <ul class="space-y-2">
          {#each mine as r (r.id)}
            <li class="border-cn-border bg-cn-surface rounded-2xl border p-3 text-sm">
              <div class="flex items-center justify-between gap-2">
                <span class="text-text-main font-semibold">{r.name}</span>
                <span class="text-text-muted">{STATUS_LABEL[r.status]()}</span>
              </div>
              <p class="text-text-muted">{m.assoc_request_for_bde({ bde: r.bdeName })}</p>
              {#if r.status === 'refused' && r.refusalReason}
                <p class="text-text-muted">{m.assoc_request_reason({ reason: r.refusalReason })}</p>
              {/if}
              {#if r.status === 'accepted' && r.createdAssociationSlug}
                <a
                  class="text-accent-icon font-semibold"
                  href={resolve(
                    `/${r.type === 'list' ? 'lists' : 'associations'}/${encodeURIComponent(r.createdAssociationSlug)}` as '/associations'
                  )}
                >
                  {m.assoc_request_open()}
                </a>
              {/if}
              {#if r.status === 'pending'}
                <Button variant="secondary" requiresServer onclick={() => withdraw(r.id)}>
                  {m.assoc_request_withdraw()}
                </Button>
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  {/if}
</PageContainer>
