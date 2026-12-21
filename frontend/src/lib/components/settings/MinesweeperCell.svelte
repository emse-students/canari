<script lang="ts">
  import { Bomb, Flag } from '@lucide/svelte';
  import type { Cell } from '$lib/minesweeper/game';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';

  interface Props {
    /** The view object of this cell: replaced (never mutated) when what is drawn changes. */
    cell: Cell;
    /** Index in the board, read back by the grid's delegated handlers through `data-cell`. */
    index: number;
    /** The cell whose first dig is being prepared: shown pressed until the board exists. */
    pending: boolean;
    /** Ringed: the cell the last action of a replay landed on. */
    marked?: boolean;
    /**
     * Lit by the bulb of an unranked game: `hint` a number to read, `wrong` a misplaced flag
     * (`hint.ts`); by the tutorial, `read` the number its explanation is reading (a dark ring, so the
     * yellow of a group of cells is never confused with it), `far` a cell the picture only suggests (an open
     * grid's unimportant cells: dotted, faded, not playable), `unknown` an open cell whose number the picture
     * hides (drawn "?", so no other reasoning than the pattern's is possible). Null otherwise; a primitive, so
     * only the cells whose value changed re-render.
     */
    highlight?: 'hint' | 'wrong' | 'read' | 'far' | 'unknown' | null;
  }

  let { cell, index, pending, marked = false, highlight = null }: Props = $props();

  /**
   * Revealed-number colours: a deep shade on the light board, a bright one on the black board (the
   * old -600/-700 shades were close to unreadable on black).
   */
  const NUMBER_COLORS: Record<number, string> = {
    1: 'text-blue-700 dark:text-blue-400',
    2: 'text-green-700 dark:text-green-400',
    3: 'text-red-600 dark:text-red-400',
    4: 'text-purple-700 dark:text-purple-400',
    5: 'text-orange-700 dark:text-orange-400',
    6: 'text-cyan-700 dark:text-cyan-400',
    7: 'text-text-main',
    8: 'text-text-muted',
  };

  /**
   * RAISED AND SUNK (owner's mockups, 2026-11-28, after the flat tonal of 2026-11-04): a hidden cell is a RAISED tile - a
   * face, a lit top edge and a darker bottom edge, the `--ms-*` tokens, one pair of values per theme - and a dug one is
   * flat and sunk (`--ms-open`). The edge is a border and a gradient, never a box-shadow: the ring (Tailwind draws it
   * with box-shadow) keeps working, and the cell's box does not change, so the board's geometry is
   * untouched. The only colour on the board is the numbers, the gold flag and the red mine. The pressed first-dig
   * cell keeps the pulse.
   */
  const tone = $derived(
    pending
      ? 'ms-hidden ms-pending'
      : cell.state !== 'revealed'
        ? highlight === 'far'
          ? 'bg-transparent'
          : 'ms-hidden'
        : cell.mine
          ? 'bg-red-600'
          : 'bg-(--ms-open)'
  );
  /**
   * ONE ring per cell: the bulb's highlight wins over the replay's `marked` ring, so a cell lit by both
   * reads as the hint and never as two rings stacked on each other.
   */
  const ring = $derived(
    highlight === 'hint'
      ? 'ring-accent ring-2 ring-inset'
      : highlight === 'wrong'
        ? 'ring-red-err ring-2 ring-inset'
        : highlight === 'read'
          ? 'ring-(--ms-ring) ring-2 ring-inset'
          : highlight === 'far'
            ? 'border-(--ms-dash) border-2 border-dashed opacity-70'
            : marked
              ? 'ring-accent ring-2 ring-inset'
              : ''
  );
  /** What a screen reader hears for a lit cell: the ring alone says nothing to it. */
  const hintLabel = $derived(
    highlight === 'hint'
      ? m.minesweeper_hint_cell({ n: String(cell.adjacent) })
      : highlight === 'wrong'
        ? m.minesweeper_hint_wrong_cell()
        : highlight === 'read'
          ? m.minesweeper_tutorial_read_cell({ n: String(cell.adjacent) })
          : highlight === 'far'
            ? m.minesweeper_tutorial_far_cell()
            : highlight === 'unknown'
              ? m.minesweeper_tutorial_unknown_cell()
              : undefined
  );
  const numberColor = $derived(
    highlight === 'unknown'
      ? 'text-text-muted'
      : cell.state === 'revealed' && !cell.mine && cell.adjacent > 0
        ? NUMBER_COLORS[cell.adjacent]
        : ''
  );
</script>

<Button
  variant="bare"
  type="button"
  data-cell={index}
  class="ms-cell font-display focus-visible:ring-text-main/40 box-border flex h-[length:var(--ms-cell)] w-[length:var(--ms-cell)] shrink-0 cursor-default touch-manipulation items-center justify-center text-(length:--ms-glyph) font-bold select-none focus-visible:ring-3 focus-visible:ring-inset {tone} {numberColor} {ring}"
  data-hint={highlight ?? undefined}
  aria-label={hintLabel}
>
  {#if highlight === 'unknown'}
    ?
  {:else if cell.state === 'flagged'}
    <Flag class="ms-icon dark:text-accent-icon text-accent-text" />
  {:else if cell.state === 'revealed' && cell.mine}
    <Bomb class="ms-icon text-white" />
  {:else if cell.state === 'revealed' && cell.adjacent > 0}
    {cell.adjacent}
  {/if}
</Button>

<style>
  /*
   * NOTHING IN THE PLAY LOOP MOVES (owner, 2026-11-28: the restyle "must never get in the way of play"; before it, the fades
   * had been taken out of the dig on purpose - the animation setting of 2026-11-18, "instant dig with no animation", #3845).
   * `app.css` gives every `button` a 180 ms colour crossfade in `@layer base`, and a cell is a button: a dug cell faded from
   * hidden to revealed and a flag faded in. The cell takes NO transition at any speed now: a dig, a flag, a chord and a
   * board update paint their final state in the frame they happen, and input is never held back. The relief below is
   * static paint (a gradient and a border), no filter and no blur per cell.
   */
  :global(.ms-cell) {
    transition: none;
  }

  /*
   * ONE CELL AT EVERY SIZE (owner, 2026-12-01: the tutorial's cells and the game's were two styles, "un entre-deux"): the
   * corner, the relief and the glyphs are all PROPORTIONS of `--ms-cell`, so a 28 px cell of the game, a 60 px cell of a
   * lesson and the replay's cells are the same tile at three scales, and a zoomed board keeps its look. The grid sets
   * `--ms-cell`; nothing else decides a size.
   */
  :global(.ms-cell) {
    /* A grid that must stay readable when shrunk (the replay's fit) sets `--ms-glyph-ratio` on its layer. */
    --ms-glyph: calc(var(--ms-cell) * var(--ms-glyph-ratio, 0.5));
    border-radius: calc(var(--ms-cell) * 0.2);
  }

  :global(.ms-cell .ms-icon) {
    width: var(--ms-glyph);
    height: var(--ms-glyph);
  }

  /*
   * The pressed first-dig cell pulses at Tailwind's own rhythm (2 s) scaled by the player's animation
   * speed (`--ms-anim`, set on the modal). A factor of 0 makes the duration zero, which ends the
   * infinite animation at once - the "off" setting.
   */
  @keyframes ms-pending-pulse {
    50% {
      opacity: 0.5;
    }
  }

  :global(.ms-pending) {
    animation: ms-pending-pulse calc(2s * var(--ms-anim, 1)) cubic-bezier(0.4, 0, 0.6, 1) infinite;
  }

  /* Hidden tile: a raised face - lit top edge, shaded bottom edge. Static: the border sits INSIDE the cell's box (box-border), so the box and the touch area are the cell size, unchanged. */
  :global(.ms-hidden) {
    background-color: var(--ms-hidden);
    background-image: linear-gradient(
      to bottom,
      var(--ms-hidden-hi) calc(var(--ms-cell) * 0.06),
      transparent calc(var(--ms-cell) * 0.06)
    );
    border-bottom: calc(var(--ms-cell) * 0.1) solid var(--ms-hidden-edge);
  }

  /* No hover and no pressed state: a state is a repaint of the cell, and a touch screen would stick the hover to the last tap. */
</style>
