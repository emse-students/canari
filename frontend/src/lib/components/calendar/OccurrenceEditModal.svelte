<script lang="ts">
  import Modal from '$lib/components/shared/Modal.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Textarea from '$lib/components/ui/Textarea.svelte';
  import DateTimeField from '$lib/components/ui/DateTimeField.svelte';
  import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
  import {
    clearCalendarOccurrence,
    setCalendarOccurrence,
    type AssociationCalendarFeedEvent,
  } from '$lib/associations/api';
  import { calendarErrorMessage } from '$lib/calendar/calendarErrors';
  import {
    movesSession,
    occurrenceFormValuesFrom,
    occurrencePayload,
    type OccurrenceFormValues,
    type OccurrenceScope,
  } from '$lib/calendar/occurrenceChange';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';

  /**
   * CHANGING ONE SESSION OF A SERIES, LIKE A PHONE CALENDAR (owner, 2026-12-24): reword it, move it,
   * change its length or cancel it, for "this session only" or "this session and the following".
   * The writes are this component's own (`setCalendarOccurrence`, `clearCalendarOccurrence`); the host
   * learns of a success through `onChanged` and reloads its agenda. A MOVE of a validated series asks
   * the BDE again for that session alone, which the dialog says before it is sent.
   */
  interface Props {
    open: boolean;
    /** One session of a series (a row read with `occurrences`). */
    event: AssociationCalendarFeedEvent;
    onClose: () => void;
    /** Called after any successful write, so the host can reload. */
    onChanged: () => void | Promise<void>;
  }

  let { open, event, onClose, onChanged }: Props = $props();

  let scope = $state<OccurrenceScope>('one');
  let values = $state<OccurrenceFormValues>({ title: '', description: '', start: '', end: '' });
  let saving = $state(false);
  let error = $state('');

  // Reseeded each time the dialog opens: it edits the session as shown NOW.
  $effect(() => {
    if (open) {
      values = occurrenceFormValuesFrom(event);
      scope = 'one';
      error = '';
    }
  });

  const key = $derived(event.occurrenceKey ?? '');
  const validatedSeries = $derived(event.status === 'validated');
  const touched = $derived(
    !!event.occurrenceChanged || !!event.movePending || !!event.moveRejected
  );

  /** Runs one write, closing and reloading on success and printing the refusal on failure. */
  async function run(label: string, write: () => Promise<unknown>) {
    saving = true;
    error = '';
    try {
      await write();
      Log.d('occurrence.edit ok', { label, scope });
      await onChanged();
      onClose();
    } catch (e) {
      Log.d('occurrence.edit failed', { label, e });
      error = calendarErrorMessage(e, m.common_save_error);
    } finally {
      saving = false;
    }
  }

  async function save() {
    const payload = occurrencePayload(
      { ...event, originalStartsAt: event.originalStartsAt ?? event.startsAt },
      values,
      scope
    );
    if (!payload) {
      error = m.calendar_occurrence_end_before_start();
      return;
    }
    Log.d('occurrence.edit save', { moves: movesSession(payload) });
    await run('save', () => setCalendarOccurrence(event.associationId, event.id, key, payload));
  }

  async function cancelSessions() {
    if (scope === 'following') {
      const ok = await showConfirm(m.calendar_occurrence_cancel_following_confirm(), {
        danger: true,
        confirmLabel: m.calendar_occurrence_cancel_following(),
      });
      if (!ok) return;
    }
    await run('cancel', () =>
      setCalendarOccurrence(event.associationId, event.id, key, { scope, cancelled: true })
    );
  }

  async function restore() {
    await run('restore', () => clearCalendarOccurrence(event.associationId, event.id, key, scope));
  }
</script>

<Modal
  {open}
  title={m.calendar_occurrence_modal_title()}
  variant="form"
  maxWidth="max-w-lg"
  {onClose}
>
  <div class="flex flex-col gap-4" data-occurrence-form>
    <div class="space-y-1.5">
      <span class="text-text-main ml-1 block text-sm font-bold">
        {m.calendar_occurrence_scope_label()}
      </span>
      <SegmentedControl
        label={m.calendar_occurrence_scope_label()}
        value={scope}
        activation="manual"
        items={[
          { key: 'one', label: m.calendar_occurrence_scope_one() },
          { key: 'following', label: m.calendar_occurrence_scope_following() },
        ]}
        onSelect={(k) => (scope = k)}
      />
    </div>

    <Input label={m.asso_calendar_event_title_label()} bind:value={values.title} maxlength={200} />
    <Textarea
      label={m.asso_calendar_event_description_label()}
      bind:value={values.description}
      rows={3}
      maxlength={4000}
    />
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div>
        <label class="text-text-main mb-1 ml-1 block text-sm font-bold" for="occurrence-start">
          {m.asso_calendar_event_start_label()}
        </label>
        <DateTimeField
          id="occurrence-start"
          value={values.start}
          onValueChange={(v) => (values.start = v)}
          label={m.asso_calendar_event_start_label()}
        />
      </div>
      <div>
        <label class="text-text-main mb-1 ml-1 block text-sm font-bold" for="occurrence-end">
          {m.asso_calendar_event_end_label()}
        </label>
        <DateTimeField
          id="occurrence-end"
          value={values.end}
          onValueChange={(v) => (values.end = v)}
          label={m.asso_calendar_event_end_label()}
        />
      </div>
    </div>
    {#if validatedSeries}
      <p class="text-text-muted text-xs" data-occurrence-move-note>
        {m.calendar_occurrence_move_note()}
      </p>
    {/if}

    {#if error}
      <p class="text-red-err text-sm" role="alert" data-occurrence-error>{error}</p>
    {/if}
  </div>
  {#snippet footer()}
    <div class="flex w-full flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap gap-2">
        <Button variant="danger-outline" size="compact" onclick={cancelSessions} disabled={saving}>
          {scope === 'following'
            ? m.calendar_occurrence_cancel_following()
            : m.calendar_occurrence_cancel_one()}
        </Button>
        {#if touched}
          <Button variant="secondary" size="compact" onclick={restore} disabled={saving}>
            {m.calendar_occurrence_restore_button()}
          </Button>
        {/if}
      </div>
      <Button onclick={save} disabled={saving || !values.title.trim()}>
        {m.calendar_occurrence_save_button()}
      </Button>
    </div>
  {/snippet}
</Modal>
