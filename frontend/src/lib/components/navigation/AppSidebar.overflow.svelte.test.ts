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
const badges = vi.hoisted(() => ({
  byPlace: {} as Record<string, { kind: 'none' | 'seen' | 'new'; count: number }>,
}));
vi.mock('$lib/navigation/placeBadge.svelte', () => ({
  placeBadge: (id: string) => badges.byPlace[id] ?? { kind: 'none', count: 0 },
  placeBadgeLabel: (id: string) => `label:${id}`,
}));
vi.mock('$lib/mail/mailClient.svelte', () => ({
  mailTabVisible: () => false,
  watchMailTab: () => {},
}));
const session = vi.hoisted(() => ({ isLoggedIn: false }));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ globalSession: session }));
vi.mock('$lib/actions/preloadRouteOnView', () => ({ preloadRouteOnView: () => ({}) }));
vi.mock('$lib/guidance/guideAnchors.svelte', () => ({ guideAnchor: () => ({}) }));
const poll = vi.hoisted(() => ({ acquire: vi.fn(), release: vi.fn() }));
vi.mock('$lib/notifications/unreadPoll', () => ({
  acquireUnreadPoll: () => {
    poll.acquire();
    return poll.release;
  },
}));

import AppSidebar from './AppSidebar.svelte';
import { desktopNavPlaces } from '$lib/navigation/places';

afterAll(adoptTransitionAnimations());
// The rail's places with the gated Mail place left out (its gate is closed here).
const APP_PLACES = desktopNavPlaces({ mail: false });

const cleanup: (() => void)[] = [];
beforeEach(() => {
  badges.byPlace = {};
  room.px = 2000;
  session.isLoggedIn = false;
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
  it('acquires the shared unread poll while mounted (the rail badge depends on it)', async () => {
    poll.acquire.mockClear();
    poll.release.mockClear();
    await draw();
    expect(poll.acquire).toHaveBeenCalledTimes(1);
    while (cleanup.length) cleanup.pop()!();
    expect(poll.release).toHaveBeenCalledTimes(1);
  });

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
    expect(more.getAttribute('data-active')).toBeNull();
    expect(more.getAttribute('aria-current')).toBeNull();
    more.click();
    flushSync();
    await tick();
    const keys = [...document.body.querySelectorAll('[data-menu-item]')].map((e) =>
      e.getAttribute('data-menu-item')
    );
    expect(keys).toEqual(APP_PLACES.slice(3).map((p) => p.id));
  });

  it('keeps the badge of a place pushed into More: on the button and on its menu row', async () => {
    room.px = 192; // 3 places + More: Notifications falls into More
    badges.byPlace = { notifications: { kind: 'new', count: 4 } };
    const c = await draw();
    const more = c.querySelector<HTMLButtonElement>('[data-nav-more]')!;
    const onButton = [...more.querySelectorAll('[data-badge-kind="new"]')];
    expect(onButton.length).toBeGreaterThan(0);
    expect(more.textContent).toContain('4');
    more.click();
    flushSync();
    await tick();
    const row = document.body.querySelector('[data-menu-item="notifications"]')!;
    expect(row.querySelector('[data-badge-kind="new"]')?.textContent?.trim()).toBe('4');
    expect(row.querySelector('[data-badge-kind="new"]')?.getAttribute('aria-label')).toBe(
      'label:notifications'
    );
  });

  it('shows no badge on More when nothing folded into it has one', async () => {
    room.px = 192;
    badges.byPlace = { posts: { kind: 'new', count: 9 } }; // a place still on the rail
    const c = await draw();
    expect(c.querySelector('[data-nav-more] [data-badge-kind]')).toBeNull();
  });

  it('sums the new counts of the folded places on More, and falls back to a seen dot', async () => {
    room.px = 192;
    badges.byPlace = {
      notifications: { kind: 'new', count: 2 },
      dashboard: { kind: 'new', count: 3 },
    };
    let c = await draw();
    expect(c.querySelector('[data-nav-more]')!.textContent).toContain('5');
    while (cleanup.length) cleanup.pop()!();
    badges.byPlace = { notifications: { kind: 'seen', count: 6 } };
    c = await draw();
    expect(c.querySelector('[data-nav-more] [data-badge-kind="seen"]')).not.toBeNull();
    expect(c.querySelector('[data-nav-more] [data-badge-kind="new"]')).toBeNull();
  });

  it('marks More as a menu trigger, and Escape closes the menu and refocuses it', async () => {
    room.px = 192;
    const c = await draw();
    const more = c.querySelector<HTMLButtonElement>('[data-nav-more]')!;
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    more.click();
    flushSync();
    await tick();
    expect(more.getAttribute('aria-expanded')).toBe('true');
    document.body
      .querySelector('[data-menu-item]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    await tick();
    // The menu leaves with a fade: the trigger's state is what says it is closed.
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(more);
  });

  it('shows the active state on More when the current place is inside it', async () => {
    room.px = 192;
    route.page.url = new URL(`http://localhost${APP_PLACES[5].href}`);
    const c = await draw();
    expect(c.querySelector('[data-nav-more]')!.getAttribute('data-active')).toBe('true');
    expect(c.querySelector('[data-nav-more]')!.getAttribute('aria-current')).toBeNull();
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

  it('draws zero places and Plus when there is no room', async () => {
    room.px = 0;
    const c = await draw();
    expect(railIds(c)).toEqual([]);
    expect(c.querySelector('[data-nav-more]')).not.toBeNull();
  });

  it('pins Settings at the bottom while everything fits', async () => {
    session.isLoggedIn = true;
    const c = await draw();
    expect(c.querySelector('[data-nav-settings]')).not.toBeNull();
    expect(c.querySelector('[data-nav-more]')).toBeNull();
  });

  it('pushes Settings into Plus first, with the last place that Plus displaces', async () => {
    session.isLoggedIn = true;
    // One button too many: Plus takes a slot, so the last place goes with Settings.
    room.px = APP_PLACES.length * 48;
    const c = await draw();
    expect(c.querySelector('[data-nav-settings]')).toBeNull();
    expect(railIds(c)).toEqual(APP_PLACES.slice(0, -1).map((p) => p.href));
    c.querySelector<HTMLButtonElement>('[data-nav-more]')!.click();
    flushSync();
    await tick();
    const keys = [...document.body.querySelectorAll('[data-menu-item]')].map((e) =>
      e.getAttribute('data-menu-item')
    );
    expect(keys).toEqual([APP_PLACES[APP_PLACES.length - 1].id, 'settings']);
  });

  it('lists the overflowed places then Settings, in order, and opens /settings', async () => {
    session.isLoggedIn = true;
    room.px = 192;
    const c = await draw();
    c.querySelector<HTMLButtonElement>('[data-nav-more]')!.click();
    flushSync();
    await tick();
    const keys = [...document.body.querySelectorAll('[data-menu-item]')].map((e) =>
      e.getAttribute('data-menu-item')
    );
    expect(keys).toEqual([...APP_PLACES.slice(3).map((p) => p.id), 'settings']);
    document.body.querySelector<HTMLButtonElement>('[data-menu-item="settings"]')!.click();
    expect(go.gotoAppPath).toHaveBeenCalledWith('/settings');
  });

  it('shows the active state on Plus when /settings is inside it', async () => {
    session.isLoggedIn = true;
    room.px = APP_PLACES.length * 48;
    route.page.url = new URL('http://localhost/settings');
    const c = await draw();
    expect(c.querySelector('[data-nav-more]')!.getAttribute('data-active')).toBe('true');
  });

  it('has no scroll container', async () => {
    session.isLoggedIn = true;
    room.px = 192;
    const c = await draw();
    const scrolling = (root: ParentNode) =>
      [...root.querySelectorAll('*')].filter((e) =>
        [...e.classList].some((k) => /^overflow(-y)?-(auto|scroll)$/.test(k))
      );
    // The detector itself catches one, so an empty result means something.
    const probe = document.createElement('div');
    probe.innerHTML = '<p class="overflow-y-auto"></p>';
    expect(scrolling(probe)).toHaveLength(1);
    expect(scrolling(c)).toEqual([]);
    expect(c.querySelector('nav')!.classList.contains('overflow-hidden')).toBe(true);
  });
});
