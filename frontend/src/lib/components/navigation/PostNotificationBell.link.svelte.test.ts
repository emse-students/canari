// @vitest-environment happy-dom
/**
 * The phone bell is the only anchor to `/notifications` on a phone since the Menu dropped its
 * Notifications entry (owner, 2026-12-09): it must keep pointing there.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('$lib/stores/postNotifStore.svelte', () => ({
  postNotifStore: { unread: 0, load: vi.fn(async () => {}) },
}));
const poll = vi.hoisted(() => ({ acquire: vi.fn(), release: vi.fn() }));
vi.mock('$lib/notifications/unreadPoll', () => ({
  acquireUnreadPoll: () => {
    poll.acquire();
    return poll.release;
  },
}));

import { mount, unmount, flushSync } from 'svelte';
import PostNotificationBell from './PostNotificationBell.svelte';

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
  document.body.innerHTML = '';
});

describe('PostNotificationBell', () => {
  it('acquires the shared unread poll while mounted (its badge depends on it)', () => {
    poll.acquire.mockClear();
    poll.release.mockClear();
    const target = document.createElement('div');
    document.body.appendChild(target);
    const comp = mount(PostNotificationBell, { target });
    flushSync();
    expect(poll.acquire).toHaveBeenCalledTimes(1);
    void unmount(comp);
    expect(poll.release).toHaveBeenCalledTimes(1);
  });

  it('links to /notifications', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const comp = mount(PostNotificationBell, { target });
    cleanup = () => void unmount(comp);
    flushSync();
    expect(target.querySelector('a')?.getAttribute('href')).toBe('/notifications');
  });
});
