// @vitest-environment happy-dom
/**
 * A preview holds a fixed count: when a card is deleted from it, the preview is read again (quietly,
 * the list stays on screen) so it shows three again and the link follows whether a fourth exists.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';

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
  async () => import('../../../test/stubs/DeletableCard.svelte')
);

import ProfilePostsSection from './ProfilePostsSection.svelte';

const PERSON = { kind: 'person', id: '00000000-0000-4000-8000-000000000002' } as const;
const mounted: (() => void)[] = [];
const post = (n: number) => ({ id: `p${n}` });

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
};
const ids = (t: HTMLElement) =>
  [...t.querySelectorAll('[data-stub="deletable-card"] span')].map((e) => e.textContent);

async function render(): Promise<HTMLElement> {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(ProfilePostsSection, {
    target,
    props: { publisher: PERSON, previewLimit: 3, allHref: '/profile/x/posts' },
  });
  mounted.push(() => void unmount(app));
  await settle();
  return target;
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  reads.page.mockReset();
});
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('ProfilePostsSection preview, a card deleted', () => {
  it('re-reads the preview so it shows three again, and the link stays while a fourth exists', async () => {
    reads.page
      .mockResolvedValueOnce({ posts: [1, 2, 3, 4].map(post), nextCursor: 'c' })
      .mockResolvedValueOnce({ posts: [2, 3, 4, 5].map(post), nextCursor: 'c' });
    const t = await render();
    expect(ids(t)).toEqual(['p1', 'p2', 'p3']);

    (t.querySelector('[data-stub-delete]') as HTMLButtonElement).click();
    await settle();
    expect(reads.page).toHaveBeenCalledTimes(2);
    expect(reads.page).toHaveBeenLastCalledWith(PERSON, null, 4);
    expect(ids(t)).toEqual(['p2', 'p3', 'p4']);
    expect(t.querySelector('[data-profile-posts-all]')).not.toBeNull();
    expect(t.textContent).not.toContain(m.profile_posts_empty());
  });

  it('drops the link when the re-read shows nothing beyond three', async () => {
    reads.page
      .mockResolvedValueOnce({ posts: [1, 2, 3, 4].map(post), nextCursor: 'c' })
      .mockResolvedValueOnce({ posts: [2, 3, 4].map(post), nextCursor: null });
    const t = await render();
    expect(t.querySelector('[data-profile-posts-all]')).not.toBeNull();

    (t.querySelector('[data-stub-delete]') as HTMLButtonElement).click();
    await settle();
    expect(ids(t)).toEqual(['p2', 'p3', 'p4']);
    expect(t.querySelector('[data-profile-posts-all]')).toBeNull();
  });
});
