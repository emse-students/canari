<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { ArrowLeft, Pause, Play, RotateCcw } from '@lucide/svelte';
  import { resolve } from '$app/paths';
  import Button from '$lib/components/ui/Button.svelte';
  import MinesweeperCell from '$lib/components/settings/MinesweeperCell.svelte';
  import { fetchMinesweeperReplay, formatDurationMs } from '$lib/minesweeper/api';
  import type { MinesweeperReplayData } from '$lib/minesweeper/api';
  import { EMPTY_CELL_VIEWS, syncCellViews } from '$lib/minesweeper/cellViews';
  import { createReplay, type Replay } from '$lib/minesweeper/replay';
  import { animationFactor, animationMs, loadMinesweeperSettings } from '$lib/minesweeper/settings';
  import { MinesweeperViewport, VIEW_TRANSITION_BASE_MS } from '$lib/minesweeper/viewport.svelte';
  import { m } from '$lib/paraglide/messages';
  import { refusalStatus } from '$lib/utils/apiRefusal';
  import { sideSafePadding } from '$lib/utils/sideSafeArea';
  import { Log } from '$lib/utils/Log';

  /**
   * THE REPLAY of one won ranked game (owner, 2026-11-17; open to every member, 2026-11-18): the board
   * is regenerated from the stored seed and the timed moves are played back at their own pace - or
   * faster - so anyone can see how a record was played, and a moderator can judge whether a hand did
   * it. Opened from a row of the Games ranking. docs/wiki/frontend/modules/minesweeper.md, "The replay".
   *
   * The screen is the board: a full-screen place (`/games/replay/[id]`, no shell chrome), the whole grid
   * fitted to the space it is given and then ZOOMABLE AND PANNABLE exactly like the game (the SAME
   * `MinesweeperViewport`: pinch, wheel, drag, flick, double-tap; owner, 2026-12-01), the controls in one bar
   * under it. A SPECTATOR: no handler of this screen reaches a cell, so no input can play a move. It pads
   * itself by the safe area, as the shell gives that padding back.
   */
  interface Props {
    /** The score to replay. */
    scoreId: string;
  }

  let { scoreId }: Props = $props();

  /** Room kept around the board in the stage: a little breathing space, no floating controls here. */
  const VIEW_INSETS = { top: 8, right: 8, bottom: 8, left: 8 };

  /** Playback speeds offered: a real game is often a minute or more. */
  const SPEEDS = [1, 2, 4, 8] as const;
  type Speed = (typeof SPEEDS)[number];

  type Phase = 'loading' | 'ready' | 'missing' | 'failed';

  let phase = $state<Phase>('loading');
  let data = $state.raw<MinesweeperReplayData | null>(null);
  /** The engine's replay: its board mutates in place, so it stays out of the reactive graph. */
  let replay: Replay | null = null;
  let views = $state.raw(EMPTY_CELL_VIEWS);
  /** How many moves the board shows, and where the clock stands. */
  let shown = $state(0);
  let positionMs = $state(0);
  let playing = $state(false);
  let speed = $state<Speed>(1);
  /** The device's settings, read ONCE: the animation speed and the double-tap zoom are the game's own. */
  const deviceSettings = loadMinesweeperSettings();
  const animFactor = animationFactor(deviceSettings.animations);
  const transitionMs = animationMs(VIEW_TRANSITION_BASE_MS, deviceSettings.animations);
  /** The game's own zoom and pan, over the same grid geometry (28/32 px cells, 1 px gap) the game draws. */
  const vp = new MinesweeperViewport({
    insets: VIEW_INSETS,
    transitionMs: () => transitionMs,
    onViewGesture: (kind) => Log.d('games', `replay view gesture ${kind} score=${scoreId}`),
  });

  const lastMove = $derived(data && shown > 0 ? data.moves[shown - 1] : null);
  /** Where the game ends: its last move. */
  const lengthMs = $derived(data ? (data.moves[data.moves.length - 1]?.t ?? 0) : 0);
  const markedCell = $derived(
    lastMove && data ? lastMove.y * data.config.width + lastMove.x : null
  );
  const atEnd = $derived(positionMs >= lengthMs);

  /** Keeps the fit current when the stage changes (rotation, window resize); a view the viewer moved is only kept in bounds. */
  $effect(() => {
    const el = vp.viewportEl;
    if (!el || !data || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => vp.refit());
    observer.observe(el);
    return () => observer.disconnect();
  });

  /** A tap that follows a drag is the end of the drag; two quick taps zoom, as in the game. */
  function handleStageClick(e: MouseEvent) {
    if (vp.justPanned) {
      vp.justPanned = false;
      vp.resetTap();
      return;
    }
    // As in the game: a double-tap zooms on touch only, and only when the setting is on.
    if (!deviceSettings.doubleTapZoom || vp.lastPointerType !== 'touch') {
      vp.resetTap();
      return;
    }
    if (vp.doubleTap('stage', e.clientX, e.clientY)) {
      Log.d('games', `replay double-tap zoom score=${scoreId} scale=${vp.scale.toFixed(2)}`);
    }
  }

  onMount(() => {
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await fetchMinesweeperReplay(scoreId);
        if (cancelled) return;
        const built = createReplay(loaded);
        // Generation is the slow part: do it now, behind the loading line, not on the first Play.
        built.boardAfter(1);
        replay = built;
        data = loaded;
        showMoves(0);
        phase = 'ready';
        // Fit once the stage is drawn, as the game does after a board change.
        await tick();
        vp.centerView();
        Log.d('games', `replay loaded score=${scoreId} moves=${loaded.moves.length}`);
      } catch (e) {
        if (cancelled) return;
        // A 404 is an answer ("none was kept"), anything else is a failure to load.
        phase = refusalStatus(e) === 404 ? 'missing' : 'failed';
        Log.d('games', `replay not loaded score=${scoreId}: ${String(e)}`);
      }
    })();
    return () => {
      cancelled = true;
      vp.dispose();
    };
  });

  /** Puts the board as it stands after `count` moves on screen. */
  function showMoves(count: number) {
    if (!replay) return;
    const board = replay.boardAfter(count);
    views = syncCellViews(board.cells, views).next;
    shown = count;
  }

  /** Moves the clock to `ms` and shows the board of that moment. */
  function seek(ms: number) {
    if (!replay) return;
    positionMs = Math.min(Math.max(ms, 0), lengthMs);
    const count = replay.movesAt(positionMs);
    if (count !== shown) showMoves(count);
  }

  function togglePlay() {
    if (playing) {
      playing = false;
      return;
    }
    // Play from the end starts the game over, as a video does.
    if (atEnd) seek(0);
    playing = true;
  }

  function restart() {
    playing = false;
    seek(0);
  }

  /** One animation frame loop while playing: the clock advances by real time times the speed. */
  $effect(() => {
    if (!playing) return;
    let frame = 0;
    let last = performance.now();
    const step = (now: number) => {
      seek(positionMs + (now - last) * speed);
      last = now;
      if (positionMs >= lengthMs) {
        playing = false;
        return;
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  });

  const actionLabel = (type: 'reveal' | 'flag') =>
    type === 'reveal' ? m.minesweeper_replay_action_reveal() : m.minesweeper_replay_action_flag();
</script>

<div
  class="flex h-full min-h-0 w-full flex-col bg-(--cn-surface-solid)"
  style="padding-top: var(--safe-area-inset-top, 0px); padding-bottom: var(--safe-area-inset-bottom, 0px); {sideSafePadding()}"
>
  <header class="border-cn-border flex shrink-0 items-center gap-2 border-b px-2 py-2">
    <!-- A link, not a button: Back goes to the page the viewer came from (`data-back-link`). -->
    <a
      href={resolve('/games')}
      data-back-link
      aria-label={m.common_back()}
      class="ui-icon-button text-text-main rounded-full"
    >
      <ArrowLeft size={18} />
    </a>
    <h1 class="text-text-main min-w-0 text-base font-bold break-words">
      {data ? m.minesweeper_replay_title({ name: data.displayName }) : m.minesweeper_replay_open()}
    </h1>
  </header>
  {#if phase === 'loading'}
    <p class="text-text-muted p-4 text-sm" role="status">{m.minesweeper_replay_loading()}</p>
  {:else if phase === 'missing'}
    <p class="text-text-muted p-4 text-sm" role="status">{m.minesweeper_replay_missing()}</p>
  {:else if phase === 'failed' || !data}
    <p class="text-red-err p-4 text-sm font-semibold" role="alert">
      {m.minesweeper_replay_failed()}
    </p>
  {:else}
    <div
      class="flex min-h-0 flex-1 flex-col"
      style="--ms-anim: {animFactor};"
      data-testid="replay-root"
    >
      <p class="text-text-muted shrink-0 px-4 py-2 text-xs" data-testid="replay-summary">
        {m.minesweeper_replay_summary({
          time: formatDurationMs(data.durationMs),
          generator: String(data.generatorVersion),
          moves: String(data.moves.length),
        })}
        {#if data.witnessed === false}
          <span data-testid="replay-unwitnessed">{m.minesweeper_replay_unwitnessed()}</span>
        {/if}
      </p>

      <!-- The stage takes every pixel the controls leave. The grid keeps its natural size (the game's cell size) inside a
         transformed layer, fitted at first and then moved by the viewport's gestures: nothing here is bound to a cell, so
         the viewer can look anywhere and play nothing. -->
      <div
        bind:this={vp.viewportEl}
        role="presentation"
        class="bg-cn-bg relative min-h-0 flex-1 overflow-hidden"
        style="touch-action: none;"
        data-testid="replay-stage"
        onwheel={vp.handleWheel}
        onpointerdown={vp.handlePointerDown}
        onpointermove={vp.handlePointerMove}
        onpointerup={vp.handlePointerUp}
        onpointercancel={vp.handlePointerUp}
        onclick={handleStageClick}
      >
        <div
          bind:this={vp.layerEl}
          class="absolute top-0 left-0 w-fit will-change-transform"
          style="{vp.layerStyle} --ms-glyph-ratio: 0.7;"
        >
          <div
            role="presentation"
            class="grid w-max gap-px [--ms-cell:1.75rem] sm:[--ms-cell:2rem]"
            style="grid-template-columns: repeat({data.config.width}, var(--ms-cell));"
            data-testid="replay-board"
          >
            {#each views.views as cell, i (i)}
              <MinesweeperCell {cell} index={i} pending={false} marked={markedCell === i} />
            {/each}
          </div>
        </div>
      </div>

      <div class="border-cn-border shrink-0 space-y-3 border-t px-4 pt-3 pb-3">
        <div class="flex items-center gap-3">
          <Button
            icon
            variant="primary"
            aria-label={playing ? m.minesweeper_replay_pause() : m.minesweeper_replay_play()}
            title={playing ? m.minesweeper_replay_pause() : m.minesweeper_replay_play()}
            onclick={togglePlay}
          >
            {#if playing}
              <Pause size={18} strokeWidth={2.25} />
            {:else}
              <Play size={18} strokeWidth={2.25} />
            {/if}
          </Button>
          <Button
            icon
            variant="ghost"
            aria-label={m.minesweeper_replay_restart()}
            title={m.minesweeper_replay_restart()}
            onclick={restart}
          >
            <RotateCcw size={18} strokeWidth={2.25} />
          </Button>
          <span
            class="text-text-main ml-auto shrink-0 font-mono text-sm"
            data-testid="replay-clock"
          >
            {formatDurationMs(positionMs)}
          </span>
        </div>

        <input
          type="range"
          class="accent-accent h-6 w-full"
          min="0"
          max={lengthMs}
          step="1"
          value={positionMs}
          aria-label={m.minesweeper_replay_position()}
          oninput={(e) => seek(Number(e.currentTarget.value))}
        />

        <div class="flex items-center justify-between gap-3">
          <span class="min-w-0 text-xs">
            <span class="text-text-main block font-semibold" data-testid="replay-count">
              {m.minesweeper_replay_move({ n: String(shown), total: String(data.moves.length) })}
            </span>
            <span class="text-text-muted block truncate" data-testid="replay-last" aria-live="off">
              {#if lastMove}
                {m.minesweeper_replay_last({
                  action: actionLabel(lastMove.type),
                  cell: `${lastMove.x + 1},${lastMove.y + 1}`,
                  time: formatDurationMs(lastMove.t),
                })}
              {/if}
            </span>
          </span>
          <span
            class="flex shrink-0 items-center gap-1"
            role="group"
            aria-label={m.minesweeper_replay_speed()}
          >
            {#each SPEEDS as s (s)}
              <Button
                size="compact"
                variant={speed === s ? 'secondary' : 'ghost'}
                aria-pressed={speed === s}
                onclick={() => (speed = s)}
              >
                {s}x
              </Button>
            {/each}
          </span>
        </div>
      </div>
    </div>
  {/if}
</div>
