<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Card from '$lib/components/ui/Card.svelte';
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
    <fieldset class="flex flex-col gap-2">
      <legend class="mb-2 font-semibold">{m.canaquiz_game_launch_mode()}</legend>
      {#each modes as opt (opt.id)}
        <label class="flex items-center gap-2">
          <input type="radio" name="mode" value={opt.id} bind:group={mode} />
          {opt.label()}
        </label>
      {/each}
    </fieldset>
    <label class="mt-4 flex flex-col gap-1">
      <span class="flex items-center gap-2 font-semibold">
        <input type="checkbox" bind:checked={guestsAllowed} />
        {m.canaquiz_game_launch_guests()}
      </span>
      <span class="text-text-muted text-sm">{m.canaquiz_game_launch_guests_hint()}</span>
    </label>
    <label class="mt-4 flex flex-col gap-1">
      <span class="flex items-center gap-2 font-semibold">
        <input type="checkbox" bind:checked={pseudonyms} />
        {m.canaquiz_game_launch_pseudonyms()}
      </span>
      <span class="text-text-muted text-sm">{m.canaquiz_game_launch_pseudonyms_hint()}</span>
    </label>
    {#if failure}<p class="text-red-err mt-4" role="alert">{failure}</p>{/if}
    <div class="mt-5">
      <Button onclick={create} disabled={busy}>{m.canaquiz_game_launch_create()}</Button>
    </div>
  </Card>
</PageContainer>
