// @vitest-environment happy-dom
/**
 * THE SEARCH PAGE (owner, 2026-12-08): a deep link lands on it with its words, the field has the
 * focus on arrival, and Back is the app's standard arrow up to the feed (history is walked by the
 * shared `backLinkTaken`, which restores the feed's scroll; a cold open goes up with a replace).
 *
 * What this cannot see: the real router, the keyboard and the WebView's history. It pins the page's
 * own contract; the phone reading proves the transition and the keyboard.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const page = vi.hoisted(() => ({ url: new URL('https://canari.test/search'), params: {} }));
vi.mock('$app/state', () => ({ page }));
const goto = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', async (orig) => ({
  ...(await orig<typeof import('$app/navigation')>()),
  goto,
}));
const backLinkTaken = vi.hoisted(() => vi.fn(() => false));
vi.mock('$lib/navigation/backToOrigin', () => ({ backLinkTaken }));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => 'u1' }));
vi.mock('$lib/search/wiring', () => ({
  wireUniversalSearch: () => ({ providers: [], posts: async () => [], close: () => {} }),
}));
vi.mock(
  '$lib/components/posts/PostCard.svelte',
  async () => import('../../test/stubs/MountCounter.svelte')
);
vi.mock(
  '$lib/components/posts/PostSearchFilters.svelte',
  async () => import('../../test/stubs/MountCounter.svelte')
);
vi.mock(
  '$lib/components/calendar/CalendarEventDetailModal.svelte',
  async () => import('../../test/stubs/MountCounter.svelte')
);

import Page from './+page.svelte';

let mounted: Record<string, unknown> | null = null;
beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  if (mounted) unmount(mounted);
  mounted = null;
  document.body.innerHTML = '';
  goto.mockReset();
  backLinkTaken.mockReset();
  backLinkTaken.mockReturnValue(false);
  vi.restoreAllMocks();
});

function open(query = '') {
  page.url = new URL(`https://canari.test/search${query}`);
  mounted = mount(Page, { target: document.body });
  flushSync();
}

const field = () => document.getElementById('universal-search-input') as HTMLInputElement;

describe('the search page', () => {
  it('has the app Back arrow up to the feed, and focuses the field on arrival', () => {
    open();
    const back = document.querySelector('a[data-back-link]');
    expect(back?.getAttribute('href')).toBe('/posts');
    expect(document.activeElement).toBe(field());
  });

  it('a deep link /search?q=words lands with the words in the field', () => {
    open('?q=bal%20de%20promo');
    expect(field().value).toBe('bal de promo');
  });

  it('Escape on an empty field walks history when the arrow would', () => {
    backLinkTaken.mockReturnValue(true);
    open();
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(backLinkTaken).toHaveBeenCalledOnce();
    expect(goto).not.toHaveBeenCalled();
  });

  it('Escape on an empty field of a cold open goes up to the feed, replacing this entry', () => {
    open();
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(goto).toHaveBeenCalledWith('/posts', { replaceState: true });
  });
});

describe('the search page is ONE fixed layout (owner, 2026-12-09, keyboard open)', () => {
  it('pins the header outside the one scroller, which fills the column down to the keyboard', () => {
    open();
    const header = document.getElementById('universal-search-header')!;
    const scroller = document.querySelector<HTMLElement>('[data-search-scroll]')!;
    const layout = document.querySelector<HTMLElement>('[data-search-layout]')!;
    expect(scroller).not.toBeNull();
    // Pinned = outside the scroller, a fixed row of the column, never sticky inside a scroller.
    expect(scroller.contains(header)).toBe(false);
    expect(header.parentElement).toBe(layout);
    expect(scroller.parentElement).toBe(layout);
    expect(header.className).toContain('shrink-0');
    expect(header.className).not.toContain('sticky');
    expect(header.className).toContain('--safe-area-inset-top');
    // The column is as tall as the screen; the scroller takes the rest and stops at the keyboard.
    expect(layout.className).toContain('h-full');
    expect(scroller.className).toContain('flex-1');
    expect(scroller.className).toContain('min-h-0');
    expect(scroller.className).not.toContain('--keyboard-layout-inset-bottom');
  });

  it('paints no ground of its own: the header and the column show the app background (owner, 2026-12-10)', () => {
    // A flat `bg-cn-bg` here drew a grey band the width of the column over the app's tinted ground
    // (`--app-bg-gradient`), two backgrounds on one screen. Nothing scrolls under the header, so it
    // needs no fill at all.
    open();
    const header = document.getElementById('universal-search-header')!;
    const page = document.querySelector<HTMLElement>('[data-search-page]')!;
    expect(header.className).not.toMatch(/(^|\s)bg-/);
    expect(page.className).not.toMatch(/(^|\s)bg-/);
  });

  it('has no other vertical scroller, and nothing above it clips with a fixed height', () => {
    open();
    const page = document.querySelector<HTMLElement>('[data-search-page]')!;
    const scrollers = [...page.querySelectorAll<HTMLElement>('*')].filter((el) =>
      /(^|\s)overflow-y-(auto|scroll)(\s|$)/.test(el.className?.toString() ?? '')
    );
    expect(scrollers).toEqual([document.querySelector('[data-search-scroll]')]);
    for (const el of [
      page,
      ...(page.querySelectorAll<HTMLElement>('*') as unknown as HTMLElement[]),
    ]) {
      const cls = el.className?.toString() ?? '';
      expect(cls).not.toMatch(/(^|\s)(max-h-|h-\[|min-h-full)/);
    }
  });
});
