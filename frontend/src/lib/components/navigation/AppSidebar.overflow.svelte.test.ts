// @vitest-environment happy-dom
/**
 * THE RAIL NEVER HIDES A PLACE (owner, 2026-12-09): what does not fit its height goes behind an
 * always-drawn "More" button, in the same order, and the rail never scrolls. Layout is stubbed
 * (happy-dom has none): every button is 48px tall, the list's room is `room.px`.
 */
import { describe, it, expect, vi, afterAll, afterEach, beforeEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

const room = vi.hoisted(() => ({ px: 2000, fire: () => {} }));
const route = vi.hoisted(() => ({ page: { url: new URL('http://localhost/posts') } }));
const nav = vi.hoisted(() => ({ afterNavigate: vi.fn() }));
const go = vi.hoisted(() => ({ gotoAppPath: vi.fn() }));
vi.mock('$app/state', () => route);
vi.mock('$app/navigation', () => nav);
vi.mock('$lib/navigation/gotoAppPath', () => go);
vi.mock('$lib/navigation/placeBadge.svelte', () => ({
  placeBadge: () => ({ kind: 'none', count: 0 }),
  placeBadgeLabel: () => 'label',
}));
vi.mock('$lib/mail/mailClient.svelte', () => ({
  mailTabVisible: () => false,
  watchMailTab: () => {},
}));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ globalSession: { isLoggedIn: false } }));
vi.mock('$lib/actions/preloadRouteOnView', () => ({ preloadRouteOnView: () => ({}) }));
vi.mock('$lib/guidance/guideAnchors.svelte', () => ({ guideAnchor: () => ({}) }));

import AppSidebar from './AppSidebar.svelte';
import { APP_PLACES as ALL_PLACES, shownPlaces } from '$lib/navigation/places';

afterAll(adoptTransitionAnimations());
// The gated Mail place is not drawn (its gate is closed here).
const APP_PLACES = shownPlaces(ALL_PLACES, { mail: false });

const cleanup: (() => void)[] = [];
beforeEach(() => {
  room.px = 2000;
  route.page.url = new URL('http://localhost/posts');
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get: () => 48,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get() {
      return (this as HTMLElement).tagName === 'NAV' ? room.px : 0;
    },
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        room.fire = cb;
      }
      observe() {}
      disconnect() {}
    }
  );
});
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function draw(): Promise<HTMLElement> {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(AppSidebar, { target });
  flushSync();
  await tick();
  cleanup.push(() => {
    void unmount(app);
    target.remove();
  });
  return target;
}
const railIds = (c: HTMLElement) =>
  [...c.querySelectorAll('[data-app-place]')].map((a) => a.getAttribute('data-app-place'));

describe('AppSidebar overflow', () => {
  it('draws every place and no More button when they fit', async () => {
    const c = await draw();
    expect(railIds(c)).toEqual(APP_PLACES.map((p) => p.href));
    expect(c.querySelector('[data-nav-more]')).toBeNull();
  });

  it('moves the places that do not fit into the More menu, in order', async () => {
    room.px = 192; // 4 buttons: 3 places + More
    const c = await draw();
    expect(railIds(c)).toEqual(APP_PLACES.slice(0, 3).map((p) => p.href));
    const more = c.querySelector<HTMLButtonElement>('[data-nav-more]')!;
    expect(more).not.toBeNull();
    expect(more.getAttribute('aria-current')).toBeNull();
    more.click();
    flushSync();
    await tick();
    const keys = [...document.body.querySelectorAll('[data-menu-item]')].map((e) =>
      e.getAttribute('data-menu-item')
    );
    expect(keys).toEqual(APP_PLACES.slice(3).map((p) => p.id));
  });

  it('shows the active state on More when the current place is inside it', async () => {
    room.px = 192;
    route.page.url = new URL(`http://localhost${APP_PLACES[5].href}`);
    const c = await draw();
    expect(c.querySelector('[data-nav-more]')!.getAttribute('aria-current')).toBe('true');
  });

  it('re-fits when the room changes (zoom or resize)', async () => {
    const c = await draw();
    room.px = 144; // 3 buttons: 2 places + More
    room.fire();
    flushSync();
    await tick();
    expect(railIds(c)).toHaveLength(2);
    expect(c.querySelector('[data-nav-more]')).not.toBeNull();
  });

  it('opens a place from the menu', async () => {
    room.px = 192;
    const c = await draw();
    c.querySelector<HTMLButtonElement>('[data-nav-more]')!.click();
    flushSync();
    await tick();
    document.body.querySelector<HTMLButtonElement>('[data-menu-item]')!.click();
    expect(go.gotoAppPath).toHaveBeenCalledWith(APP_PLACES[3].href);
  });

  it('has no scroll container', async () => {
    const c = await draw();
    const html = c.innerHTML;
    expect(html).not.toMatch(/overflow-y-(auto|scroll)/);
    expect(html).not.toMatch(/(^|[\s"])overflow-(auto|scroll)/);
  });
});
