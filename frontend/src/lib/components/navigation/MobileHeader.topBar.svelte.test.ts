// @vitest-environment happy-dom
/**
 * THE PHONE TOP BAR IS ONE SURFACE, RENDERED: the header is mounted, the rules of `app.css` that decide
 * who owns the status inset are injected, and the COMPUTED outcome is asserted - banner up or not,
 * glass or solid, on /mail like everywhere else (the header mounts there too; the old `data-mail-phone`
 * strip is gone, so no second painter exists).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const route = vi.hoisted(() => ({ pathname: '/posts', surface: 'glass' as 'glass' | 'solid' }));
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
vi.mock('$lib/mobile/topBarSurface', () => ({ topBarSurface: () => route.surface }));
vi.mock('./CanariBrand.svelte', () => ({ default: () => {} }));
vi.mock('./EcosystemLauncher.svelte', () => ({ default: () => {} }));
vi.mock('./PostNotificationBell.svelte', () => ({ default: () => {} }));
vi.mock('$lib/components/shared/Avatar.svelte', () => ({ default: () => {} }));

import { mount, unmount, flushSync } from 'svelte';
import MobileHeader from './MobileHeader.svelte';

/** The phone-bar rules of app.css, from `.phone-header {` to the end of the reduced-transparency block. */
function barRules(): string {
  const css = readFileSync('src/app.css', 'utf8');
  const from = css.indexOf('.phone-header {');
  const end = css.indexOf('@media (prefers-reduced-transparency: reduce)', from);
  return css.slice(from, css.indexOf('\n}\n', end) + 3);
}

let cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.forEach((f) => f());
  cleanup = [];
  document.documentElement.removeAttribute('data-banner-up');
  document.documentElement.removeAttribute('data-phone-header');
  document.documentElement.style.removeProperty('--safe-area-inset-top');
});

function render(pathname: string, surface: 'glass' | 'solid') {
  // A phone's width: the rules are `@media (width < 48rem)`.
  (window as unknown as { happyDOM: { setViewport(v: object): void } }).happyDOM.setViewport({
    width: 390,
    height: 844,
  });
  document.documentElement.style.setProperty('--safe-area-inset-top', '47px');
  route.pathname = pathname;
  route.surface = surface;
  const style = document.createElement('style');
  style.textContent = barRules();
  document.head.appendChild(style);
  document.body.innerHTML = '<div class="app-shell"></div>';
  const shell = document.querySelector('.app-shell') as HTMLElement;
  const target = document.createElement('div');
  shell.appendChild(target);
  const app = mount(MobileHeader, { target });
  cleanup.push(() => {
    unmount(app);
    style.remove();
  });
  flushSync();
  return {
    shell,
    header: target.querySelector('header') as HTMLElement,
    css: (el: HTMLElement) => getComputedStyle(el),
  };
}

describe('the phone top bar, rendered', () => {
  it.each(['/posts', '/mail'])('is one header that owns the status inset on %s', (path) => {
    const { shell, header, css } = render(path, 'glass');
    expect(document.documentElement.hasAttribute('data-phone-header')).toBe(true);
    expect(document.documentElement.hasAttribute('data-mail-phone')).toBe(false);
    expect(header.classList.contains('phone-header')).toBe(true);
    expect(css(shell).paddingTop).toBe('0px');
    expect(css(header).paddingTop).toBe('47px');
    expect(css(header).height).toBe('calc(56px + 47px)');
  });

  it('leaves the strip to the shell, and the header plain, while a banner is up', () => {
    document.documentElement.setAttribute('data-banner-up', '');
    const { shell, header, css } = render('/posts', 'glass');
    // The shell keeps its own padding (the strip is the page ground): the rule that zeroes it does not match.
    expect(css(shell).paddingTop).not.toBe('0px');
    expect(css(header).paddingTop).not.toBe('47px');
    expect(css(header).height).toBe('56px');
  });

  it('wears the glass class, and marks it, only when the platform says glass', () => {
    const glass = render('/posts', 'glass').header;
    expect(glass.classList.contains('glass-surface')).toBe(true);
    expect(glass.getAttribute('data-top-bar')).toBe('glass');
    cleanup.forEach((f) => f());
    cleanup = [];
    const solid = render('/posts', 'solid').header;
    expect(solid.classList.contains('glass-surface')).toBe(false);
    expect(solid.getAttribute('data-top-bar')).toBe('solid');
  });

  it('gives the root attribute back when it unmounts', () => {
    render('/posts', 'glass');
    cleanup.forEach((f) => f());
    cleanup = [];
    flushSync();
    expect(document.documentElement.hasAttribute('data-phone-header')).toBe(false);
  });
});
