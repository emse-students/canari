<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { fade, scale as scaleTransition } from 'svelte/transition';
  import { backOut } from 'svelte/easing';
  import Button from '$lib/components/ui/Button.svelte';
  import {
    createBoard,
    revealCell,
    toggleFlag,
    remainingMines,
    DEFAULT_CONFIG,
    type MinesweeperBoard,
  } from '$lib/minesweeper/game';
  import {
    formatDurationMs,
    MinesweeperBannedError,
    MinesweeperUpdateRequiredError,
  } from '$lib/minesweeper/api';
  import {
    ANIMATION_SPEEDS,
    LONG_PRESS_RANGE,
    animationFactor,
    animationMs,
    clampLongPressMs,
    loadMinesweeperSettings,
    saveMinesweeperSettings,
    type AnimationSpeed,
    type MinesweeperSettings,
  } from '$lib/minesweeper/settings';
  import { EMPTY_CELL_VIEWS, syncCellViews } from '$lib/minesweeper/cellViews';
  import {
    deliverPendingSubmit,
    flushPendingSubmits,
    keepPendingSubmit,
    onPendingSettled,
    reportStarted,
    type DeliveryOutcome,
  } from '$lib/minesweeper/pendingSubmits';
  import { acquireChallenge, prefetchSpareChallenge } from '$lib/minesweeper/spareChallenge';
  import { currentUserId } from '$lib/stores/userState.svelte';
  import { isTransportFailure } from '$lib/utils/transportFailure';
  import { findHint, type MinesweeperHint } from '$lib/minesweeper/hint';
  import {
    LEVEL_SPECS,
    loadMinesweeperLevel,
    loadMinesweeperUnranked,
    playModeOf,
    saveMinesweeperLevel,
    saveMinesweeperUnranked,
    type LevelSpec,
    type MinesweeperLevel,
    type PlayMode,
  } from '$lib/minesweeper/levels';
  import { playModeIcon, playModeLabel, playModeShortLabel } from '$lib/minesweeper/modeLabels';
  import MinesweeperModeModal from '../games/MinesweeperModeModal.svelte';
  import MinerLamp from '../games/MinerLamp.svelte';
  import type { TimedMove } from '$lib/minesweeper/replay';
  import MinesweeperCell from './MinesweeperCell.svelte';
  import {
    HAPTIC_FLAG,
    HAPTIC_LONG_PRESS,
    HAPTIC_LOSS,
    HAPTIC_WIN,
    haptic,
  } from '$lib/minesweeper/haptics';
  import {
    DOUBLE_TAP_SCALE,
    MAX_SCALE,
    clampView,
    fitView,
    glideStep,
    minScaleFor,
    releaseVelocity,
    zoomAt,
    type Insets,
    type Sample,
    type View,
  } from '$lib/minesweeper/view';
  import {
    ArrowLeft,
    Bomb,
    ChevronUp,
    Flag,
    Pickaxe,
    RotateCcw,
    Settings,
    Timer,
    Trophy,
    X,
  } from '@lucide/svelte';
  import { resolve } from '$app/paths';
  import { SAFE_LEFT, SAFE_RIGHT, sideSafePadding } from '$lib/utils/sideSafeArea';
  import { loadFlagPrimary, saveFlagPrimary } from '$lib/minesweeper/controls';
  import { m } from '$lib/paraglide/messages';
  import { describeApiRefusal, refusalStatus } from '$lib/utils/apiRefusal';

  interface Props {
    /** Open the mode modal at once: the game was launched (the route sets it), so the mode is asked, not assumed. */
    askMode?: boolean;
  }

  let { askMode = false }: Props = $props();

  /** The settings sheet, opened from the gear beside the leaderboard button. */
  let showSettings = $state(false);

  /** Player settings (double-tap zoom, long-press delay, vibration, animation speed), per device. */
  let settings = $state<MinesweeperSettings>(loadMinesweeperSettings());

  function updateSettings(patch: Partial<MinesweeperSettings>) {
    settings = { ...settings, ...patch };
    saveMinesweeperSettings(settings);
  }

  /** Vibrates unless the player turned vibration off. */
  function buzz(pattern: number | number[]) {
    if (settings.haptics) haptic(pattern);
  }

  /** Pointer movement (px) past which a pending tap/long-press is treated as a pan gesture instead. */
  const PAN_THRESHOLD_PX = 10;
  /** Two taps on the same cell within this window zoom instead of acting twice. */
  const DOUBLE_TAP_MS = 280;
  /** Base duration of the animated zoom a double-tap or a reset triggers; scaled by the animation setting. */
  const VIEW_TRANSITION_BASE_MS = 220;
  const viewTransitionMs = $derived(animationMs(VIEW_TRANSITION_BASE_MS, settings.animations));
  /** Room kept free around the board for the floating controls (top bar, mode button). */
  const FIT_INSETS: Insets = { top: 64, right: 8, bottom: 88, left: 8 };
  /**
   * How far (px) a board larger than the screen may be dragged past its edge: the largest space the
   * floating controls reserve, plus a little. It was a fixed 48, smaller than the 88 the bottom
   * controls take, so the board could not be dragged clear of them (owner, 2026-11-14).
   */
  const PAN_MARGIN_PX =
    Math.max(FIT_INSETS.top, FIT_INSETS.right, FIT_INSETS.bottom, FIT_INSETS.left) + 8;

  /**
   * The engine's board. The engine mutates it in place, so it is `$state.raw` (never proxied, never
   * deep-tracked) and `commit()` publishes a change by replacing the object - the cells array inside
   * keeps its identity. What the screen draws per cell is `cellViews`, not these cells.
   */
  let board = $state.raw<MinesweeperBoard>(createBoard(DEFAULT_CONFIG));
  /** One view object per cell, replaced only when that cell changed (see `cellViews.ts`). */
  let cellViews = $state.raw(EMPTY_CELL_VIEWS);
  let longPressTimer: ReturnType<typeof setTimeout> | null = null;
  let longPressed = false;
  /** Where the long-press progress ring is drawn (viewport coordinates), null when none is pending. */
  let pressRing = $state<{ x: number; y: number } | null>(null);

  /** Control-inversion setting: when true, short press/left click flags (dig on revealed cells) and long press/right click digs. */
  let flagPrimary = $state(loadFlagPrimary() ?? false);
  /**
   * Play-unranked setting: when true, the first dig asks the server for NO challenge, so nothing is
   * submitted. A newcomer plays unranked (owner, 2026-11-26): the ranked board is the barrier to entry.
   */
  let unranked = $state(loadMinesweeperUnranked());

  function toggleFlagPrimary() {
    flagPrimary = !flagPrimary;
    saveFlagPrimary(flagPrimary);
  }

  /**
   * The unranked level (owner, 2026-11-25), per device. A level is a GENERATION (the reasoning score the
   * generator climbs to), never a size: the blank board is the same whatever it is, so choosing one
   * redraws nothing. Ranked always plays `expert`'s target.
   */
  let level = $state<MinesweeperLevel>(loadMinesweeperLevel());

  /** The mode of the game about to start: ranked, or the unranked level. */
  const mode = $derived<PlayMode>(playModeOf(unranked, level));

  /** The glyph of the pastille: the trophy for ranked, a plant that grows with the level. */
  const ModeGlyph = $derived(playModeIcon(mode));

  /**
   * THE MODE MODAL (owner, 2026-11-27): one chooser, replacing the bottom sheet. It opens by itself when the game
   * is LAUNCHED (`askMode`, which the `/games/play` route sets: the "Jouer" of the Games page, the tutorial's
   * game link) and from the pastille, before the first dig. It used to open only at the very first game on a
   * device, so a player with any history never saw it when pressing "Jouer" (owner, 2026-11-28).
   */
  let showModeModal = $state(untrack(() => askMode));
  console.debug('[minesweeper] mode modal initial state', { open: untrack(() => askMode) });

  /**
   * Closing the modal without a pick (Escape, the scrim, the cross, Back, the tutorial link) STORES NOTHING and keeps the
   * default the game started with (owner decision, 2026-11-27); the pastille asks again whenever the player wants.
   */
  function dismissModeModal() {
    showModeModal = false;
  }

  /** "Jouer" in the mode modal: the ranked game, or an unranked one at a level. The grid is the same. */
  function chooseMode(picked: PlayMode) {
    showModeModal = false;
    if (modeLocked) return;
    unranked = picked !== 'ranked';
    saveMinesweeperUnranked(unranked);
    if (picked !== 'ranked') {
      level = picked;
      saveMinesweeperLevel(level);
    }
    console.debug('[minesweeper] mode chosen', { mode: picked });
  }

  /**
   * Recorded player actions for the current game, each with the millisecond it was made (from the first
   * dig): replayed server-side for ranked anti-cheat, and kept with the score for a moderator to watch
   * back. Plain, not reactive: the template never reads it.
   */
  let moves: TimedMove[] = [];
  /** Set once `startMinesweeperChallenge` succeeds; null means casual (unranked) play. */
  let challengeId = $state<string | null>(null);
  let rankedMode = $state(false);
  /** ~10x/s while playing, frozen on win/loss. */
  let elapsedMs = $state(0);
  let startTimeMs = 0;
  let timerHandle: ReturnType<typeof setInterval> | null = null;
  /**
   * What the bulb shows (`hint.ts`), null when nothing is lit. Cleared by the next move and by a new
   * board, so a highlight never outlives the state it was read from.
   */
  let hint = $state<MinesweeperHint | null>(null);
  /**
   * The bulb exists only in a game nothing will rank (owner, 2026-11-25): chosen unranked before the
   * first dig, or a started game that holds no challenge. A ranked game draws no bulb at all.
   */
  const hintOffered = $derived(board.minesPlaced ? !rankedMode : unranked);
  /** The bulb answers only during a game: before the first dig there is nothing to read. */
  const hintReady = $derived(board.minesPlaced && board.status === 'playing');
  /** The cells the bulb lights, read per cell by the grid: a handful of indices, never a copy of the board. */
  const hintCells = $derived(
    hint?.kind === 'numbers' ? hint.cells : hint?.kind === 'wrong-flag' ? [hint.cell] : []
  );
  const hintMessage = $derived(
    hint === null
      ? null
      : hint.kind === 'numbers'
        ? hint.cells.length === 1
          ? m.minesweeper_hint_single()
          : m.minesweeper_hint_numbers()
        : hint.kind === 'counter'
          ? m.minesweeper_hint_counter()
          : hint.kind === 'wrong-flag'
            ? m.minesweeper_hint_wrong_flag()
            : m.minesweeper_hint_none()
  );

  /** The bulb: reads the visible board for what justifies the next certain move. Never in a ranked game. */
  function showHint() {
    if (!hintOffered) {
      console.warn('[minesweeper] hint asked outside an unranked game; refused', { rankedMode });
      return;
    }
    if (!hintReady) {
      console.debug('[minesweeper] hint: no game in progress');
      return;
    }
    hint = findHint(board);
  }

  /** Measured RTT of POST /challenges; sent on submit to size network credit. */
  /** True while the first-dig challenge request is in flight, to guard against double-taps. */
  let firstClickBusy = $state(false);

  /** A mode is decided when the board is generated: not after it, nor while its challenge is asked. */
  const modeLocked = $derived(board.minesPlaced || firstClickBusy);

  /** The tone of the overlay that is up (the mode modal's scrim or the game-over card's), or '' when none. */
  const screenShade = $derived(
    showModeModal && !modeLocked
      ? 'bg-cn-scrim/55'
      : board.status !== 'playing'
        ? 'bg-black/50'
        : ''
  );

  /** Index of the cell whose first dig is being prepared (challenge fetch + generation), shown pressed meanwhile. */
  let pendingCell = $state<number | null>(null);

  let submitMessage = $state<string | null>(null);
  let submitError = $state(false);
  /** Ranked submit in flight after a win (rank line shows a pending state). */
  let submitPending = $state(false);
  /** Final standing from the last accepted submit (shown on the win overlay). */
  let winRank = $state<number | null>(null);
  let winRanksGained = $state(0);
  /** Server-scored duration when submit succeeds; falls back to local elapsed. */
  let winDurationMs = $state<number | null>(null);

  // --- Pan / zoom state for the game viewport -----------------------------
  let viewportEl = $state<HTMLDivElement | null>(null);
  let layerEl = $state<HTMLDivElement | null>(null);
  let scale = $state(1);
  let panX = $state(0);
  let panY = $state(0);
  /** Scale at which the whole board fits the screen; the floor of the zoom range on a small screen. */
  let fitScale = $state(1);
  /** False while the view is still the automatic fit, so a resize or rotation refits it; true once the player moved it. */
  let viewAdjusted = false;
  /** True for the short moment an animated zoom (double-tap, reset) is playing; every gesture cancels it. */
  let viewTransition = $state(false);
  let viewTransitionTimer: ReturnType<typeof setTimeout> | null = null;

  /** True once a drag/pinch gesture has moved the view, so the trailing click/tap is swallowed. */
  let justPanned = false;

  let isPanning = false;
  let panPointerId: number | null = null;
  let panOrigin = { x: 0, y: 0, panX: 0, panY: 0 };
  /** Recent positions of the dragging pointer, for the speed a flick leaves with. */
  let panSamples: Sample[] = [];
  let glideFrame: number | null = null;

  let isPinching = false;
  let pinchStartDist = 0;
  let pinchStartScale = 1;
  let pinchStartPanX = 0;
  let pinchStartPanY = 0;
  let pinchStartMid = { x: 0, y: 0 };

  /** Pointers currently down on the viewport, keyed by pointerId (for pinch tracking). */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- imperative gesture state, read only in pointer handlers, never in the template
  const activePointers = new Map<number, { x: number; y: number }>();

  /** Single pointer that may turn into a pan if it moves past the threshold. */
  let dragPointerId: number | null = null;
  let dragOrigin = { x: 0, y: 0, panX: 0, panY: 0 };
  let lastPointerType = '';
  /** Cell and time of the last tap that dug, to recognise a double-tap. */
  let lastTap: { cell: number; at: number } | null = null;
  /** Cell under the pointer that is being held for a long press. */
  let pressedCell: number | null = null;

  function stopTimer() {
    if (timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
  }

  /** Milliseconds since the first dig, for the move being made now; the first dig itself is 0 (the timer starts after it). */
  function moveTime(): number {
    return moves.length === 0 ? 0 : Math.max(0, Math.round(performance.now() - startTimeMs));
  }

  function startTimer() {
    stopTimer();
    startTimeMs = performance.now();
    elapsedMs = 0;
    timerHandle = setInterval(() => {
      elapsedMs = performance.now() - startTimeMs;
    }, 100);
  }

  /** The label of an animation speed, in the player's language. */
  function animationLabel(speed: AnimationSpeed): string {
    return speed === 'normal'
      ? m.minesweeper_anim_normal()
      : speed === 'fast'
        ? m.minesweeper_anim_fast()
        : m.minesweeper_anim_off();
  }

  // --- View: fit, bounds, animation ----------------------------------------

  /** Viewport and board sizes in CSS px; the board's is its natural (untransformed) size. */
  function geometry() {
    if (!viewportEl || !layerEl) return null;
    return {
      viewport: { width: viewportEl.clientWidth, height: viewportEl.clientHeight },
      board: { width: layerEl.offsetWidth, height: layerEl.offsetHeight },
    };
  }

  /** Puts a view on screen, kept inside the bounds so the board can never be lost off-screen. Returns what was applied. */
  function applyView(next: View): View {
    const g = geometry();
    const v = g ? clampView(next, g.viewport, g.board, PAN_MARGIN_PX) : next;
    scale = v.scale;
    panX = v.panX;
    panY = v.panY;
    viewAdjusted = true;
    return v;
  }

  /** Runs a view change as a short animation; the next gesture cancels it. */
  function animateView(change: () => void) {
    if (viewTransitionMs === 0) {
      // Animations off: the view just lands.
      cancelViewTransition();
      change();
      return;
    }
    viewTransition = true;
    change();
    if (viewTransitionTimer) clearTimeout(viewTransitionTimer);
    viewTransitionTimer = setTimeout(() => {
      viewTransition = false;
      viewTransitionTimer = null;
    }, viewTransitionMs + 20);
  }

  function cancelViewTransition() {
    if (viewTransitionTimer) clearTimeout(viewTransitionTimer);
    viewTransitionTimer = null;
    viewTransition = false;
  }

  /**
   * Fits the whole board to the screen, as large as it goes, clear of the floating controls, and
   * centres it. Reads the transform layer's natural size, so it must run after the DOM has settled
   * following a board change.
   */
  function centerView() {
    const g = geometry();
    if (!g) return;
    const fit = fitView(g.viewport, g.board, FIT_INSETS);
    fitScale = fit.scale;
    scale = fit.scale;
    panX = fit.panX;
    panY = fit.panY;
    viewAdjusted = false;
  }

  /**
   * Resets to a fresh, blank board. Mines aren't placed and no server challenge is
   * requested yet - both happen lazily on the first dig, via `digWithSeedIfNeeded`.
   */
  function startGame() {
    stopTimer();
    stopGlide();
    clearLongPressTimer();
    moves = [];
    submitMessage = null;
    submitError = false;
    submitPending = false;
    winRank = null;
    winRanksGained = 0;
    winDurationMs = null;
    challengeId = null;
    rankedMode = false;
    firstClickBusy = false;
    pendingCell = null;
    lastTap = null;
    elapsedMs = 0;
    installBoard(createBoard(DEFAULT_CONFIG));
  }

  /** Waits for the DOM to settle after a board change, then fits/centers the viewport. */
  async function afterBoardChange() {
    await tick();
    centerView();
  }

  function newGame() {
    startGame();
    void afterBoardChange();
  }

  /** Resolves once the browser has painted the current state (two frames: one to schedule, one to paint). */
  function nextPaint(): Promise<void> {
    return new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    );
  }

  /**
   * Ensures a real board exists before the very first reveal: tries a ranked seeded
   * challenge, falling back to a casual unseeded board on failure, then performs the
   * dig and starts the local timer. Once mines are placed, this just digs directly.
   * Preserves the current pan/zoom (player may have framed a corner before the first dig).
   */
  /**
   * An unseeded, unranked board: no challenge, nothing to submit. `spec` is the chosen level in
   * Libre, and Expert's when a ranked start fell back (the player tapped on that board).
   */
  function startCasualBoard(spec: LevelSpec) {
    console.debug('[minesweeper] casual board', spec);
    installBoard(createBoard(spec.config, null, spec.generator, spec.targetScore));
    challengeId = null;
    rankedMode = false;
  }

  /** Logs what the board's generator did; a fall-back to an unproven layout is a warning, never silent. */
  function logGeneration() {
    const report = board.generationReport;
    if (!report) return;
    if (report.fellBack) {
      console.warn(
        '[minesweeper] generator v2 found no layout it can clear; the board may need a guess',
        report
      );
    } else {
      console.debug('[minesweeper] board generated', report);
    }
  }

  async function digWithSeedIfNeeded(x: number, y: number) {
    if (board.minesPlaced) {
      dig(x, y);
      return;
    }
    if (firstClickBusy) return;
    firstClickBusy = true;
    pendingCell = y * board.width + x;
    try {
      console.debug('[minesweeper] first dig', { unranked });
      if (unranked) {
        // The player chose not to be ranked: no challenge is requested, so there is nothing to refuse.
        startCasualBoard(LEVEL_SPECS[level]);
      } else {
        try {
          // The spare this device holds in advance, so a ranked game starts offline; a fresh one from
          // the server only when there is none (and then a failure is TOLD below).
          const userId = currentUserId();
          if (!userId) throw new Error('no signed-in account for a ranked game');
          const challenge = await acquireChallenge(userId);
          // The server names the generator it will replay with; one that predates versions says nothing,
          // and replays with the first.
          installBoard(
            createBoard(DEFAULT_CONFIG, challenge.seed, challenge.generatorVersion ?? 1)
          );
          challengeId = challenge.challengeId;
          rankedMode = true;
          console.debug('[minesweeper] ranked challenge started', {
            challengeId: challenge.challengeId,
          });
          // The first dig is REPORTED (durably: it is kept offline), so the server counts the game as
          // played and never voids it; then the NEXT game's challenge is fetched in the background.
          void reportStarted(userId, challenge.challengeId);
          void prefetchSpareChallenge(userId);
        } catch (err) {
          console.debug('[minesweeper] ranked start failed, falling back to casual', err);
          // EVERY failure is TOLD, never a silent unranked game: a start whose answer was lost may
          // even have opened a challenge on the server, and the player must know this one is not ranked.
          if (err instanceof MinesweeperBannedError) {
            submitError = true;
            submitMessage = m.minesweeper_banned();
          } else if (err instanceof MinesweeperUpdateRequiredError) {
            // The ranking now needs a generator this build cannot make: say so, and play unranked.
            submitError = true;
            submitMessage = m.minesweeper_update_required();
          } else {
            // Offline is EXPECTED play (the spare covers a held one): debug. Anything else is a defect.
            if (isTransportFailure(err)) {
              console.debug(
                '[minesweeper] ranked start failed offline, this game is not ranked',
                err
              );
            } else {
              console.warn('[minesweeper] ranked start failed, this game is not ranked', err);
            }
            submitError = true;
            submitMessage = m.minesweeper_start_failed();
          }
          startCasualBoard(LEVEL_SPECS.expert);
        }
      }
      // Generation is synchronous and blocks the main thread; paint the pressed cell first
      // so the tap is acknowledged even when the challenge answered within the same frame.
      await nextPaint();
      dig(x, y);
      logGeneration();
      startTimer();
      // Board size is unchanged - keep the player's framed pan/zoom.
      await tick();
    } finally {
      firstClickBusy = false;
      pendingCell = null;
    }
  }

  /** Tells the player how the server answered the CURRENT game's submit. */
  function applyOutcome(outcome: DeliveryOutcome) {
    // A first-dig report is not the win: nothing to tell.
    if (outcome.kind === 'started') return;
    if (outcome.kind === 'accepted') {
      const result = outcome.result;
      winDurationMs = result.durationMs;
      winRank = result.rank;
      winRanksGained = result.ranksGained;
      submitError = false;
      submitMessage = m.minesweeper_submit_ok({ time: formatDurationMs(result.durationMs) });
      console.debug('[minesweeper] submit accepted', result);
      return;
    }
    submitError = true;
    if (outcome.kind === 'unanswered') {
      // No answer: the win is kept on this device and sent again, which the line says.
      console.debug('[minesweeper] submit unanswered', outcome.error);
      submitMessage = m.minesweeper_submit_pending();
      return;
    }
    console.debug('[minesweeper] submit refused', outcome.error);
    // 400 is the replay verdict (the specific line); any other answered status is worded from
    // the TYPE the throw carries.
    submitMessage =
      outcome.status === 400
        ? m.minesweeper_submit_fail()
        : (describeApiRefusal(outcome.status, m.minesweeper_submit_action()) ??
          m.minesweeper_submit_fail());
  }

  async function submitRankedResult() {
    if (!challengeId) return;
    const userId = currentUserId();
    if (!userId) {
      console.error('[minesweeper] ranked win with no signed-in account, not submitted');
      submitError = true;
      submitMessage = m.minesweeper_submit_fail();
      return;
    }
    // The game length IS the winning move's time: the server refuses a log that ends anywhere else.
    // Whole milliseconds, as Nest `IsInt` rejects floats.
    const claimedDurationMs = moves[moves.length - 1]?.t ?? 0;
    console.debug('[minesweeper] submitting ranked result', {
      challengeId,
      moveCount: moves.length,
      claimedDurationMs,
    });
    // DURABLE BEFORE SENT: it leaves this device only once the server has answered.
    keepPendingSubmit(userId, { challengeId, moves, claimedDurationMs });
    submitPending = true;
    winRank = null;
    winRanksGained = 0;
    try {
      const outcome = await deliverPendingSubmit(userId, challengeId);
      if (outcome) applyOutcome(outcome);
    } finally {
      submitPending = false;
    }
  }

  /** Stops the timer on win/loss, vibrates, and fires the ranked submission exactly once. */
  function handlePostMove() {
    if (board.status === 'playing') return;
    stopTimer();
    // The clock reads the game's length to the millisecond: the time the log ends on, not the last tick.
    elapsedMs = moves[moves.length - 1]?.t ?? elapsedMs;
    buzz(board.status === 'won' ? HAPTIC_WIN : HAPTIC_LOSS);
    if (board.status === 'won' && rankedMode && challengeId) {
      void submitRankedResult();
    }
  }

  /**
   * THE PAGE IS THE GAME: mounting it starts a fresh one and leaving it ends whatever runs. It was an
   * effect on the modal's `open` flag, which stayed mounted behind a portal; a route is mounted once
   * per visit, so the reset is the mount.
   */
  onMount(() => {
    startGame();
    void afterBoardChange();
    const userId = currentUserId();
    // A resend that settles THIS game's win while the page is open is shown inline (the app-wide
    // resend, `pendingResend.ts`, toasts the others and runs the online/foreground triggers).
    const stopSettled = onPendingSettled((settled) => {
      if (
        settled.userId === userId &&
        settled.announce &&
        settled.entry === 'submit' &&
        settled.challengeId === challengeId
      ) {
        applyOutcome(settled.outcome);
      }
    });
    if (userId) {
      // Wins still owed go now, and the spare is topped up while online; neither blocks the board.
      void flushPendingSubmits(userId, { stillSignedIn: () => currentUserId() === userId });
      if (!unranked) void prefetchSpareChallenge(userId);
    }
    return () => {
      stopSettled();
      stopTimer();
      stopGlide();
      clearLongPressTimer();
      cancelViewTransition();
    };
  });

  /** Keeps the fit current when the screen changes (rotation, window resize, keyboard); refits only a view the player has not moved. */
  $effect(() => {
    if (!viewportEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!viewAdjusted) {
        centerView();
        return;
      }
      const g = geometry();
      if (!g) return;
      fitScale = fitView(g.viewport, g.board, FIT_INSETS).scale;
      applyView({ scale, panX, panY });
    });
    observer.observe(viewportEl);
    return () => observer.disconnect();
  });

  /** Puts a freshly created board on screen; a board of hidden cells replaces hidden views without allocating. */
  function installBoard(next: MinesweeperBoard) {
    board = next;
    hint = null;
    // Untracked: this runs inside the effect that starts a game, which must not depend on what it writes.
    cellViews = syncCellViews(
      next.cells,
      untrack(() => cellViews)
    ).next;
  }

  /**
   * Publishes what the engine just did to `board` in place: the board object is replaced (its
   * scalars - status, flags - are what the HUD reads) and only the cells whose look changed get a
   * new view object, so a flood re-renders the cells it opened and not the other hundreds.
   */
  function commit() {
    board = { ...board };
    // The next move clears the bulb: what it lit was read from the board before it.
    hint = null;
    cellViews = syncCellViews(board.cells, cellViews).next;
  }

  function clearLongPressTimer() {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
    pressRing = null;
    pressedCell = null;
  }

  function dig(x: number, y: number) {
    if (board.status !== 'playing') return;
    const cell = board.cells[y * board.width + x];
    // Ghost taps after a long-press flag must not log a no-op reveal (breaks server replay).
    if (cell.state === 'flagged') return;
    moves.push({ type: 'reveal', x, y, t: moveTime() });
    revealCell(board, x, y);
    commit();
    handlePostMove();
  }

  function flag(x: number, y: number) {
    if (board.status !== 'playing') return;
    const cell = board.cells[y * board.width + x];
    if (cell.state === 'revealed') return;
    moves.push({ type: 'flag', x, y, t: moveTime() });
    toggleFlag(board, x, y);
    commit();
    handlePostMove();
  }

  /** True when a short press on this cell would flag it rather than dig - so a second quick tap is a real second action, never a zoom. */
  function shortPressFlags(i: number): boolean {
    return board.minesPlaced && flagPrimary && board.cells[i].state !== 'revealed';
  }

  /**
   * Short press / left click: before mines are placed, the very first click always digs
   * (safe-first-click + seeding happens in `digWithSeedIfNeeded`). Afterward, flags hidden
   * cells when inverted, otherwise always digs (revealed cells still chord).
   */
  function primaryAction(x: number, y: number) {
    if (shortPressFlags(y * board.width + x)) {
      buzz(HAPTIC_FLAG);
      flag(x, y);
    } else {
      void digWithSeedIfNeeded(x, y);
    }
  }

  /**
   * Long press / right click: before mines are placed, always digs (same reasoning as
   * `primaryAction`). Afterward, digs when inverted, otherwise flags.
   */
  function secondaryAction(x: number, y: number) {
    if (!board.minesPlaced || flagPrimary) void digWithSeedIfNeeded(x, y);
    else flag(x, y);
  }

  /** The cell a pointer event landed on, by delegation from the grid; null off any cell. */
  function cellIndexOf(e: Event): number | null {
    const el = (e.target as Element | null)?.closest<HTMLElement>('[data-cell]');
    return el ? Number(el.dataset.cell) : null;
  }

  /** Tap or left click. A second quick touch-tap on the same cell that dug zooms instead of acting again. */
  function handleGridClick(e: MouseEvent) {
    const i = cellIndexOf(e);
    if (i === null) return;
    if (justPanned) {
      // The gesture that just ended panned the view; swallow the trailing click.
      justPanned = false;
      return;
    }
    if (longPressed) {
      // The long-press timer already ran secondary action; swallow the trailing click/pointerup.
      longPressed = false;
      return;
    }
    if (settings.doubleTapZoom && lastPointerType === 'touch' && !shortPressFlags(i)) {
      const now = performance.now();
      if (lastTap && lastTap.cell === i && now - lastTap.at < DOUBLE_TAP_MS) {
        lastTap = null;
        toggleZoomAt(e.clientX, e.clientY);
        return;
      }
      lastTap = { cell: i, at: now };
    } else {
      lastTap = null;
    }
    primaryAction(i % board.width, Math.floor(i / board.width));
  }

  function handleGridContextMenu(e: MouseEvent) {
    e.preventDefault();
    // A touch long press already ran the secondary action (its flag is cleared by the next
    // pointerdown or the swallowed click), and the synthetic contextmenu it raises must not run it twice.
    if (longPressed || lastPointerType === 'touch') return;
    const i = cellIndexOf(e);
    if (i === null) return;
    clearLongPressTimer();
    secondaryAction(i % board.width, Math.floor(i / board.width));
  }

  /** Touch only: arms the long press on the cell under the finger and shows its progress ring. */
  function handleGridPointerDown(e: PointerEvent) {
    if (e.pointerType !== 'touch' || activePointers.size > 0) return;
    const i = cellIndexOf(e);
    if (i === null) return;
    longPressed = false;
    clearLongPressTimer();
    pressedCell = i;
    const rect = viewportEl?.getBoundingClientRect();
    if (rect) pressRing = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      pressRing = null;
      const cell = pressedCell;
      pressedCell = null;
      if (cell === null) return;
      longPressed = true;
      buzz(HAPTIC_LONG_PRESS);
      secondaryAction(cell % board.width, Math.floor(cell / board.width));
    }, settings.longPressMs);
  }

  // --- Viewport pan / zoom --------------------------------------------------

  function stopGlide() {
    if (glideFrame !== null) {
      cancelAnimationFrame(glideFrame);
      glideFrame = null;
    }
  }

  /** Keeps the board travelling after a flick, slowing down, and stopping dead against an edge. */
  function startGlide(vx: number, vy: number) {
    stopGlide();
    if (vx === 0 && vy === 0) return;
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(now - last, 50);
      last = now;
      const g = glideStep(vx, vy, dt);
      const want = { scale, panX: panX + g.dx, panY: panY + g.dy };
      const got = applyView(want);
      vx = got.panX !== want.panX ? 0 : g.vx;
      vy = got.panY !== want.panY ? 0 : g.vy;
      glideFrame = vx !== 0 || vy !== 0 ? requestAnimationFrame(step) : null;
    };
    glideFrame = requestAnimationFrame(step);
  }

  /** Rescales around a point (relative to the viewport's top-left) so that point stays fixed on screen. */
  function zoomViewAt(sx: number, sy: number, newScale: number) {
    applyView(zoomAt({ scale, panX, panY }, sx, sy, newScale, minScaleFor(fitScale)));
  }

  /** Double-tap: zoom in on the tapped point, or back out to the fit when already zoomed in. */
  function toggleZoomAt(clientX: number, clientY: number) {
    if (!viewportEl) return;
    const rect = viewportEl.getBoundingClientRect();
    stopGlide();
    animateView(() => {
      if (scale > fitScale * 1.3) {
        centerView();
      } else {
        zoomViewAt(
          clientX - rect.left,
          clientY - rect.top,
          Math.min(MAX_SCALE, fitScale * DOUBLE_TAP_SCALE)
        );
      }
    });
  }

  function handleWheel(e: WheelEvent) {
    if (!viewportEl) return;
    e.preventDefault();
    cancelViewTransition();
    stopGlide();
    const rect = viewportEl.getBoundingClientRect();
    // Proportional to the delta, so a trackpad pinch (ctrl+wheel, small deltas) is as smooth as a mouse notch.
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    zoomViewAt(e.clientX - rect.left, e.clientY - rect.top, scale * factor);
  }

  function beginPan(e: PointerEvent) {
    isPanning = true;
    isPinching = false;
    panPointerId = e.pointerId;
    panOrigin = { x: e.clientX, y: e.clientY, panX, panY };
    panSamples = [{ t: performance.now(), x: e.clientX, y: e.clientY }];
    justPanned = true;
    viewportEl?.setPointerCapture(e.pointerId);
  }

  function beginPinch() {
    if (!viewportEl) return;
    const pts = [...activePointers.values()].slice(0, 2);
    if (pts.length < 2) return;
    isPanning = false;
    panPointerId = null;
    isPinching = true;
    justPanned = true;
    pinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    pinchStartScale = scale;
    pinchStartPanX = panX;
    pinchStartPanY = panY;
    const rect = viewportEl.getBoundingClientRect();
    pinchStartMid = {
      x: (pts[0].x + pts[1].x) / 2 - rect.left,
      y: (pts[0].y + pts[1].y) / 2 - rect.top,
    };
  }

  function handleViewportPointerDown(e: PointerEvent) {
    cancelViewTransition();
    stopGlide();
    lastPointerType = e.pointerType;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size >= 2) {
      clearLongPressTimer();
      dragPointerId = null;
      beginPinch();
      return;
    }

    const isMiddleButton = e.button === 1;
    const isAltDrag = e.button === 0 && e.altKey;
    if (isMiddleButton || isAltDrag) {
      e.preventDefault();
      beginPan(e);
      return;
    }

    // Any primary pointer may become a pan once it moves past the threshold - mouse included,
    // so a board can be dragged with a plain click-and-drag, not only with alt or the middle button.
    if (e.button === 0) {
      dragPointerId = e.pointerId;
      dragOrigin = { x: e.clientX, y: e.clientY, panX, panY };
    }
  }

  function handleViewportPointerMove(e: PointerEvent) {
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    if (isPinching && activePointers.size >= 2 && viewportEl) {
      const pts = [...activePointers.values()].slice(0, 2);
      if (pinchStartDist === 0) return;
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const rect = viewportEl.getBoundingClientRect();
      const mid = {
        x: (pts[0].x + pts[1].x) / 2 - rect.left,
        y: (pts[0].y + pts[1].y) / 2 - rect.top,
      };
      const newScale = Math.min(
        MAX_SCALE,
        Math.max(minScaleFor(fitScale), (pinchStartScale * dist) / pinchStartDist)
      );
      const contentX = (pinchStartMid.x - pinchStartPanX) / pinchStartScale;
      const contentY = (pinchStartMid.y - pinchStartPanY) / pinchStartScale;
      applyView({
        scale: newScale,
        panX: mid.x - contentX * newScale,
        panY: mid.y - contentY * newScale,
      });
      return;
    }

    if (isPanning && e.pointerId === panPointerId) {
      panSamples.push({ t: performance.now(), x: e.clientX, y: e.clientY });
      if (panSamples.length > 8) panSamples.shift();
      applyView({
        scale,
        panX: panOrigin.panX + (e.clientX - panOrigin.x),
        panY: panOrigin.panY + (e.clientY - panOrigin.y),
      });
      return;
    }

    if (dragPointerId === e.pointerId) {
      const dx = e.clientX - dragOrigin.x;
      const dy = e.clientY - dragOrigin.y;
      if (Math.hypot(dx, dy) > PAN_THRESHOLD_PX) {
        clearLongPressTimer();
        longPressed = false;
        dragPointerId = null;
        lastTap = null;
        isPanning = true;
        isPinching = false;
        justPanned = true;
        panPointerId = e.pointerId;
        panOrigin = { ...dragOrigin };
        panSamples = [{ t: performance.now(), x: e.clientX, y: e.clientY }];
        viewportEl?.setPointerCapture(e.pointerId);
        applyView({ scale, panX: panOrigin.panX + dx, panY: panOrigin.panY + dy });
      }
    }
  }

  function handleViewportPointerUp(e: PointerEvent) {
    activePointers.delete(e.pointerId);
    if (e.pointerId === dragPointerId) dragPointerId = null;
    // A finger lifted before the long press fired is a tap, not a hold.
    if (!longPressed) clearLongPressTimer();
    if (e.pointerId === panPointerId) {
      isPanning = false;
      panPointerId = null;
      // Inertia is a touch affordance: a mouse drag stops where the cursor does.
      if (e.type === 'pointerup' && e.pointerType === 'touch') {
        const { vx, vy } = releaseVelocity(panSamples, performance.now());
        startGlide(vx, vy);
      }
      panSamples = [];
    }
    if (isPinching && activePointers.size < 2) isPinching = false;
    if (activePointers.size === 0) {
      // Deferred so a trailing click on the same tick is still swallowed; clearing it here (and not
      // only when a single-finger pan ends) is what stops a pinch leaving the NEXT tap swallowed.
      setTimeout(() => {
        justPanned = false;
      }, 0);
    }
  }
</script>

<!--
  A FULL-SCREEN PLACE (`isFullScreenPlace`): the shell draws no chrome and gives the status-bar and
  side padding back, so THIS wrapper pads by the safe area - the board then fits what is left, and the
  floating controls need no inset of their own. The page is the board; there is no title bar.
-->
<div
  class="bg-cn-bg relative flex h-full min-h-0 flex-col"
  style="padding-top: var(--safe-area-inset-top, 0px); padding-bottom: var(--safe-area-inset-bottom, 0px); {sideSafePadding()}"
>
  <!-- THE SCRIM COVERS THE WHOLE SCREEN (production audit of 1.8.3, D6: on Android the overlays left an unshaded band of about
       84 px at the top and 60 px at the bottom). The overlays live inside the stage, which is inset by the safe area, so the
       bands outside it are shaded HERE, in the overlay's own tone, whenever an overlay is up. Static and decoration-free. -->
  {#if screenShade}
    <div
      class="pointer-events-none absolute inset-0 z-1"
      aria-hidden="true"
      data-testid="screen-shade"
    >
      <div
        class="absolute inset-x-0 top-0 {screenShade}"
        style="height: var(--safe-area-inset-top, 0px);"
      ></div>
      <div
        class="absolute inset-x-0 bottom-0 {screenShade}"
        style="height: var(--safe-area-inset-bottom, 0px);"
      ></div>
      <div class="absolute inset-y-0 left-0 {screenShade}" style="width: {SAFE_LEFT};"></div>
      <div class="absolute inset-y-0 right-0 {screenShade}" style="width: {SAFE_RIGHT};"></div>
    </div>
  {/if}
  <div
    class="relative min-h-0 flex-1 overflow-hidden"
    style="--ms-anim: {animationFactor(
      settings.animations
    )}; --default-transition-duration: calc(150ms * var(--ms-anim));"
  >
    <!-- The board takes the whole screen; every control floats over it. -->
    <div
      bind:this={viewportEl}
      role="presentation"
      class="bg-cn-bg absolute inset-0 overflow-hidden"
      style="touch-action: none;"
      onwheel={handleWheel}
      onpointerdown={handleViewportPointerDown}
      onpointermove={handleViewportPointerMove}
      onpointerup={handleViewportPointerUp}
      onpointercancel={handleViewportPointerUp}
    >
      <div
        bind:this={layerEl}
        class="absolute top-0 left-0 w-fit will-change-transform"
        style="transform: translate3d({panX}px, {panY}px, 0) scale({scale}); transform-origin: 0 0; transition: {viewTransition
          ? `transform ${viewTransitionMs}ms ease-out`
          : 'none'};"
      >
        <!-- One set of handlers for all cells (delegated), instead of five per cell. -->
        <div
          role="presentation"
          class="grid w-max gap-px [--ms-cell:1.75rem] sm:[--ms-cell:2rem]"
          style="grid-template-columns: repeat({board.width}, var(--ms-cell));"
          onclick={handleGridClick}
          oncontextmenu={handleGridContextMenu}
          onpointerdown={handleGridPointerDown}
        >
          {#each cellViews.views as cell, i (i)}
            <MinesweeperCell
              {cell}
              index={i}
              pending={pendingCell === i}
              highlight={hintCells.includes(i)
                ? hint?.kind === 'wrong-flag'
                  ? 'wrong'
                  : 'hint'
                : null}
            />
          {/each}
        </div>
      </div>

      {#if pressRing}
        <!-- Long-press progress, drawn above the finger so the hand does not cover it. -->
        <svg
          class="ms-press-ring pointer-events-none absolute z-10"
          style="left: {pressRing.x - 22}px; top: {pressRing.y -
            76}px; --ms-ring-ms: {settings.longPressMs}ms;"
          width="44"
          height="44"
          viewBox="0 0 44 44"
          aria-hidden="true"
        >
          <circle cx="22" cy="22" r="18" class="stroke-cn-border fill-none" stroke-width="4" />
          <circle
            cx="22"
            cy="22"
            r="18"
            class="stroke-accent-icon fill-none"
            stroke-width="4"
            stroke-linecap="round"
            transform="rotate(-90 22 22)"
          />
        </svg>
      {/if}

      {#if board.status !== 'playing'}
        {@const isWin = board.status === 'won'}
        <!-- Game-over overlay: scoped to the viewport so the floating controls above it stay reachable. -->
        <div
          class="absolute inset-0 z-10 flex items-center justify-center bg-black/50 p-4"
          transition:fade={{ duration: animationMs(200, settings.animations) }}
        >
          <div
            class="bg-cn-surface pointer-events-auto flex flex-col items-center gap-3 rounded-2xl px-6 py-6 text-center shadow-2xl {isWin
              ? 'shadow-[0_0_40px_-12px_rgba(246,194,50,0.45)]'
              : 'shadow-[0_0_40px_-12px_rgba(239,68,68,0.35)]'}"
            transition:scaleTransition={{
              duration: animationMs(280, settings.animations),
              start: 0.9,
              easing: backOut,
            }}
          >
            {#if isWin}
              <Trophy size={28} class="text-accent-icon" />
            {:else}
              <Bomb size={28} class="text-red-500" />
            {/if}
            <p
              class="text-2xl font-bold sm:text-3xl {isWin
                ? 'ms-win-pulse text-accent-text'
                : 'text-red-500'}"
            >
              {isWin ? m.minesweeper_status_won() : m.minesweeper_status_lost()}
            </p>
            {#if isWin}
              <p
                class="bg-accent/15 text-text-main flex items-center gap-2 rounded-lg px-4 py-2 font-mono text-xl font-bold tabular-nums sm:text-2xl"
              >
                <Timer size={20} class="text-accent-icon shrink-0" strokeWidth={2.5} />
                {m.minesweeper_time({
                  time: formatDurationMs(winDurationMs ?? elapsedMs),
                })}
              </p>
              {#if rankedMode}
                {#if submitPending}
                  <p class="text-text-muted text-sm font-semibold">
                    {m.minesweeper_rank_pending()}
                  </p>
                {:else if winRank != null}
                  <p
                    class="bg-accent/10 text-cn-dark inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-bold"
                  >
                    <Trophy size={14} class="text-accent-icon" strokeWidth={2.5} />
                    {#if winRanksGained > 0}
                      {m.minesweeper_rank_up({
                        rank: String(winRank),
                        gained: String(winRanksGained),
                      })}
                    {:else}
                      {m.minesweeper_rank({ rank: String(winRank) })}
                    {/if}
                  </p>
                {/if}
              {/if}
            {/if}
            <button
              type="button"
              onclick={newGame}
              class="bg-accent text-on-accent hover:bg-accent-hover mt-1 flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-bold transition-colors"
            >
              <RotateCcw size={15} strokeWidth={2.5} />
              {m.minesweeper_new_game()}
            </button>
          </div>
        </div>
      {/if}
    </div>

    <!-- Floating top bar: close + game readout on the left, the leaderboard on the right. -->
    <div
      class="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-2 p-2"
    >
      <div class="flex min-w-0 items-center gap-2">
        <!-- A link, not a button: Back goes to the page the player came from (`data-back-link`). -->
        <a
          href={resolve('/games')}
          data-back-link
          aria-label={m.minesweeper_close()}
          class="ui-icon-button ms-chip text-text-main pointer-events-auto rounded-full shadow-sm backdrop-blur-sm"
        >
          <X size={18} />
        </a>
        <div
          class="ms-chip text-text-main pointer-events-auto flex h-11 items-center gap-3 rounded-full pl-3.5 text-sm font-bold shadow-sm backdrop-blur-sm md:h-[2.375rem]"
        >
          <span
            class="-mx-1.5 flex items-center gap-1.5 rounded-full px-1.5 py-1 leading-none {hint?.kind ===
            'counter'
              ? 'ring-accent ring-2'
              : ''}"
            data-hint={hint?.kind === 'counter' ? 'counter' : undefined}
          >
            <Bomb size={16} class="text-cn-dark" />
            <!-- Reserved for three digits: the pill must not widen or narrow while the count falls (D7). -->
            <span class="inline-block min-w-[3ch] text-right tabular-nums"
              >{remainingMines(board)}</span
            >
            {#if hint?.kind === 'counter'}
              <span class="sr-only">{m.minesweeper_hint_counter_cue()}</span>
            {/if}
          </span>
          <span class="text-text-muted flex items-center gap-1 font-mono leading-none tabular-nums">
            <Timer size={15} />
            <span class="inline-block min-w-[7ch]"
              >{m.minesweeper_time({ time: formatDurationMs(elapsedMs) })}</span
            >
          </span>
          {#if rankedMode}
            <span title={m.minesweeper_ranked()} role="img" aria-label={m.minesweeper_ranked()}>
              <Trophy size={14} class="text-accent-icon" />
            </span>
          {/if}
          <button
            type="button"
            onclick={newGame}
            aria-label={m.minesweeper_new_game()}
            title={m.minesweeper_new_game()}
            class="ui-icon-button text-cn-dark hover:bg-accent/20 rounded-full transition-colors"
          >
            <RotateCcw size={16} strokeWidth={2.5} />
          </button>
        </div>
      </div>
      <div class="flex items-center gap-2">
        <button
          type="button"
          onclick={() => (showSettings = true)}
          aria-label={m.minesweeper_settings()}
          title={m.minesweeper_settings()}
          class="ui-icon-button ms-chip text-text-main pointer-events-auto rounded-full shadow-sm backdrop-blur-sm"
        >
          <Settings size={18} />
        </button>
        <!-- The ranking is the Games page, the one leaderboard (owner, 2026-11-13). -->
        <a
          href={resolve('/games')}
          data-back-link
          aria-label={m.minesweeper_leaderboard()}
          title={m.minesweeper_leaderboard()}
          class="ui-icon-button bg-accent text-on-accent hover:bg-accent-hover pointer-events-auto rounded-full shadow-sm transition-colors"
        >
          <Trophy size={20} strokeWidth={2.5} />
        </a>
      </div>
    </div>

    {#if submitMessage}
      <p
        role="status"
        class="ms-chip pointer-events-none absolute inset-x-3 top-16 z-20 mx-auto w-fit max-w-full rounded-full px-3 py-1 text-center text-xs font-semibold shadow-sm {submitError
          ? 'text-red-err'
          : 'text-green-ok'}"
      >
        {submitMessage}
      </p>
    {/if}

    <!-- Always mounted, so a screen reader announces the line when it fills (a live region must exist first). -->
    <p
      role="status"
      class={hintMessage === null
        ? 'sr-only'
        : `ms-chip pointer-events-none absolute inset-x-3 bottom-20 z-20 mx-auto w-fit max-w-full rounded-full px-3 py-1 text-center text-xs font-semibold shadow-sm ${hint?.kind === 'wrong-flag' ? 'text-red-err' : 'text-text-main'}`}
    >
      {hintMessage ?? ''}
    </p>

    <!-- Mode button, within thumb reach: what a short press does (a long press does the other). -->
    <div class="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center gap-2 p-3">
      <button
        type="button"
        onclick={toggleFlagPrimary}
        aria-pressed={flagPrimary}
        title={m.minesweeper_mode_hint()}
        class="pointer-events-auto flex h-12 min-w-32 items-center justify-center gap-2 rounded-full px-5 text-sm font-bold shadow-md backdrop-blur-sm transition-colors {flagPrimary
          ? 'bg-accent text-on-accent'
          : 'ms-chip text-text-main'}"
      >
        {#if flagPrimary}
          <Flag size={18} strokeWidth={2.5} />
          {m.minesweeper_mode_flag()}
        {:else}
          <Pickaxe size={18} strokeWidth={2.5} />
          {m.minesweeper_mode_dig()}
        {/if}
      </button>
      <!-- ONE pastille for the mode (owner, 2026-11-26): the current mode, a tap opens the mode modal.
           After the first dig it only reminds (the board was generated for it), so it loses its chevron. -->
      <button
        type="button"
        onclick={() => (showModeModal = true)}
        disabled={modeLocked}
        aria-haspopup="dialog"
        aria-label={modeLocked
          ? m.minesweeper_mode_pill_locked({ mode: playModeLabel(mode) })
          : m.minesweeper_mode_pill({ mode: playModeLabel(mode) })}
        title={m.minesweeper_modal_title()}
        class="ms-chip text-text-main pointer-events-auto flex h-12 min-w-32 items-center justify-center gap-2 rounded-full px-4 text-sm font-bold shadow-md backdrop-blur-sm transition-colors disabled:opacity-50"
      >
        <ModeGlyph size={18} strokeWidth={2.5} />
        {playModeShortLabel(mode)}
        <!-- The chevron keeps its room once the mode is locked, so the pill and the bar do not re-centre at the first dig (D7). -->
        <ChevronUp size={16} strokeWidth={2.5} class={modeLocked ? 'invisible' : ''} />
      </button>
      {#if hintOffered}
        <!-- The miner's lamp (unranked only; owner, 2026-11-27, was a bulb): lights what justifies the next certain move, never the move.
             The chip is the wrapper because `.ms-chip` is scoped here and cannot reach into `Button`. -->
        <div
          class="ms-chip pointer-events-auto rounded-full shadow-md backdrop-blur-sm {hintReady
            ? ''
            : 'opacity-50'}"
        >
          <Button
            variant="bare"
            onclick={showHint}
            disabled={!hintReady}
            aria-label={m.minesweeper_hint()}
            title={m.minesweeper_hint()}
            class="text-text-main flex h-12 w-12 items-center justify-center rounded-full"
          >
            <MinerLamp lit={hint !== null} size={26} />
          </Button>
        </div>
      {/if}
    </div>

    {#if showSettings}
      <!-- Settings sheet: how input is read and how the screen moves; never what a move is. -->
      <div
        class="bg-cn-surface absolute inset-0 z-30 flex flex-col"
        transition:fade={{ duration: animationMs(150, settings.animations) }}
      >
        <div class="flex shrink-0 items-center gap-2 p-2">
          <button
            type="button"
            onclick={() => (showSettings = false)}
            aria-label={m.minesweeper_leaderboard_back()}
            class="ui-icon-button text-text-main hover:bg-cn-bg rounded-full transition-colors"
          >
            <ArrowLeft size={20} />
          </button>
          <h2 class="text-cn-dark text-base font-semibold">{m.minesweeper_settings()}</h2>
        </div>
        <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 sm:p-4">
          <!-- The tutorial is a page: leaving for it ends this game, like the close button does. -->
          <a
            href={resolve('/games/tutorial')}
            class="ms-tile text-text-main rounded-lg px-3 py-3 text-sm font-semibold"
          >
            {m.minesweeper_tutorial_open()}
          </a>
          <button
            type="button"
            role="switch"
            aria-checked={settings.doubleTapZoom}
            onclick={() => updateSettings({ doubleTapZoom: !settings.doubleTapZoom })}
            class="ms-tile flex items-center justify-between gap-3 rounded-lg px-3 py-3 text-left"
          >
            <span class="min-w-0">
              <span class="text-text-main block text-sm font-semibold">
                {m.minesweeper_setting_double_tap()}
              </span>
              <span class="text-text-muted block text-xs">
                {m.minesweeper_setting_double_tap_hint()}
              </span>
            </span>
            <span
              class="shrink-0 rounded-full px-3 py-1 text-xs font-bold {settings.doubleTapZoom
                ? 'bg-accent text-on-accent'
                : 'bg-cn-surface text-text-muted'}"
            >
              {settings.doubleTapZoom ? m.minesweeper_setting_on() : m.minesweeper_setting_off()}
            </span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={settings.haptics}
            onclick={() => updateSettings({ haptics: !settings.haptics })}
            class="ms-tile flex items-center justify-between gap-3 rounded-lg px-3 py-3 text-left"
          >
            <span class="text-text-main text-sm font-semibold">
              {m.minesweeper_setting_haptics()}
            </span>
            <span
              class="shrink-0 rounded-full px-3 py-1 text-xs font-bold {settings.haptics
                ? 'bg-accent text-on-accent'
                : 'bg-cn-surface text-text-muted'}"
            >
              {settings.haptics ? m.minesweeper_setting_on() : m.minesweeper_setting_off()}
            </span>
          </button>

          <div class="ms-tile rounded-lg px-3 py-3">
            <label class="flex items-center justify-between gap-3" for="ms-long-press">
              <span class="text-text-main text-sm font-semibold">
                {m.minesweeper_setting_long_press()}
              </span>
              <span class="text-cn-dark font-mono text-sm font-semibold">
                {m.minesweeper_setting_long_press_value({ ms: String(settings.longPressMs) })}
              </span>
            </label>
            <input
              id="ms-long-press"
              type="range"
              min={LONG_PRESS_RANGE.min}
              max={LONG_PRESS_RANGE.max}
              step={LONG_PRESS_RANGE.step}
              value={settings.longPressMs}
              oninput={(e) =>
                updateSettings({ longPressMs: clampLongPressMs(e.currentTarget.valueAsNumber) })}
              class="accent-accent mt-2 w-full"
            />
          </div>

          <div class="ms-tile rounded-lg px-3 py-3">
            <p class="text-text-main mb-2 text-sm font-semibold">
              {m.minesweeper_setting_animations()}
            </p>
            <div role="radiogroup" class="bg-cn-surface flex gap-1 rounded-full p-1">
              {#each ANIMATION_SPEEDS as speed (speed)}
                <button
                  type="button"
                  role="radio"
                  aria-checked={settings.animations === speed}
                  onclick={() => updateSettings({ animations: speed })}
                  class="flex-1 rounded-full px-3 py-1.5 text-sm font-semibold transition-colors {settings.animations ===
                  speed
                    ? 'bg-accent text-on-accent'
                    : 'text-text-muted hover:text-text-main'}"
                >
                  {animationLabel(speed)}
                </button>
              {/each}
            </div>
          </div>
        </div>
      </div>
    {/if}

    {#if showModeModal && !modeLocked}
      <MinesweeperModeModal
        current={mode}
        {level}
        onPlay={chooseMode}
        onClose={dismissModeModal}
        durationMs={animationMs(180, settings.animations)}
      />
    {/if}
  </div>
</div>

<style>
  /* FLAT TONAL, like the cells (user's pick, 2026-11-04): no borders anywhere in the section. A tile is
     the surface pulled 7% toward the text colour, so one rule follows both themes. */
  .ms-tile {
    background: color-mix(in srgb, var(--text-main) 7%, var(--cn-surface));
  }

  /* The same tone for what floats over the board, a little translucent so the board shows through. */
  .ms-chip {
    background: color-mix(
      in srgb,
      color-mix(in srgb, var(--text-main) 9%, var(--cn-surface)) 92%,
      transparent
    );
  }

  /* One-shot glow pulse on the win title; kept CSS-only since it's cheaper than a JS-driven effect. */
  @keyframes ms-win-pulse {
    0%,
    100% {
      text-shadow: 0 0 0 rgba(246, 194, 50, 0);
    }
    50% {
      text-shadow: 0 0 18px rgba(246, 194, 50, 0.85);
    }
  }

  .ms-win-pulse {
    animation: ms-win-pulse calc(900ms * var(--ms-anim, 1)) ease-out calc(150ms * var(--ms-anim, 1))
      1;
  }

  /* The long-press ring stays invisible for the first third, so a plain tap never flashes it, then fills over the rest of the hold. */
  @keyframes ms-ring-in {
    0%,
    30% {
      opacity: 0;
    }
    100% {
      opacity: 1;
    }
  }

  @keyframes ms-ring-fill {
    from {
      stroke-dashoffset: 113;
    }
    to {
      stroke-dashoffset: 0;
    }
  }

  .ms-press-ring {
    animation: ms-ring-in var(--ms-ring-ms) linear forwards;
  }

  .ms-press-ring circle:last-child {
    stroke-dasharray: 113;
    animation: ms-ring-fill var(--ms-ring-ms) linear forwards;
  }
</style>
