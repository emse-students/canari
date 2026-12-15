<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Card from '$lib/components/ui/Card.svelte';
  import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { createGame } from '$lib/canaquiz/gameApi';
  import type { GameMode } from '$lib/canaquiz/gameTypes';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';

  const quizId = $derived(page.params.id ?? '');
  const title = $derived(page.url.searchParams.get('t') ?? '');

  let mode = $state<GameMode>('projector_phones');
  let guestsAllowed = $state(false);
  let pseudonyms = $state(false);
  let busy = $state(false);
  let failure = $state<string | null>(null);

  const modes: Array<{ id: GameMode; label: () => string }> = [
    { id: 'projector', label: () => m.canaquiz_game_mode_proj() },
    { id: 'projector_phones', label: () => m.canaquiz_game_mode_both() },
    { id: 'phones', label: () => m.canaquiz_game_mode_phones() },
  ];

  async function create(): Promise<void> {
    if (busy) return;
    Log.d('CANAQUIZ', `launch: opening a ${mode} game`);
    busy = true;
    failure = null;
    try {
      const game = await createGame(quizId, { mode, guestsAllowed, pseudonyms });
      await goto(
        `${resolve('/canaquiz/game/[gameId]', { gameId: game.gameId })}?t=${encodeURIComponent(title)}`
      );
    } catch (err) {
      Log.w('CANAQUIZ', 'launch refused', err);
      failure = m.canaquiz_game_launch_failed();
    } finally {
      busy = false;
    }
  }
</script>

<PageContainer>
  <PageHeader
    title={m.canaquiz_game_launch_title()}
    subtitle={title}
    backHref="/canaquiz"
    backLabel={m.canaquiz_back_to_list()}
  />
  <Card>
    <p class="mb-2 font-semibold">{m.canaquiz_game_launch_mode()}</p>
    <SegmentedControl
      items={modes.map((opt) => ({ key: opt.id, label: opt.label() }))}
      value={mode}
      onSelect={(key) => (mode = key)}
      label={m.canaquiz_game_launch_mode()}
    />
    <div class="mt-4">
      <Toggle
        bind:checked={guestsAllowed}
        label={m.canaquiz_game_launch_guests()}
        hint={m.canaquiz_game_launch_guests_hint()}
      />
    </div>
    <div class="mt-4">
      <Toggle
        bind:checked={pseudonyms}
        label={m.canaquiz_game_launch_pseudonyms()}
        hint={m.canaquiz_game_launch_pseudonyms_hint()}
      />
    </div>
    {#if failure}<p class="text-red-err mt-4" role="alert">{failure}</p>{/if}
    <div class="mt-5">
      <Button onclick={create} disabled={busy}>{m.canaquiz_game_launch_create()}</Button>
    </div>
  </Card>
</PageContainer>
