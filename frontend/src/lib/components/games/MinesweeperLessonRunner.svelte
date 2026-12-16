<script lang="ts">
  import { ArrowLeft, ChevronRight, RotateCcw } from '@lucide/svelte';
  import { resolve } from '$app/paths';
  import Button from '$lib/components/ui/Button.svelte';
  import LePic, { type PicMood, type PicPose } from '$lib/components/games/LePic.svelte';
  import MinerLamp from '$lib/components/games/MinerLamp.svelte';
  import MinesweeperMiniGrid from '$lib/components/games/MinesweeperMiniGrid.svelte';
  import MinesweeperControlsChoice from '$lib/components/games/MinesweeperControlsChoice.svelte';
  import { loadFlagPrimary, playedByTouch, saveFlagPrimary } from '$lib/minesweeper/controls';
  import {
    continueAfter,
    countDone,
    shortName,
    tutorialPathHref,
    type LessonPlace,
  } from '$lib/minesweeper/tutorial/path';
  import {
    markLampUsed,
    markLessonDone,
    trainingComplete,
    loadTutorialProgress,
  } from '$lib/minesweeper/tutorial/progress';
  import { declareMinesweeperAchievement } from '$lib/minesweeper/api';
  import { m } from '$lib/paraglide/messages';

  /**
   * ONE LESSON OF THE TUTORIAL, as a screen (owner, 2026-11-27): Le Pic beside a speech bubble that says the
   * goal and then each step of the lamp, the playable mini-grid with its marks, the legend of the three
   * colours, and a bottom bar - restart, the miner's lamp, skip. Solving the lesson (the mini-grid says so,
   * once) records it as done on this device and shows the solved state in the bubble's place (the title, the position) and in the bar's place (next lesson, back), the grid staying on screen. The lessons and their proofs are
   * `lessons.ts` / `patterns.ts`, untouched: this is only how one is read.
   * docs/wiki/frontend/modules/minesweeper.md, "The tutorial path"
   */
  interface Props {
    place: LessonPlace;
  }

  let { place }: Props = $props();

  type Outcome = 'playing' | 'solved' | 'lost';

  const lesson = $derived(place.lesson);
  /** Bumped by a restart, so the mini-grid is a new component each time. */
  let attempt = $state(0);
  /** The step of the lesson's hints being shown, or null. */
  let hintStep = $state<number | null>(null);
  let outcome = $state<Outcome>('playing');
  let progress = $state(loadTutorialProgress());
  /** The solved panel's title: focused when the panel appears, so a screen reader announces the success. */
  let solvedTitle = $state<HTMLElement | null>(null);

  const done = $derived(new Set(progress.done));
  const familyTotal = $derived(place.family.lessons.length);
  const familyDone = $derived(countDone(place.family.lessons, done));
  const stepCount = $derived(lesson.hints.length);
  /** One dot per step of the lamp. */
  const stepDots = $derived(Array.from({ length: stepCount }, (_, i) => i));
  const lastStep = $derived(hintStep !== null && hintStep + 1 >= stepCount);
  /** The lamp pulses until it was pressed once on this device. */
  const pulse = $derived(hintStep === null && !progress.lampUsed);
  /** The ONE height of the bottom bar, shared by the playing bar and the solved panel so the board never gains or loses a row at the solve. */
  const barHeight = 'min-h-20';
  const isPattern = $derived(place.tab === 'patterns');

  /**
   * THE GESTURES (owner, 2026-11-27): asked once, before the first lesson, and stored where the game reads
   * them; the grid says them in one quiet line, with a way to swap them.
   */
  const stored = loadFlagPrimary();
  let chosen = $state(stored !== null);
  let flagPrimary = $state(stored ?? false);
  const touch = playedByTouch();

  /**
   * THE CHOICE CARD MAY NOT SQUEEZE THE BOARD (read 2026-12-02, 130 % zoom on a 985x640 window: the card left the board 75 px,
   * its grid cut on 48 of 136 captures). While the card is up on a SHORT window the lesson stops being a fixed-height column:
   * it takes its natural height, the board region keeps a floor tall enough for the tallest lesson, and the page scrolls
   * (the card heals itself at the first tap). Pure CSS, the `short` variant of `app.css`, the one breakpoint of the lesson.
   */
  const choosing = $derived(outcome !== 'solved' && !chosen);
  const choosingSection = 'short:h-auto short:flex-none short:min-h-fit';
  const choosingRegion = 'short:min-h-80';

  function chooseGestures(value: boolean) {
    flagPrimary = value;
    chosen = true;
    saveFlagPrimary(value);
  }

  /** What Le Pic does: thinks at the start, points while he explains, is glad when the safe cell is shown. */
  const mood = $derived<PicMood>(
    outcome === 'lost'
      ? 'worried'
      : outcome === 'solved'
        ? 'happy'
        : hintStep === null
          ? 'think'
          : lastStep
            ? 'happy'
            : 'neutral'
  );
  const pose = $derived<PicPose>(
    outcome === 'solved' ? 'flag' : hintStep === null || outcome === 'lost' ? 'rest' : 'point'
  );

  function restart() {
    console.debug('[minesweeper] lesson restarted', { id: lesson.id });
    attempt += 1;
    hintStep = null;
    outcome = 'playing';
  }

  /** Lights the first step, then the next one, then hides them. */
  function nextHint() {
    if (hintStep === null && !progress.lampUsed) progress = markLampUsed();
    hintStep = hintStep === null ? 0 : hintStep + 1 < stepCount ? hintStep + 1 : null;
    console.debug('[minesweeper] lamp pressed', { id: lesson.id, step: hintStep });
  }

  /** The mini-grid says the goal is met: recorded once, then the solved screen. */
  function solved() {
    const wasComplete = trainingComplete(progress);
    progress = markLessonDone(lesson.id);
    // The whole training solved is a fact only this phone knows: declared ONCE, on the solve that completes it
    // (replaying a lesson afterwards declares nothing); best effort, idempotent on the server.
    if (!wasComplete && trainingComplete(progress)) {
      console.debug('[minesweeper] training complete, declaring it');
      void declareMinesweeperAchievement('tutorial_done');
    }
    outcome = 'solved';
    // The grid stays: the last step's marks show the solved cells (the correct flag, the safe cell).
    hintStep = stepCount - 1;
  }

  // The success is ANNOUNCED by moving focus to the summary title, and by nothing else: while solved the bubble is NOT a live region (it would read the same words a second time).
  $effect(() => {
    if (outcome === 'solved' && solvedTitle) solvedTitle.focus({ preventScroll: true });
  });

  /** The text on show now. */
  const shown = $derived<'goal' | 'lost' | number>(
    outcome === 'lost' ? 'lost' : (hintStep ?? 'goal')
  );

  const hintLabel = $derived(
    hintStep === null
      ? m.minesweeper_tutorial_hint_button()
      : hintStep + 1 < stepCount
        ? m.minesweeper_tutorial_hint_next()
        : m.minesweeper_tutorial_hint_hide()
  );

  /** Where the solved panel leads: the next lesson, or the first motif after the basics; null at the path's end. */
  const target = $derived(continueAfter(place, done));
  const targetIsPattern = $derived(target?.tab === 'patterns');
  /** "Skip" only walks the tab's own order: at its end it leaves for the path. */
  const skipHref = $derived(
    place.next
      ? resolve('/games/tutorial/[id]', { id: place.next.id })
      : tutorialPathHref(place.tab)
  );
  const nextHref = $derived(
    target ? resolve('/games/tutorial/[id]', { id: target.lesson.id }) : tutorialPathHref(place.tab)
  );
</script>

<!-- One text of the bubble. `live` is the one on show: only it carries the test ids a reader and the tests look for. -->
{#snippet bubbleText(kind: 'goal' | 'lost' | number, live: boolean)}
  {#if kind === 'lost'}
    <p class="text-red-err font-semibold" data-testid={live ? 'tutorial-lost' : undefined}>
      {m.minesweeper_tutorial_lost()}
    </p>
  {:else if kind === 'goal'}
    <p class="text-text-muted text-xs font-extrabold">{m.minesweeper_lesson_goal()}</p>
    <p data-testid={live ? 'tutorial-goal' : undefined}>{lesson.body()}</p>
  {:else}
    <p class="text-accent-text text-xs font-extrabold">
      {m.minesweeper_lesson_hint_tag({ n: String(kind + 1), total: String(stepCount) })}
    </p>
    <p data-testid={live ? 'tutorial-hint' : undefined}>{lesson.hints[kind].text()}</p>
  {/if}
{/snippet}

<!-- THE SOLVED SUMMARY TAKES THE BUBBLE'S PLACE (2026-12-01: stacked in a panel under the grid it took the board's height, 0-12 px
     at text 130% on 360x640): the bubble already has one fixed height, so the success replaces the text in it and the board keeps
     exactly the room it had while playing. The last step's text stays under it (the "why" of the solve), scrolling inside the bubble. The title is focused when it appears and is the ONLY announcement: the bubble drops its live region while solved. -->
{#snippet solvedSummary()}
  <!-- IT WRAPS (read 2026-12-02, Mi 9T at text 130 %: the lesson-name pill took nearly the whole row, the title was left 150 px, wrapped over three lines, clipped, and the count overprinted it): the pill truncates at the row's width, the title keeps a rem floor that grows with the text size, so a row too narrow for all three breaks onto a second line instead of squeezing the title. -->
  <div class="flex flex-wrap items-start gap-x-2 gap-y-1" data-testid="tutorial-solved-summary">
    <span
      class="bg-accent text-on-accent font-display max-w-full min-w-0 truncate rounded-full px-2.5 py-0.5 text-sm font-bold"
      title={lesson.title()}
      data-testid="tutorial-solved-name"
    >
      {shortName(lesson.title())}
    </span>
    <h2
      bind:this={solvedTitle}
      tabindex="-1"
      class="font-display text-text-main min-w-40 flex-1 text-base leading-tight font-bold outline-none"
    >
      {isPattern ? m.minesweeper_done_title_pattern() : m.minesweeper_done_title_lesson()}
    </h2>
    <span
      class="text-text-main ms-auto shrink-0 text-sm font-bold"
      data-testid="tutorial-solved-progress"
    >
      {familyDone} / {familyTotal}
    </span>
  </div>
{/snippet}

{#if choosing}
  <MinesweeperControlsChoice {touch} onChoose={chooseGestures} />
{/if}

<!-- THE LESSON FITS THE SCREEN (owner, 2026-12-01: on a phone every lesson needed a scroll, 203 of 204 captures on dev): the
     section is a FIXED-HEIGHT flex column filling the shell's scroller (`h-full min-h-0`, the page gives it a definite height).
     The header, the legend and the bar are `shrink-0`; the bubble has ONE fixed height (it scrolls inside itself when a text is
     longer); the board takes what is left (`flex-1 min-h-0`, a size container) and sizes its cells from it. Pure CSS: no timer, no
     measuring loop. Nothing scrolls but the bubble's own text. -->
<section
  class="short:gap-1.5 flex h-full min-h-0 flex-1 flex-col gap-2 {choosing ? choosingSection : ''}"
  data-choosing={choosing ? 'true' : undefined}
>
  <!-- THE LESSON'S HEADER (owner mockup, 2026-11-28; ONE ROW since 2026-12-01): a back arrow, the title (wrapping, never clipped) and the family after it, the position on the right, and one thin segment per lesson of the family under it (done green, this one yellow).
         Sentence case: the capitals of the mockup are refused by the typography audit. -->
  <header class="shrink-0 space-y-1.5">
    <div class="flex items-center gap-1">
      <Button
        href={tutorialPathHref(place.tab)}
        variant="ghost"
        icon
        aria-label={m.minesweeper_lesson_back()}
        data-testid="tutorial-back"
      >
        <ArrowLeft size={24} strokeWidth={2.6} />
      </Button>
      <!-- THE TITLE IS NEVER CLIPPED (a page never clips its own name, `pageTitleNotClipped.test.ts`): it wraps, at a small
           type step so the common titles stay on one line, and the family label follows it as muted text. -->
      <div class="min-w-0 flex-1 leading-tight">
        <h1 class="font-display text-text-main inline text-sm font-bold">
          {lesson.title()}
        </h1>
        <span class="text-text-muted text-xs" aria-hidden="true">&middot;</span>
        <span class="text-text-muted text-xs font-extrabold" data-testid="tutorial-family">
          {place.family.label()}
        </span>
      </div>
      <span class="text-text-muted shrink-0 text-sm font-extrabold" data-testid="tutorial-progress">
        {m.minesweeper_lesson_position({
          n: String(place.indexInFamily + 1),
          total: String(familyTotal),
        })}
      </span>
    </div>
    <div class="grid gap-1" style:grid-template-columns="repeat({familyTotal}, minmax(0, 1fr))">
      {#each place.family.lessons as other, i (other.id)}
        <span
          class="h-1 rounded-full {done.has(other.id)
            ? 'bg-green-ok'
            : i === place.indexInFamily
              ? 'bg-accent'
              : 'bg-cn-border'}"
        ></span>
      {/each}
    </div>
  </header>

  <!-- LE PIC IS SMALL AND THE BUBBLE IS THE WIDTH (2026-12-01). The bubble has ONE height, `--ms-bubble-h`, whatever it says
         (the goal, a step of the lamp, the loss), so the panel never jumps when a hint replaces the goal (production audit of
         1.8.3, D4) and no hidden copy of the longest text is needed: a text taller than the box scrolls INSIDE it
         (`overflow-y-auto`, `overscroll-behavior: contain`) under a bottom fade. -->
  <div class="flex shrink-0 items-start gap-2">
    <LePic size={48} {mood} {pose} />
    <div
      class="ms-bubble short:[--ms-bubble-h:clamp(5rem,13dvh,12rem)] text-text-main relative min-w-0 flex-1 rounded-2xl border-b-(length:--ms-border-w) border-(--ms-panel-edge) bg-(--ms-panel) text-sm [--ms-bubble-h:clamp(5.5rem,15dvh,12rem)]"
    >
      <span
        class="absolute top-4 -left-1.5 size-3 rotate-45 rounded-sm bg-(--ms-panel)"
        aria-hidden="true"
      ></span>
      <div
        class="ms-bubble-text h-full overflow-y-auto px-3.5 pt-2.5 pb-5"
        role={outcome === 'solved' ? undefined : 'status'}
        aria-live={outcome === 'solved' ? undefined : 'polite'}
        data-testid="tutorial-bubble"
      >
        {#if outcome === 'solved'}
          {@render solvedSummary()}
          <div class="mt-1.5">{@render bubbleText(shown, true)}</div>
        {:else}
          {@render bubbleText(shown, true)}
        {/if}
      </div>
    </div>
  </div>

  <!-- THE BOARD REGION takes every pixel the chrome leaves: a SIZE container, so the mini-grid can size its cells from its
         height as well as its width. -->
  <div
    class="flex min-h-0 flex-1 items-center justify-center overflow-y-auto {choosing
      ? choosingRegion
      : ''}"
    style="container-type: size;"
    data-testid="tutorial-board-region"
  >
    {#key `${lesson.id}-${attempt}`}
      <MinesweeperMiniGrid
        {lesson}
        {hintStep}
        onSolved={solved}
        onLost={() => (outcome = 'lost')}
        {flagPrimary}
        {touch}
        onInvert={() => chooseGestures(!flagPrimary)}
      />
    {/key}
  </div>

  <!-- What the three outlines mean: the colour is the whole message, so it is said once, under the grid. -->
  <ul
    class="text-text-muted flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-0.5 text-xs font-bold"
    data-testid="tutorial-legend"
  >
    <li class="flex items-center gap-1.5">
      <span class="border-red-err bg-red-err/15 size-3 rounded border-(length:--ms-border-w)"
      ></span>
      {m.minesweeper_tutorial_legend_mine()}
    </li>
    <li class="flex items-center gap-1.5">
      <span class="border-accent bg-accent/20 size-3 rounded border-(length:--ms-border-w)"></span>
      {m.minesweeper_tutorial_legend_group()}
    </li>
    <li class="flex items-center gap-1.5">
      <span class="border-green-ok bg-green-ok/15 size-3 rounded border-(length:--ms-border-w)"
      ></span>
      {m.minesweeper_tutorial_legend_safe()}
    </li>
  </ul>

  <!-- THE BOTTOM BAR IS FULL-BLEED AND PINNED (owner mockup, 2026-11-28), on the tab bar and never under it. It is
         `sticky`, NOT `fixed`: the shell's scroll wrapper carries `will-change: transform`, which makes IT the containing
         block of every `fixed` child, so a fixed bar scrolled away with the content (review of #4222, measured in the shell).
         `bottom-0` of a sticky child stops at the wrapper's PADDING edge, and the wrapper reserves `--bottom-nav-reserve`
         (the bar's height plus the home-indicator strip; the native bar overwrites it) exactly where the app has a tab bar,
         so the bar rests flush on it on every platform and at the screen edge where there is none. The negative margins
         bring it out to the page's gutter (`PageContainer`: 1rem, 2rem from `md`). It ends the column, so no spacer is
         needed: the page's own bottom padding follows it. -->
  {#if outcome === 'solved'}
    <!-- THE SOLVED PANEL (owner, 2026-11-29, a player: the old full-screen card hid the grid the instant the answer was found).
           The grid, its revealed cells and the last step's marks stay on screen; this panel takes the place of the bottom bar,
           pinned the same way (sticky, on the tab bar) and as tall (`min-h-20`), so the board's height is the same solved or not.
           It holds only the actions: the success itself is said in the bubble's place. The player leaves by tapping "next" -
           no timer decides when. -->
    <div
      class="z-10 -mx-4 grid {barHeight} shrink-0 items-center border-t-(length:--ms-border-w) border-(--ms-panel-edge) bg-(--ms-panel) px-4 md:-mx-8"
      data-testid="tutorial-solved"
    >
      <div data-testid="tutorial-solved-actions" class="flex items-center gap-2.5">
        {#if target}
          <Button
            variant="success"
            href={nextHref}
            class="font-display min-h-12 min-w-0 flex-1 text-base leading-tight font-bold"
            data-testid="tutorial-solved-next"
          >
            {targetIsPattern
              ? isPattern
                ? m.minesweeper_done_next_pattern({ name: shortName(target.lesson.title()) })
                : m.minesweeper_done_first_pattern({ name: shortName(target.lesson.title()) })
              : m.minesweeper_done_next_lesson({ name: shortName(target.lesson.title()) })}
          </Button>
        {:else}
          <Button
            href={resolve('/games/play')}
            class="font-display min-h-12 min-w-0 flex-1 text-base leading-tight font-bold"
          >
            {m.minesweeper_tutorial_play()}
          </Button>
        {/if}
        <Button
          href={tutorialPathHref(place.tab)}
          variant="ghost"
          icon
          aria-label={m.minesweeper_lesson_back()}
          data-testid="tutorial-solved-back"
        >
          <ArrowLeft size={24} strokeWidth={2.6} />
        </Button>
      </div>
    </div>
  {:else}
    <div
      class="z-10 -mx-4 grid {barHeight} shrink-0 grid-cols-[minmax(min-content,1fr)_auto_minmax(min-content,1fr)] items-center gap-2 border-t-(length:--ms-border-w) border-(--ms-panel-edge) bg-(--ms-panel) px-3 md:-mx-8"
      data-testid="tutorial-bottom-bar"
    >
      <Button
        variant="bare"
        onclick={restart}
        class="text-text-muted flex flex-col items-center gap-1 py-1 text-center text-xs leading-tight font-bold"
      >
        <RotateCcw size={22} strokeWidth={2.4} />
        {m.minesweeper_tutorial_restart()}
      </Button>

      <Button
        variant="bare"
        onclick={nextHint}
        aria-label={hintLabel}
        data-testid="tutorial-lamp"
        class="flex min-w-0 items-center gap-2.5"
      >
        <span
          class="lamp-button shrink-0 rounded-full"
          class:lamp-lit={hintStep !== null}
          class:lamp-pulse={pulse}
        >
          <MinerLamp lit={hintStep !== null} size={36} />
        </span>
        <span class="flex flex-col items-start gap-1.5">
          <span class="text-accent-text text-sm font-bold whitespace-nowrap">{hintLabel}</span>
          <span class="flex gap-1.5" aria-hidden="true">
            {#each stepDots as i (i)}
              <span
                class="size-2 rounded-full {hintStep !== null && i <= hintStep
                  ? 'bg-accent'
                  : 'bg-cn-border'}"
              ></span>
            {/each}
          </span>
        </span>
      </Button>

      <Button
        href={skipHref}
        variant="bare"
        class="text-text-muted flex flex-col items-center gap-1 py-1 text-center text-xs leading-tight font-bold"
        data-testid="tutorial-skip"
      >
        <ChevronRight size={22} strokeWidth={2.4} />
        {m.minesweeper_lesson_skip()}
      </Button>
    </div>
  {/if}
</section>

<style>
  /* THE BUBBLE'S ONE HEIGHT: a share of the screen between a floor and a ceiling, so it holds the goal of every lesson on a
     phone and never grows the page. The text scrolls inside it, with a fade at the foot. */
  /* THE BUBBLE'S HEIGHT is set where the element is used (`--ms-bubble-h`, with the `short` variant of `app.css` giving a short screen
     - a 640 px phone, a larger text size - a smaller floor: its text scrolls inside it, the rows sit closer, and the 8-row "chain" board stays at its floor). */
  .ms-bubble {
    height: var(--ms-bubble-h);
  }
  .ms-bubble-text {
    overscroll-behavior: contain;
    mask-image: linear-gradient(to bottom, black calc(100% - 1.25rem), transparent);
  }

  /* THE LAMP BUTTON: a round yellow disc under the lamp. It pulses a halo until the lamp was used once
     on this device, and glows while a hint is shown. Colours are the app's tokens. */
  .lamp-button {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 3.5rem;
    height: 3.5rem;
    background: var(--accent);
    box-shadow: 0 0.3rem 0 color-mix(in srgb, var(--accent) 70%, black);
  }
  .lamp-lit {
    box-shadow:
      0 0.3rem 0 color-mix(in srgb, var(--accent) 70%, black),
      0 0 1.75rem 0.375rem color-mix(in srgb, var(--accent) 55%, transparent);
  }
  .lamp-pulse {
    animation: lamp-halo 1.8s ease-out infinite;
  }
  @keyframes lamp-halo {
    0% {
      box-shadow:
        0 0.3rem 0 color-mix(in srgb, var(--accent) 70%, black),
        0 0 0 0 color-mix(in srgb, var(--accent) 65%, transparent);
    }
    70% {
      box-shadow:
        0 0.3rem 0 color-mix(in srgb, var(--accent) 70%, black),
        0 0 0 1.125rem color-mix(in srgb, var(--accent) 0%, transparent);
    }
    100% {
      box-shadow:
        0 0.3rem 0 color-mix(in srgb, var(--accent) 70%, black),
        0 0 0 0 color-mix(in srgb, var(--accent) 0%, transparent);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .lamp-pulse {
      animation: none;
    }
  }
</style>
