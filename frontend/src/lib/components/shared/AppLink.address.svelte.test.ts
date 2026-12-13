// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, createRawSnippet } from 'svelte';
import AppLink from './AppLink.svelte';

vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, i: () => {} } }));
vi.mock('$lib/utils/appLinkNavigation', () => ({ navigateInAppFromHref: vi.fn() }));
vi.mock('$lib/utils/openExternal', () => ({ openExternal: vi.fn() }));

function renderLink(href: string, extra: Record<string, unknown> = {}) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(AppLink, { target, props: { href, ...extra } });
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

  it('never clips a long deceptive host: it is whole and outside the faded part', () => {
    const host = 'accounts.google.com.sign-in.evil-example.com';
    const { a, done } = renderLink(`https://${host}/${'a'.repeat(200)}`);
    const rest = a.querySelector('[data-link-rest]')!;
    expect(rest.classList.contains('text-fade')).toBe(true);
    expect(rest.textContent).not.toContain('evil-example');
    expect(a.textContent).toContain(host);
    done();
  });

  it('shows the host reached for a userinfo or backslash href', () => {
    const u = renderLink('https://canari.emse.fr@evil.example/x');
    expect(u.a.textContent).toContain('evil.example');
    expect(u.a.textContent).not.toContain('canari.emse.fr@');
    u.done();
    const b = renderLink('https://evil.example\\@canari.emse.fr/x');
    expect(b.a.textContent).toContain('evil.example');
    b.done();
  });

  it('the text prop replaces the address and drops the aria-label', () => {
    const { a, done } = renderLink('https://example.com/x', { text: 'Click' });
    expect(a.textContent?.trim()).toBe('Click');
    expect(a.hasAttribute('aria-label')).toBe(false);
    done();
  });

  it('children override the address and drop the aria-label', () => {
    const children = createRawSnippet(() => ({ render: () => '<b>kid</b>' }));
    const { a, done } = renderLink('https://example.com/x', { children });
    expect(a.textContent).toContain('kid');
    expect(a.textContent).not.toContain('example.com');
    expect(a.hasAttribute('aria-label')).toBe(false);
    done();
  });
});
