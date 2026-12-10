// @vitest-environment happy-dom
/**
 * THE PHONE HEADER'S MAGNIFIER IS DRAWN ON `/posts` ONLY (owner, 2026-12-08), by the same `onPosts`
 * predicate as the `+` (the bell is on every tab, see `phoneHeaderControls`): the chat list has its
 * own filter field, so the global search is opened from the home page.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';

const route = vi.hoisted(() => ({ pathname: '/posts' }));
vi.mock('$app/state', () => ({
  page: {
    url: {
      get pathname() {
        return route.pathname;
      },
    },
  },
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: { isLoggedIn: true, userId: null },
}));
vi.mock('./CanariBrand.svelte', () => ({ default: () => {} }));
vi.mock('./EcosystemLauncher.svelte', () => ({ default: () => {} }));
vi.mock('./PostNotificationBell.svelte', () => ({ default: () => {} }));
vi.mock('$lib/components/shared/Avatar.svelte', () => ({ default: () => {} }));

import { mount, unmount, flushSync } from 'svelte';
import MobileHeader from './MobileHeader.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function header(pathname: string) {
  route.pathname = pathname;
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MobileHeader, { target });
  mounted.push(() => unmount(app));
  flushSync();
  return target;
}

describe('the phone header magnifier', () => {
  it('is drawn with the "+" on the home page', () => {
    const t = header('/posts');
    expect(t.querySelector('a[href="/search"]')).not.toBeNull();
    expect(t.querySelector('a[href="/posts?compose=1"]')).not.toBeNull();
  });

  it('is not drawn on the other tabs', () => {
    for (const path of ['/chat', '/communities', '/profile']) {
      const t = header(path);
      expect(t.querySelector('a[href="/search"]')).toBeNull();
      unmountAll();
    }
  });
});

function unmountAll() {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
}
