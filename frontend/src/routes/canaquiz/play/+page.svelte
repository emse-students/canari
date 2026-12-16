<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { page } from '$app/state';
  import JoinFlow from '$lib/components/canaquiz/game/JoinFlow.svelte';
  import PhoneScreen from '$lib/components/canaquiz/game/PhoneScreen.svelte';
  import { GameSession } from '$lib/canaquiz/gameSession.svelte';
  import { joinAccess, joinGame, memberClient } from '$lib/canaquiz/gameApi';
  import { characterFor } from '$lib/canaquiz/gameCharacters';
  import { loadMyCharacter, saveMyCharacter } from '$lib/canaquiz/characterApi';
  import { DEFAULT_CHARACTER, type CanaquizCharacter } from '$lib/canaquiz/character';
  import type { AnswerBody } from '$lib/canaquiz/gameTypes';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';

  let session = $state<GameSession | null>(null);
  let mine = $state<CanaquizCharacter>({ ...DEFAULT_CHARACTER });
  let busy = $state(false);
  let failure = $state<string | null>(null);

  const game = $derived(session?.state ?? null);
  const character = $derived(game?.me ? characterFor(game.characters, game.me.playerId) : mine);

  onMount(async () => {
    Log.d('CANAQUIZ', 'member play page opened');
    try {
      const saved = await loadMyCharacter();
      if (saved) mine = saved;
    } catch (err) {
      Log.w('CANAQUIZ', 'own character unreadable, the picker starts from the default', err);
    }
  });
  onDestroy(() => session?.close());

  async function join(code: string, pseudonym: string): Promise<void> {
    const joined = await joinGame(code, pseudonym);
    const s = new GameSession(joined.gameId, memberClient);
    session = s;
    await s.open();
  }

  async function answer(body: AnswerBody): Promise<void> {
    if (!game) return;
    busy = true;
    failure = null;
    try {
      await memberClient.answer(game.gameId, game.index, body);
      await session?.refresh('answer');
    } catch (err) {
      Log.w('CANAQUIZ', 'answer refused', err);
      failure = m.canaquiz_game_answer_failed();
      await session?.refresh('answer failed');
    } finally {
      busy = false;
    }
  }
</script>

{#if game}
  <PhoneScreen {game} {character} fetchedAt={session?.fetchedAt ?? 0} onAnswer={answer} {busy} />
  {#if failure}<p class="fail" role="alert">{failure}</p>{/if}
{:else}
  <JoinFlow
    initialCode={page.url.searchParams.get('code') ?? ''}
    character={mine}
    onCharacter={async (c) => {
      mine = await saveMyCharacter(c);
    }}
    onJoin={join}
    needsPseudonym={async (code) => (await joinAccess(code)).pseudonyms}
  />
{/if}

<style>
  .fail {
    position: fixed;
    bottom: 1rem;
    left: 50%;
    transform: translateX(-50%);
    padding: 0.5rem 1rem;
    border-radius: 999px;
    background: var(--cq-bad);
    color: var(--cq-white);
    font-weight: 700;
  }
</style>
