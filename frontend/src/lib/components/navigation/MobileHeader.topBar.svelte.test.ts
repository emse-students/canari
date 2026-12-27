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

/** The phone-bar rules of app.css, from the bar-height token to the end of the reduced-transparency block. */
function barRules(): string {
  const css = readFileSync('src/app.css', 'utf8').replaceAll('\r\n', '\n');
  const from = css.indexOf('/* ONE definition of the bar');
  const end = css.indexOf('@media (prefers-contrast: more) {\n  .phone-header', from);
  return css.slice(from, css.indexOf('\n}\n', end) + 3);
}

let cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.forEach((f) => f());
  cleanup = [];
  document.documentElement.removeAttribute('data-banner-up');
  document.documentElement.removeAttribute('data-phone-header');
  document.documentElement.removeAttribute('data-top-bar-overlay');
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
  document.body.innerHTML = '<div class="app-shell"></div><div class="page-scroll-wrap"></div>';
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
    wrap: document.querySelector('.page-scroll-wrap') as HTMLElement,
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

  it('lets a glass bar float over the page: the wrapper pads by exactly the bar, the bar leaves the flow', () => {
    const { header, wrap, css } = render('/posts', 'glass');
    expect(document.documentElement.hasAttribute('data-top-bar-overlay')).toBe(true);
    expect(css(header).position).toBe('absolute');
    const inset = css(document.documentElement).getPropertyValue('--phone-top-bar-inset');
    expect(inset.replace(/\s/g, '')).toBe('calc(3.5rem+47px)');
    expect(css(wrap).paddingTop.replace(/\s/g, '')).toBe('calc(56px+47px)');
  });

  it('keeps a solid bar in the flow and the page unpadded (nothing to blur)', () => {
    const { header, wrap, css } = render('/posts', 'solid');
    expect(document.documentElement.hasAttribute('data-top-bar-overlay')).toBe(false);
    expect(css(header).position).not.toBe('absolute');
    expect(css(wrap).paddingTop).not.toContain('calc');
  });

  it('puts the bar back in the flow, and unpads the page, while a banner is up', () => {
    document.documentElement.setAttribute('data-banner-up', '');
    const { header, wrap, css } = render('/posts', 'glass');
    expect(css(header).position).not.toBe('absolute');
    expect(css(wrap).paddingTop).not.toContain('calc');
  });

  it('gives the overlay attribute back when it unmounts', () => {
    render('/posts', 'glass');
    cleanup.forEach((f) => f());
    cleanup = [];
    flushSync();
    expect(document.documentElement.hasAttribute('data-top-bar-overlay')).toBe(false);
  });
});

describe('the rules that read the inset', () => {
  const css = readFileSync('src/app.css', 'utf8').replaceAll('\r\n', '\n');

  it('goes opaque for `prefers-contrast: more` (WebKit has no reduced-transparency query)', () => {
    const block = css.slice(css.indexOf('@media (prefers-contrast: more) {\n  .phone-header'));
    expect(block).toContain('.phone-header.glass-surface');
    expect(block).toContain('background: var(--surface-elevated)');
  });

  it.each([
    'src/lib/components/calendar/AgendaPhone.svelte',
    'src/lib/components/calendar/CalendarScheduleList.svelte',
    'src/routes/posts/+page.svelte',
  ])('%s sticks below the bar through the wrapper padding alone, never the token twice', (file) => {
    // A sticky box measures from the scroller's content box, and `.page-scroll-wrap` already pads by
    // the inset: `top-(--phone-top-bar-inset)` counted the bar twice (the 2026-12-25 iPhone reading:
    // the feed pill floated 80 px too low over the first card).
    const src = readFileSync(file, 'utf8');
    expect(src).toMatch(/\bsticky top-0\b/);
    expect(src).not.toContain('sticky top-(--phone-top-bar-inset)');
  });

  it('a sticky header inside an inner scroller keeps top-0 (its scrollport is not the wrapper)', () => {
    const src = readFileSync('src/lib/components/bookings/booker/SpaceGrid.svelte', 'utf8');
    expect(src).toMatch(/overflow-auto[^"]*"[\s\S]*sticky top-0 z-20/);
    expect(src).not.toContain('phone-top-bar-inset');
  });
});
