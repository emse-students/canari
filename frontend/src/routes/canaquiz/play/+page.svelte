<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { beforeNavigate, goto, type BeforeNavigate } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import JoinFlow from '$lib/components/canaquiz/game/JoinFlow.svelte';
  import PhoneScreen from '$lib/components/canaquiz/game/PhoneScreen.svelte';
  import { GameSession } from '$lib/canaquiz/gameSession.svelte';
  import { joinAccess, joinGame, memberClient } from '$lib/canaquiz/gameApi';
  import { characterFor } from '$lib/canaquiz/gameCharacters';
  import { loadMyCharacter, saveMyCharacter } from '$lib/canaquiz/characterApi';
  import { DEFAULT_CHARACTER, type CanaquizCharacter } from '$lib/canaquiz/character';
  import type { AnswerBody } from '$lib/canaquiz/gameTypes';
  import { joinedGameUrl, leftGameUrl, rejoinableGameId } from '$lib/canaquiz/playUrl';
  import { m } from '$lib/paraglide/messages';
  import { appPathFromPathname, internalPath } from '$lib/utils/internalPath';
  import { gotoAppPath } from '$lib/navigation/gotoAppPath';
  import { unloadPromptAllowed } from '$lib/navigation/unloadPrompt';
  import { shouldConfirmLeave } from '$lib/canaquiz/leaveGuard';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { Log } from '$lib/utils/Log';
  import { GameScreenHold, gameNeedsScreen } from '$lib/canaquiz/gameScreenHold';
  import { screenAwakeHolder } from '$lib/mobile/screenAwake';

  let session = $state<GameSession | null>(null);
  let mine = $state<CanaquizCharacter>({ ...DEFAULT_CHARACTER });
  let busy = $state(false);
  let failure = $state<string | null>(null);
  /** True while the game named by the URL is read back: the code screen must not flash before it. */
  let resuming = $state(rejoinableGameId(page.url.searchParams) !== null);

  const game = $derived(session?.state ?? null);
  const character = $derived(game?.me ? characterFor(game.characters, game.me.playerId) : mine);

  onMount(async () => {
    Log.d('CANAQUIZ', 'member play page opened');
    const known = rejoinableGameId(page.url.searchParams);
    if (known) void resume(known);
    try {
      const saved = await loadMyCharacter();
      if (saved) mine = saved;
    } catch (err) {
      Log.w('CANAQUIZ', 'own character unreadable, the picker starts from the default', err);
    }
  });
  let left = false;
  // The device stays awake from the lobby to the last ranking: a dimmed projector or a locked phone drops out.
  const screenHold = new GameScreenHold(screenAwakeHolder('canaquiz'));
  const stopWatching = screenHold.watchVisibility();
  $effect(() => screenHold.sync(gameNeedsScreen(game)));
  onDestroy(() => {
    left = true;
    session?.close();
    stopWatching();
    screenHold.sync(false);
  });

  /** Writes the page's own address in place: no history entry, Back still leaves the game. */
  function showInUrl(path: string): void {
    void goto(resolve(internalPath(path)), { shallow: true, replace: true, state: page.state });
  }

  /** Comes back to the game a reload left; a refusal (not a player, game deleted) gives the code screen. */
  async function resume(gameId: string): Promise<void> {
    Log.i('CANAQUIZ', `coming back to game ${gameId.slice(0, 8)} after a reload`);
    const s = new GameSession(gameId, memberClient);
    session = s;
    await s.open();
    // The player left meanwhile: the address is another page's now, and not this one's to rewrite.
    if (left) return;
    resuming = false;
    if (!s.isRefused()) return;
    Log.i('CANAQUIZ', "the game of the URL is not this player's any more, back to the code");
    s.close();
    session = null;
    showInUrl(leftGameUrl(page.url));
  }

  /** The structural parent: where the arrow goes when Canari has no history to give (a QR link, a reload). */
  const BACK_TO = '/canaquiz';
  /** A confirmed way out: the ONE navigation it triggers passes the guard, then the flag is spent. */
  let leaveConfirmed = false;

  /** A player in a running game is asked before any way out (arrow, system back, link); a no is a no. */
  beforeNavigate((nav) => {
    if (leaveConfirmed) {
      leaveConfirmed = false;
      return;
    }
    // THE APP'S ONE LEAVE GATE: a passing computer's sign-out hop must never be held by a game.
    if (!unloadPromptAllowed()) return;
    if (!shouldConfirmLeave(game, nav, page.url.pathname)) return;
    nav.cancel();
    void confirmLeaving(nav);
  });

  async function confirmLeaving(nav: BeforeNavigate): Promise<void> {
    const leave = await showConfirm(m.canaquiz_game_leave_confirm(), {
      confirmLabel: m.canaquiz_game_leave_button(),
      cancelLabel: m.canaquiz_game_stay_button(),
      danger: true,
    });
    if (!leave || !nav.to) {
      Log.i(
        'CANAQUIZ',
        `the player stayed in the game, a ${nav.type} navigation to route ${nav.to?.route.id ?? 'none'} was dropped`
      );
      return;
    }
    Log.i('CANAQUIZ', 'the player confirmed leaving a running game');
    leaveConfirmed = true;
    try {
      if (nav.type === 'popstate' && nav.delta) history.go(nav.delta);
      else
        await gotoAppPath(
          appPathFromPathname(nav.to.url.pathname) + nav.to.url.search + nav.to.url.hash
        );
    } catch (err) {
      // The exit failed before any navigation spent the flag: the next way out must be asked again.
      leaveConfirmed = false;
      Log.w('CANAQUIZ', 'the confirmed exit failed, the player stays in the game', err);
    }
  }

  async function join(code: string, pseudonym: string): Promise<void> {
    const joined = await joinGame(code, pseudonym);
    // A session whose state never came (no network at the reload) is replaced, not left listening.
    session?.close();
    showInUrl(joinedGameUrl(page.url, joined.gameId));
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
  <PhoneScreen
    {game}
    {character}
    fetchedAt={session?.fetchedAt ?? 0}
    onAnswer={answer}
    {busy}
    backHref={BACK_TO}
  />
  {#if failure}<p class="fail" role="alert">{failure}</p>{:else if session?.offline}<p
      class="fail"
      role="status"
    >
      {m.canaquiz_game_offline()}
    </p>{/if}
{:else if !resuming}
  <JoinFlow
    initialCode={page.url.searchParams.get('code') ?? ''}
    character={mine}
    onCharacter={async (c) => {
      mine = await saveMyCharacter(c);
    }}
    onJoin={join}
    backHref={BACK_TO}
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
