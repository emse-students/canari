<script lang="ts">
  import { uploadFailureText } from '$lib/utils/mediaRequestLimits';
  import { untrack, onMount } from 'svelte';
  import {
    updateAssociation,
    uploadAssociationLogo,
    deleteAssociationLogo,
    associationSecondLogoSrc,
    listAssociations,
    getNeutralEventColour,
    type Association,
    type LogoSlot,
  } from '$lib/associations/api';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { Check } from '@lucide/svelte';
  import AssociationAvatar from '$lib/components/shared/AssociationAvatar.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showToast } from '$lib/stores/toast.svelte';
  import {
    clearLocalDraft,
    dropStaleLocalDraft,
    keepOrClearLocalDraft,
    loadLocalDraft,
  } from '$lib/utils/localDraft';
  import {
    ASSOCIATION_EDIT_DRAFT_KIND,
    associationEditDraftOf,
    differsFromSaved,
    mergeAgainstServer,
    readAssociationEditDraftWithBase,
  } from '$lib/associations/associationFormDraft';
  import { wordingFor } from '$lib/associations/kindWording';
  import { dependencyRefusalMessage } from '$lib/associations/dependencies';
  import { Log } from '$lib/utils/Log';
  import Picker from '$lib/components/ui/Picker.svelte';
  import type { PickerOption } from '$lib/components/ui/picker';
  import { associationPickerOptions } from '$lib/associations/selectGroups';
  import SquareImageCropper from '$lib/components/associations/SquareImageCropper.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import MarkdownComposerField from '$lib/components/shared/MarkdownComposerField.svelte';
  import ColorPicker from '$lib/components/ui/ColorPicker.svelte';
  import ProfileBioMarkdown from '$lib/components/profile/ProfileBioMarkdown.svelte';

  interface Props {
    asso: Association;
    /** Whether the caller may edit the profile and logo (`EDIT_PROFILE`, `editRights().profile`). */
    canEdit: boolean;
    /**
     * Whether the caller may change a list's parent association: the platform administrator alone
     * (`UPDATE_FIELD_RIGHTS.parentAssociationId`, `editRights().parent`). Anyone else is never
     * shown the picker, and the save never sends the field.
     */
    canEditParent?: boolean;
    /** Called with the refreshed association after any successful mutation. */
    onUpdated: (a: Association) => void;
  }

  let { asso, canEdit, canEditParent = false, onUpdated }: Props = $props();

  // Editable copies seeded once from the association passed at mount.
  const initial = untrack(() => asso);
  let editName = $state(initial.name);
  let editDescription = $state(initial.description ?? '');
  let editBioMarkdown = $state(initial.bioMarkdown ?? '');
  /** Hex color for calendar display, or "" to use auto-generated color. */
  let editColor = $state(initial.color ?? '');
  /** A BDE's colour for its neutral ("Campus") events, or "" for the derived default. */
  let editNeutralColor = $state('');
  /**
   * The stored colour as its own read answered it (`getNeutralEventColour`, EDIT_PROFILE), or
   * `undefined` until it has: the member read never carries it, so the picker is drawn, and the field
   * sent, only once the stored value is known - and sent only when changed.
   */
  let storedNeutralColor = $state<string | null | undefined>(undefined);
  /**
   * The Campus colour may not be the association's own (review of #3539): `color` is in every member
   * read and paints the BDE's own events, so equal colours would name the BDE behind every masked
   * event. The server refuses it too (`CALENDAR_NEUTRAL_COLOUR_IS_THE_BDE_COLOUR`); the form knows
   * it first and says so instead of sending a write it knows will fail.
   */
  const neutralClashes = $derived(
    editNeutralColor.trim() !== '' &&
      editNeutralColor.trim().toLowerCase() === editColor.trim().toLowerCase()
  );
  /** Public contact e-mail, or "" when none. */
  let editContactEmail = $state(initial.contactEmail ?? '');

  // ── List-only fields (campaign year, optional 2nd theme; the parent for the platform admin) ──
  const isList = initial.type === 'list';
  let editPromo = $state<number | ''>(initial.promo ?? '');
  let editName2 = $state(initial.name2 ?? '');
  /**
   * The parent association is platform-admin only (`UPDATE_FIELD_RIGHTS`): drawn and sent for
   * that reader alone, so a profile editor's save never carries a field the server refuses them.
   */
  const showParent = $derived(isList && canEditParent);
  let editParentId = $state(initial.parentAssociationId ?? '');

  // What was typed and never saved (a failed save, a kill, no network) is kept on the device
  // (`$lib/utils/localDraft`, owner 2026-11-30) and laid back over the saved values at the next open.
  /** The values the server holds: the draft is what differs from them. */
  let savedEditDraft = $state(
    associationEditDraftOf({
      name: initial.name,
      description: initial.description ?? '',
      bio: initial.bioMarkdown ?? '',
      contactEmail: initial.contactEmail ?? '',
      promo: initial.promo ?? '',
      name2: initial.name2 ?? '',
    })
  );
  // Only a reader who may EDIT is offered one, and only a field the server still holds as the draft
  // was typed against: another admin's newer value is never overwritten (`mergeAgainstServer`).
  const keptEdit = (() => {
    if (!untrack(() => canEdit)) return null;
    const draft = loadLocalDraft(
      ASSOCIATION_EDIT_DRAFT_KIND,
      initial.id,
      readAssociationEditDraftWithBase
    );
    if (!draft) return null;
    const merged = mergeAgainstServer(draft, savedEditDraft);
    if (merged.restored === 0) {
      dropStaleLocalDraft(ASSOCIATION_EDIT_DRAFT_KIND, initial.id);
      return null;
    }
    return merged.values;
  })();
  if (keptEdit) {
    editName = keptEdit.name;
    editDescription = keptEdit.description;
    editBioMarkdown = keptEdit.bio;
    editContactEmail = keptEdit.contactEmail;
    editPromo = keptEdit.promo === '' ? '' : Number(keptEdit.promo);
    editName2 = keptEdit.name2;
  }

  $effect(() => {
    if (!canEdit) return;
    const typed = associationEditDraftOf({
      name: editName,
      description: editDescription,
      bio: editBioMarkdown,
      contactEmail: editContactEmail,
      promo: editPromo,
      name2: editName2,
    });
    keepOrClearLocalDraft(
      ASSOCIATION_EDIT_DRAFT_KIND,
      initial.id,
      { values: typed, base: savedEditDraft },
      differsFromSaved(typed, savedEditDraft)
    );
  });
  /**
   * Candidate GOVERNING parents: the BDEs (WP-D1, reform 2.2 - an association governing a space).
   * A list shown under a non-BDE (G3) is set on `/admin/spaces`, the only place labels are written.
   */
  let parentOptions = $state<Association[]>([]);
  const parentPickerOptions = $derived<PickerOption[]>([
    { value: '', label: m.list_new_parent_none() },
    ...associationPickerOptions(parentOptions),
  ]);

  onMount(async () => {
    if (keptEdit) {
      Log.d('asso.profile edit restored from the device');
      showToast(m.local_draft_restored(), 'info');
    }
    if (initial.isBDE && untrack(() => canEdit)) {
      try {
        storedNeutralColor = await getNeutralEventColour(initial.id);
        editNeutralColor = storedNeutralColor ?? '';
      } catch (err) {
        console.warn(
          '[ASSO] the Campus events colour could not be read: its picker stays hidden',
          err
        );
      }
    }
    if (isList) {
      if (!untrack(() => canEditParent)) return;
      try {
        parentOptions = (await listAssociations('association')).filter(
          (a) => !a.archived && a.isBDE && !a.parentAssociationId
        );
      } catch (err) {
        console.warn('[ASSO] parent candidates unavailable for the profile picker', err);
        parentOptions = [];
      }
    }
  });

  /** Material You-inspired tonal palette (tone ~60, moderate saturation). */
  const PRESET_COLORS = [
    '#6B92D1',
    '#5BA8A0',
    '#5EA86C',
    '#8BAC5A',
    '#ACA05A',
    '#AC7A5A',
    '#AC5E5E',
    '#AC5E8C',
    '#8C5EAC',
    '#6E7EAC',
    '#5EA8A8',
    '#7CAC7C',
  ] as const;

  let saving = $state(false);
  let saveSuccess = $state(false);
  let settingsError = $state('');
  let logoBusy = $state(false);
  /**
   * WHICH LOGO IS BEING CROPPED - `null` when none is.
   *
   * A flag per slot would let both cropper panels open at once, over one `logoBusy` and one error
   * line, and the upload handler would then have to guess which one it was for. A single slot is
   * the same state and cannot say two things.
   */
  let cropping = $state<LogoSlot | null>(null);

  async function handleSaveProfile() {
    saving = true;
    settingsError = '';
    saveSuccess = false;
    if (storedNeutralColor !== undefined && neutralClashes) {
      console.warn('[ASSO] profile save stopped: the Campus colour equals the association colour');
      settingsError = m.asso_edit_neutral_color_same();
      saving = false;
      return;
    }
    try {
      const updated = await updateAssociation(asso.id, {
        name: editName.trim() || undefined,
        description: editDescription.trim(),
        bioMarkdown: editBioMarkdown.trim(),
        color: editColor.trim() || null,
        // Only a BDE has the setting (the server refuses it elsewhere), sent only when it changed:
        // an unchanged colour never fails a profile save on a BDE flag that went stale.
        ...(storedNeutralColor !== undefined &&
        (editNeutralColor.trim() || null) !== storedNeutralColor
          ? { neutralEventColor: editNeutralColor.trim() || null }
          : {}),
        contactEmail: editContactEmail.trim() || null,
        ...(isList
          ? {
              promo: editPromo === '' ? null : Number(editPromo),
              name2: editName2.trim() || null,
              // Sent only when changed: an unchanged parent is not a dependency write to judge.
              ...(showParent && (editParentId || null) !== (asso.parentAssociationId ?? null)
                ? { parentAssociationId: editParentId || null }
                : {}),
            }
          : {}),
      });
      editDescription = updated.description ?? '';
      editBioMarkdown = updated.bioMarkdown ?? '';
      editColor = updated.color ?? '';
      if (updated.neutralEventColor !== undefined) {
        storedNeutralColor = updated.neutralEventColor;
        editNeutralColor = storedNeutralColor ?? '';
      }
      editContactEmail = updated.contactEmail ?? '';
      editPromo = updated.promo ?? '';
      editName2 = updated.name2 ?? '';
      editParentId = updated.parentAssociationId ?? '';
      // The server holds what the fields show now: nothing is left to keep.
      savedEditDraft = associationEditDraftOf({
        name: editName,
        description: editDescription,
        bio: editBioMarkdown,
        contactEmail: editContactEmail,
        promo: editPromo,
        name2: editName2,
      });
      clearLocalDraft(ASSOCIATION_EDIT_DRAFT_KIND, initial.id);
      onUpdated(updated);
      saveSuccess = true;
      setTimeout(() => (saveSuccess = false), 3500);
    } catch (err) {
      Log.d('asso.profile.save failed', err);
      settingsError = dependencyRefusalMessage(err) ?? m.common_save_error();
    } finally {
      saving = false;
    }
  }

  async function onLogoExported(blob: Blob) {
    const slot = cropping ?? 'primary';
    logoBusy = true;
    settingsError = '';
    try {
      const file = new File([blob], 'logo.jpg', { type: 'image/jpeg' });
      onUpdated(await uploadAssociationLogo(asso.id, file, slot));
      cropping = null;
    } catch (err) {
      settingsError = uploadFailureText(err, m.asso_edit_logo_upload_error());
    } finally {
      logoBusy = false;
    }
  }

  async function handleRemoveLogo(slot: LogoSlot) {
    if (
      !(await showConfirm(m.asso_edit_logo_remove_confirm(), {
        danger: true,
        confirmLabel: m.common_remove_label(),
      }))
    )
      return;
    logoBusy = true;
    try {
      onUpdated(await deleteAssociationLogo(asso.id, slot));
    } catch (err) {
      settingsError = m.common_delete_error();
    } finally {
      logoBusy = false;
    }
  }
</script>

<div class="border-cn-border bg-cn-surface space-y-5 rounded-2xl border p-6 shadow-sm">
  <h2 class="text-text-main text-lg font-bold">{m.asso_edit_profile_title()}</h2>
  <!--
    ONE LOGO CONTROL, CALLED TWICE. The second theme's logo had every half of its plumbing - column,
    DTO, public projection, frontend type, detail-page rendering - and no way to SET it, so the
    feature could only ever be turned off (user, 2026-09-22: *"je crois qu'une partie est deja
    cablee mais pas dans le frontend, on ne peut rien faire"*). Duplicating the block would have
    been the fifth copy of the same three buttons; the slot is the only thing that differs.
  -->
  {#snippet logoControls(slot: LogoSlot, currentLogo: string | null, label: string | null)}
    <div class="space-y-2">
      {#if label}
        <p class="text-text-main ml-1 text-sm font-bold">{label}</p>
      {/if}
      <div class="flex flex-wrap items-start gap-4">
        <AssociationAvatar id={asso.id} name={asso.name} logoUrl={currentLogo} size="lg" />
        {#if canEdit}
          <div class="flex flex-wrap gap-2">
            <button
              type="button"
              onclick={() => (cropping = cropping === slot ? null : slot)}
              disabled={logoBusy}
              class="border-cn-border hover:bg-cn-bg rounded-xl border px-4 py-2 text-sm font-semibold disabled:opacity-50"
            >
              {cropping === slot ? m.asso_edit_logo_close_cropper() : m.asso_edit_logo_change()}
            </button>
            {#if currentLogo}
              <button
                type="button"
                onclick={() => handleRemoveLogo(slot)}
                disabled={logoBusy}
                class="text-red-err hover:bg-red-err/10 rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
              >
                {m.asso_edit_logo_remove()}
              </button>
            {/if}
          </div>
        {/if}
      </div>
      {#if cropping === slot}
        <SquareImageCropper onExport={onLogoExported} onCancel={() => (cropping = null)} />
      {/if}
    </div>
  {/snippet}

  {@render logoControls('primary', asso.logoUrl ?? null, null)}

  <Input label={m.asso_edit_name_label()} bind:value={editName} />

  {#if isList}
    <Input
      label={m.list_new_name2_label()}
      bind:value={editName2}
      placeholder={m.list_new_name2_placeholder()}
    />
    {@render logoControls(
      'second',
      associationSecondLogoSrc(asso.logoMediaId2),
      m.list_new_logo2_label()
    )}
    <Input
      label={m.list_new_promo_label()}
      type="number"
      bind:value={editPromo}
      placeholder="2027"
    />
    {#if showParent}
      <div>
        <label for="edit-list-parent" class="text-text-main mb-2 ml-1 block text-sm font-bold">
          {m.list_new_parent_label()}
        </label>
        <Picker
          id="edit-list-parent"
          value={editParentId}
          options={parentPickerOptions}
          onValueChange={(v) => (editParentId = v)}
          label={m.list_new_parent_label()}
          variant="field"
        />
      </div>
    {/if}
  {/if}

  <Input
    label={m.asso_edit_contact_email_label()}
    type="email"
    bind:value={editContactEmail}
    placeholder="contact@asso.fr"
  />
  <div class="space-y-2">
    <span class="text-text-main ml-1 block text-sm font-bold"
      >{m.asso_edit_description_label()}</span
    >
    <MarkdownComposerField
      bind:value={editDescription}
      maxlength={2000}
      minHeight="72px"
      class="border-cn-border bg-cn-bg/30 overflow-hidden rounded-xl border"
      editorClass="min-h-[72px] w-full px-4 py-3 text-sm text-text-main leading-relaxed"
      placeholder={wordingFor(asso.type).descriptionPlaceholder()}
    />
  </div>
  <div class="space-y-2">
    <span class="text-text-main ml-1 block text-sm font-bold">{m.asso_edit_bio_label()}</span>
    <MarkdownComposerField
      bind:value={editBioMarkdown}
      maxlength={16000}
      minHeight="160px"
      class="border-cn-border bg-cn-bg/30 overflow-hidden rounded-xl border"
      editorClass="min-h-[160px] w-full px-4 py-3 text-sm text-text-main leading-relaxed"
      placeholder={m.asso_edit_bio_placeholder()}
    />
  </div>
  <div class="flex flex-col gap-3">
    <span class="text-text-main ml-1 block text-sm font-bold"
      >{m.asso_edit_calendar_color_label()}</span
    >
    {@render presetSwatches(editColor, (c) => (editColor = c))}
    <div class="ml-0.5 flex items-center gap-2">
      <span class="text-text-muted text-xs">{m.asso_edit_custom_color_label()}</span>
      <ColorPicker bind:value={editColor} label={m.asso_edit_color_picker_label()} />
    </div>
  </div>
  {#if asso.isBDE && storedNeutralColor !== undefined}
    <div class="flex flex-col gap-3" data-testid="neutral-event-color">
      <span class="text-text-main ml-1 block text-sm font-bold"
        >{m.asso_edit_neutral_color_label()}</span
      >
      <p class="text-text-muted ml-1 text-xs">{m.asso_edit_neutral_color_hint()}</p>
      {@render presetSwatches(editNeutralColor, (c) => (editNeutralColor = c), editColor)}
      {#if neutralClashes}
        <p class="text-red-err ml-1 text-xs" role="note" data-neutral-color-same>
          {m.asso_edit_neutral_color_same()}
        </p>
      {/if}
      <div class="ml-0.5 flex items-center gap-2">
        <span class="text-text-muted text-xs">{m.asso_edit_custom_color_label()}</span>
        <ColorPicker bind:value={editNeutralColor} label={m.asso_edit_color_picker_label()} />
        {#if editNeutralColor}
          <Button variant="link" size="compact" onclick={() => (editNeutralColor = '')}>
            {m.asso_edit_neutral_color_reset()}
          </Button>
        {/if}
      </div>
    </div>
  {/if}

  <div class="border-cn-border/70 bg-cn-bg text-text-muted space-y-3 rounded-xl border p-3 text-xs">
    <p class="text-text-main font-semibold">{m.asso_edit_preview_label()}</p>
    {#if editDescription.trim()}
      <div>
        <p class="text-text-main mb-1 font-medium">{m.asso_edit_preview_description_label()}</p>
        <ProfileBioMarkdown source={editDescription} class="text-sm" />
      </div>
    {/if}
    {#if editBioMarkdown.trim()}
      <div>
        <p class="text-text-main mb-1 font-medium">{m.asso_edit_preview_bio_label()}</p>
        <ProfileBioMarkdown source={editBioMarkdown} />
      </div>
    {:else if !editDescription.trim()}
      <p>{m.asso_edit_preview_empty()}</p>
    {/if}
  </div>
  {#if settingsError}
    <div class="text-red-err text-sm">{settingsError}</div>
  {/if}
  {#if canEdit}
    <div class="flex flex-wrap items-center gap-3">
      <button
        type="button"
        onclick={handleSaveProfile}
        disabled={saving}
        class="bg-accent text-on-accent hover:bg-accent-hover rounded-xl px-4 py-2 text-sm font-bold disabled:opacity-50"
      >
        {saving ? m.asso_edit_saving_label() : m.asso_edit_save_profile_button()}
      </button>
      {#if saveSuccess}
        <span class="text-green-ok inline-flex items-center gap-1.5 text-sm font-semibold">
          <Check size={15} />
          {m.asso_edit_saved_success()}
        </span>
      {/if}
    </div>
  {:else}
    <p class="text-text-muted text-sm">
      {m.asso_edit_no_manage_permission()}
    </p>
  {/if}
</div>

<!-- The preset swatches, one row for the association's colour and one for a BDE's Campus events:
     one markup, so the two pickers cannot drift. `excluded` disables the association's own colour in
     the Campus row (the two must differ). -->
{#snippet presetSwatches(current: string, choose: (c: string) => void, excluded = '')}
  <div class="flex flex-wrap gap-1.5">
    {#each PRESET_COLORS as c (c)}
      <button
        type="button"
        onclick={() => choose(c)}
        disabled={excluded.toLowerCase() === c.toLowerCase()}
        title={c}
        class="h-7 w-7 shrink-0 rounded-full border-2 transition-all hover:scale-110 focus:outline-none disabled:opacity-30
 {current === c
          ? 'border-cn-dark ring-accent/70 scale-110 ring-2 ring-offset-1'
          : 'border-transparent hover:border-white/60'}"
        style="background:{c};"
        aria-label={c}
      ></button>
    {/each}
  </div>
{/snippet}
