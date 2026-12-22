<script lang="ts">
  import { onMount } from 'svelte';
  import { ChevronLeft, ChevronRight, Dices } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';
  import {
    CHARACTER_SLOTS,
    characterOptionName,
    DEFAULT_CHARACTER,
    randomCharacter,
    stepCharacter,
    type CanaquizCharacter,
    type CharacterMood,
  } from '$lib/canaquiz/character';
  import { loadMyCharacter, saveMyCharacter } from '$lib/canaquiz/characterApi';
  import { slotsDrawn } from '$lib/canaquiz/characterArt';
  import CanaCharacter from './CanaCharacter.svelte';

  /** Called with the saved spec once the server has stored it on the account. */
  let { onsaved }: { onsaved?: (character: CanaquizCharacter) => void } = $props();

  let character = $state<CanaquizCharacter>({ ...DEFAULT_CHARACTER });
  let mood = $state<CharacterMood>('happy');
  let saving = $state(false);
  /** A row that would change nothing for the choices made so far is not offered (its value is kept). */
  const rows = $derived(slotsDrawn(CHARACTER_SLOTS, character));

  onMount(async () => {
    Log.d('CANAQUIZ', 'character picker opened');
    try {
      const mine = await loadMyCharacter();
      if (mine) character = mine;
    } catch (err) {
      Log.w('CANAQUIZ', `character load failed: ${String(err)}`);
      showToast(m.canaquiz_char_load_error());
    }
  });

  function step(field: (typeof CHARACTER_SLOTS)[number]['field'], delta: 1 | -1) {
    character = stepCharacter(character, field, delta);
  }

  function shuffle() {
    Log.d('CANAQUIZ', 'character shuffled');
    character = randomCharacter();
    mood = 'joy';
  }

  async function save() {
    saving = true;
    try {
      const stored = await saveMyCharacter(character);
      character = stored;
      showToast(m.canaquiz_char_saved());
      onsaved?.(stored);
    } catch (err) {
      Log.w('CANAQUIZ', `character save failed: ${String(err)}`);
      showToast(m.canaquiz_char_save_error());
    } finally {
      saving = false;
    }
  }
</script>

<div class="flex flex-col items-center gap-4">
  <div class="bg-cn-surface flex w-full justify-center rounded-xl py-4">
    <CanaCharacter {character} {mood} size={176} />
  </div>

  <ul class="flex w-full flex-col gap-2">
    {#each rows as slot (slot.field)}
      <li class="flex items-center justify-between gap-2">
        <Button
          variant="soft"
          icon
          size="compact"
          aria-label={m.canaquiz_char_prev({ slot: slot.label() })}
          onclick={() => step(slot.field, -1)}
        >
          <ChevronLeft size={16} />
        </Button>
        <div class="min-w-0 flex-1 text-center">
          <p class="text-text-muted text-xs">{slot.label()}</p>
          <p class="truncate font-semibold">{characterOptionName(slot, character)}</p>
        </div>
        <Button
          variant="soft"
          icon
          size="compact"
          aria-label={m.canaquiz_char_next({ slot: slot.label() })}
          onclick={() => step(slot.field, 1)}
        >
          <ChevronRight size={16} />
        </Button>
      </li>
    {/each}
  </ul>

  <div class="flex w-full gap-2">
    <Button variant="soft" onclick={shuffle}>
      <Dices size={16} />
      {m.canaquiz_char_random()}
    </Button>
    <Button onclick={save} disabled={saving}>{m.canaquiz_char_save()}</Button>
  </div>
</div>
