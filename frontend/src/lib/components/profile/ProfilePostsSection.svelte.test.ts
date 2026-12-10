// @vitest-environment happy-dom
/**
 * A profile's Publications: the first page drawn with the feed's card, "Voir plus" asking the next
 * page by its cursor, an empty state that claims nothing more than "nothing you can see", and a
 * failed read (offline included) that says the list needs a connection - never an empty list.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { ApiRefusalError } from '$lib/utils/apiRefusal';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { feedAudienceState, setFeedAudience } from '$lib/stores/userState.svelte';

const reads = vi.hoisted(() => ({ page: vi.fn() }));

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
}));
vi.mock(
  '$lib/components/posts/PostCard.svelte',
  async () => import('../../../test/stubs/MountCounter.svelte')
);

import ProfilePostsSection from './ProfilePostsSection.svelte';

const ASSO = { kind: 'association', id: '00000000-0000-4000-8000-000000000001' } as const;
const mounted: (() => void)[] = [];

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
};

async function render(extra: Record<string, unknown> = {}): Promise<HTMLElement> {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(ProfilePostsSection, { target, props: { publisher: ASSO, ...extra } });
  mounted.push(() => void unmount(app));
  await settle();
  return target;
}

const cards = (t: HTMLElement) =>
  [...t.querySelectorAll('[data-stub="mount-counter"]')].map((e) => e.textContent);

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  reads.page.mockReset();
});
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('ProfilePostsSection', () => {
  it('draws the first page, then the next one by its cursor, and stops at the end', async () => {
    reads.page
      .mockResolvedValueOnce({ posts: [{ id: 'p1' }, { id: 'p2' }], nextCursor: 'c1' })
      .mockResolvedValueOnce({ posts: [{ id: 'p3' }], nextCursor: null });
    const t = await render();
    expect(reads.page).toHaveBeenCalledWith(ASSO, null);
    expect(cards(t)).toEqual(['p1', 'p2']);

    const more = [...t.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(m.profile_posts_more())
    );
    expect(more).toBeTruthy();
    more!.click();
    await settle();
    expect(reads.page).toHaveBeenLastCalledWith(ASSO, 'c1');
    expect(cards(t)).toEqual(['p1', 'p2', 'p3']);
    expect(t.textContent).not.toContain(m.profile_posts_more());
  });

  it('says there is nothing the reader can see, when the server lists nothing', async () => {
    reads.page.mockResolvedValueOnce({ posts: [], nextCursor: null });
    const t = await render();
    expect(t.textContent).toContain(m.profile_posts_empty());
  });

  it('a transport failure says a connection is needed, never the empty state, and retries', async () => {
    reads.page
      .mockRejectedValueOnce(new TransportFailureError(new TypeError('Failed to fetch')))
      .mockResolvedValueOnce({ posts: [{ id: 'p1' }], nextCursor: null });
    const t = await render();
    expect(t.textContent).toContain(m.profile_posts_unavailable());
    expect(t.textContent).not.toContain(m.profile_posts_empty());

    const retry = [...t.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(m.common_retry_button())
    );
    retry!.click();
    await settle();
    expect(reads.page).toHaveBeenLastCalledWith(ASSO, null);
    expect(cards(t)).toEqual(['p1']);
  });

  it("a 403 is the feed's answer: outside the audience, the verdict corrected, no retry, no warning", async () => {
    setFeedAudience(true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    reads.page.mockRejectedValueOnce(new ApiRefusalError(403, null, 'refused'));
    const t = await render();
    expect(t.textContent).toContain(m.profile_posts_outside_audience());
    expect(t.textContent).not.toContain(m.profile_posts_unavailable());
    expect(t.textContent).not.toContain(m.profile_posts_empty());
    expect(
      [...t.querySelectorAll('button')].some((b) =>
        b.textContent?.includes(m.common_retry_button())
      )
    ).toBe(false);
    expect(feedAudienceState()).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    setFeedAudience(null);
  });

  it('an expired session (401) is not called a missing connection, and logs no warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    reads.page.mockRejectedValueOnce(new ApiRefusalError(401, null, 'expired'));
    const t = await render();
    expect(t.textContent).toContain(m.profile_posts_load_error());
    expect(t.textContent).not.toContain(m.profile_posts_unavailable());
    expect(warn).not.toHaveBeenCalled();
  });

  it('a server fault says it could not be loaded, and warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    reads.page.mockRejectedValueOnce(new ApiRefusalError(500, null, 'boom'));
    const t = await render();
    expect(t.textContent).toContain(m.profile_posts_load_error());
    expect(warn).toHaveBeenCalled();
  });

  describe('preview mode (a profile)', () => {
    const post = (n: number) => ({ id: `p${n}` });

    it('asks for one more than it draws, draws three, and links to every publication', async () => {
      reads.page.mockResolvedValueOnce({ posts: [1, 2, 3, 4].map(post), nextCursor: 'c' });
      const t = await render({ previewLimit: 3, allHref: '/profile/x/posts' });
      expect(reads.page).toHaveBeenCalledWith(ASSO, null, 4);
      expect(cards(t)).toEqual(['p1', 'p2', 'p3']);
      const link = t.querySelector('[data-profile-posts-all]') as HTMLAnchorElement;
      expect(link.getAttribute('href')).toBe('/profile/x/posts');
      expect(link.textContent).toContain(m.profile_posts_all());
      expect(t.textContent).not.toContain(m.profile_posts_more());
    });

    it('draws no link when exactly three exist', async () => {
      reads.page.mockResolvedValueOnce({ posts: [1, 2, 3].map(post), nextCursor: null });
      const t = await render({ previewLimit: 3, allHref: '/profile/x/posts' });
      expect(cards(t)).toEqual(['p1', 'p2', 'p3']);
      expect(t.querySelector('[data-profile-posts-all]')).toBeNull();
    });

    it('keeps the empty state when nothing is visible', async () => {
      reads.page.mockResolvedValueOnce({ posts: [], nextCursor: null });
      const t = await render({ previewLimit: 3, allHref: '/profile/x/posts' });
      expect(t.textContent).toContain(m.profile_posts_empty());
      expect(t.querySelector('[data-profile-posts-all]')).toBeNull();
    });
  });

  describe('infinite mode (the dedicated page)', () => {
    type Observer = { cb: (e: { isIntersecting: boolean }[]) => void; el: Element | null };
    const observers: Observer[] = [];
    beforeEach(() => {
      observers.length = 0;
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          o: Observer = { cb: () => {}, el: null };
          constructor(cb: Observer['cb']) {
            this.o.cb = cb;
            observers.push(this.o);
          }
          observe(el: Element) {
            this.o.el = el;
          }
          disconnect() {
            this.o.el = null;
          }
        }
      );
    });
    afterEach(() => vi.unstubAllGlobals());
    const armed = () => observers.filter((o) => o.el);

    it('asks the next page by its cursor when the sentinel shows, and stops at the end', async () => {
      reads.page
        .mockResolvedValueOnce({ posts: [{ id: 'p1' }], nextCursor: 'c1' })
        .mockResolvedValueOnce({ posts: [{ id: 'p2' }], nextCursor: null });
      const t = await render({ infinite: true });
      expect(reads.page).toHaveBeenCalledTimes(1);
      expect(t.textContent).not.toContain(m.profile_posts_more());
      expect(armed()).toHaveLength(1);

      armed()[0].cb([{ isIntersecting: false }]);
      await settle();
      expect(reads.page).toHaveBeenCalledTimes(1);

      armed()[0].cb([{ isIntersecting: true }]);
      await settle();
      expect(reads.page).toHaveBeenLastCalledWith(ASSO, 'c1');
      expect(cards(t)).toEqual(['p1', 'p2']);
      expect(armed()).toHaveLength(0);
      expect(t.querySelector('[data-profile-posts-sentinel]')).toBeNull();
    });

    it('a later page that fails keeps the posts and the cursor, and Retry reads that cursor', async () => {
      reads.page
        .mockResolvedValueOnce({ posts: [{ id: 'p1' }], nextCursor: 'c1' })
        .mockRejectedValueOnce(new TransportFailureError(new TypeError('Failed to fetch')))
        .mockResolvedValueOnce({ posts: [{ id: 'p2' }], nextCursor: null });
      const t = await render({ infinite: true });
      armed()[0].cb([{ isIntersecting: true }]);
      await settle();
      expect(reads.page).toHaveBeenLastCalledWith(ASSO, 'c1');
      expect(cards(t)).toEqual(['p1']);
      expect(t.textContent).toContain(m.profile_posts_unavailable());
      // A failed read stops the observer until the reader presses retry.
      expect(armed()).toHaveLength(0);

      const retry = [...t.querySelectorAll('button')].find((b) =>
        b.textContent?.includes(m.common_retry_button())
      );
      retry!.click();
      await settle();
      expect(reads.page).toHaveBeenLastCalledWith(ASSO, 'c1');
      expect(cards(t)).toEqual(['p1', 'p2']);
    });

    it('draws no sentinel when the first page is already the end', async () => {
      reads.page.mockResolvedValueOnce({ posts: [{ id: 'p1' }], nextCursor: null });
      const t = await render({ infinite: true });
      expect(cards(t)).toEqual(['p1']);
      expect(t.querySelector('[data-profile-posts-sentinel]')).toBeNull();
      expect(armed()).toHaveLength(0);
    });
  });
});
