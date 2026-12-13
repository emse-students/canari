// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import AppLink from './AppLink.svelte';

vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, i: () => {} } }));
vi.mock('$lib/utils/appLinkNavigation', () => ({ navigateInAppFromHref: vi.fn() }));
vi.mock('$lib/utils/openExternal', () => ({ openExternal: vi.fn() }));

function renderLink(href: string) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(AppLink, { target, props: { href } });
  flushSync();
  return { a: target.querySelector('a')!, done: () => unmount(app) };
}

describe('AppLink shows the address, never a word for it', () => {
  it('an in-app link shows its shortened address and keeps the full URL', () => {
    const { a, done } = renderLink('https://canari.emse.fr/bookings');
    expect(a.textContent).toContain('canari.emse.fr/bookings');
    expect(a.textContent).not.toContain('Lien');
    expect(a.getAttribute('title')).toBe('https://canari.emse.fr/bookings');
    expect(a.getAttribute('aria-label')).toBe('https://canari.emse.fr/bookings');
    done();
  });

  it('an external link drops the scheme and www', () => {
    const { a, done } = renderLink('https://www.youtube.com/watch?v=abc');
    expect(a.textContent?.trim()).toBe('youtube.com/watch?v=abc');
    done();
  });
});
