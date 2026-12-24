<script lang="ts">
  /**
   * PARTICIPATION IN AN EVENT, on its detail (owner, 2026-12-24, docs/wiki/event-participation.md): the
   * count everyone sees, the button the organiser chose ("Je participe", or the linked form's own
   * button, which stays where it is), the reader's own reminder, and - for the organisers only - the
   * list. Everything shown is the SERVER's answer, redrawn from what each call returns; the seat
   * limit is refused by the database and worded here from its typed code, never checked here.
   * Nothing is drawn for an event with no registration (the common case): no frame, no line.
   */
  import { onMount } from 'svelte';
  import { Users } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Picker from '$lib/components/ui/Picker.svelte';
  import { m } from '$lib/paraglide/messages';
  import { swallowed } from '$lib/utils/swallowed';
  import { Log } from '$lib/utils/Log';
  import {
    eventReminderFromValue,
    eventReminderOptions,
    getParticipationState,
    joinEvent,
    leaveEvent,
    listParticipants,
    participationErrorMessage,
    setEventReminder,
    type ParticipantRow,
    type ParticipationState,
  } from '$lib/calendar/eventParticipation';

  interface Props {
    eventId: string;
    /** '' for a single event, `t<ms>` for a session of a series. */
    occurrence?: string;
  }

  let { eventId, occurrence = '' }: Props = $props();

  let view = $state<ParticipationState | null>(null);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let listOpen = $state(false);
  let rows = $state<ParticipantRow[] | null>(null);

  onMount(() => {
    getParticipationState(eventId, occurrence)
      .then((s) => (view = s))
      .catch((e: unknown) => Log.i('EventParticipationPanel', `state read failed: ${String(e)}`));
  });

  /** Runs one call, shows the server's answer or the sentence its refusal reads as. */
  async function act(call: () => Promise<ParticipationState>) {
    if (busy) return;
    busy = true;
    error = null;
    try {
      view = await call();
      if (listOpen) await loadList();
    } catch (e: unknown) {
      Log.i('EventParticipationPanel', `call failed: ${String(e)}`);
      error = participationErrorMessage(e);
      // A refusal (full, over) means the page was stale: read it again.
      void getParticipationState(eventId, occurrence)
        .then((s) => (view = s))
        .catch(
          swallowed('EventParticipationPanel', 're-reading the participation state after a refusal')
        );
    } finally {
      busy = false;
    }
  }

  async function loadList() {
    try {
      rows = (await listParticipants(eventId, occurrence)).participants;
    } catch (e: unknown) {
      Log.i('EventParticipationPanel', `list failed: ${String(e)}`);
      error = participationErrorMessage(e);
    }
  }

  async function toggleList() {
    listOpen = !listOpen;
    if (listOpen) await loadList();
  }

  const countLine = $derived(
    view === null
      ? ''
      : view.limit !== null
        ? m.event_participation_seats({ count: view.count, limit: view.limit })
        : m.event_participation_count({ count: view.count })
  );
</script>

{#if view && view.mode !== 'none'}
  <div
    class="border-cn-border/70 bg-cn-bg/30 space-y-2 rounded-xl border p-3"
    data-event-participation
    data-mode={view.mode}
  >
    <p class="text-text-main flex items-center gap-2 text-sm font-semibold">
      <Users size={16} class="shrink-0" />
      <span data-participation-count>{countLine}</span>
    </p>

    {#if view.mode === 'simple'}
      {#if view.joined}
        <p class="text-text-muted text-xs">{m.event_participation_joined()}</p>
        <Button
          variant="secondary"
          size="compact"
          disabled={busy}
          onclick={() => act(() => leaveEvent(eventId, occurrence))}
          data-participation-leave
        >
          {m.event_participation_leave()}
        </Button>
      {:else if view.over}
        <p class="text-text-muted text-xs">{m.event_participation_over()}</p>
      {:else if view.full}
        <p class="text-text-muted text-xs" data-participation-full>
          {m.event_participation_full()}
        </p>
      {:else}
        <Button
          variant="primary"
          size="compact"
          disabled={busy}
          onclick={() => act(() => joinEvent(eventId, occurrence))}
          data-participation-join
        >
          {m.event_participation_join()}
        </Button>
      {/if}
    {:else if view.joined}
      <p class="text-text-muted text-xs">{m.event_participation_form_registered()}</p>
    {:else}
      <p class="text-text-muted text-xs">{m.event_participation_by_form()}</p>
    {/if}

    {#if view.joined && !view.over}
      <Picker
        id="event-participation-reminder-{eventId}"
        label={m.event_participation_reminder_label()}
        value={view.reminderMinutes === null ? 'none' : String(view.reminderMinutes)}
        options={eventReminderOptions()}
        disabled={busy}
        onValueChange={(v) =>
          act(() => setEventReminder(eventId, eventReminderFromValue(v), occurrence))}
        variant="field"
      />
    {/if}

    {#if view.canSeeList}
      <Button
        variant="secondary"
        size="compact"
        onclick={toggleList}
        data-participation-list-toggle
      >
        {listOpen ? m.event_participation_list_hide() : m.event_participation_list_show()}
      </Button>
      {#if listOpen && rows}
        {#if rows.length === 0}
          <p class="text-text-muted text-xs">{m.event_participation_list_empty()}</p>
        {:else}
          <ul class="text-text-main space-y-1 text-sm" data-participation-list>
            {#each rows as row (row.userId)}
              <li>{row.name}</li>
            {/each}
          </ul>
        {/if}
      {/if}
    {/if}

    {#if error}
      <p class="text-red-err text-xs" role="alert">{error}</p>
    {/if}
  </div>
{/if}
