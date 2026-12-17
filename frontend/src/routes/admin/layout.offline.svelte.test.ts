// @vitest-environment happy-dom
/**
 * THE ADMIN CONSOLE SAYS "NEEDS A CONNECTION" UP FRONT (decision 12 of 2026-11-30): a moderator or
 * an admin acting on a stale view is worse than not acting, so a verdict is never queued; offline
 * every screen of the console carries the note under its breadcrumb, and online it carries none.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
vi.mock('$app/state', () => ({ page: { url: new URL('https://canari.test/admin/people') } }));
vi.mock('$lib/stores/user', () => ({
  isGlobalAdmin: () => true,
  isAssociationSuperAdmin: () => true,
  isContentModerator: () => true,
  isEventValidator: () => true,
}));
vi.mock('$lib/admin/access', async (orig) => ({
  ...(await orig<typeof import('$lib/admin/access')>()),
  ensureMayOpenAdmin: async () => true,
}));

import Layout from './+layout.svelte';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { m } from '$lib/paraglide/messages';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  connectivity.isOnline = true;
  connectivity.serverReachable = true;
});

async function render(): Promise<HTMLElement> {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(Layout, {
    target,
    props: { children: createRawSnippet(() => ({ render: () => '<p>screen</p>' })) },
  });
  mounted.push(() => void unmount(app));
  for (let i = 0; i < 6; i++) await Promise.resolve();
  flushSync();
  return target;
}

describe('admin layout pre-flight', () => {
  it('says a connection is needed, before any tap, while offline', async () => {
    connectivity.isOnline = false;
    const target = await render();
    expect(target.textContent).toContain('screen');
    expect(target.textContent).toContain(m.needs_connection_note());
  });

  it('says nothing while online', async () => {
    const target = await render();
    expect(target.textContent).toContain('screen');
    expect(target.textContent).not.toContain(m.needs_connection_note());
  });
});
