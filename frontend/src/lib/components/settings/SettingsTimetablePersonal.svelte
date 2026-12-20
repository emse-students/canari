<script lang="ts">
  /**
   * THE PERSONAL LAYER'S SETTINGS (owner, 2026-12-19): "Cours masques", to show a hidden session again,
   * and one colour per subject over the automatic one (`subjectColor`'s `overrides`). Both read and
   * write `personalLayerStore`; nothing here reaches a server (the layer is sealed on the device and
   * synced through "Mes notes").
   */
  import { onMount } from 'svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import { layerErrorText } from '$lib/timetable/layerErrorText';
  import {
    attachPersonalLayer,
    colourOverrides,
    hiddenSessions,
    setSubjectColour,
    showSession,
  } from '$lib/timetable/personalLayerStore.svelte';
  import { SUBJECT_PALETTE_SIZE } from '$lib/timetable/subjectColor';
  import { subjectRows } from '$lib/timetable/subjectList';
  import { timetableRead } from '$lib/timetable/timetableStore.svelte';
  import { intlLocale } from '$lib/utils/intlLocale';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';

  const hidden = $derived(hiddenSessions());
  const overrides = $derived(colourOverrides());
  const subjects = $derived(
    subjectRows((timetableRead()?.links ?? []).flatMap((l) => l.events.map((e) => e.title)))
  );
  const slots = Array.from({ length: SUBJECT_PALETTE_SIZE }, (_, i) => i + 1);

  onMount(() => {
    Log.d('SETTINGS', 'timetable personal layer opened');
    void attachPersonalLayer();
  });

  function dayLabel(iso: string): string {
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? ''
      : new Intl.DateTimeFormat(intlLocale(), { dateStyle: 'medium' }).format(d);
  }

  async function show(id: string): Promise<void> {
    const out = await showSession(id);
    if (!out.ok) showToast(layerErrorText(out.reason), 'error');
  }

  async function colour(key: string, slot: number | null): Promise<void> {
    const out = await setSubjectColour(key, slot);
    if (!out.ok) showToast(layerErrorText(out.reason), 'error');
  }
</script>

<div class="border-cn-border bg-cn-surface space-y-3 rounded-2xl border p-3" data-hidden-lessons>
  <h3 class="text-text-main text-base font-bold">{m.timetable_hidden_heading()}</h3>
  {#if hidden.length === 0}
    <p class="text-text-muted text-sm" data-hidden-empty>{m.timetable_hidden_empty()}</p>
  {:else}
    <ul class="divide-cn-border divide-y">
      {#each hidden as h (h.id)}
        <li class="flex items-center gap-2 py-2" data-hidden-row>
          <span class="text-text-main min-w-0 flex-1 truncate text-sm">
            {h.title ?? m.timetable_hidden_untitled({ date: dayLabel(h.at) })}
            {#if h.title}<span class="text-text-muted text-xs"> · {dayLabel(h.at)}</span>{/if}
          </span>
          <Button
            variant="secondary"
            size="compact"
            onclick={() => void show(h.id)}
            data-show-hidden
          >
            {m.timetable_hidden_show()}
          </Button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<div class="border-cn-border bg-cn-surface space-y-3 rounded-2xl border p-3" data-subject-colours>
  <h3 class="text-text-main text-base font-bold">{m.timetable_colours_heading()}</h3>
  <p class="text-text-muted text-xs">{m.timetable_colours_hint()}</p>
  {#if subjects.length === 0}
    <p class="text-text-muted text-sm" data-colours-empty>{m.timetable_colours_empty()}</p>
  {:else}
    {#each subjects as s (s.key)}
      <div class="space-y-1.5" data-subject-row={s.key}>
        <p class="text-text-main truncate text-sm font-semibold">{s.label}</p>
        <div
          class="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label={m.timetable_colours_group({ subject: s.label })}
        >
          <Button
            variant={overrides[s.key] === undefined ? 'secondary' : 'ghost'}
            size="compact"
            aria-pressed={overrides[s.key] === undefined}
            onclick={() => void colour(s.key, null)}
            data-colour-auto
          >
            {m.timetable_colours_auto()}
          </Button>
          {#each slots as slot (slot)}
            <Button
              variant="bare"
              class="h-6 w-6 rounded-full {overrides[s.key] === slot
                ? 'ring-text-main ring-2 ring-offset-2'
                : ''}"
              style="background:var(--color-subject-{slot})"
              aria-label={m.timetable_colours_option({ n: slot, subject: s.label })}
              aria-pressed={overrides[s.key] === slot}
              onclick={() => void colour(s.key, slot)}
              data-colour-slot={slot}
            ></Button>
          {/each}
        </div>
      </div>
    {/each}
  {/if}
</div>

<p class="text-text-muted text-xs" data-layer-privacy>{m.timetable_layer_privacy()}</p>
