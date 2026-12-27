// @vitest-environment happy-dom
/**
 * `?compose=1` SURVIVES ITS OWN STRIP (`?search=1` and `?q=` are forwarded to `/search` by `+page.ts`).
 *
 * The feed performs each command and strips it with a `goto`. That `goto` is a navigation, and the
 * root layout's `beforeNavigate` closes every open overlay (`drainHistoryOverlayStack`). SvelteKit
 * 2 skipped that hook for a `goto` fired while the arrival was still open; SvelteKit 3 runs it, so a
 * composer opened in the same tick was closed the instant it opened (Mi 9T, 2026-10-28). The `goto`
 * double below is kit 3's order: a microtask, the layout's drain, then the new URL.
 *
 * What this cannot see: the real router, the real root layout and the WebView's history. It pins
 * the order the route relies on, and the phone reading is what proves the router still has it.
 */
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { clearFeedCache } from '$lib/posts/feedCache';
import { drainHistoryOverlayStack } from '$lib/utils/historyOverlayStack';
import { adoptTransitionAnimations } from '../../test/adoptTransitionAnimations';

// The composer is a Modal unmounted while its transition runs.
afterAll(adoptTransitionAnimations());

const page = vi.hoisted(() => ({
  params: {},
  url: new URL('https://canari.test/posts'),
  state: {},
}));
// The follow suggestions (engagement WP-6) are a read of their own: none in these feeds.
vi.mock('$lib/follows/suggestions.svelte', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ensureFeedSuggestions: () => {},
}));
vi.mock('$app/state', () => ({ page }));

const goto = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', async (orig) => ({
  ...(await orig<typeof import('$app/navigation')>()),
  goto,
}));

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: { userId: null, deviceKeyB64: null, isLoggedIn: false },
}));
// The Alumni link card at the top of the feed reads the own profile: none is due here.
vi.mock('$lib/stores/user', () => ({
  currentUserId: () => 'u1',
  getSavedUserId: () => 'u1',
  fetchMyProfile: () => Promise.resolve({}),
}));
vi.mock('$lib/stores/auth', () => ({ getToken: () => Promise.resolve('token') }));
vi.mock(
  '$lib/components/posts/SchoolMailActivationCard.svelte',
  async () => import('../../test/stubs/EmptyStub.svelte')
);
vi.mock('$lib/posts/api', async (orig) => ({
  ...(await orig<typeof import('$lib/posts/api')>()),
  ...(await import('../../test/seenUpToApiDoubles')).seenUpToApiDoubles,
  listPosts: () => Promise.resolve([]),
  getScheduledPostsToEdit: () => Promise.resolve([]),
  searchPosts: () => Promise.resolve([]),
}));
vi.mock(
  '$lib/components/posts/PostCard.svelte',
  async () => import('../../test/stubs/MountCounter.svelte')
);
vi.mock(
  '$lib/components/posts/CreatePostForm.svelte',
  async () => import('../../test/stubs/MountCounter.svelte')
);
vi.mock(
  '$lib/components/posts/ScheduledPostsPanel.svelte',
  async () => import('../../test/stubs/MountCounter.svelte')
);
vi.mock(
  '$lib/components/posts/ConversationsMiniPanel.svelte',
  async () => import('../../test/stubs/MountCounter.svelte')
);

import Page from './+page.svelte';

const mounted: (() => void)[] = [];

beforeEach(() => {
  clearFeedCache();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  // Kit 3's order: the intent is awaited, then the layout's `beforeNavigate` drains the overlays,
  // then the page carries the new URL.
  goto.mockImplementation(async (href: string) => {
    await Promise.resolve();
    drainHistoryOverlayStack();
    page.url = new URL(href, page.url);
  });
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  goto.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function settle() {
  for (let i = 0; i < 10; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

function open(query: string) {
  page.url = new URL(`https://canari.test/posts?${query}`);
  const data = { posts: Promise.resolve([]), feedParams: { feed: 'all' as const } };
  const app = mount(Page, { target: document.body, props: { data } });
  mounted.push(() => unmount(app));
}

const composer = () => document.querySelector('[role="dialog"][aria-modal="true"]');

describe('the feed commands of the app header', () => {
  it('?compose=1 opens the composer, and it stays open once the command is stripped', async () => {
    open('compose=1');
    await settle();

    expect(goto).toHaveBeenCalledOnce();
    expect(goto.mock.calls[0][0]).not.toContain('compose');
    expect(page.url.search).toBe('');
    expect(composer()).not.toBeNull();
  });

  it('draws NO search row: the tab row is the first element of the column (owner, 2026-12-09)', async () => {
    open('feed=all');
    await settle();

    expect(document.querySelector('[data-search-row]')).toBeNull();
    expect(document.querySelector('[data-feed-search-row]')).toBeNull();
    expect(document.getElementById('posts-search')).toBeNull();
    const tabs = document.querySelector('[data-feed-tabs-collapsible]') as HTMLElement;
    expect(tabs).not.toBeNull();
    // On a phone the first thing the column draws is the tab row: every sibling before it is the
    // `md`-up page heading (`hidden`), holding no field (its magnifier is a link, tested below).
    const before: Element[] = [];
    for (let el = tabs.previousElementSibling; el; el = el.previousElementSibling) before.push(el);
    expect(before.length).toBeGreaterThan(0);
    for (const el of before) {
      expect(el.classList.contains('hidden'), el.outerHTML.slice(0, 80)).toBe(true);
      expect(el.querySelector('input, [data-search-row]')).toBeNull();
    }
    // It cancels the column's top padding because nothing visible precedes it.
    expect(tabs.className).toContain('-mt-(--page-column-top)');
    expect(tabs.querySelector('input')).toBeNull();
  });

  it('the desktop heading has a magnifier that opens /search (the phone one lives in the app header)', async () => {
    open('feed=all');
    await settle();

    const heading = document.querySelector('.hidden.md\\:block') as HTMLElement;
    expect(heading).not.toBeNull();
    const link = heading.querySelector('a[href="/search"]') as HTMLAnchorElement;
    expect(link).not.toBeNull();
    expect(link.getAttribute('aria-label')).toBeTruthy();
    expect(link.getAttribute('title')).toBe(link.getAttribute('aria-label'));
  });

  it('drops the command, without accusing, when another navigation overtakes the strip', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    goto.mockImplementation(async () => {
      await Promise.resolve();
      drainHistoryOverlayStack();
      page.url = new URL('https://canari.test/chat');
      throw new Error('navigation aborted');
    });
    open('compose=1');
    await settle();

    expect(composer()).toBeNull();
    expect(error).not.toHaveBeenCalled();
  });

  it('drops the command when the strip RESOLVES but another navigation left the feed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    goto.mockImplementation(async () => {
      await Promise.resolve();
      drainHistoryOverlayStack();
      page.url = new URL('https://canari.test/chat');
    });
    open('compose=1');
    await settle();

    expect(composer()).toBeNull();
    expect(error).not.toHaveBeenCalled();
  });

  it('accuses a strip that fails while the feed is still on screen, and performs nothing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    goto.mockImplementation(async () => {
      await Promise.resolve();
      throw new Error('strip refused');
    });
    open('compose=1');
    await settle();

    expect(composer()).toBeNull();
    expect(error).toHaveBeenCalledOnce();
    expect(String(error.mock.calls[0][0])).toContain('its strip failed');
  });

  it('performs the command when the overtaking navigation stays on the feed (decided: the path decides)', async () => {
    // `landed()` compares the pathname only: a navigation to another feed address is still the feed,
    // and the member's Publish there is still what they asked for.
    goto.mockImplementation(async () => {
      await Promise.resolve();
      drainHistoryOverlayStack();
      page.url = new URL('https://canari.test/posts?feed=followed');
    });
    open('compose=1');
    await settle();

    expect(composer()).not.toBeNull();
  });

  it('keeps the other parameters of the address it strips', async () => {
    open('feed=followed&compose=1');
    await settle();

    expect(page.url.searchParams.get('feed')).toBe('followed');
    expect(page.url.searchParams.has('compose')).toBe(false);
    expect(composer()).not.toBeNull();
  });
});

describe('a change of feed tab', () => {
  /** The layout's page scroller, scrolled down; the offsets seen at each `goto` are recorded. */
  function scroller(scrollTop: number) {
    const el = document.createElement('div');
    el.className = 'page-scroll-wrap';
    document.body.appendChild(el);
    el.scrollTop = scrollTop;
    return el;
  }

  it('opens the other list at its top, before and after the swap (owner, 2026-11-10)', async () => {
    const el = scroller(600);
    open('feed=all');
    await settle();
    const seen: number[] = [];
    goto.mockImplementation(async () => {
      seen.push(el.scrollTop);
      el.scrollTop = 450; // the load moved the box again
    });
    document.querySelector<HTMLButtonElement>('[data-feed-tab="foryou"]')!.click();
    await settle();
    expect(goto).toHaveBeenCalled();
    expect(seen).toEqual([0]); // already at the top when the navigation starts
    expect(el.scrollTop).toBe(0); // and put back once it has settled
  });

  it('leaves the scroll alone when the tab pressed is the one already open', async () => {
    const el = scroller(600);
    open('feed=all');
    await settle();
    document.querySelector<HTMLButtonElement>('[data-feed-tab="all"]')!.click();
    await settle();
    expect(el.scrollTop).toBe(600);
  });
});
