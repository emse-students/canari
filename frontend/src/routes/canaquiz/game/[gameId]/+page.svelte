<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import Button from '$lib/components/ui/Button.svelte';
  import ProjectorScreen from '$lib/components/canaquiz/game/ProjectorScreen.svelte';
  import HostRoster from '$lib/components/canaquiz/game/HostRoster.svelte';
  import BrainstormGroups from '$lib/components/canaquiz/game/BrainstormGroups.svelte';
  import { GameSession } from '$lib/canaquiz/gameSession.svelte';
  import {
    editIdea,
    HostViewStaleError,
    endGame,
    memberClient,
    nextGame,
    removePlayer,
    setNameHidden,
    hideTypedText,
    setJoinsOpen,
    startGame,
  } from '$lib/canaquiz/gameApi';
  import { hostNext, joinTarget } from '$lib/canaquiz/gameView';
  import { endThenLeave } from '$lib/canaquiz/hostStop';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { GameScreenHold, gameNeedsScreen } from '$lib/canaquiz/gameScreenHold';
  import { screenAwakeHolder } from '$lib/mobile/screenAwake';

  const gameId = $derived(page.params.gameId ?? '');
  const quizTitle = $derived(page.url.searchParams.get('t') || m.canaquiz_title());

  let session = $state<GameSession | null>(null);
  let qrSvg = $state('');
  let failure = $state<string | null>(null);
  let busy = $state(false);

  const game = $derived(session?.state ?? null);
  const joinHost = $derived(game?.code ? joinTarget(game.code).host : '');
  const next = $derived(game ? hostNext(game) : null);

  onMount(async () => {
    Log.d('CANAQUIZ', 'host screen opened');
    const s = new GameSession(gameId, memberClient);
    session = s;
    await s.open();
  });
  // The device stays awake from the lobby to the last ranking: a dimmed projector or a locked phone drops out.
  const screenHold = new GameScreenHold(screenAwakeHolder('canaquiz'));
  const stopWatching = screenHold.watchVisibility();
  $effect(() => screenHold.sync(gameNeedsScreen(game)));
  onDestroy(() => {
    session?.close();
    stopWatching();
    screenHold.sync(false);
  });

  $effect(() => {
    const code = game?.code;
    if (!code || qrSvg) return;
    const url = joinTarget(code).url;
    void import('qrcode')
      .then((qr) => qr.toString(url, { type: 'svg', margin: 0 }))
      .then((svg) => (qrSvg = svg))
      .catch((err) =>
        Log.w('CANAQUIZ', 'join QR could not be drawn, the code is still shown', err)
      );
  });

  /** Runs one host command; true only when the server accepted it (a refusal or a busy bar is false). */
  async function command(
    run: () => Promise<void>,
    failureText: string = m.canaquiz_game_host_failed()
  ): Promise<boolean> {
    if (busy) return false;
    busy = true;
    failure = null;
    try {
      await run();
      await session?.refresh('host command');
      return true;
    } catch (err) {
      if (err instanceof HostViewStaleError) {
        // The game moved on by itself (a timer) before the tap: no failure to announce, the fresh state
        // is the answer, and the host decides again from what it now shows.
        Log.i('CANAQUIZ', 'host command was stale, showing the current state', err);
        await session?.refresh('host command stale');
        return false;
      }
      Log.w('CANAQUIZ', 'host command refused', err);
      failure = failureText;
      await session?.refresh('host command failed');
      return false;
    } finally {
      busy = false;
    }
  }

  function advance(): Promise<boolean> {
    if (!game || !next) return Promise.resolve(false);
    const s = game;
    return command(() => (s.status === 'lobby' ? startGame(gameId) : nextGame(gameId, next.from)));
  }

  function kick(playerId: string): Promise<boolean> {
    return command(() => removePlayer(gameId, playerId), m.canaquiz_game_kick_failed());
  }

  /** Mid-game removal (the lobby taps the avatar instead): a confirm first, the server refuses only a finished game. */
  async function kickAsked(playerId: string, name: string): Promise<void> {
    Log.d('CANAQUIZ', 'host confirms a mid-game removal');
    if (!(await showConfirm(m.canaquiz_game_kick_confirm({ name }), { danger: true }))) return;
    await kick(playerId);
  }

  function hideName(playerId: string, hidden: boolean): Promise<boolean> {
    return command(() => setNameHidden(gameId, playerId, hidden), m.canaquiz_game_hide_failed());
  }

  function hideText(text: string): Promise<boolean> {
    const index = game?.index ?? -1;
    return command(() => hideTypedText(gameId, index, text), m.canaquiz_game_hide_failed());
  }

  /** Group step of a brainstorm: moves an idea to another group (null: a group of its own). */
  function moveIdea(ideaId: string, groupId: number | null): Promise<boolean> {
    return command(() => editIdea(gameId, ideaId, { groupId }), m.canaquiz_game_hide_failed());
  }

  /** Group step of a brainstorm: hides an idea from the vote and the results, or shows it again. */
  function hideIdea(ideaId: string, hidden: boolean): Promise<boolean> {
    return command(() => editIdea(gameId, ideaId, { hidden }), m.canaquiz_game_hide_failed());
  }

  async function stop(): Promise<void> {
    if (!(await showConfirm(m.canaquiz_game_host_stop_confirm(), { danger: true }))) return;
    // A refused end leaves the host on the screen of a game still running: leaving would orphan it.
    await endThenLeave(
      () => command(() => endGame(gameId)),
      () => goto(resolve('/canaquiz'))
    );
  }

  const label = $derived(
    next?.label === 'start'
      ? m.canaquiz_game_host_start()
      : next?.label === 'reveal'
        ? m.canaquiz_game_host_reveal()
        : next?.label === 'ranking'
          ? m.canaquiz_game_host_ranking()
          : next?.label === 'group'
            ? m.canaquiz_brainstorm_host_group()
            : next?.label === 'vote'
              ? m.canaquiz_brainstorm_host_vote()
              : next?.label === 'finish'
                ? game?.status === 'ranking'
                  ? m.canaquiz_game_host_finish()
                  : m.canaquiz_game_host_continue()
                : m.canaquiz_game_host_next()
  );
</script>

<div class="host">
  {#if game && session}
    <div class="stage">
      <ProjectorScreen
        {game}
        {quizTitle}
        fetchedAt={session.fetchedAt}
        {joinHost}
        {qrSvg}
        onRemove={(id) => kick(id)}
        onHideName={hideName}
        onHideText={hideText}
      />
    </div>
    {#if game.status === 'question' && game.brainstorm?.phase === 'group' && game.brainstorm.groups}
      <BrainstormGroups
        groups={game.brainstorm.groups}
        disabled={busy}
        onMove={moveIdea}
        onHide={hideIdea}
      />
    {/if}
    {#if game.status !== 'lobby' && game.status !== 'finished'}
      <HostRoster players={game.lobbyPlayers ?? []} disabled={busy} onRemove={kickAsked} />
    {/if}
    <div class="bar">
      {#if failure}<span role="alert">{failure}</span>{/if}
      {#if session.offline}<span role="status">{m.canaquiz_game_offline()}</span>{/if}
      {#if game.status === 'lobby'}
        <Button
          variant="secondary"
          disabled={busy}
          onclick={() => command(() => setJoinsOpen(gameId, game.access.joinsClosed))}
        >
          {game.access.joinsClosed
            ? m.canaquiz_game_host_open_joins()
            : m.canaquiz_game_host_close_joins()}
        </Button>
      {/if}
      {#if game.status !== 'finished'}
        <Button disabled={busy} onclick={advance}>{label}</Button>
        <Button variant="secondary" disabled={busy} onclick={stop}>
          {m.canaquiz_game_host_stop()}
        </Button>
      {:else}
        <Button
          variant="secondary"
          onclick={() => goto(resolve('/canaquiz/game/[gameId]/results', { gameId }))}
        >
          {m.canaquiz_results_open()}
        </Button>
        <Button onclick={() => goto(resolve('/canaquiz'))}>
          {m.canaquiz_game_host_continue()}
        </Button>
      {/if}
    </div>
  {:else if session?.failed}
    <p class="msg">{m.canaquiz_game_load_failed()}</p>
    <Button onclick={() => session?.refresh('retry')}>{m.canaquiz_game_retry()}</Button>
  {:else}
    <p class="msg">{m.canaquiz_game_loading()}</p>
  {/if}
</div>

<style>
  /*
   * THE PAGE IS ITS OWN SCROLL CONTAINER: a full-screen place (/canaquiz/game) makes the shell's
   * scroll wrapper overflow:hidden, so nothing above this box scrolls. Read on a phone (2027-01-01):
   * the brainstorm group step's buttons sat below the fold and a swipe did nothing. The shell also
   * gives back its status-bar padding there, so the insets are this page's to pay.
   * `safe center` centres a short page and keeps a long one reachable from its top.
   */
  .host {
    height: 100dvh;
    overflow-y: auto;
    overscroll-behavior: contain;
    touch-action: pan-y;
    background: var(--cq-desk);
    color: var(--cq-on-desk);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: safe center;
    gap: 0.8rem;
    padding: calc(0.8rem + var(--safe-area-inset-top, 0px))
      calc(0.8rem + var(--safe-area-inset-right, 0px))
      calc(0.8rem + var(--safe-area-inset-bottom, 0px))
      calc(0.8rem + var(--safe-area-inset-left, 0px));
  }
  .host > * {
    flex-shrink: 0;
  }
  /* The 16:9 box always fits the viewport (letterboxed): the host bar below it needs ~4.5rem. */
  .stage {
    width: min(100%, calc((100dvh - 4.5rem) * 16 / 9));
  }
  /* Wraps, and a notice takes a full row of its own: an error line never squeezes or pushes a button off. */
  .bar {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 0.6rem;
    align-items: center;
    max-width: 100%;
  }
  .bar > [role='alert'],
  .bar > [role='status'] {
    flex: 1 0 100%;
    text-align: center;
    overflow-wrap: anywhere;
  }
  .msg {
    font-family: var(--font-display);
  }
</style>
