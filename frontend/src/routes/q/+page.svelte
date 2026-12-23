<script lang="ts">
  import { onDestroy } from 'svelte';
  import { page } from '$app/state';
  import JoinFlow from '$lib/components/canaquiz/game/JoinFlow.svelte';
  import PhoneScreen from '$lib/components/canaquiz/game/PhoneScreen.svelte';
  import { GameSession } from '$lib/canaquiz/gameSession.svelte';
  import { guestClient, joinGameAsGuest } from '$lib/canaquiz/gameApi';
  import { characterFor } from '$lib/canaquiz/gameCharacters';
  import { DEFAULT_CHARACTER, type CanaquizCharacter } from '$lib/canaquiz/character';
  import type { AnswerBody } from '$lib/canaquiz/gameTypes';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { GameScreenHold, gameNeedsScreen } from '$lib/canaquiz/gameScreenHold';
  import { screenAwakeHolder } from '$lib/mobile/screenAwake';

  /**
   * THE GUEST'S PHONE PAGE: a signed-out player opens the QR link, types a pseudonym and plays. The
   * token `join` hands back lives in this page's memory only (never a URL, never storage): a reload
   * is a new join, by design (docs/wiki/frontend/modules/canaquiz.md, "The game screens").
   */
  let session = $state<GameSession | null>(null);
  let client: ReturnType<typeof guestClient> | null = null;
  let busy = $state(false);
  let failure = $state<string | null>(null);

  const game = $derived(session?.state ?? null);
  const character = $derived(
    game?.me ? characterFor(game.characters, game.me.playerId) : { ...DEFAULT_CHARACTER }
  );

  // The device stays awake from the lobby to the last ranking: a dimmed projector or a locked phone drops out.
  const screenHold = new GameScreenHold(screenAwakeHolder('canaquiz'));
  const stopWatching = screenHold.watchVisibility();
  $effect(() => screenHold.sync(gameNeedsScreen(game)));
  onDestroy(() => {
    session?.close();
    stopWatching();
    screenHold.sync(false);
  });

  async function join(code: string, pseudonym: string, picked: CanaquizCharacter): Promise<void> {
    const joined = await joinGameAsGuest(code, pseudonym, picked);
    if (!joined.token) throw new Error(m.canaquiz_game_join_failed());
    client = guestClient(joined.token);
    const s = new GameSession(joined.gameId, client, joined.token);
    session = s;
    await s.open();
  }

  async function answer(body: AnswerBody): Promise<void> {
    if (!game || !client) return;
    busy = true;
    failure = null;
    try {
      await client.answer(game.gameId, game.index, body);
      await session?.refresh('answer');
    } catch (err) {
      Log.w('CANAQUIZ', 'guest answer refused', err);
      failure = m.canaquiz_game_answer_failed();
      await session?.refresh('answer failed');
    } finally {
      busy = false;
    }
  }
</script>

{#if game}
  <PhoneScreen {game} {character} fetchedAt={session?.fetchedAt ?? 0} onAnswer={answer} {busy} />
  {#if failure}<p class="fail" role="alert">{failure}</p>{:else if session?.offline}<p
      class="fail"
      role="status"
    >
      {m.canaquiz_game_offline()}
    </p>{/if}
{:else}
  <JoinFlow initialCode={page.url.searchParams.get('code') ?? ''} onJoin={join} />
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
