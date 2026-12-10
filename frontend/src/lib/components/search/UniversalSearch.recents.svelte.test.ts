// @vitest-environment happy-dom
/**
 * What the search page shows before anything is typed (owner, 2026-12-09): the member's own recent
 * searches, kept on the device, and the type shortcuts - nothing else, nothing pushed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { SEARCH_CHIP_SECTIONS, type SearchProvider } from '$lib/search/types';
import type { UniversalSearchWiring } from '$lib/search/wiring';
import { readRecentSearches, recordRecentSearch } from '$lib/search/recentSearches';

vi.mock('$lib/search/wiring', () => ({ wireUniversalSearch: () => null }));
vi.mock('$lib/stores/user', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  currentUserId: () => 'user-a',
}));
vi.mock('$lib/components/posts/PostSearchFilters.svelte', async () => ({
  default: (await import('$lib/components/reels/AvatarStub.test-helper.svelte')).default,
}));
vi.mock('$lib/components/calendar/CalendarEventDetailModal.svelte', async () => ({
  default: (await import('$lib/components/reels/AvatarStub.test-helper.svelte')).default,
}));

import UniversalSearch from './UniversalSearch.svelte';

let mounted: Record<string, unknown> | null = null;
const asked: string[] = [];

const provider = (section: SearchProvider['section']): SearchProvider => ({
  section,
  source: 'device',
  search: async ({ query }) => {
    asked.push(`${section}:${query}`);
    return { hits: [{ key: `${section}-1`, title: `${section} hit`, href: '/x' }], total: 1 };
  },
});

function render() {
  const wire = (): UniversalSearchWiring => ({
    providers: [provider('people'), provider('associations')],
    posts: async () => [],
    close: () => {},
  });
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted = mount(UniversalSearch, {
    target,
    props: {
      onClose: () => {},
      post: createRawSnippet(() => ({ render: () => '<div></div>' })) as never,
      wire: wire as never,
    },
  });
  flushSync();
  return target;
}

async function settle() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  flushSync();
}

beforeEach(() => {
  localStorage.clear();
  asked.length = 0;
});
afterEach(() => {
  if (mounted) unmount(mounted);
  mounted = null;
  document.body.innerHTML = '';
});

describe('the search page before anything is typed', () => {
  it('shows the recent searches, newest first, and the five chips', () => {
    recordRecentSearch('user-a', 'gala');
    recordRecentSearch('user-a', 'bureau');
    const root = render();
    const rows = [...root.querySelectorAll('[data-search-recent]')].map((b) =>
      b.textContent?.trim()
    );
    expect(rows).toEqual(['bureau', 'gala']);
    expect(root.querySelector('#search-recents')?.textContent?.trim()).toBe(
      m.search_recent_title()
    );
    expect(
      [...root.querySelectorAll('[data-search-chip]')].map((c) =>
        c.getAttribute('data-search-chip')
      )
    ).toEqual([...SEARCH_CHIP_SECTIONS]);
    expect(root.querySelector('[data-search-chips]')?.children).toHaveLength(
      SEARCH_CHIP_SECTIONS.length + 1
    );
  });

  it('draws no recent section, and no prose, when nothing was searched', () => {
    const root = render();
    expect(root.querySelector('[data-search-recents]')).toBeNull();
    expect(root.querySelectorAll('[data-search-chip]').length).toBeGreaterThan(0);
  });

  it("another account's searches are not shown", () => {
    recordRecentSearch('user-b', 'secret');
    expect(render().querySelector('[data-search-recents]')).toBeNull();
  });

  it('tapping a recent search runs it', async () => {
    recordRecentSearch('user-a', 'gala');
    const root = render();
    (root.querySelector('[data-search-recent]') as HTMLElement).click();
    await settle();
    expect((document.getElementById('universal-search-input') as HTMLInputElement).value).toBe(
      'gala'
    );
    expect(asked).toContain('people:gala');
    expect(root.querySelector('[data-search-recents]')).toBeNull();
  });

  it('the cross deletes one, "Tout effacer" deletes all', () => {
    recordRecentSearch('user-a', 'gala');
    recordRecentSearch('user-a', 'bureau');
    const root = render();
    (root.querySelector('[data-search-recent-remove]') as HTMLElement).click();
    flushSync();
    expect(readRecentSearches('user-a')).toEqual(['gala']);
    expect(root.querySelectorAll('[data-search-recent]')).toHaveLength(1);
    (root.querySelector('[data-search-recents-clear]') as HTMLElement).click();
    flushSync();
    expect(readRecentSearches('user-a')).toEqual([]);
    expect(root.querySelector('[data-search-recents]')).toBeNull();
  });

  it('a chip scopes the search: typing afterwards asks only that section', async () => {
    const root = render();
    (root.querySelector('[data-search-chip="associations"]') as HTMLElement).click();
    flushSync();
    const input = document.getElementById('universal-search-input') as HTMLInputElement;
    input.value = 'gala';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(
      root.querySelector('[data-search-chip="associations"]')?.getAttribute('aria-pressed')
    ).toBe('true');
    expect(root.querySelector('[data-search-section="associations"]')).not.toBeNull();
    expect(root.querySelector('[data-search-section="people"]')).toBeNull();
  });

  it('records a search on Enter, not on a keystroke', async () => {
    render();
    const input = document.getElementById('universal-search-input') as HTMLInputElement;
    input.dispatchEvent(new FocusEvent('focus'));
    input.value = 'gala';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(readRecentSearches('user-a')).toEqual([]);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(readRecentSearches('user-a')).toEqual(['gala']);
  });

  it('records a search when one of its results is opened, without Enter', async () => {
    const root = render();
    const input = document.getElementById('universal-search-input') as HTMLInputElement;
    input.dispatchEvent(new FocusEvent('focus'));
    input.value = 'gala';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(readRecentSearches('user-a')).toEqual([]);
    const hit = root.querySelector('[data-search-hit]') as HTMLElement;
    hit.addEventListener('click', (e) => e.preventDefault());
    hit.click();
    flushSync();
    expect(readRecentSearches('user-a')).toEqual(['gala']);
  });
});
