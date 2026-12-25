<script lang="ts">
  /**
   * "AJOUTER UN CRENEAU": an own slot, private to the member (owner, 2026-12-19). A title, a day, and
   * either a start and an end or the whole day. The slot is kept in the personal layer (sealed on the
   * device, synced through "Mes notes"); it is never sent to a school link.
   */
  import { m } from '$lib/paraglide/messages';
  import Modal from '$lib/components/shared/Modal.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import DateTimeField from '$lib/components/ui/DateTimeField.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { MAX_SLOT_TITLE } from '$lib/timetable/personalLayer';
  import { addOwnSlot } from '$lib/timetable/personalLayerStore.svelte';
  import { layerErrorText } from '$lib/timetable/layerErrorText';
  import { ageEdgeDay, ageEdgeLocal } from '$lib/timetable/personalLayerSync';
  import { slotFromForm } from '$lib/timetable/slotForm';
  import { Log } from '$lib/utils/Log';

  interface Props {
    open: boolean;
    /** The day the form starts on (the one the Calendrier shows). */
    day: Date;
    onClose: () => void;
  }

  let { open, day, onClose }: Props = $props();

  const pad = (n: number) => String(n).padStart(2, '0');
  const dayText = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  let title = $state('');
  let allDay = $state(false);
  let start = $state('');
  let end = $state('');
  let startDay = $state('');
  /** The earliest day an own slot may start on: the age-out edge (earlier ones are refused, `past`). */
  const minDay = ageEdgeDay();
  const minStart = ageEdgeLocal();
  let error = $state('');
  let saving = $state(false);

  // Every opening starts from the day on screen, 14:00 - 15:00.
  $effect(() => {
    if (!open) return;
    title = '';
    allDay = false;
    error = '';
    startDay = dayText(day);
    start = `${dayText(day)}T14:00`;
    end = `${dayText(day)}T15:00`;
  });

  async function save(): Promise<void> {
    error = '';
    const built = slotFromForm({ title, allDay, start, end, day: startDay });
    if (!built.ok) {
      error = built.reason === 'end' ? m.timetable_slot_error_end() : layerErrorText('invalid');
      return;
    }
    saving = true;
    try {
      const out = await addOwnSlot(built.slot);
      if (!out.ok) {
        Log.w('timetable', `own slot not kept: ${out.reason}`);
        error = layerErrorText(out.reason);
        return;
      }
      onClose();
    } finally {
      saving = false;
    }
  }
</script>

<Modal variant="form" {open} title={m.timetable_add_slot()} {onClose}>
  <form
    id="timetable-slot-form"
    class="space-y-3 p-1"
    onsubmit={(e) => {
      e.preventDefault();
      void save();
    }}
    data-slot-form
  >
    <Input label={m.timetable_slot_title()} bind:value={title} maxlength={MAX_SLOT_TITLE} />
    <Toggle label={m.timetable_all_day()} bind:checked={allDay} />
    {#if allDay}
      <DateTimeField
        dateOnly
        label={m.timetable_slot_date()}
        min={minDay}
        value={startDay}
        onValueChange={(v) => (startDay = v)}
      />
    {:else}
      <DateTimeField
        label={m.timetable_slot_start()}
        min={minStart}
        value={start}
        onValueChange={(v) => (start = v)}
      />
      <DateTimeField
        label={m.timetable_slot_end()}
        value={end}
        min={start}
        onValueChange={(v) => (end = v)}
      />
    {/if}
    {#if error}<p class="text-red-err text-sm" role="alert" data-slot-error>{error}</p>{/if}
  </form>
  {#snippet footer()}
    <Button
      type="submit"
      form="timetable-slot-form"
      disabled={saving || !title.trim()}
      data-slot-save
    >
      {m.timetable_slot_save()}
    </Button>
  {/snippet}
</Modal>
