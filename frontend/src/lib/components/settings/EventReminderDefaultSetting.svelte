<script lang="ts">
  /**
   * "Rappel des evenements" (owner, 2026-12-24, charter principle 3): the delay a NEW participation
   * starts with. No row is none - a reminder is never on until the person chose it - and each event
   * keeps its own choice, changed on its page. Shows the SERVER's answer, redrawn from each write.
   */
  import { onMount } from 'svelte';
  import { BellRing } from '@lucide/svelte';
  import Picker from '$lib/components/ui/Picker.svelte';
  import {
    eventReminderFromValue,
    eventReminderOptions,
    getReminderDefault,
    setReminderDefault,
  } from '$lib/calendar/eventParticipation';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  let minutes = $state<number | null | undefined>(undefined);
  let saving = $state(false);

  onMount(() => {
    getReminderDefault()
      .then((s) => (minutes = s.reminderMinutes))
      .catch((e: unknown) => Log.i('EventReminderDefaultSetting', `read failed: ${String(e)}`));
  });

  async function save(value: string) {
    if (saving) return;
    const wanted = eventReminderFromValue(value);
    const before = minutes;
    saving = true;
    minutes = wanted;
    try {
      const saved = await setReminderDefault(wanted);
      minutes = saved.reminderMinutes;
      Log.i('EventReminderDefaultSetting', `saved ${String(saved.reminderMinutes)}`);
    } catch (e: unknown) {
      Log.i('EventReminderDefaultSetting', `save failed: ${String(e)}`);
      minutes = before;
      showToast(m.settings_event_reminder_error(), 'error');
    } finally {
      saving = false;
    }
  }
</script>

{#if minutes !== undefined}
  <div data-event-reminder-default class="space-y-1">
    <p class="text-text-main flex items-center gap-2 text-sm font-semibold">
      <BellRing size={16} class="shrink-0" />
      {m.settings_event_reminder_label()}
    </p>
    <Picker
      id="settings-event-reminder-default"
      label={m.settings_event_reminder_label()}
      value={minutes === null ? 'none' : String(minutes)}
      options={eventReminderOptions()}
      disabled={saving}
      onValueChange={(v) => void save(v)}
      variant="field"
    />
    <p class="text-text-muted text-xs">{m.settings_event_reminder_hint()}</p>
  </div>
{/if}
