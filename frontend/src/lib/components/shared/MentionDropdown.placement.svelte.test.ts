// @vitest-environment happy-dom
/**
 * THE MENTION LIST IS NEVER CLIPPED BY A MODAL: it is portalled out of the composer into `<body>` and
 * placed by the shared collision logic, so a field near the top of a scrolling modal gets the list
 * BELOW it instead of above, where the modal's header and `overflow` cut the first rows off.
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import MentionDropdown from './MentionDropdown.svelte';

const ROWS = [
  { id: 'a', displayName: 'Camille Durand' },
  { id: 'b', displayName: 'Camille Martin' },
];

const mounted: Record<string, unknown>[] = [];
beforeEach(() => {
  window.innerHeight = 800;
  window.innerWidth = 400;
  globalThis.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  for (const c of mounted.splice(0)) unmount(c);
  document.body.innerHTML = '';
});

/** A clipping container holding the anchor, with the anchor's box pinned at `top`. */
function setup(top: number) {
  const clip = document.createElement('div');
  clip.style.overflow = 'auto';
  const anchor = document.createElement('div');
  anchor.getBoundingClientRect = () =>
    ({ top, bottom: top + 60, left: 20, right: 380, width: 360, height: 60 }) as DOMRect;
  clip.append(anchor);
  document.body.append(clip);
  mounted.push(
    mount(MentionDropdown, {
      target: clip,
      props: { open: true, suggestions: ROWS, selectedIdx: -1, onSelect: () => undefined, anchor },
    })
  );
  flushSync();
  const list = document.querySelector<HTMLElement>('[data-mention-list]')!;
  return { clip, list };
}

describe('MentionDropdown placement', () => {
  it('flips below the field when there is no room above, and escapes the clipping container', () => {
    const { clip, list } = setup(30);
    expect(clip.contains(list)).toBe(false);
    expect(list.parentElement).toBe(document.body);
    expect(list.dataset.popoverSide).toBe('bottom');
    expect(parseFloat(list.style.top)).toBeGreaterThanOrEqual(90);
  });

  it('stays above the field when there is room above', () => {
    const { list } = setup(700);
    expect(list.dataset.popoverSide).toBe('top');
    expect(parseFloat(list.style.top)).toBeGreaterThanOrEqual(8);
  });
});
