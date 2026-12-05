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

async function render(): Promise<HTMLElement> {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(ProfilePostsSection, { target, props: { publisher: ASSO } });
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
});
