// @vitest-environment happy-dom
/**
 * `/profile/<id>/posts`, the full publication list: it is the section in infinite mode for the
 * route's person, behind the same `feedPostsOfferedTo` gate as the profile (a reader the remembered
 * verdict places outside the feed audience sees the refusal, never posts), and its header's back
 * link returns to the profile.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { setFeedAudience } from '$lib/stores/userState.svelte';

const reads = vi.hoisted(() => ({ page: vi.fn() }));
const who = vi.hoisted(() => ({ saved: 'me' as string | null }));

vi.mock('$app/state', () => ({
  page: {
    params: { id: 'peer 1' },
    url: new URL('https://canari.test/profile/peer%201/posts'),
    state: {},
  },
}));
vi.mock('$lib/posts/api', async (orig) => ({
  ...(await orig<typeof import('$lib/posts/api')>()),
  listPublishedBy: (...a: unknown[]) => reads.page(...a),
}));
vi.mock('$lib/stores/auth', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/auth')>()),
  getToken: () => Promise.resolve('t'),
}));
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  currentUserId: () => 'me',
  getSavedUserId: () => who.saved,
}));
vi.mock(
  '$lib/components/posts/PostCard.svelte',
  async () => import('../../../test/stubs/MountCounter.svelte')
);

import Page from './posts/+page.svelte';

const mounted: (() => void)[] = [];

async function render(): Promise<HTMLElement> {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(Page, { target });
  mounted.push(() => void unmount(app));
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
  return target;
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  reads.page.mockReset();
  reads.page.mockResolvedValue({ posts: [{ id: 'p1' }], nextCursor: null });
  who.saved = 'me';
  setFeedAudience(null);
});
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  setFeedAudience(null);
  vi.restoreAllMocks();
});

describe('/profile/[id]/posts', () => {
  it("lists the route's person with the section in infinite mode", async () => {
    const t = await render();
    expect(reads.page).toHaveBeenCalledWith({ kind: 'person', id: 'peer 1' }, null);
    expect(
      [...t.querySelectorAll('[data-stub="mount-counter"]')].map((e) => e.textContent)
    ).toEqual(['p1']);
  });

  it('a reader outside the feed audience sees the refusal and no post, and nothing is read', async () => {
    setFeedAudience(false);
    const t = await render();
    expect(reads.page).not.toHaveBeenCalled();
    expect(t.querySelectorAll('[data-stub="mount-counter"]')).toHaveLength(0);
    expect(t.textContent).toContain(m.profile_posts_outside_audience());
  });

  it('is not offered to a reader with no saved account either', async () => {
    who.saved = null;
    const t = await render();
    expect(reads.page).not.toHaveBeenCalled();
    expect(t.textContent).toContain(m.profile_posts_outside_audience());
  });

  it('the header back link returns to the profile of the route person', async () => {
    const t = await render();
    const back = t.querySelector('[data-back-link]') as HTMLAnchorElement;
    expect(back.getAttribute('href')).toBe('/profile/peer%201');
    // Icon-only arrow: the name is the accessible label, never visible text.
    expect(back.getAttribute('aria-label')).toBe(m.profile_posts_back());
  });
});
