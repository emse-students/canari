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
