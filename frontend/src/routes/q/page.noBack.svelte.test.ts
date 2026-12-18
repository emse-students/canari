// @vitest-environment happy-dom
/**
 * A GUEST ON THE QR LINK HAS NO CANARI BEHIND THEM (owner, 2026-12-17): no arrow back to nowhere on the
 * code screen.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));
vi.mock('$app/state', () => ({ page: { url: new URL('https://x.test/q?code=K7M2QX') } }));
vi.mock('$lib/canaquiz/gameApi', () => ({ guestClient: vi.fn(), joinGameAsGuest: vi.fn() }));

import Page from './+page.svelte';

let component: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

it('shows the code screen with no back arrow', () => {
  component = mount(Page, { target: document.body });
  flushSync();
  expect(document.querySelector('form')).not.toBeNull();
  expect(document.querySelector('[data-back-link]')).toBeNull();
});
