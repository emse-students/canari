// @vitest-environment happy-dom
/**
 * THE CELL FOLLOWS THE ANIMATION SETTING (owner, 2026-11-18): digging a cell faded it from hidden to
 * revealed whatever the player chose, because every `button` takes a 180 ms colour crossfade from the
 * base layer of app.css and a cell is a button. Pinned: the cell takes that duration from `--ms-anim`
 * (the modal's animation factor), so "none" (0) makes a dig instant and "fast" halves it.
 *
 * Read from the source: the test runner does not inject a component's CSS, so a browser's computed
 * style cannot be asked here. The declaration is static, so the source IS what ships; what a phone
 * paints is the reading owed on the entry for this change.
 */
import { afterEach, describe, it, expect } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import source from './MinesweeperCell.svelte?raw';
import MinesweeperCell from './MinesweeperCell.svelte';
import { animationFactor } from '$lib/minesweeper/settings';

/** The component's own `<style>` block. */
const css = source.slice(source.indexOf('<style>'));
/**
 * The block as the browser sees it: the bundler unwraps `:global(...)` (the cell is a `Button`, so a class handed to it
 * never reaches a scoped rule), and so does the injection below.
 */
const shipped = css.replace(/:global\(([^)]*)\)/g, '$1');

describe('MinesweeperCell transition', () => {
  it('takes NO transition: a dig, a flag and a chord paint their final state at once (owner, 2026-11-28)', () => {
    expect(css).toMatch(/:global\(\.ms-cell\)\s*\{[^}]*transition:\s*none/);
    expect(css).not.toContain('180ms');
  });

  it('carries no Tailwind transition utility, no hover or pressed state and no per-cell filter', () => {
    const markup = source.slice(0, source.indexOf('<style>'));
    expect(markup).not.toMatch(/\btransition(-[a-z]+)?\b/);
    // No filter anywhere: a lit cell is a static ring (the hint's drop-shadow glow was removed, 2026-12-16).
    expect(css).not.toMatch(/\bfilter\s*:/);
    expect(css).not.toContain('ms-hint');
    const hidden = css.slice(css.indexOf('.ms-hidden) {'));
    expect(hidden.slice(0, hidden.indexOf('}'))).not.toContain('filter');
    expect(css).not.toContain('.ms-hidden:hover');
    expect(css).not.toContain('.ms-hidden:active');
  });
});

/**
 * THE COMPUTED DURATION, NOT THE RULE: the component's own `<style>` is injected the way the bundler ships it and the
 * browser engine's computed value is asked - a cell is instant at EVERY animation speed.
 */
describe('MinesweeperCell computed transition', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const c of cleanups.splice(0)) c();
    document.head.innerHTML = '';
    document.body.innerHTML = '';
  });

  function durationAt(speed: Parameters<typeof animationFactor>[0]): string {
    const style = document.createElement('style');
    style.textContent = shipped.replace(/<\/?style>/g, '');
    document.head.appendChild(style);
    const stage = document.createElement('div');
    stage.style.setProperty('--ms-anim', String(animationFactor(speed)));
    document.body.appendChild(stage);
    const c = mount(MinesweeperCell, {
      target: stage,
      props: {
        cell: { state: 'revealed', mine: false, adjacent: 1 } as never,
        index: 0,
        pending: false,
      },
    });
    cleanups.push(() => void unmount(c));
    flushSync();
    return getComputedStyle(stage.querySelector('button')!).transitionDuration;
  }

  /** The cell's computed style with its own CSS injected, on a stage that sets the cell size. */
  function styleOf(state: 'hidden' | 'revealed'): CSSStyleDeclaration {
    const style = document.createElement('style');
    style.textContent = shipped.replace(/<\/?style>/g, '');
    document.head.appendChild(style);
    const stage = document.createElement('div');
    stage.style.setProperty('--ms-cell', '40px');
    document.body.appendChild(stage);
    const c = mount(MinesweeperCell, {
      target: stage,
      props: { cell: { state, mine: false, adjacent: 1 } as never, index: 0, pending: false },
    });
    cleanups.push(() => void unmount(c));
    flushSync();
    return getComputedStyle(stage.querySelector('button')!);
  }

  it('derives its corner, its relief and its glyph from the cell size (one tile at every size, 2026-12-01)', () => {
    const hidden = styleOf('hidden');
    // Proportions of the stage's 40 px `--ms-cell`, resolved by the engine: 0.2 for the corner (the edge, 0.1, is pinned on the source below: the engine does not parse a calc in a border shorthand).
    expect(hidden.borderTopLeftRadius || hidden.borderRadius).toBe('calc(40px * 0.2)');
    expect(css).toMatch(/border-radius:\s*calc\(var\(--ms-cell\) \* 0\.2\)/);
    expect(css).toMatch(/border-bottom:\s*calc\(var\(--ms-cell\) \* 0\.1\) solid/);
    expect(css).toMatch(/--ms-glyph:\s*calc\(var\(--ms-cell\) \* var\(--ms-glyph-ratio, 0\.5\)\)/);
    // The icons read the same glyph size, so a grid that raises the ratio raises its icons too.
    expect(css).toMatch(/\.ms-icon[^}]*width:\s*var\(--ms-glyph\)/);
  });

  it('is instant at every speed (a dig is not a fade)', () => {
    for (const speed of ['off', 'fast', 'normal'] as const) {
      document.head.innerHTML = '';
      document.body.innerHTML = '';
      const d = durationAt(speed);
      expect(['0s', '0ms', '0', ''], d).toContain(d);
    }
  });

  it('keeps its box the size of the cell: the relief is a border INSIDE a border-box', () => {
    const c = mount(MinesweeperCell, {
      target: document.body,
      props: {
        cell: { state: 'hidden', mine: false, adjacent: 0 } as never,
        index: 0,
        pending: false,
      },
    });
    cleanups.push(() => void unmount(c));
    flushSync();
    const cls = document.querySelector('button')!.className;
    expect(cls).toContain('box-border');
    expect(cls).toContain('h-[length:var(--ms-cell)]');
    expect(cls).toContain('w-[length:var(--ms-cell)]');
  });
});

/**
 * ONE RING PER CELL (review of #4091): a cell both `marked` (the replay's last move) and lit by the
 * bulb shows the bulb's ring only, and a lit cell carries a label a screen reader can hear.
 */
describe('MinesweeperCell highlight', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const c of cleanups.splice(0)) c();
    document.body.innerHTML = '';
  });

  function cellWith(props: {
    marked?: boolean;
    highlight?: 'hint' | 'wrong' | 'read' | 'far' | null;
    state?: 'hidden' | 'revealed';
  }) {
    const app = mount(MinesweeperCell, {
      target: document.body,
      props: {
        cell: { mine: false, adjacent: 2, state: props.state ?? 'revealed' },
        index: 0,
        pending: false,
        marked: props.marked,
        highlight: props.highlight,
      },
    });
    cleanups.push(() => unmount(app));
    flushSync();
    return document.querySelector<HTMLButtonElement>('[data-cell="0"]')!;
  }

  it('lets the hint win over the replay ring, never both', () => {
    const wrong = cellWith({ marked: true, highlight: 'wrong' });
    expect(wrong.className).toContain('ring-red-err');
    expect(wrong.className).not.toContain('ring-accent');
    expect(wrong.className.match(/\bring-2\b/g)).toHaveLength(1);
  });

  it('keeps the replay ring alone when nothing is lit', () => {
    const marked = cellWith({ marked: true });
    expect(marked.className).toContain('ring-accent');
    expect(marked.className).not.toContain('ms-hint');
    expect(marked.getAttribute('aria-label')).toBeNull();
  });

  it('draws the hint and a wrong flag as a static ring: no glow class, no animation', () => {
    const hint = cellWith({ highlight: 'hint' });
    expect(hint.className).toContain('ring-accent');
    expect(hint.className).not.toContain('ms-hint');
    document.body.innerHTML = '';
    const wrong = cellWith({ highlight: 'wrong' });
    expect(wrong.className).toContain('ring-red-err');
    expect(wrong.className).not.toContain('ms-hint');
  });

  it('names a lit number and a misplaced flag for a screen reader', () => {
    expect(cellWith({ highlight: 'hint' }).getAttribute('aria-label')).toBe('2, indice');
    document.body.innerHTML = '';
    expect(cellWith({ highlight: 'wrong' }).getAttribute('aria-label')).toBe('Drapeau mal placé');
  });

  it('draws a cell the picture only suggests dotted and faded, with no background', () => {
    const far = cellWith({ highlight: 'far', state: 'hidden' });
    expect(far.className).toContain('border-dashed');
    expect(far.className).toContain('border-(--ms-dash)');
    expect(far.className).toContain('bg-transparent');
    expect(far.className).not.toContain('ms-hidden');
    expect(far.getAttribute('data-hint')).toBe('far');
  });

  it('rings the number a tutorial step reads in the text colour, so it is never taken for a yellow group', () => {
    const read = cellWith({ highlight: 'read' });
    expect(read.className).toContain('ring-(--ms-ring)');
    expect(read.className).not.toContain('ring-accent');
    expect(read.className).not.toContain('ms-hint');
    expect(read.getAttribute('data-hint')).toBe('read');
    expect(read.getAttribute('aria-label')).toBe('Chiffre lu : 2');
  });
});
