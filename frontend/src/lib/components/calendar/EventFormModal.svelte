<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { uploadFailureText } from '$lib/utils/mediaRequestLimits';
  import { coversScreen } from '$lib/actions/coversScreen.svelte';
  import { X, ImagePlus, Link2 } from '@lucide/svelte';
  import { portal } from '$lib/actions/portal';
  import { focusTrap } from '$lib/actions/focusTrap.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import CheckboxGroup from '$lib/components/ui/CheckboxGroup.svelte';
  import { localizedWeekdays } from '$lib/calendar/monthGrid';
  import { enableRecurrence, INTERVAL_CHOICES } from '$lib/calendar/recurrence';
  import { getLocale } from '$lib/paraglide/runtime';
  import MarkdownComposerField from '$lib/components/shared/MarkdownComposerField.svelte';
  import CoOwnerPicker from '$lib/components/calendar/CoOwnerPicker.svelte';
  import InstitutionReachPicker from '$lib/components/posts/InstitutionReachPicker.svelte';
  import { getEventReachOptions } from '$lib/associations/api';
  import Picker from '$lib/components/ui/Picker.svelte';
  import DateTimeField from '$lib/components/ui/DateTimeField.svelte';
  import type { PickerOption } from '$lib/components/ui/picker';
  import { associationPickerOptions } from '$lib/associations/selectGroups';
  import { calendarErrorMessage } from '$lib/calendar/calendarErrors';
  import {
    isNeutralForm,
    offersReach,
    reachBlocksSave,
    validateEventForm,
    type EventFormCapabilities,
    type EventFormValues,
  } from '$lib/calendar/eventForm';
  import type { Association } from '$lib/associations/api';
  import { m } from '$lib/paraglide/messages';
  import { composerDropZone } from '$lib/utils/composerDropZone';
  import { useOverlayLayer } from '$lib/utils/overlayLayer.svelte';

  /**
   * THE EVENT FORM, ONCE, FOR EVERY SURFACE THAT OFFERS ONE.
   *
   * There were four modals and two implementations: "Proposer un evenement" and "Modifier
   * l'evenement" on an association's page, "Deposer un evenement" and "Modifier l'evenement" on the
   * global agenda - 840 and 732 lines carrying the same six fields declared twice, and neither able
   * to do what the other could. The association's pair could not file under another association;
   * the agenda's pair could not set the kind, attach a poster or link a form.
   *
   * **What differed was never the form - it was which fields each surface may DECIDE.** That is a
   * capability, so it is a prop; and the three names are one more, since "Proposer", "Deposer" and
   * "Modifier" are the same form under three headings.
   *
   * The component owns the form: its state, its validation, its error line, and the mapping of a
   * refusal to a sentence. The CALLER owns the endpoint, because that is the one thing the two
   * surfaces genuinely disagree about - the agenda posts through the caller's own BDE association
   * with `targetAssocId`, the association page posts on itself.
   */
  interface PosterControls {
    url: string | null;
    uploading: boolean;
    onUpload: (file: File) => Promise<void>;
    onRemove: () => Promise<void>;
  }

  interface Props {
    open: boolean;
    /** The heading, and with it the modal's name. */
    heading: string;
    /** A line under the heading - the pending-validation note, or who owns the event being edited. */
    note?: string | null;
    /** An edit reaches endpoints a creation cannot, and the poster is one of them. */
    editing?: boolean;
    values: EventFormValues;
    capabilities?: EventFormCapabilities;
    /** Offered only when `capabilities.canTargetAnotherAssociation`. */
    associations?: Association[];
    /** Forms this association may link. `null` hides the section entirely. */
    linkableForms?: { id: string; title: string }[] | null;
    /** Omitted by a surface with no upload endpoint for this event. */
    poster?: PosterControls | null;
    submitLabel: string;
    savingLabel: string;
    onSubmit: (values: EventFormValues) => Promise<void>;
    /**
     * A PARTNER's way out (E2): withdraw from the event, which stays with its organiser. Offered
     * only when the server said the viewer writes from the partner side.
     */
    onWithdraw?: (() => Promise<void>) | null;
    /**
     * The name of the association the event is filed in the name of - named by the reach picker's
     * line when that association is an institution (`capabilities.canSetReach`).
     */
    ownerName?: string;
    onClose: () => void;
  }

  let {
    open,
    heading,
    note = null,
    editing = false,
    values = $bindable(),
    capabilities = {},
    associations = [],
    linkableForms = null,
    poster = null,
    submitLabel,
    savingLabel,
    onSubmit,
    onWithdraw = null,
    ownerName = '',
    onClose,
  }: Props = $props();
  const layer = useOverlayLayer(() => open, 'EventFormModal');

  let saving = $state(false);
  let error = $state('');

  /** The associations the event may be filed under, in the app-wide grouping and order. */
  const associationOptions = $derived<PickerOption[]>(associationPickerOptions(associations));

  /** "No form" first, then every form the event may link. */
  const linkableFormOptions = $derived<PickerOption[]>([
    { value: '', label: m.asso_calendar_link_form_none_option() },
    ...(linkableForms ?? []).map((f) => ({ value: f.id, label: f.title })),
  ]);

  /**
   * A neutral event ("Campus") carries no co-organiser and no linked form, so both pickers leave
   * the form while it is chosen - and `toCreatePayload` / `toUpdatePayload` leave both unsent.
   */
  const neutral = $derived(isNeutralForm(values, capabilities));

  /**
   * AN INSTITUTION'S EVENT CHOOSES ITS REACH (owner, 2026-11-13): the posts' picker, drawn while
   * "Au nom de" is an institution and the viewer writes from the organiser side; the save stays
   * disabled until the spaces and the public are chosen.
   */
  const reachOffered = $derived(offersReach(values, capabilities));
  const reachBlocks = $derived(reachBlocksSave(values, capabilities));

  /**
   * THE REPETITION (owner, 2026-12-24): offered with the date (the organiser's, E2) and never on a
   * break. The weekdays are a set of ISO numbers, shown as the checkboxes' string values.
   */
  const repeatOffered = $derived(values.writeSide === 'organiser' && values.kind !== 'break');
  const weekdayChoices = $derived(
    localizedWeekdays(getLocale(), 'short').map((label, i) => ({ value: String(i + 1), label }))
  );
  const intervalOptions = $derived<PickerOption[]>(
    INTERVAL_CHOICES.map((weeks) => ({
      value: String(weeks),
      label:
        weeks === 1
          ? m.calendar_recurrence_interval_one()
          : weeks === 2
            ? m.calendar_recurrence_interval_two()
            : m.calendar_recurrence_interval_n({ weeks }),
    }))
  );

  /** Clears the refusal left by the previous attempt whenever the modal is reopened. */
  $effect(() => {
    if (open) error = '';
  });

  async function submit() {
    const verdict = validateEventForm(values, capabilities);
    if (!verdict.ok) {
      error = verdict.message();
      return;
    }
    saving = true;
    error = '';
    try {
      await onSubmit(values);
    } catch (e) {
      // The three date refusals arrive as CODES, so the reader is told which rule they broke rather
      // than shown the server's English or a flat "something went wrong". One mapper, both surfaces.
      error = calendarErrorMessage(e, m.common_save_error);
    } finally {
      saving = false;
    }
  }

  async function withdraw() {
    if (!onWithdraw) return;
    saving = true;
    error = '';
    try {
      await onWithdraw();
    } catch (e) {
      error = calendarErrorMessage(e, m.common_save_error);
    } finally {
      saving = false;
    }
  }

  // The poster's two endpoints write to the SAME error line as the save, so they are caught here
  // rather than by the caller. An owner of the line is an owner of everything that can fill it.
  async function onPosterPicked(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    try {
      if (file) await uploadPoster(file);
    } finally {
      input.value = '';
    }
  }

  /** True while an image is dragged over the poster zone. */
  let posterDropActive = $state(false);

  /** ONE poster, picked or dropped: the same upload, the same error line. */
  async function uploadPoster(file: File) {
    if (!poster || poster.uploading) return;
    try {
      await poster.onUpload(file);
    } catch (e) {
      error = uploadFailureText(e, m.asso_calendar_image_upload_error());
    }
  }

  /**
   * The keyboard inside the panel, as the shared `Modal` reads it: the key is stopped here, so an
   * Escape closes this dialog and not one stacked under it (both are portaled, siblings under
   * `body`), and Escape closes it the way a click on the backdrop does. Tab is `focusTrap`'s.
   */
  function onPanelKeydown(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === 'Escape') onClose();
  }

  async function onPosterRemoved() {
    if (!poster) return;
    try {
      await poster.onRemove();
    } catch {
      error = m.common_delete_error();
    }
  }
</script>

{#if open}
  <div use:portal>
    <div
      use:coversScreen
      data-keyboard-aware-overlay
      style:z-index={layer.z}
      class="flex items-end justify-center bg-black/40 sm:items-center"
      role="presentation"
      onclick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        class="keyboard-aware-modal-panel border-cn-border max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-t-3xl border bg-(--cn-surface) p-6 shadow-xl sm:rounded-2xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="event-form-title"
        tabindex="-1"
        use:focusTrap
        onkeydown={onPanelKeydown}
      >
        <h3 id="event-form-title" class="text-text-main text-lg font-bold">{heading}</h3>
        {#if note}
          <p class="text-text-muted text-xs">{note}</p>
        {/if}

        {#if capabilities.canTargetAnotherAssociation && !editing}
          <div>
            <label class="text-text-main mb-1 ml-1 block text-sm font-bold" for="event-form-asso">
              {m.calendar_deposit_on_behalf()}
            </label>
            <Picker
              id="event-form-asso"
              label={m.calendar_deposit_on_behalf()}
              value={values.targetAssociationId}
              options={associationOptions}
              onValueChange={(v) => (values.targetAssociationId = v)}
              variant="field"
            />
          </div>
        {/if}

        <Input label={m.asso_calendar_event_title_label()} bind:value={values.title} />

        <!--
          "Au nom du BDE" or neutral (owner, 2026-11-08): offered only to the BDE's agenda managers,
          and on an existing event only from the organiser side (E2) - the server's own rule.
        -->
        {#if capabilities.canSetPresentation && values.writeSide === 'organiser'}
          <div data-event-presentation={values.presentation}>
            <Toggle
              bind:checked={
                () => values.presentation === 'neutral',
                (on) => (values.presentation = on ? 'neutral' : 'association')
              }
              label={m.asso_calendar_event_neutral_label()}
              hint={m.asso_calendar_event_neutral_hint()}
            />
          </div>
        {/if}

        <!--
          Entry kind: a normal event card vs a full-day background band (break / vacation). Offered
          only to a viewer the server would accept (`assertMayDecideKind`) - and for everybody else
          the field is not merely hidden but UNSENT, so editing a band someone else declared leaves
          it a band instead of being refused for resending a kind they may not decide.
        -->
        {#if capabilities.canSetKind}
          <div>
            <span class="text-text-main mb-1 ml-1 block text-sm font-bold">
              {m.asso_calendar_event_kind_label()}
            </span>
            <div class="grid grid-cols-2 gap-2">
              <Button
                variant="bare"
                type="button"
                onclick={() => (values.kind = 'event')}
                class="rounded-xl border px-3 py-2 text-sm font-semibold transition-colors {values.kind ===
                'event'
                  ? 'border-accent-icon bg-accent/10 text-cn-dark'
                  : 'border-cn-border text-text-muted hover:bg-cn-bg'}"
              >
                {m.asso_calendar_event_kind_event()}
              </Button>
              <Button
                variant="bare"
                type="button"
                onclick={() => (values.kind = 'break')}
                class="rounded-xl border px-3 py-2 text-sm font-semibold transition-colors {values.kind ===
                'break'
                  ? 'border-accent-icon bg-accent/10 text-cn-dark'
                  : 'border-cn-border text-text-muted hover:bg-cn-bg'}"
              >
                {m.asso_calendar_event_kind_break()}
              </Button>
            </div>
            {#if values.kind === 'break'}
              <p class="text-text-muted mt-1 ml-1 text-xs">
                {m.asso_calendar_event_kind_break_hint()}
              </p>
            {/if}
          </div>
        {/if}

        <!--
          E2: the date is the ORGANISER's. It is drawn only once the server has said the viewer
          writes from that side, so a partner (or a viewer whose answer never arrived) is never
          offered a field the write would refuse - and `toUpdatePayload` leaves it unsent.
        -->
        {#if values.writeSide === 'organiser'}
          <div class="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                class="text-text-main mb-1 ml-1 block text-sm font-bold"
                for="event-form-start"
              >
                {m.asso_calendar_event_start_label()}
              </label>
              <DateTimeField
                id="event-form-start"
                value={values.start}
                onValueChange={(v) => (values.start = v)}
                label={m.asso_calendar_event_start_label()}
              />
            </div>
            <div>
              <label class="text-text-main mb-1 ml-1 block text-sm font-bold" for="event-form-end">
                {m.asso_calendar_event_end_label()}
              </label>
              <DateTimeField
                id="event-form-end"
                value={values.end}
                onValueChange={(v) => (values.end = v)}
                label={m.asso_calendar_event_end_label()}
              />
            </div>
          </div>
        {/if}

        {#if repeatOffered}
          <div class="space-y-3" data-event-recurrence={values.recurrence.enabled}>
            <Toggle
              bind:checked={
                () => values.recurrence.enabled,
                (on) =>
                  (values.recurrence = on
                    ? enableRecurrence(values.recurrence, values.start)
                    : { ...values.recurrence, enabled: false })
              }
              label={m.calendar_recurrence_toggle_label()}
              hint={m.calendar_recurrence_toggle_hint()}
            />
            {#if values.recurrence.enabled}
              <CheckboxGroup
                label={m.calendar_recurrence_weekdays_label()}
                options={weekdayChoices}
                bind:selected={
                  () => values.recurrence.weekdays.map(String),
                  (picked) => (values.recurrence.weekdays = picked.map(Number))
                }
              />
              <div class="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    class="text-text-main mb-1 ml-1 block text-sm font-bold"
                    for="event-form-interval"
                  >
                    {m.calendar_recurrence_interval_label()}
                  </label>
                  <Picker
                    id="event-form-interval"
                    label={m.calendar_recurrence_interval_label()}
                    value={String(values.recurrence.intervalWeeks)}
                    options={intervalOptions}
                    onValueChange={(v) => (values.recurrence.intervalWeeks = Number(v))}
                    variant="field"
                  />
                </div>
                <div>
                  <Input
                    id="event-form-until"
                    type="date"
                    label={m.calendar_recurrence_until_label()}
                    bind:value={values.recurrence.until}
                  />
                </div>
              </div>
              <p class="text-text-muted ml-1 text-xs">{m.calendar_recurrence_until_hint()}</p>
            {/if}
          </div>
        {/if}

        <div>
          <p class="text-text-main mb-1 ml-1 block text-sm font-bold">
            {m.asso_calendar_event_description_label()}
          </p>
          <MarkdownComposerField
            bind:value={values.description}
            placeholder={m.calendar_deposit_placeholder()}
            minHeight="100px"
          />
        </div>

        <!--
          The poster needs an event id, because the upload endpoint addresses an existing row. That
          restriction is a consequence of the endpoint rather than a policy, and it lives HERE now
          rather than being re-derived by every surface that draws this form.
        -->
        {#if poster}
          {#if editing}
            <div class="space-y-2">
              <p class="text-text-main ml-1 text-sm font-bold">
                {m.asso_calendar_event_poster_label()}
              </p>
              {#if poster.url}
                <div class="border-cn-border relative overflow-hidden rounded-xl border">
                  <img
                    src={poster.url}
                    alt={m.asso_calendar_poster_alt()}
                    class="max-h-48 w-full object-cover"
                    loading="lazy"
                  />
                  <Button
                    variant="bare"
                    type="button"
                    onclick={onPosterRemoved}
                    disabled={poster.uploading}
                    class="ui-icon-button absolute top-2 right-2 rounded-full bg-black/60 text-white hover:bg-black/80"
                    title={m.asso_calendar_poster_remove_title()}
                  >
                    <X size={14} />
                  </Button>
                </div>
              {:else}
                <label
                  use:composerDropZone={{
                    onFiles: (files) => void uploadPoster(files[0]),
                    onActiveChange: (v) => (posterDropActive = v),
                    disabled: poster.uploading,
                  }}
                  class="border-cn-border bg-cn-bg text-text-muted hover:border-accent/50 flex cursor-pointer items-center gap-2 rounded-xl border-2 border-dashed px-4 py-3 text-sm transition-colors {poster.uploading
                    ? 'pointer-events-none opacity-50'
                    : ''} {posterDropActive ? 'border-accent-icon bg-accent/15' : ''}"
                >
                  <ImagePlus size={18} class="text-text-muted/60 shrink-0" />
                  {poster.uploading
                    ? m.asso_calendar_poster_uploading()
                    : m.asso_calendar_poster_add_label()}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    class="sr-only"
                    onchange={onPosterPicked}
                  />
                </label>
              {/if}
            </div>
          {:else}
            <p class="text-text-muted text-xs">{m.asso_calendar_poster_after_save_note()}</p>
          {/if}
        {/if}

        <!--
          D39: the list is editable only once the co-organisers' STATES are read - the event's own
          payload names only the accepted ones, and saving a list built from it would withdraw every
          pending proposal. Until then (or if they never arrive) the list is shown as unchanged.
        -->
        {#if values.writeSide === 'partner'}
          <div class="border-cn-border/70 bg-cn-bg/30 space-y-2 rounded-xl border p-3">
            <p class="text-text-muted text-xs" data-write-side="partner">
              {m.asso_calendar_partner_note()}
            </p>
            {#if onWithdraw}
              <Button
                variant="bare"
                type="button"
                onclick={withdraw}
                disabled={saving}
                class="border-red-err/30 text-red-err hover:bg-red-err/10 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-50"
              >
                {m.asso_calendar_partner_withdraw_button()}
              </Button>
            {/if}
          </div>
        {:else if neutral}
          <!-- No co-organiser on a neutral event: each would be a named association on it. -->
        {:else if values.coOwnersLoad === 'ready'}
          <CoOwnerPicker
            bind:selectedIds={values.coOwnerIds}
            excludeId={values.targetAssociationId}
            states={values.coOwnerStates}
          />
        {:else}
          <p class="text-text-muted text-xs" data-co-owners-load={values.coOwnersLoad}>
            {values.coOwnersLoad === 'loading'
              ? m.asso_calendar_co_owner_loading()
              : m.asso_calendar_co_owner_failed()}
          </p>
        {/if}

        {#if capabilities.canLinkForm && linkableForms && !neutral}
          <div class="border-cn-border/70 bg-cn-bg/30 space-y-3 rounded-xl border p-3">
            <p class="text-text-muted flex items-center gap-1 text-xs font-bold">
              <Link2 size={14} />
              {m.asso_calendar_link_form_label()}
            </p>
            <div>
              <label class="text-text-main mb-1 block text-xs font-semibold" for="event-form-link">
                {m.asso_calendar_form_label()}
              </label>
              <Picker
                id="event-form-link"
                label={m.asso_calendar_form_label()}
                value={values.linkedFormId}
                options={linkableFormOptions}
                onValueChange={(v) => (values.linkedFormId = v)}
                variant="field"
              />
            </div>
          </div>
        {/if}

        {#if reachOffered && values.targetAssociationId}
          <InstitutionReachPicker
            bind:reach={values.reach}
            associationId={values.targetAssociationId}
            associationName={ownerName}
            busy={saving}
            required={values.reachRequired}
            subject="event"
            loadOptions={getEventReachOptions}
            ontouch={() => (values.reachTouched = true)}
          />
        {/if}

        {#if error}
          <p class="text-red-err text-sm">{error}</p>
        {/if}

        <div class="flex flex-wrap justify-end gap-2 pt-2">
          <Button variant="secondary" onclick={onClose}>
            {m.common_cancel_button()}
          </Button>
          <Button
            variant="primary"
            onclick={submit}
            disabled={saving || reachBlocks}
            data-event-form-submit
          >
            {saving ? savingLabel : submitLabel}
          </Button>
        </div>
      </div>
    </div>
  </div>
{/if}
