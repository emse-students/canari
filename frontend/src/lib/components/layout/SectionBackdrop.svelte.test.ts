// @vitest-environment happy-dom
/**
 * THE BACKDROP ON A PHONE (owner, 2026-12-19, "Sur telephone seulement"): the tint stays, no drawing
 * is rendered, and the layer is ONE persistent node whose section changes (nothing re-mounts on
 * navigation, so nothing blinks). A desktop width draws the five patterns. `backdropsActive` (the
 * switch, reduced motion) decides whether the layout renders the layer at all, see
 * `backdropPolicy.test.ts`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

/** One controllable `(min-width: 48rem)` query: the store attaches once, so a test flips it by event. */
const desktopQuery = {
  matches: false,
  listeners: [] as Array<(e: { matches: boolean }) => void>,
};
window.matchMedia = ((query: string) => ({
  matches: query === '(min-width: 48rem)' ? desktopQuery.matches : false,
  media: query,
  addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => {
    if (query === '(min-width: 48rem)') desktopQuery.listeners.push(fn);
  },
  removeEventListener: () => {},
})) as unknown as typeof window.matchMedia;

// happy-dom's Animation rejects when cancelled; the 200 ms desktop fade is not what is under test.
Element.prototype.animate = (() => ({
  cancel: () => {},
  finish: () => {},
  pause: () => {},
  play: () => {},
  currentTime: 0,
  onfinish: null,
  finished: Promise.resolve(),
})) as unknown as typeof Element.prototype.animate;

import SectionBackdrop from './SectionBackdrop.svelte';
import { attachBackdropQueries } from '$lib/backdrop/backdropStore.svelte';

attachBackdropQueries();

function setDesktop(desktop: boolean): void {
  for (const fn of desktopQuery.listeners) fn({ matches: desktop });
  flushSync();
}

function render(section: 'feed' | 'agenda' = 'feed') {
  const props = $state({ section });
  const component = mount(SectionBackdrop, { target: document.body, props });
  flushSync();
  return { component, props };
}

let mounted: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (mounted) unmount(mounted);
  mounted = null;
  document.body.innerHTML = '';
});

describe('the section backdrop layer', () => {
  it('draws the tint and NO drawing on a phone', () => {
    setDesktop(false);
    const { component } = render();
    mounted = component;
    const layer = document.body.querySelector('.section-backdrop');
    expect(layer?.getAttribute('data-section')).toBe('feed');
    expect(layer?.querySelector('.section-backdrop-blobs')).not.toBeNull();
    expect(document.body.querySelectorAll('.section-backdrop-motif')).toHaveLength(0);
  });

  it('keeps the SAME layer node when the section changes on a phone', () => {
    setDesktop(false);
    const { component, props } = render();
    mounted = component;
    const before = document.body.querySelector('.section-backdrop');
    props.section = 'agenda';
    flushSync();
    const after = document.body.querySelector('.section-backdrop');
    expect(after).toBe(before);
    expect(after?.getAttribute('data-section')).toBe('agenda');
  });

  it('draws the five patterns on a desktop width', () => {
    setDesktop(true);
    const { component } = render();
    mounted = component;
    expect(document.body.querySelectorAll('.section-backdrop-motif')).toHaveLength(5);
  });

  it('keeps the keyed cross-fade on desktop: a new layer node per section', () => {
    setDesktop(true);
    const { component, props } = render();
    mounted = component;
    const before = document.body.querySelector('.section-backdrop');
    props.section = 'agenda';
    flushSync();
    const after = document.body.querySelector('.section-backdrop[data-section="agenda"]');
    expect(after).not.toBeNull();
    expect(after).not.toBe(before);
  });

  it('adds the patterns, with one remount, when the window crosses 48 rem', () => {
    setDesktop(false);
    const { component } = render();
    mounted = component;
    const phoneLayer = document.body.querySelector('.section-backdrop');
    expect(document.body.querySelectorAll('.section-backdrop-motif')).toHaveLength(0);
    setDesktop(true);
    expect(document.body.querySelectorAll('.section-backdrop-motif')).toHaveLength(5);
    expect(document.body.querySelector('.section-backdrop[data-section="feed"]')).not.toBe(
      phoneLayer
    );
  });
});
