<script lang="ts">
  /**
   * What a lesson shows: its time, its link, then the room, the teacher and the description ONLY
   * when the person's link gave them (nothing is invented or inferred, owner 2026-12-18).
   *
   * THE PERSONAL LAYER (owner, 2026-12-19, `docs/wiki/timetable.md#the-personal-layer-2026-12-19`):
   * the member's note shows on every card; the full card (pinned, phone sheet) also carries the actions
   * - write the note, hide THIS session, delete an own slot. Every change goes through
   * `personalLayerStore` and says in words when it was not kept.
   */
  import { MapPin, Clock, UserRound, AlignLeft, EyeOff, Trash2, StickyNote } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import Textarea from '$lib/components/ui/Textarea.svelte';
  import { MAX_NOTE } from '$lib/timetable/personalLayer';
  import {
    colourOverrides,
    hideSession,
    isAnnotatable,
    noteOfEvent,
    ownSlotIdOf,
    removeOwnSlot,
    setNote,
  } from '$lib/timetable/personalLayerStore.svelte';
  import { layerErrorText } from '$lib/timetable/layerErrorText';
  import { isBeforeAgeEdge } from '$lib/timetable/personalLayerSync';
  import { subjectColor } from '$lib/timetable/subjectColor';
  import { formatDayLong, formatTime, type CalEvent } from '$lib/timetable/timetableLogic';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';

  interface Props {
    event: CalEvent;
    /** The hover card omits the description and the actions (the pinned card and the phone sheet show them). */
    compact?: boolean;
  }

  let { event, compact = false }: Props = $props();

  const when = $derived(
    event.allDay
      ? `${formatDayLong(event.start)} · ${m.timetable_all_day()}`
      : `${formatDayLong(event.start)} · ${formatTime(event.start)} - ${formatTime(event.end)}`
  );

  const note = $derived(noteOfEvent(event));
  const ownId = $derived(ownSlotIdOf(event));
  const annotatable = $derived(isAnnotatable(event));
  /** A lesson past the age-out edge keeps its note but can no longer be hidden (the layer would drop the hide). */
  const tooOldToHide = $derived(isBeforeAgeEdge(event.start));

  /** The note being typed; it starts again from the kept one whenever the card moves to another lesson. */
  let draft = $state('');
  let draftFor = $state('');
  const overLimit = $derived(draft.length > MAX_NOTE);
  $effect(() => {
    if (draftFor !== event.key) {
      draftFor = event.key;
      draft = noteOfEvent(event) ?? '';
    }
  });

  async function saveNote(): Promise<void> {
    const out = await setNote(event, draft);
    if (!out.ok) {
      Log.w('timetable', `note not kept: ${out.reason}`);
      showToast(layerErrorText(out.reason), 'error');
    }
  }

  async function hide(): Promise<void> {
    const out = await hideSession(event);
    if (!out.ok) {
      Log.w('timetable', `hide not kept: ${out.reason}`);
      showToast(layerErrorText(out.reason), 'error');
      return;
    }
    showToast(m.timetable_layer_hidden_toast(), 'info');
  }

  async function removeSlot(): Promise<void> {
    if (ownId === null) return;
    const out = await removeOwnSlot(ownId);
    if (!out.ok) showToast(layerErrorText(out.reason), 'error');
  }
</script>

<div
  class="tt-block rounded-2xl p-3"
  style="--ev:{event.color};--subject:{subjectColor(event.title, colourOverrides())}"
  data-timetable-detail
>
  <p class="text-text-muted text-xs font-semibold">
    {ownId !== null ? m.timetable_layer_own_slot() : event.linkName}
  </p>
  <h3 class="text-text-main mt-0.5 text-base font-bold">{event.title}</h3>
  <ul class="text-text-main mt-2 space-y-1.5 text-sm">
    <li class="flex items-start gap-2">
      <Clock size={16} class="text-text-muted mt-0.5 shrink-0" />
      <span>{when}</span>
    </li>
    {#if event.room}
      <li class="flex items-start gap-2" data-detail-room>
        <MapPin size={16} class="text-text-muted mt-0.5 shrink-0" />
        <span><span class="sr-only">{m.timetable_detail_room()} : </span>{event.room}</span>
      </li>
    {/if}
    {#if event.teacher}
      <li class="flex items-start gap-2" data-detail-teacher>
        <UserRound size={16} class="text-text-muted mt-0.5 shrink-0" />
        <span><span class="sr-only">{m.timetable_detail_teacher()} : </span>{event.teacher}</span>
      </li>
    {/if}
    {#if event.description && !compact}
      <li class="flex items-start gap-2" data-detail-description>
        <AlignLeft size={16} class="text-text-muted mt-0.5 shrink-0" />
        <span class="whitespace-pre-line"
          ><span class="sr-only"
            >{m.timetable_detail_description()} :
          </span>{event.description}</span
        >
      </li>
    {/if}
    {#if note && compact}
      <li class="flex items-start gap-2" data-detail-note>
        <StickyNote size={16} class="text-text-muted mt-0.5 shrink-0" />
        <span class="whitespace-pre-line"
          ><span class="sr-only">{m.timetable_layer_note_label()} : </span>{note}</span
        >
      </li>
    {/if}
  </ul>

  {#if !compact}
    <div class="mt-3 space-y-2" data-layer-actions>
      {#if annotatable}
        <Textarea
          label={m.timetable_layer_note_label()}
          placeholder={m.timetable_layer_note_placeholder()}
          rows={2}
          bind:value={draft}
          data-layer-note-field
        />
        <p
          class={['text-xs', overLimit ? 'text-red-err' : 'text-text-muted']}
          data-layer-note-counter
        >
          {m.timetable_layer_note_counter({ count: draft.length, max: MAX_NOTE })}
        </p>
        <div class="flex flex-wrap gap-2">
          <Button
            size="compact"
            disabled={overLimit || draft.trim() === (note ?? '')}
            onclick={() => void saveNote()}
            data-layer-note-save
          >
            {m.timetable_layer_note_save()}
          </Button>
          <Button
            variant="secondary"
            size="compact"
            disabled={tooOldToHide}
            title={tooOldToHide ? m.timetable_layer_hide_past() : undefined}
            onclick={() => void hide()}
            data-layer-hide
          >
            <EyeOff size={14} />
            {m.timetable_layer_hide()}
          </Button>
        </div>
      {:else if ownId !== null}
        <Button
          variant="danger-outline"
          size="compact"
          onclick={() => void removeSlot()}
          data-layer-remove-slot
        >
          <Trash2 size={14} />
          {m.timetable_layer_slot_remove()}
        </Button>
      {:else}
        <p class="text-text-muted text-xs" data-layer-no-identity>
          {m.timetable_layer_no_identity()}
        </p>
      {/if}
    </div>
  {/if}
</div>
