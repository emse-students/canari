<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import { onMount, tick, untrack } from 'svelte';
  import { edgeBackOff } from '$lib/actions/edgeBackOff';
  import { followBackLink } from '$lib/navigation/backToOrigin';
  import { fade, scale as scaleTransition } from 'svelte/transition';
  import { backOut } from 'svelte/easing';
  import Button from '$lib/components/ui/Button.svelte';
  import BackArrow from '$lib/components/layout/BackArrow.svelte';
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
  import MinesweeperAchievementBanner from '../games/MinesweeperAchievementBanner.svelte';
  import {
    achievementCard,
    highestTiers,
    type UnlockedAchievement,
  } from '$lib/minesweeper/achievements';
  import { showToast } from '$lib/stores/toast.svelte';
  import { cloneBoard, type TimedMove } from '$lib/minesweeper/replay';
  import {
    createPointerTally,
    deviceClass,
    dominantPointer,
    notePress,
  } from '$lib/minesweeper/playContext';
  import MinesweeperCell from './MinesweeperCell.svelte';
  import {
    HAPTIC_FLAG,
    HAPTIC_LONG_PRESS,
    HAPTIC_LOSS,
    HAPTIC_WIN,
    haptic,
  } from '$lib/minesweeper/haptics';
  import { LongPress } from '$lib/minesweeper/longPress';
  import { isDoubleFlag, type LastFlag } from '$lib/minesweeper/doubleFlag';
  import { chordsOnPress } from '$lib/minesweeper/chordOnPress';
  import type { Insets } from '$lib/minesweeper/view';
  import { VIEW_TRANSITION_BASE_MS, MinesweeperViewport } from '$lib/minesweeper/viewport.svelte';
  import {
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
  import {
    cellKeyTarget,
    createPointerTrail,
    loadFlagPrimary,
    playedByTouch,
    saveFlagPrimary,
  } from '$lib/minesweeper/controls';
  import {
    GAME_PACE_MIN_MOVES,
    cheatVerdict,
    createCheatWatch,
    watchMove,
    watchReveal,
  } from '$lib/minesweeper/cheat';
  import { springTrap } from '$lib/minesweeper/trap';
  import {
    declareMinesweeperAchievement,
    reportMinesweeperLoss,
    resendOwedDeclares,
    type AchievementEvent,
  } from '$lib/minesweeper/api';
  import { lossEvents, noteCellClick, safeCellsLeft } from '$lib/minesweeper/achievementEvents';
  import { flagsPutBy, lossSummaryOf } from '$lib/minesweeper/lossSummary';
  import {
    createInputWitness,
    INPUT_EVENTS,
    isTrustedEvent,
    noteShape,
    pointerShape,
    noteInput,
    scriptedInput,
    witnessDig,
  } from '$lib/minesweeper/trust';
  import {
    createPointerRecorder,
    notePointer,
    incoherentPointer,
    pointerSampleOf,
    pointerSignals,
  } from '$lib/minesweeper/pointerSignals';
  import { AUDIT_EVERY_DIGS, boardTampered, watchDom } from '$lib/minesweeper/domAudit';
  import { m } from '$lib/paraglide/messages';
  import {
    clearInProgress,
    loadInProgress,
    restoreBoard,
    saveInProgress,
    snapshotGame,
    type InProgressGame,
  } from '$lib/minesweeper/inProgress';
  import { startPaintWatch } from '$lib/minesweeper/paintWatch';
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

  const viewTransitionMs = $derived(animationMs(VIEW_TRANSITION_BASE_MS, settings.animations));
  /** Room kept free around the board for the floating controls (top bar, mode button). */
  const FIT_INSETS: Insets = { top: 64, right: 8, bottom: 88, left: 8 };

  /**
   * The engine's board. The engine mutates it in place, so it is `$state.raw` (never proxied, never
   * deep-tracked) and `commit()` publishes a change by replacing the object - the cells array inside
   * keeps its identity. What the screen draws per cell is `cellViews`, not these cells.
   */
  let board = $state.raw<MinesweeperBoard>(createBoard(DEFAULT_CONFIG));
  /** One view object per cell, replaced only when that cell changed (see `cellViews.ts`). */
  let cellViews = $state.raw(EMPTY_CELL_VIEWS);
  /** The one long-press implementation (`longPress.ts`), shared with the lesson grid. */
  const longPress = new LongPress({
    delayMs: () => settings.longPressMs,
    onFire: (cell) => {
      pressRing = null;
      buzz(HAPTIC_LONG_PRESS);
      secondaryAction(cell % board.width, Math.floor(cell / board.width));
    },
  });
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

  /**
   * Escape on the page, as it closed the old modal: the settings panel first, then the Back link
   * (a click on it, so the page's own `data-back-link` navigation runs). The mode modal owns its
   * Escape while it is open, so nothing here answers then.
   */
  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') {
      onCellKey(e);
      return;
    }
    if (e.defaultPrevented || showModeModal) return;
    if (showSettings) {
      console.debug('[minesweeper] Escape closes the settings panel');
      showSettings = false;
      return;
    }
    followBackLink();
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
  /** Flags put on the board in this game (a flag on a hidden cell, the mines a chord flagged; lifts not subtracted): the loss summary's count. */
  let flagsPut = 0;
  /**
   * What a RANKED game has shown of a cheat (`cheat.ts`): its pace, and the reveals the numbers could not have
   * told safe. A fresh one with every game; unranked games are not watched, nothing of them is submitted.
   */
  let cheatWatch = createCheatWatch();
  /** The last trusted input and the digs made with none behind them (`trust.ts`): a script's digs have no hand. */
  let inputWitness = createInputWitness();
  /** The trusted presses of this game per pointer kind (`playContext.ts`), sent with a ranked win as context. */
  let pointerTally = createPointerTally();
  /** How the trusted mouse moved this game (`pointerSignals.ts`), sent with a ranked win for the server to judge. */
  let pointerRecorder = createPointerRecorder();
  /** The grid of cells, audited for anything the game did not draw (`domAudit.ts`). */
  let gridEl: HTMLElement | null = $state(null);
  /** Something other than the game drew on the board during this game: evidence for a moderator, never a verdict. */
  let domTampered = false;
  let rankedDigs = 0;
  /** Set once `startMinesweeperChallenge` succeeds; null means casual (unranked) play. */
  let challengeId = $state<string | null>(null);
  /** Epoch ms the held challenge expires at: a declaration of a game that never started is settled past it. */
  let challengeUntil: number | undefined;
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
  /** What the last accepted submit unlocked (announced on the win overlay only). */
  let winAchievements = $state<UnlockedAchievement[]>([]);
  /** What the phone declared about this game (a loss shape, a hundred taps): announced by the end-of-game banner only. */
  let declaredAchievements = $state<UnlockedAchievement[]>([]);
  /** The anti-cheat trap fired on a dig of this game. */
  let trapSprung = false;
  /** Safe cells still hidden just before the latest reveal. */
  let safeLeftBeforeDig = 0;
  /** Taps per cell of this ranked game, for the hundred-taps event. */
  let cellTaps = new Map<number, number>();
  /** Server-scored duration when submit succeeds; falls back to local elapsed. */
  let winDurationMs = $state<number | null>(null);

  // --- Pan / zoom: the shared viewport (`viewport.svelte.ts`, also the replay's) -----------------
  const vp = new MinesweeperViewport({
    insets: FIT_INSETS,
    transitionMs: () => viewTransitionMs,
    onViewGesture: (kind) => {
      clearLongPressTimer();
      if (kind === 'pan') longPress.fired = false;
    },
    onRelease: () => {
      // A finger lifted before the long press fired is a tap, not a hold.
      if (!longPress.fired) clearLongPressTimer();
    },
  });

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

  /** Epoch ms of the first dig, for the saved game's wall clock (`inProgress.ts`). */
  let gameStartedAtMs = 0;

  /** `alreadyMs` is the time a resumed game had already run, so the clock goes on from there. */
  function startTimer(alreadyMs = 0) {
    stopTimer();
    startTimeMs = performance.now() - alreadyMs;
    gameStartedAtMs = Date.now() - alreadyMs;
    elapsedMs = alreadyMs;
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

  /**
   * Resets to a fresh, blank board. Mines aren't placed and no server challenge is
   * requested yet - both happen lazily on the first dig, via `digWithSeedIfNeeded`.
   */
  function startGame() {
    stopTimer();
    vp.stopGlide();
    clearLongPressTimer();
    moves = [];
    flagsPut = 0;
    cheatWatch = createCheatWatch();
    inputWitness = createInputWitness();
    pointerTally = createPointerTally();
    pointerRecorder = createPointerRecorder();
    domTampered = false;
    rankedDigs = 0;
    submitMessage = null;
    submitError = false;
    submitPending = false;
    winRank = null;
    winRanksGained = 0;
    winAchievements = [];
    declaredAchievements = [];
    trapSprung = false;
    safeLeftBeforeDig = 0;
    cellTaps = new Map();
    winDurationMs = null;
    challengeId = null;
    challengeUntil = undefined;
    rankedMode = false;
    firstClickBusy = false;
    pendingCell = null;
    vp.resetTap();
    elapsedMs = 0;
    installBoard(createBoard(DEFAULT_CONFIG));
  }

  /** Waits for the DOM to settle after a board change, then fits/centers the viewport. */
  async function afterBoardChange() {
    await tick();
    vp.centerView();
  }

  /**
   * A ranked game LEFT before its end (a new game asked while this one runs) is an abandon: its summary is sent like a
   * loss's, so the player's own totals count it (owner, 2026-12-26). A game with no dig, or one the anti-cheat trapped,
   * sends nothing.
   */
  function reportAbandon() {
    if (!rankedMode || !challengeId || board.status !== 'playing' || !board.minesPlaced) return;
    if (!moves.some((mv) => mv.type === 'reveal')) return;
    console.debug('[minesweeper] ranked game abandoned, summary owed');
    void reportMinesweeperLoss(
      challengeId,
      lossSummaryOf(board, flagsPut, moves[moves.length - 1]?.t ?? elapsedMs),
      challengeUntil
    );
  }

  function newGame() {
    reportAbandon();
    const userId = currentUserId();
    if (userId) clearInProgress(userId);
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
    challengeUntil = undefined;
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
          const until = Date.parse(challenge.expiresAt);
          challengeUntil = Number.isNaN(until) ? undefined : until;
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
      keepGame();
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
      winAchievements = result.achievements ?? [];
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
    if (!domTampered && boardTampered(vp.layerEl ?? null, gridEl, board.cells.length))
      domTampered = true;
    keepPendingSubmit(userId, {
      challengeId,
      moves,
      claimedDurationMs,
      domTampered,
      pointerType: dominantPointer(pointerTally) ?? undefined,
      deviceClass: deviceClass(),
      pointerSignals: pointerSignals(pointerRecorder) ?? undefined,
    });
    submitPending = true;
    winRank = null;
    winRanksGained = 0;
    winAchievements = [];
    try {
      const outcome = await deliverPendingSubmit(userId, challengeId);
      if (outcome) applyOutcome(outcome);
      // The server just answered: the moment to send again what an offline spell left owed.
      if (outcome?.kind === 'accepted') void resendOwed('banner');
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
    if (board.status === 'lost' && rankedMode && challengeId) {
      const reveals = moves.filter((mv) => mv.type === 'reveal').length;
      for (const event of lossEvents({ trapped: trapSprung, reveals, safeLeftBeforeDig }))
        void declareEvent(event, challengeId);
      // A game the trap lost was not played by hand: it sends no summary, like it earns no loss medal.
      if (!trapSprung)
        void reportMinesweeperLoss(
          challengeId,
          lossSummaryOf(board, flagsPut, elapsedMs),
          challengeUntil
        );
    }
  }

  /**
   * Sends again what is still owed. After a win, what it unlocks joins the end-of-game banner; at OPEN there is no
   * end screen (and the board is reset right after), so it is announced by one toast, the app's pattern.
   */
  async function resendOwed(announce: 'banner' | 'toast') {
    const unlocked = await resendOwedDeclares();
    if (unlocked.length === 0) return;
    console.debug('[minesweeper] owed declarations unlocked', { count: unlocked.length, announce });
    if (announce === 'banner') {
      declaredAchievements = [...declaredAchievements, ...unlocked];
      return;
    }
    const names = highestTiers(unlocked)
      .map((item) => achievementCard(item)?.name)
      .filter((name): name is string => Boolean(name));
    if (names.length === 0) return;
    const text = names.join(', ');
    showToast(
      names.length === 1
        ? m.minesweeper_ach_toast_one({ names: text })
        : m.minesweeper_ach_toast_many({ names: text }),
      'info'
    );
  }

  /** Tells the server one fact only the phone saw; what it unlocks joins the end-of-game banner. Best effort: the call never throws. */
  async function declareEvent(event: AchievementEvent, withChallenge?: string) {
    const unlocked = await declareMinesweeperAchievement(
      event,
      withChallenge,
      withChallenge ? challengeUntil : undefined
    );
    if (unlocked.length > 0) declaredAchievements = [...declaredAchievements, ...unlocked];
  }

  /**
   * THE PAGE IS THE GAME: mounting it starts a fresh one and leaving it ends whatever runs. It was an
   * effect on the modal's `open` flag, which stayed mounted behind a portal; a route is mounted once
   * per visit, so the reset is the mount.
   */
  onMount(() => {
    // A declaration the server never answered (offline) is sent again now: a natural moment, no timer.
    void resendOwed('toast');
    startGame();
    void afterBoardChange();
    const userId = currentUserId();
    const saved = userId ? loadInProgress(userId, Date.now()) : null;
    if (userId && saved) resumeGame(userId, saved);
    // The witness of a white board: it speaks only when the screen stops repainting or the board's geometry is wrong.
    const stopPaintWatch = startPaintWatch(
      () => {
        const layer = vp.layerEl;
        if (!layer || !gridEl) return null;
        return {
          connected: layer.isConnected && gridEl.isConnected,
          layerWidth: layer.offsetWidth,
          layerHeight: layer.offsetHeight,
          scale: vp.scale,
          panX: vp.panX,
          panY: vp.panY,
          gridChildren: gridEl.children.length,
          cells: board.cells.length,
        };
      },
      () => ({
        moves: moves.length,
        status: board.status,
        ranked: rankedMode,
        scale: vp.scale,
        domNodes: document.getElementsByTagName('*').length,
      })
    );
    const onVisibility = () =>
      console.debug('[minesweeper] page visibility', {
        state: document.visibilityState,
        moves: moves.length,
      });
    document.addEventListener('visibilitychange', onVisibility);
    // The browser's own input events, seen at the window before any handler: what a dig is judged against.
    const stopTrail = pointerTrail.attach();
    const seeInput = (e: Event) => {
      const trusted = isTrustedEvent(e);
      noteInput(inputWitness, trusted, performance.now());
      const shape = pointerShape(e);
      if (shape) {
        noteShape(inputWitness, trusted, shape);
        notePress(pointerTally, trusted, shape.type, shape.pointerType);
      }
      if (trusted) {
        const sample = pointerSampleOf(e);
        if (sample) notePointer(pointerRecorder, sample);
      }
    };
    for (const type of INPUT_EVENTS)
      window.addEventListener(type, seeInput, { capture: true, passive: true });
    const stopDomWatch = watchDom(vp.layerEl ?? null, () => {
      if (!domTampered) console.warn('[minesweeper] the board was drawn on by something else');
      domTampered = true;
    });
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
      for (const type of INPUT_EVENTS)
        window.removeEventListener(type, seeInput, { capture: true });
      stopTrail();
      stopSettled();
      stopDomWatch();
      stopPaintWatch();
      document.removeEventListener('visibilitychange', onVisibility);
      stopTimer();
      clearLongPressTimer();
      vp.dispose();
    };
  });

  /** Keeps the fit current when the screen changes (rotation, window resize, keyboard); refits only a view the player has not moved. */
  $effect(() => {
    const el = vp.viewportEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => vp.refit());
    observer.observe(el);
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
    keepGame();
    // The next move clears the bulb: what it lit was read from the board before it.
    hint = null;
    cellViews = syncCellViews(board.cells, cellViews).next;
  }

  /**
   * Writes the game in progress after every move (`inProgress.ts`), and forgets it the moment the game ends: a white
   * screen or a killed process then costs a reload, not the score. Nothing is written before the first dig has
   * started the clock.
   */
  function keepGame() {
    const userId = currentUserId();
    if (!userId) return;
    if (board.status !== 'playing') {
      clearInProgress(userId);
      return;
    }
    if (!board.minesPlaced || timerHandle === null || moves.length === 0) return;
    saveInProgress(
      userId,
      snapshotGame(board, {
        moves,
        challengeId,
        challengeUntil: challengeUntil ?? null,
        rankedMode,
        startedAtMs: gameStartedAtMs,
        nowMs: Date.now(),
      })
    );
  }

  /** Puts a saved game back on screen and lets its clock run on, wall time included. */
  function resumeGame(userId: string, saved: InProgressGame) {
    const restored = restoreBoard(saved);
    if (!restored) {
      clearInProgress(userId);
      return;
    }
    console.info('[minesweeper] resuming the game in progress', {
      moves: saved.moves.length,
      ranked: saved.rankedMode,
    });
    installBoard(restored);
    moves = saved.moves.map((mv) => ({ ...mv }));
    challengeId = saved.challengeId;
    challengeUntil = saved.challengeUntil ?? undefined;
    rankedMode = saved.rankedMode;
    showModeModal = false;
    startTimer(Math.max(Date.now() - saved.startedAtMs, moves[moves.length - 1]?.t ?? 0));
    showToast(m.minesweeper_resumed(), 'info');
  }

  function clearLongPressTimer() {
    longPress.cancel();
    pressRing = null;
  }

  /**
   * THE TRAP (owner, 2026-12-02): a ranked game judged a cheat (`cheat.ts`: a pace, leaps or rhythm no hand holds, a whole game
   * won faster than a hand plays, or reveals
   * the numbers could not have told safe, past one chance in a million; or `trust.ts`: digs no trusted input came before) has a mine put under the cell it is
   * about to open (`trap.ts`), so the game is lost the way an unlucky one is. Nothing is said, and the line below
   * is deliberately plain: the console is where a cheater reads. The server judges the same evidence on the
   * log it receives, which is what holds when this client is patched.
   */
  function guardRankedReveal(index: number, t: number) {
    watchMove(cheatWatch, t, index % board.width, Math.floor(index / board.width));
    watchReveal(cheatWatch, board, index);
    // A dig with no trusted input behind it (`trust.ts`): a few of them are a script, and are trapped like a pace.
    witnessDig(inputWitness, performance.now());
    if (
      ++rankedDigs % AUDIT_EVERY_DIGS === 0 &&
      boardTampered(vp.layerEl ?? null, gridEl, board.cells.length)
    )
      domTampered = true;
    // The whole-game pace is judged on the move that wins (`cheatVerdict`): a dry run on a copy says whether this one does.
    const wins =
      board.minesPlaced &&
      cheatWatch.moveCount >= GAME_PACE_MIN_MOVES &&
      revealCell(cloneBoard(board), index % board.width, Math.floor(index / board.width)).status ===
        'won';
    // A pointer that contradicts itself (`pointerSignals.ts`): pressure, hold time and fractions no mouse produces.
    const incoherent = incoherentPointer(pointerRecorder);
    if (incoherent) console.debug('[minesweeper] the pointer contradicts itself', { incoherent });
    if (cheatVerdict(cheatWatch, wins) === null && !scriptedInput(inputWitness) && !incoherent)
      return;
    if (springTrap(board, index)) {
      trapSprung = true;
      console.debug('[minesweeper] reveal settled', { index });
    }
  }

  function dig(x: number, y: number) {
    if (board.status !== 'playing') return;
    const cell = board.cells[y * board.width + x];
    // Ghost taps after a long-press flag must not log a no-op reveal (breaks server replay).
    if (cell.state === 'flagged') return;
    const t = moveTime();
    safeLeftBeforeDig = safeCellsLeft(board);
    if (rankedMode && challengeId) guardRankedReveal(y * board.width + x, t);
    moves.push({ type: 'reveal', x, y, t });
    const flagsBefore = board.flagCount;
    revealCell(board, x, y);
    flagsPut += flagsPutBy(flagsBefore, board.flagCount);
    commit();
    handlePostMove();
  }

  /** The last flag toggle by pointer, so a double click does not put the flag on and straight off. */
  let lastFlag: LastFlag | null = null;

  /** `flag` for a click, a tap or a hold: a second toggle of the same cell too soon is a double click and is dropped. The keys call `flag` itself. */
  function flagByPointer(x: number, y: number) {
    const now = performance.now();
    if (isDoubleFlag(lastFlag, y * board.width + x, now)) return;
    lastFlag = { cell: y * board.width + x, at: now };
    flag(x, y);
  }

  function flag(x: number, y: number) {
    if (board.status !== 'playing') return;
    const cell = board.cells[y * board.width + x];
    if (cell.state === 'revealed') return;
    const t = moveTime();
    if (rankedMode && challengeId) watchMove(cheatWatch, t, x, y);
    moves.push({ type: 'flag', x, y, t });
    const flagsBefore = board.flagCount;
    toggleFlag(board, x, y);
    flagsPut += flagsPutBy(flagsBefore, board.flagCount);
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
      flagByPointer(x, y);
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
    else flagByPointer(x, y);
  }

  /** The cell a pointer event landed on, by delegation from the grid; null off any cell. */
  function cellIndexOf(e: Event): number | null {
    const el = (e.target as Element | null)?.closest<HTMLElement>('[data-cell]');
    return el ? Number(el.dataset.cell) : null;
  }

  /**
   * Every tap is counted, the one that starts the game included (no challenge exists yet at that tap); the
   * declaration waits for the tap that reaches the count, by when the challenge is known.
   */
  function countCellTap(i: number) {
    if (noteCellClick(cellTaps, i)) {
      if (rankedMode && challengeId) void declareEvent('cell_clicks_100', challengeId);
      else
        console.debug(
          '[minesweeper] hundred taps on one cell in a game that is not ranked: not declared'
        );
    }
  }

  /** Where the mouse last was, to give the keys a cell (`controls.ts`). */
  const pointerTrail = createPointerTrail();

  /**
   * THE KEYS (owner, 2026-12-17): `A` digs and `Z` flags the cell under the mouse, whatever the short press does. They
   * run the actions the clicks run (`digWithSeedIfNeeded`, `flag`, the tap count), so the first move, its challenge,
   * the chord, the haptics and the animations are the same. Nothing acts under a modal, a settings panel, a pan, a
   * press in progress or a finished game.
   */
  function onCellKey(e: KeyboardEvent) {
    if (showModeModal || showSettings || vp.panning || vp.pointerCount > 0) return;
    if (board.status !== 'playing') return;
    const target = cellKeyTarget(e, pointerTrail, gridEl);
    if (!target) return;
    e.preventDefault();
    const { x, y } = { x: target.index % board.width, y: Math.floor(target.index / board.width) };
    console.debug('[minesweeper] key', target.action, { index: target.index });
    if (target.action === 'dig') {
      countCellTap(target.index);
      void digWithSeedIfNeeded(x, y);
    } else if (!board.minesPlaced) {
      // As a right click: the very first action of a game always digs.
      void digWithSeedIfNeeded(x, y);
    } else if (board.cells[target.index].state !== 'revealed') {
      buzz(HAPTIC_FLAG);
      flag(x, y);
    }
  }

  /** Tap or left click. A second quick touch-tap on the same cell that dug zooms instead of acting again. */
  function handleGridClick(e: MouseEvent) {
    const i = cellIndexOf(e);
    if (i === null) return;
    if (vp.justPanned) {
      // The gesture that just ended panned the view; swallow the trailing click.
      vp.justPanned = false;
      return;
    }
    if (longPress.consumeFired()) {
      // The long press already ran the secondary action; swallow the trailing click.
      return;
    }
    if (settings.doubleTapZoom && vp.lastPointerType === 'touch' && !shortPressFlags(i)) {
      if (vp.doubleTap(i, e.clientX, e.clientY)) return;
    } else {
      vp.resetTap();
    }
    countCellTap(i);
    primaryAction(i % board.width, Math.floor(i / board.width));
  }

  function handleGridContextMenu(e: MouseEvent) {
    e.preventDefault();
    // A touch long press already ran the secondary action (its flag is cleared by the next
    // pointerdown or the swallowed click), and the synthetic contextmenu it raises must not run it twice.
    if (longPress.fired || vp.lastPointerType === 'touch') return;
    const i = cellIndexOf(e);
    if (i === null) return;
    clearLongPressTimer();
    secondaryAction(i % board.width, Math.floor(i / board.width));
  }

  /** The shared leave rule (`LongPress.leave`), plus the ring this board draws. */
  function handleGridPointerLeave() {
    longPress.leave();
    pressRing = null;
  }

  /**
   * Arms the long press on the cell under a finger, a pen or the mouse's left button and shows its
   * progress ring. Any press first forgets a previous hold's fired flag, so a hold released off the
   * grid (no click) cannot swallow the next click or right-click.
   */
  function handleGridPointerDown(e: PointerEvent) {
    if (vp.pointerCount > 0) return;
    longPress.fired = false;
    if (!LongPress.arms(e)) return;
    const i = cellIndexOf(e);
    if (i === null) return;
    clearLongPressTimer();
    if (chordsOnPress(board, i, vp.scale, vp.fitScale)) {
      // The chord runs on the touch itself (owner, 2026-12-19): no waiting for the release or the long press.
      console.debug('[minesweeper] chord on press', { cell: i });
      longPress.fired = true; // the click that ends this press is the chord's, not a second action
      countCellTap(i);
      void digWithSeedIfNeeded(i % board.width, Math.floor(i / board.width));
      return;
    }
    const rect = vp.viewportEl?.getBoundingClientRect();
    if (rect) pressRing = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    longPress.arm(i);
  }
</script>

<!--
  A FULL-SCREEN PLACE (`isFullScreenPlace`): the shell draws no chrome and gives the status-bar and
  side padding back, so THIS wrapper pads by the safe area - the board then fits what is left, and the
  floating controls need no inset of their own. The page is the board; there is no title bar.
-->
<svelte:window onkeydown={onWindowKeydown} />

<h1 class="sr-only">{m.minesweeper_title()}</h1>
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
      bind:this={vp.viewportEl}
      {@attach fromAction(edgeBackOff)}
      role="presentation"
      class="bg-cn-bg absolute inset-0 overflow-hidden"
      style="touch-action: none;"
      onwheel={vp.handleWheel}
      onpointerdown={vp.handlePointerDown}
      onpointermove={vp.handlePointerMove}
      onpointerup={vp.handlePointerUp}
      onpointercancel={vp.handlePointerUp}
    >
      <div
        bind:this={vp.layerEl}
        class="absolute top-0 left-0 w-fit will-change-transform"
        style={vp.layerStyle}
      >
        <!-- One set of handlers for all cells (delegated), instead of five per cell. -->
        <div
          bind:this={gridEl}
          role="presentation"
          class="grid w-max gap-px [--ms-cell:1.75rem] sm:[--ms-cell:2rem]"
          style="grid-template-columns: repeat({board.width}, var(--ms-cell));"
          onclick={handleGridClick}
          oncontextmenu={handleGridContextMenu}
          onpointerdown={handleGridPointerDown}
          onpointerleave={handleGridPointerLeave}
        >
          {#each cellViews.views as cell, i (i)}
            <MinesweeperCell
              {cell}
              index={i}
              pending={pendingCell === i}
              highlight={
                hintCells.includes(i) ? (hint?.kind === 'wrong-flag' ? 'wrong' : 'hint') : null
              }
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
        {const isWin = $derived(board.status === 'won')}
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
            {#if winAchievements.length > 0 || declaredAchievements.length > 0}
              <MinesweeperAchievementBanner
                unlocked={[...winAchievements, ...declaredAchievements]}
              />
            {/if}
            <Button type="button" onclick={newGame} class="mt-1">
              <RotateCcw size={15} strokeWidth={2.5} />
              {m.minesweeper_new_game()}
            </Button>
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
        <BackArrow
          href={resolve('/games')}
          glyph={X}
          iconSize={18}
          variant="bare"
          label={m.minesweeper_close()}
          class="ui-icon-button ms-chip text-text-main pointer-events-auto rounded-full shadow-sm backdrop-blur-sm"
        />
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
            <span class="inline-block min-w-[3ch] text-right tabular-nums">
              {remainingMines(board)}
            </span>
            {#if hint?.kind === 'counter'}
              <span class="sr-only">{m.minesweeper_hint_counter_cue()}</span>
            {/if}
          </span>
          <span class="text-text-muted flex items-center gap-1 font-mono leading-none tabular-nums">
            <Timer size={15} />
            <span class="inline-block min-w-[7ch]">
              {m.minesweeper_time({ time: formatDurationMs(elapsedMs) })}
            </span>
          </span>
          {#if rankedMode}
            <span title={m.minesweeper_ranked()} role="img" aria-label={m.minesweeper_ranked()}>
              <Trophy size={14} class="text-accent-icon" />
            </span>
          {/if}
          <Button
            variant="bare"
            type="button"
            onclick={newGame}
            aria-label={m.minesweeper_new_game()}
            title={m.minesweeper_new_game()}
            class="ui-icon-button text-cn-dark hover:bg-accent/20 rounded-full transition-colors"
          >
            <RotateCcw size={16} strokeWidth={2.5} />
          </Button>
        </div>
      </div>
      <div class="flex items-center gap-2">
        <Button
          variant="bare"
          type="button"
          onclick={() => (showSettings = true)}
          aria-label={m.minesweeper_settings()}
          title={m.minesweeper_settings()}
          class="ui-icon-button ms-chip text-text-main pointer-events-auto rounded-full shadow-sm backdrop-blur-sm"
        >
          <Settings size={18} />
        </Button>
        <!-- The ranking is the Games page, the one leaderboard (owner, 2026-11-13). -->
        <BackArrow
          href={resolve('/games')}
          glyph={Trophy}
          variant="bare"
          label={m.minesweeper_leaderboard()}
          title={m.minesweeper_leaderboard()}
          strokeWidth={2.5}
          iconSize={20}
          class="ui-icon-button bg-accent text-on-accent hover:bg-accent-hover pointer-events-auto rounded-full shadow-sm transition-colors"
        />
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
      class={
        hintMessage === null
          ? 'sr-only'
          : `ms-chip pointer-events-none absolute inset-x-3 bottom-20 z-20 mx-auto w-fit max-w-full rounded-full px-3 py-1 text-center text-xs font-semibold shadow-sm ${hint?.kind === 'wrong-flag' ? 'text-red-err' : 'text-text-main'}`
      }
    >
      {hintMessage ?? ''}
    </p>

    <!-- Mode button, within thumb reach: what a short press does (a long press does the other). -->
    <div class="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center gap-2 p-3">
      <Button
        variant="bare"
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
      </Button>
      <!-- ONE pastille for the mode (owner, 2026-11-26): the current mode, a tap opens the mode modal.
           After the first dig it only reminds (the board was generated for it), so it loses its chevron. -->
      <Button
        variant="bare"
        type="button"
        onclick={() => (showModeModal = true)}
        disabled={modeLocked}
        aria-haspopup="dialog"
        aria-label={
          modeLocked
            ? m.minesweeper_mode_pill_locked({ mode: playModeLabel(mode) })
            : m.minesweeper_mode_pill({ mode: playModeLabel(mode) })
        }
        title={m.minesweeper_modal_title()}
        class="ms-chip text-text-main pointer-events-auto flex h-12 min-w-32 items-center justify-center gap-2 rounded-full px-4 text-sm font-bold shadow-md backdrop-blur-sm transition-colors disabled:opacity-50"
      >
        <ModeGlyph size={18} strokeWidth={2.5} />
        {playModeShortLabel(mode)}
        <!-- The chevron keeps its room once the mode is locked, so the pill and the bar do not re-centre at the first dig (D7). -->
        <ChevronUp size={16} strokeWidth={2.5} class={modeLocked ? 'invisible' : ''} />
      </Button>
      {#if hintOffered}
        <!-- The miner's lamp (unranked only; owner, 2026-11-27, was a bulb): lights what justifies the next certain move, never the move.
             Disabled while no move is certain: the bare Button dims itself. -->
        <Button
          variant="bare"
          onclick={showHint}
          disabled={!hintReady}
          aria-label={m.minesweeper_hint()}
          title={m.minesweeper_hint()}
          class="ms-chip text-text-main pointer-events-auto flex h-12 w-12 items-center justify-center rounded-full shadow-md backdrop-blur-sm"
        >
          <MinerLamp lit={hint !== null} size={26} />
        </Button>
      {/if}
    </div>

    {#if showSettings}
      <!-- Settings sheet: how input is read and how the screen moves; never what a move is. -->
      <div
        class="bg-cn-surface absolute inset-0 z-30 flex flex-col"
        transition:fade={{ duration: animationMs(150, settings.animations) }}
      >
        <div class="flex shrink-0 items-center gap-2 p-2">
          <BackArrow
            variant="bare"
            onclick={() => (showSettings = false)}
            label={m.minesweeper_leaderboard_back()}
            class="ui-icon-button text-text-main hover:bg-cn-bg rounded-full transition-colors"
          />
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
          <!-- The two keys, for a mouse or a touchpad only: a finger has no keyboard to name. -->
          {#if !playedByTouch()}
            <p class="text-text-muted px-1 text-sm" data-testid="minesweeper-keys-hint">
              {m.minesweeper_controls_keys()}
            </p>
          {/if}
          <Button
            variant="bare"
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
          </Button>

          <Button
            variant="bare"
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
          </Button>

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
                updateSettings({ longPressMs: clampLongPressMs(e.currentTarget.valueAsNumber) })
              }
              class="accent-accent mt-2 w-full"
            />
          </div>

          <div class="ms-tile rounded-lg px-3 py-3">
            <p class="text-text-main mb-2 text-sm font-semibold">
              {m.minesweeper_setting_animations()}
            </p>
            <div role="radiogroup" class="bg-cn-surface flex gap-1 rounded-full p-1">
              {#each ANIMATION_SPEEDS as speed (speed)}
                <Button
                  variant="bare"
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
                </Button>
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
  :global(.ms-tile) {
    background: color-mix(in srgb, var(--text-main) 7%, var(--cn-surface));
  }

  /* The same tone for what floats over the board, a little translucent so the board shows through. */
  :global(.ms-chip) {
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
