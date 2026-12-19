<script lang="ts">
  import { untrack } from 'svelte';
  import { Bomb } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import MinesweeperCell from '$lib/components/settings/MinesweeperCell.svelte';
  import {
    remainingMines,
    revealCell,
    toggleFlag,
    type MinesweeperBoard,
  } from '$lib/minesweeper/game';
  import { LongPress } from '$lib/minesweeper/longPress';
  import { cellKeyTarget, createPointerTrail } from '$lib/minesweeper/controls';
  import { EMPTY_CELL_VIEWS, syncCellViews } from '$lib/minesweeper/cellViews';
  import { loadMinesweeperSettings } from '$lib/minesweeper/settings';
  import { boardFromLayout, pictureOf } from '$lib/minesweeper/tutorial/layout';
  import { lessonDone, type Lesson, type MarkKind } from '$lib/minesweeper/tutorial/lessons';
  import { m } from '$lib/paraglide/messages';

  /**
   * ONE PLAYABLE MINI-GRID OF THE TUTORIAL (owner, 2026-11-25). It is the real game in small: the engine's
   * own board (`boardFromLayout` places the mines of the lesson's picture), its own `revealCell`,
   * `toggleFlag` and chord, and the game's own cell, so a tap here does exactly what it does there.
   *
   * The parent mounts it under `{#key}` for a lesson and an attempt, so it reads its props ONCE: a lesson
   * change or a restart is a new component, never a reset of this one.
   */
  interface Props {
    lesson: Lesson;
    /** The step of the lesson's hints being shown, or null. It rings the numbers it reads and outlines its marks. */
    hintStep: number | null;
    /** Called once, when the board satisfies the lesson's goal. */
    onSolved: () => void;
    /** Called once, when a mine was opened: the lesson cannot continue, the parent offers to start over. */
    onLost: () => void;
    /** The player's gestures (`controls.ts`): true, a short press flags and a long press digs. */
    flagPrimary: boolean;
    /** Names the gestures for a finger (short / long press) or a mouse (left / right click). */
    touch: boolean;
    /** Swaps the two gestures, for here and for the game. */
    onInvert: () => void;
  }

  let { lesson, hintStep, onSolved, onLost, flagPrimary, touch, onInvert }: Props = $props();

  let board = $state.raw<MinesweeperBoard>(untrack(() => boardFromLayout(lesson.rows)));
  let views = $state.raw(
    syncCellViews(
      untrack(() => board.cells),
      EMPTY_CELL_VIEWS
    ).next
  );
  /** How long a finger stays down before the press is a LONG one: the game's own setting. */
  const longPressMs = loadMinesweeperSettings().longPressMs;
  /** The one long-press implementation, shared with the game; its fired flag swallows the click that ends a hold. */
  const longPress = new LongPress({
    delayMs: () => longPressMs,
    onFire: (cell) => act(cell, true),
  });
  let finished = false;

  /** The mines counter, as the game's HUD draws it: the mines minus the flags, which is not a proof. */
  let remaining = $state(untrack(() => remainingMines(board)));

  /**
   * WHAT THE PICTURE HIDES, read once from it (opening a cell later does not change it): `fog` the cells the
   * picture only suggests (drawn `~`/`X`, or in an open grid a hidden cell no shown number touches), `unknown`
   * the open cells whose number is hidden (`?`). Neither can be played: they are there so that the pattern is
   * the only reasoning the picture allows (owner, 2026-11-27).
   */
  const { fog: far, unknown } = untrack(() => pictureOf(lesson.rows, lesson.open === true));

  /**
   * A CELL THE PLAYER OPENS in an open picture shows "?" too (owner, 2026-11-27: *"les nombres en dessous sont
   * souvent bizarres"*): its number counts the fog beyond the pattern, which the picture does not show anywhere
   * else, so it would be a number about nothing. The pattern is what tells the cell is safe; that is all it says.
   */
  const hiddenAtStart = untrack(() => board.cells.map((cell) => cell.state !== 'revealed'));
  const opened = $derived(
    views.views.map(
      (cell, i) =>
        lesson.open === true && hiddenAtStart[i] && cell.state === 'revealed' && !cell.mine
    )
  );

  /** The numbers the shown explanation reads, ringed (`read`). */
  const reading = $derived.by(() => {
    const lit: Array<'read' | null> = board.cells.map(() => null);
    const step = hintStep === null ? null : lesson.hints[hintStep];
    for (const [x, y] of step?.numbers ?? []) lit[y * board.width + x] = 'read';
    return lit;
  });

  /**
   * ONE OUTLINE PER RECTANGLE, over the grid and never a ring per cell (owner, 2026-11-26): a group of
   * several cells reads as a group. Red is a certain mine, yellow a group holding mines (its count in a
   * badge on the first rectangle), green a certain safe cell. A gesture lesson shows its target from the
   * start; that is not a hint.
   */
  const outlines = $derived.by(() => {
    const step = hintStep === null ? null : lesson.hints[hintStep];
    const marks = step ? step.marks : (lesson.guide ?? []);
    return marks.flatMap((mark) =>
      mark.rects.map(([x, y, w, h], i) => ({
        kind: mark.kind as MarkKind,
        x,
        y,
        w,
        h,
        badge: i === 0 ? mark.count : undefined,
      }))
    );
  });

  /**
   * REDUCTION (owner, 2026-11-26): a number shown with what is left of it once the flags it touches are
   * taken off, as a small `-> n` pill on the number. The test holds each value to the board.
   */
  const reductions = $derived.by(() => {
    const step = hintStep === null ? null : lesson.hints[hintStep];
    return step?.reduced ?? [];
  });

  /** Colours of an outline, by what it says. */
  const OUTLINE: Record<MarkKind, string> = {
    mine: 'border-red-err bg-red-err/15',
    group: 'border-accent bg-accent/20',
    safe: 'border-green-ok bg-green-ok/15',
  };

  /** A frame's corner is concentric with the cells it wraps: the cell's own proportion (`MinesweeperCell`) plus the 2 px it sits outside. */
  const FRAME_RADIUS = 'border-radius: calc(var(--ms-cell) * 0.2 + 2px);';

  /** The box of an outline, in cells: placed with `calc` on the cell size, 2 px outside the cells it frames. */
  function boxOf(o: { x: number; y: number; w: number; h: number }): string {
    return `left: calc(${o.x} * (var(--ms-cell) + 1px) - 2px); top: calc(${o.y} * (var(--ms-cell) + 1px) - 2px); width: calc(${o.w} * var(--ms-cell) + ${o.w - 1} * 1px + 4px); height: calc(${o.h} * var(--ms-cell) + ${o.h - 1} * 1px + 4px);`;
  }

  /** Publishes what the engine changed, and tells the parent when the lesson is over. */
  function commit() {
    views = syncCellViews(board.cells, views).next;
    remaining = remainingMines(board);
    if (finished) return;
    if (board.status === 'lost') {
      finished = true;
      console.debug('[minesweeper-tutorial] a mine was opened', { lesson: lesson.id });
      onLost();
    } else if (lessonDone(board, lesson.goal)) {
      finished = true;
      console.debug('[minesweeper-tutorial] lesson solved', { lesson: lesson.id });
      onSolved();
    }
  }

  /**
   * THE GAME'S GESTURES (owner, 2026-11-27): a short press (a left click) digs, or flags when the player chose
   * the flag first; a long press (a right click) does the other. A short press on a number chords it whatever
   * the choice, as in the game.
   */
  function act(index: number, long: boolean) {
    if (finished || far[index] || unknown[index] || opened[index]) return;
    const x = index % board.width;
    const y = Math.floor(index / board.width);
    const flag = long !== flagPrimary;
    if (board.cells[index].state === 'revealed') {
      // A short press on a number always chords it, as in the game; a long press only when it digs.
      if (long && !flagPrimary) return;
      revealCell(board, x, y);
    } else if (flag) toggleFlag(board, x, y);
    else revealCell(board, x, y);
    commit();
  }

  /**
   * THE KEYS (controls.ts): A digs and Z flags the cell under the mouse, whatever the short press does, through
   * the same act() as the clicks. A flag on a number does nothing (a click would chord it, a key named "flag" must not).
   */
  function onKey(e: KeyboardEvent) {
    if (finished) return;
    const target = cellKeyTarget(e, pointerTrail, gridEl);
    if (!target) return;
    e.preventDefault();
    if (target.action === 'flag' && board.cells[target.index]?.state === 'revealed') return;
    // long !== flagPrimary flags: so a dig is long === flagPrimary, a flag the opposite.
    act(target.index, target.action === 'dig' ? flagPrimary : !flagPrimary);
  }

  const pointerTrail = createPointerTrail();
  let gridEl: HTMLElement | null = $state(null);
  $effect(() => pointerTrail.attach());

  function clearLongPress() {
    longPress.cancel();
  }

  function indexOf(event: Event): number | null {
    const el = (event.target as HTMLElement).closest<HTMLElement>('[data-cell]');
    return el ? Number(el.dataset.cell) : null;
  }

  function handleClick(event: MouseEvent) {
    clearLongPress();
    if (longPress.consumeFired()) return;
    const i = indexOf(event);
    if (i !== null) act(i, false);
  }

  function handleContextMenu(event: MouseEvent) {
    event.preventDefault();
    // A long press already ran; the contextmenu it may raise must not run it twice.
    if (longPress.fired) return;
    const i = indexOf(event);
    if (i !== null) act(i, true);
  }

  /** A finger, a pen or the mouse's left button held on a cell for the game's long-press time is a long press. */
  function handlePointerDown(event: PointerEvent) {
    longPress.fired = false;
    if (!LongPress.arms(event)) return;
    const i = indexOf(event);
    if (i === null) return;
    longPress.arm(i);
  }

  const dig = m.minesweeper_controls_action_dig();
  const flagWord = m.minesweeper_controls_action_flag();
  /** What each gesture does, said once under the grid. */
  const gestures = $derived.by(() => {
    const [short, long] = flagPrimary ? [flagWord, dig] : [dig, flagWord];
    return touch
      ? m.minesweeper_controls_touch({ short, long })
      : m.minesweeper_controls_mouse({ short, long });
  });
</script>

<!-- THE ROOT IS A COLUMN: the counter above and the gestures below take the height their text needs, at any text size
     (they wrap), and the BOARD SLOT between them takes exactly what is left. -->
<svelte:window onkeydown={onKey} />

<div class="flex h-full w-full flex-col items-center justify-center-safe gap-2">
  <!-- THE MINE COUNTER, ONLY WHEN THE LESSON GIVES A COUNT (owner, 2026-11-28: "le nombre de bombes est parfois important").
       An open grid is a window on a larger board whose total is unknown, so it shows nothing instead of a "?";
       a closed one - the "Le compteur de mines" lesson, the counting patterns - shows what is left, since its
       reasoning uses the total. Derived from the lesson data (`open`), never from a list of names. -->
  {#if !lesson.open}
    <span
      role="img"
      aria-label={m.minesweeper_tutorial_counter({ n: String(remaining) })}
      class="text-text-main flex shrink-0 items-center gap-1.5 text-sm font-bold"
      data-testid="tutorial-counter"
    >
      <Bomb size={16} class="text-cn-dark" />
      {remaining}
    </span>
  {/if}

  <!-- The two layers share the cell size, so an outline is placed in cells with `calc`, no measuring. THE CELLS ARE
       BIG (owner mockup, 2026-11-28: 60 px on a phone, numbers in the display face): as wide as the screen allows
       for this board's columns, capped at 3.75rem and floored at 1rem, so a 7-column pattern still fits a 360 px phone. -->
  <!-- THE BOARD SLOT IS A SIZE CONTAINER (2026-12-01, the lesson read at text 130% on 360 px: the last row was cut): the
       cell size is measured on the slot's own width AND height (`cqw`, `cqh`), so it is exact whatever height the counter
       and the gestures take, and never a guessed `chrome` allowance that a larger text size outgrows. The slot centres SAFELY and scrolls if a floor ever binds, so no row is unreachable. NEEDS A PARENT WITH A DEFINITE HEIGHT (size containment gives the slot no intrinsic height). -->
  <div
    class="flex min-h-0 w-full flex-1 items-center-safe justify-center-safe overflow-auto"
    style="container-type: size;"
    data-testid="tutorial-board-slot"
  >
    <div
      class="relative w-max [--ms-cell:max(1rem,min(3.75rem,calc((100cqw-var(--ms-cols)*1px)/var(--ms-cols)),calc((100cqh-var(--ms-rows)*1px)/var(--ms-rows))))]"
      style="--ms-cols: {board.width}; --ms-rows: {board.height};"
    >
      <div
        role="presentation"
        bind:this={gridEl}
        class="grid w-max gap-px"
        style="grid-template-columns: repeat({board.width}, var(--ms-cell));"
        aria-label={m.minesweeper_tutorial_grid_label()}
        onclick={handleClick}
        oncontextmenu={handleContextMenu}
        onpointerdown={handlePointerDown}
        onpointerup={clearLongPress}
        onpointercancel={clearLongPress}
        onpointerleave={() => longPress.leave()}
      >
        {#each views.views as cell, i (i)}
          <MinesweeperCell
            {cell}
            index={i}
            pending={false}
            highlight={reading[i] ?? (unknown[i] || opened[i] ? 'unknown' : far[i] ? 'far' : null)}
          />
        {/each}
      </div>

      <!-- ONE STACKING ORDER, by class (owner, 2026-12-01: a group's count badge hid behind the safe frame of the cell above):
         the cells, then the FRAMES layer (a group's frame above the mine and safe frames beside it), then the BADGES
         layer (every count and reduction, above every frame). Each layer is its own stacking context, so no frame can
         ever paint over a badge whatever the order of the marks. -->
      <div class="ms-layer ms-layer-frames pointer-events-none absolute inset-0" aria-hidden="true">
        {#each outlines as o, i (i)}
          <div
            data-mark={o.kind}
            class="ms-frame ms-frame-{o.kind} absolute border-(length:--ms-border-w) {OUTLINE[
              o.kind
            ]}"
            style="{boxOf(o)} {FRAME_RADIUS}"
          ></div>
        {/each}
      </div>

      <div class="ms-layer ms-layer-badges pointer-events-none absolute inset-0" aria-hidden="true">
        {#each outlines as o, i (i)}
          {#if o.badge !== undefined}
            <div class="absolute" style={boxOf(o)}>
              <span
                data-mark-count={o.badge}
                class="bg-accent text-on-accent absolute flex items-center gap-0.5 rounded-full px-1.5 text-xs font-bold"
                style="top: calc(var(--ms-border-w) - 0.75rem); right: calc(var(--ms-border-w) - 0.5rem);"
              >
                <Bomb size={10} />
                {o.badge}
              </span>
            </div>
          {/if}
        {/each}
        {#each reductions as r (`${r.cell[0]}-${r.cell[1]}`)}
          <span
            data-reduced={r.value}
            class="bg-cn-dark absolute rounded-full px-1.5 text-xs font-bold text-(--cn-surface-solid)"
            style="left: calc({r
              .cell[0]} * (var(--ms-cell) + 1px) + var(--ms-cell) - 1.1rem); top: calc({r
              .cell[1]} * (var(--ms-cell) + 1px) - 0.55rem);"
          >
            → {r.value}
          </span>
        {/each}
      </div>
    </div>
  </div>

  <!-- The gestures, said once and kept quiet (owner, 2026-11-27: the mode buttons were too prominent). -->
  <p
    class="text-text-muted flex shrink-0 flex-wrap items-center justify-center gap-x-2 text-xs"
    data-testid="tutorial-gestures"
  >
    <span>{gestures}</span>
    <Button
      variant="bare"
      class="text-accent-text font-semibold hover:underline"
      onclick={onInvert}
      data-testid="tutorial-invert"
    >
      {m.minesweeper_controls_invert()}
    </Button>
  </p>
</div>

<style>
  /* THE STACKING ORDER: cells (the grid, unpositioned) < frames < badges. Each layer makes its own stacking context. */
  .ms-layer-frames {
    z-index: 1;
  }

  .ms-layer-badges {
    z-index: 2;
  }

  /* Inside the frames layer: a group's frame is above the mine and safe frames of the cells beside it. */
  .ms-frame-mine,
  .ms-frame-safe {
    z-index: 0;
  }

  .ms-frame-group {
    z-index: 1;
  }
</style>
