// @vitest-environment happy-dom
/**
 * OPENING A POST MARKS ITS BELL ROWS READ ONCE (production web 1.12.4: effect_update_depth_exceeded,
 * 6003 owed `bell-read:post:<id>` lines in a fraction of a second). `markPostRead` reads and writes the
 * store's own `$state`; called bare inside the page's effect it made the effect depend on its own write
 * and re-run forever. The effect now depends on the post id only, and `markPostRead` owes nothing when
 * no row of the post is unread.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { PostEntity, PostNotification } from '$lib/posts/api';

const h = vi.hoisted(() => ({ tap: vi.fn(), list: vi.fn() }));

vi.mock('$app/state', () => ({
  page: { params: {}, url: new URL('https://canari.test/posts/p1'), state: {} },
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), afterNavigate: vi.fn() }));
vi.mock('$lib/stores/user', () => ({
  currentUserId: () => 'u1',
  getSavedUserId: () => 'u1',
}));
vi.mock('$lib/notifications/bellReadWritesOwed', () => ({
  tapBellPostRead: h.tap,
  tapBellRead: vi.fn(),
}));
vi.mock('$lib/posts/api', async (orig) => ({
  ...(await orig<typeof import('$lib/posts/api')>()),
  getPostNotifications: h.list,
}));
vi.mock(
  '$lib/components/posts/PostCard.svelte',
  async () => import('../../../test/stubs/EmptyStub.svelte')
);

import { postNotifStore } from '$lib/stores/postNotifStore.svelte';
import Page from './+page.svelte';

const row = (id: string, postId: string, read: boolean): PostNotification => ({
  id,
  type: 'comment',
  postId,
  actorId: 'a',
  actorName: 'A',
  text: '',
  read,
  createdAt: '2026-12-30T10:00:00Z',
});
const mounted: (() => void)[] = [];

beforeEach(() => {
  h.tap.mockReset().mockResolvedValue('sent');
  h.list.mockReset();
  for (const level of ['log', 'warn', 'debug', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  mounted.splice(0).forEach((u) => u());
  vi.restoreAllMocks();
});

describe('the post page marks its bell rows read', () => {
  it('owes one write for an unread row and does not loop on its own write', async () => {
    h.list.mockResolvedValue([row('n1', 'p1', false)]);
    await postNotifStore.load();
    const component = mount(Page, {
      target: document.body,
      props: { data: { post: Promise.resolve({ id: 'p1' } as unknown as PostEntity) } },
    });
    mounted.push(() => void unmount(component));
    await tick();
    flushSync();
    await tick();
    expect(h.tap).toHaveBeenCalledTimes(1);
    expect(postNotifStore.notifications.every((n) => n.read)).toBe(true);
  });

  it('owes nothing when the rows of the post are already read', async () => {
    h.list.mockResolvedValue([row('n1', 'p1', true)]);
    await postNotifStore.load();
    const component = mount(Page, {
      target: document.body,
      props: { data: { post: Promise.resolve({ id: 'p1' } as unknown as PostEntity) } },
    });
    mounted.push(() => void unmount(component));
    await tick();
    flushSync();
    expect(h.tap).not.toHaveBeenCalled();
  });
});

describe('postNotifStore.markPostRead', () => {
  it('is idempotent: a second call with nothing unread owes nothing and rewrites nothing', async () => {
    h.list.mockResolvedValue([row('n1', 'p1', false), row('n2', 'p2', false)]);
    await postNotifStore.load();
    await postNotifStore.markPostRead('p1');
    await postNotifStore.markPostRead('p1');
    await postNotifStore.markPostRead('p1');
    expect(h.tap).toHaveBeenCalledTimes(1);
    expect(postNotifStore.notifications.find((n) => n.id === 'n2')?.read).toBe(false);
  });

  it('still owes one write for a post with no row here (the list is not answered yet)', async () => {
    h.list.mockResolvedValue([]);
    await postNotifStore.load();
    await postNotifStore.markPostRead('ghost');
    expect(h.tap).toHaveBeenCalledTimes(1);
  });
});
