// @vitest-environment happy-dom
/**
 * THE iOS APP'S BOTTOM BAR IS A NATIVE UITabBar (user, 2026-09-29) - Liquid Glass on iOS 26.
 *
 * Nothing here runs the native half: the plugin is mocked, and what these pin is what Canari
 * ASKS of it - the same four places as the web bar, icons only, the same dot, the same visibility
 * rule, the measured reserve, and the web bar handed back when the native one cannot be set up.
 * Whether it LOOKS right is owed on an iPhone.
 */
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const plugin = vi.hoisted(() => ({
  configureTabBar: vi.fn(),
  onTabSelected: vi.fn(),
  getTabBarInsets: vi.fn(),
  selectTab: vi.fn(),
  setBadge: vi.fn(),
  removeTabBar: vi.fn(),
}));
vi.mock('@sosweetham/tauri-plugin-system-components-api', () => plugin);

// The Canari-patched commands go through `invoke` by name (`systemComponentsCommands.ts`).
const core = vi.hoisted(() => ({ invoke: vi.fn(), addPluginListener: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => core);

const route = vi.hoisted(() => ({ page: { url: new URL('https://canari.emse.fr/posts') } }));
vi.mock('$app/state', () => route);

const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);

// The Mail tab's gate, driven by the test: the real one reads a session and the network.
const mailGate = vi.hoisted(() => ({ open: null as unknown as { value: boolean } }));
vi.mock('$lib/mail/mailClient.svelte', async () => {
  const { SvelteMap } = await import('svelte/reactivity');
  const cell = new SvelteMap<string, boolean>([['open', false]]);
  mailGate.open = {
    get value() {
      return cell.get('open') ?? false;
    },
    set value(v: boolean) {
      cell.set('open', v);
    },
  };
  return { mailTabVisible: () => cell.get('open') ?? false, watchMailTab: () => {} };
});

const badges = vi.hoisted(() => ({ placeBadge: vi.fn() }));
vi.mock('$lib/navigation/placeBadge.svelte', () => badges);

// happy-dom has no real canvas: a glyph is named by the component it was drawn from and its colour,
// and a colour by its class and the theme.
const icons = vi.hoisted(() => ({
  lucideIconPng: vi.fn(),
  classColorHex: vi.fn(),
  TAB_ICON_CLASSES: { normal: 'text-class', selected: 'accent-class' },
}));
vi.mock('$lib/mobile/nativeTabIcons', () => icons);

import NativeTabBar, { nativeTabBar } from './NativeTabBar.svelte';
import { MOBILE_NAV_PLACES } from '$lib/navigation/places';
import { PLACE_ICONS } from '$lib/navigation/placeIcons';
import { themeStore } from '$lib/stores/themeStore.svelte';
import { modalWebLayer } from '$lib/navigation/nativeTabBarState.svelte';

const mounted: (() => void)[] = [];
const INTERACTIVE = 'plugin:system-components|set_tab_bar_interactive';
const SHOW = 'plugin:system-components|show_tab_bar';
const HIDE = 'plugin:system-components|hide_tab_bar';

/** The `invoke` calls made for ONE patched command, as `[command, args]` pairs. */
const callsOf = (command: string) => core.invoke.mock.calls.filter(([c]) => c === command);

/** Lets the plugin's answers and the effects they trigger settle. */
async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await tick();
    await Promise.resolve();
  }
  flushSync();
}
let selectTabHandler: ((e: { id: string }) => void) | null = null;
const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  for (const fn of Object.values(plugin)) fn.mockReset();
  plugin.configureTabBar.mockResolvedValue(undefined);
  plugin.onTabSelected.mockImplementation(async (h: (e: { id: string }) => void) => {
    selectTabHandler = h;
    return { unregister: vi.fn().mockResolvedValue(undefined) };
  });
  plugin.getTabBarInsets.mockResolvedValue({ bottom: 83 });
  for (const f of [plugin.selectTab, plugin.setBadge, plugin.removeTabBar]) {
    f.mockResolvedValue(undefined);
  }
  nav.goto.mockReset();
  icons.lucideIconPng.mockReset().mockImplementation(async (icon: unknown, color: string) => {
    const name = Object.entries(PLACE_ICONS).find(([, c]) => c === icon)?.[0];
    return `png:${name}:${color}`;
  });
  icons.classColorHex
    .mockReset()
    .mockImplementation((cls: string) => `${cls}@${themeStore.isDark ? 'dark' : 'light'}`);
  themeStore.setPreference('light');
  badges.placeBadge.mockReset().mockReturnValue({ kind: 'none', count: 0 });
  nativeTabBar.status = 'pending';
  core.invoke.mockReset().mockResolvedValue(undefined);
  core.addPluginListener
    .mockReset()
    .mockResolvedValue({ unregister: vi.fn().mockResolvedValue(undefined) });
  modalWebLayer.covering = false;
  mailGate.open.value = false;
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.documentElement.style.removeProperty('--bottom-nav-reserve');
  window.matchMedia = originalMatchMedia;
});
afterAll(() => {
  vi.restoreAllMocks();
  themeStore.setPreference('system');
});

/** Mounts the bar and lets its asynchronous setup and effects settle. */
async function mountBar(props: { visible: boolean }) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const state = $state(props);
  const app = mount(NativeTabBar, { target, props: state });
  mounted.push(() => void unmount(app));
  for (let i = 0; i < 6; i++) {
    await tick();
    await Promise.resolve();
  }
  flushSync();
  return state;
}

describe('NativeTabBar', () => {
  it("offers the web bar's glyphs in the text colour, the selected state in yellow, and no tint", async () => {
    await mountBar({ visible: true });

    const [options] = plugin.configureTabBar.mock.calls[0];
    const { items, selectedId } = options;
    expect(items.map((i: { id: string }) => i.id)).toEqual(MOBILE_NAV_PLACES.map((p) => p.id));
    // Icons only - the user's decision, VoiceOver included (see the component).
    expect(items.every((i: { title: string }) => i.title === '')).toBe(true);
    // The SAME Lucide glyph the web bar draws, once per state, each already in its colour.
    for (const [i, place] of MOBILE_NAV_PLACES.entries()) {
      expect(items[i].image).toBe(`png:${place.icon}:text-class@light`);
      expect(items[i].selectedImage).toBe(`png:${place.icon}:accent-class@light`);
      expect(items[i].sfSymbol).toBeUndefined();
    }
    // The bar itself is not tinted (user, 2026-09-30): both states are drawn, nothing is tinted.
    expect(options).not.toHaveProperty('tint');
    expect(selectedId).toBe('posts');
    expect(nativeTabBar.status).toBe('native');
  });

  it('redraws for the dark theme, and sends the badges again - a reconfiguration clears them', async () => {
    badges.placeBadge.mockImplementation((id: string) =>
      id === 'chat' ? { kind: 'new', count: 1 } : { kind: 'none', count: 0 }
    );
    await mountBar({ visible: true });
    plugin.setBadge.mockClear();

    themeStore.setPreference('dark');
    for (let i = 0; i < 6; i++) {
      await tick();
      await Promise.resolve();
    }

    expect(plugin.configureTabBar).toHaveBeenCalledTimes(2);
    const [{ items }] = plugin.configureTabBar.mock.calls[1];
    expect(items[0].image).toBe(`png:${MOBILE_NAV_PLACES[0].icon}:text-class@dark`);
    expect(items[0].selectedImage).toBe(`png:${MOBILE_NAV_PLACES[0].icon}:accent-class@dark`);
    expect(plugin.setBadge).toHaveBeenCalledWith('chat', '');
  });

  it('draws the native dot only for a NEW badge: a seen (yellow) one has no native colour', async () => {
    badges.placeBadge.mockImplementation((id: string) =>
      id === 'chat' ? { kind: 'seen', count: 4 } : { kind: 'none', count: 0 }
    );
    await mountBar({ visible: true });
    expect(plugin.setBadge).toHaveBeenCalledWith('chat', undefined);
    expect(plugin.setBadge).not.toHaveBeenCalledWith('chat', '');
  });

  it('sends no badge for the Mail tab before the plugin holds it (unknown tab id)', async () => {
    badges.placeBadge.mockReturnValue({ kind: 'new', count: 1 });
    await mountBar({ visible: true });
    // The reconfiguration for the 5th tab is held in flight: places already lead the bar.
    let release!: () => void;
    plugin.configureTabBar.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve))
    );
    plugin.setBadge.mockClear();
    mailGate.open.value = true;
    await settle();
    expect(plugin.setBadge).not.toHaveBeenCalledWith('mail', expect.anything());
    release();
    await settle();
    expect(plugin.setBadge).toHaveBeenCalledWith('mail', '');
    mailGate.open.value = false;
    await settle();
  });

  describe('the places are read ONCE per configuration (iPhone 12, 1.9.0-alpha.2)', () => {
    /** Enough rounds for a second pass: ten glyphs drawn, the plugin's answers, the listeners. */
    const PASS = 40;
    /** The ids of every `configureTabBar` call, in order. */
    const configuredLists = () =>
      plugin.configureTabBar.mock.calls.map(([o]) =>
        (o as { items: { id: string }[] }).items.map((i) => i.id)
      );

    it('the Mail gate opening while the mount configures ends with five tabs', async () => {
      let answer!: () => void;
      plugin.configureTabBar.mockImplementationOnce(
        () => new Promise<void>((resolve) => (answer = resolve))
      );
      await mountBar({ visible: true });
      mailGate.open.value = true;
      await settle();
      answer();
      await settle(PASS);

      expect(nativeTabBar.status).toBe('native');
      expect(configuredLists().at(-1)).toContain('mail');
      expect(configuredLists().at(-1)).toHaveLength(MOBILE_NAV_PLACES.length + 1);
      // The mount's own configuration caught the move (the loop), before the bar went native.
      expect(plugin.configureTabBar.mock.invocationCallOrder.at(-1)).toBeLessThan(
        plugin.onTabSelected.mock.invocationCallOrder[0]
      );
    });

    it('the Mail gate opening between the configuration and native ends with five tabs', async () => {
      let listening!: () => void;
      plugin.onTabSelected.mockImplementationOnce(async (h: (e: { id: string }) => void) => {
        selectTabHandler = h;
        await new Promise<void>((resolve) => (listening = resolve));
        return { unregister: vi.fn().mockResolvedValue(undefined) };
      });
      await mountBar({ visible: true });
      mailGate.open.value = true;
      await settle();
      listening();
      await settle(PASS);

      expect(nativeTabBar.status).toBe('native');
      expect(configuredLists().at(-1)).toHaveLength(MOBILE_NAV_PLACES.length + 1);
      expect(configuredLists().at(-1)).toContain('mail');
    });

    it('a pass never races another: a gate opening during a native rebuild waits for it', async () => {
      await mountBar({ visible: true });
      let answer!: () => void;
      plugin.configureTabBar.mockImplementationOnce(
        () => new Promise<void>((resolve) => (answer = resolve))
      );
      themeStore.setPreference('dark');
      await settle(PASS);
      expect(plugin.configureTabBar).toHaveBeenCalledTimes(2);
      mailGate.open.value = true;
      await settle(PASS);
      // The theme's pass has not answered: the gate's pass is owed, not sent beside it.
      expect(plugin.configureTabBar).toHaveBeenCalledTimes(2);
      answer();
      await settle(PASS);

      expect(plugin.configureTabBar).toHaveBeenCalledTimes(3);
      expect(configuredLists().at(-1)).toContain('mail');
    });

    it('selects only a tab the bar holds: /mail before the Mail tab is configured asks nothing', async () => {
      route.page.url = new URL('https://canari.emse.fr/mail');
      try {
        let answer!: () => void;
        await mountBar({ visible: true });
        plugin.selectTab.mockClear();
        plugin.configureTabBar.mockImplementationOnce(
          () => new Promise<void>((resolve) => (answer = resolve))
        );
        mailGate.open.value = true;
        await settle(PASS);
        expect(plugin.selectTab).not.toHaveBeenCalledWith('mail');
        answer();
        await settle(PASS);
        expect(plugin.selectTab).toHaveBeenCalledWith('mail');
      } finally {
        route.page.url = new URL('https://canari.emse.fr/posts');
      }
    });

    it('a pass refused after one succeeded keeps the native bar, loudly', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      plugin.configureTabBar
        .mockImplementationOnce(async () => {
          mailGate.open.value = true; // the gate opens while the plugin answers the first pass
        })
        .mockRejectedValueOnce(new Error('host view controller unavailable'));
      await mountBar({ visible: true });
      await settle(PASS);

      expect(nativeTabBar.status).toBe('native');
      expect(configuredLists()[0]).not.toContain('mail');
      expect(error.mock.calls.flat().join(' ')).toContain('the bar keeps');
      expect(error.mock.calls.flat().join(' ')).not.toContain('web bar');
      error.mockRestore();
    });

    it('a bar destroyed during its setup is not left configured over the next page', async () => {
      let answer!: () => void;
      plugin.configureTabBar.mockImplementationOnce(
        () => new Promise<void>((resolve) => (answer = resolve))
      );
      await mountBar({ visible: true });
      while (mounted.length) mounted.pop()!();
      answer();
      await settle(PASS);

      expect(nativeTabBar.status).toBe('pending');
      expect(plugin.removeTabBar).toHaveBeenCalledTimes(1);
      expect(plugin.onTabSelected).not.toHaveBeenCalled();
    });

    it('a first pass refused after a destroy leaves no failed status for the next mount', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      let refuse!: (e: Error) => void;
      plugin.configureTabBar.mockImplementationOnce(
        () => new Promise<void>((_, reject) => (refuse = reject))
      );
      await mountBar({ visible: true });
      while (mounted.length) mounted.pop()!();
      refuse(new Error('host view controller unavailable'));
      await settle(PASS);

      expect(nativeTabBar.status).toBe('pending');
      expect(error.mock.calls.flat().join(' ')).toContain('after this bar was destroyed');
      expect(error.mock.calls.flat().join(' ')).not.toContain('web bar');
      error.mockRestore();
    });

    it('a destroy during the status bar subscription unregisters each listener once', async () => {
      const tabUnregister = vi.fn().mockResolvedValue(undefined);
      plugin.onTabSelected.mockResolvedValueOnce({ unregister: tabUnregister });
      const barUnregister = vi.fn().mockResolvedValue(undefined);
      let subscribed!: () => void;
      core.addPluginListener.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => (subscribed = resolve));
        return { unregister: barUnregister };
      });
      await mountBar({ visible: true });
      while (mounted.length) mounted.pop()!();
      subscribed();
      await settle(PASS);

      expect(tabUnregister).toHaveBeenCalledTimes(1);
      expect(barUnregister).toHaveBeenCalledTimes(1);
      expect(plugin.removeTabBar).toHaveBeenCalledTimes(1);
    });

    it('a listener the plugin refuses to unregister is said at error level', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      plugin.onTabSelected.mockResolvedValueOnce({
        unregister: vi.fn().mockRejectedValue(new Error('no such listener')),
      });
      await mountBar({ visible: true });
      while (mounted.length) mounted.pop()!();
      await settle();

      expect(error.mock.calls.flat().join(' ')).toContain('could not be unregistered');
      error.mockRestore();
    });

    it('a bar destroyed while its glyphs draw never configures', async () => {
      let drawn!: () => void;
      const held = new Promise<void>((resolve) => (drawn = resolve));
      const draw = icons.lucideIconPng.getMockImplementation()!;
      icons.lucideIconPng.mockImplementationOnce(async (icon: unknown, color: string) => {
        await held;
        return draw(icon, color);
      });
      await mountBar({ visible: true });
      while (mounted.length) mounted.pop()!();
      drawn();
      await settle(PASS);

      expect(plugin.configureTabBar).not.toHaveBeenCalled();
      expect(plugin.removeTabBar).not.toHaveBeenCalled();
    });

    it('the Mail gate opening while the glyphs draw is no TypeError, and ends with five tabs', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      let drawn!: () => void;
      const held = new Promise<void>((resolve) => (drawn = resolve));
      const draw = icons.lucideIconPng.getMockImplementation()!;
      icons.lucideIconPng.mockImplementationOnce(async (icon: unknown, color: string) => {
        await held;
        return draw(icon, color);
      });
      await mountBar({ visible: true });
      mailGate.open.value = true;
      await settle();
      drawn();
      await settle(PASS);

      expect(error).not.toHaveBeenCalled();
      expect(nativeTabBar.status).toBe('native');
      expect(configuredLists().at(-1)).toContain('mail');
      expect(configuredLists().at(-1)).toHaveLength(MOBILE_NAV_PLACES.length + 1);
      error.mockRestore();
    });

    it('the Mail gate closing while configuring ends with four tabs', async () => {
      mailGate.open.value = true;
      let answer!: () => void;
      plugin.configureTabBar.mockImplementationOnce(
        () => new Promise<void>((resolve) => (answer = resolve))
      );
      await mountBar({ visible: true });
      expect(configuredLists()[0]).toContain('mail');
      mailGate.open.value = false;
      await settle();
      answer();
      await settle(PASS);

      expect(configuredLists().at(-1)).toEqual(MOBILE_NAV_PLACES.map((p) => p.id));
    });

    it('rebuilds nothing while the list the bar holds is the one it should offer', async () => {
      await mountBar({ visible: true });
      expect(plugin.configureTabBar).toHaveBeenCalledTimes(1);
      // Opened and shut again before any effect ran: the list ends where the bar already is.
      mailGate.open.value = true;
      mailGate.open.value = false;
      await settle();
      route.page.url = new URL('https://canari.emse.fr/chat');
      await settle();
      route.page.url = new URL('https://canari.emse.fr/posts');
      await settle();

      expect(plugin.configureTabBar).toHaveBeenCalledTimes(1);
    });
  });

  it('redraws for light after a dark start the store learnt only after the first draw', async () => {
    // The phone: app.html sets data-theme="dark" before paint, this bar's onMount runs before the
    // layout's themeStore.init(), so the first glyphs are drawn dark while the store still says light.
    icons.classColorHex.mockImplementation(
      (cls: string) => `${cls}@${document.documentElement.dataset.theme}`
    );
    document.documentElement.dataset.theme = 'dark';
    let initialised = false;
    icons.lucideIconPng.mockImplementation(async (icon: unknown, color: string) => {
      if (!initialised) {
        initialised = true;
        themeStore.setPreference('dark'); // the layout's init, landing mid-setup
      }
      const name = Object.entries(PLACE_ICONS).find(([, c]) => c === icon)?.[0];
      return `png:${name}:${color}`;
    });
    await mountBar({ visible: true });
    expect(plugin.configureTabBar.mock.calls[0][0].items[0].image).toBe(
      `png:${MOBILE_NAV_PLACES[0].icon}:text-class@dark`
    );

    themeStore.setPreference('light');
    for (let i = 0; i < 6; i++) {
      await tick();
      await Promise.resolve();
    }
    const last = plugin.configureTabBar.mock.calls.at(-1)![0];
    expect(last.items[0].image).toBe(`png:${MOBILE_NAV_PLACES[0].icon}:text-class@light`);
  });

  it('navigates to the place a tab names', async () => {
    await mountBar({ visible: true });
    selectTabHandler!({ id: 'chat' });
    expect(nav.goto).toHaveBeenCalledWith('/chat');
  });

  it('a re-tap of the open place scrolls the page to the top instead of navigating', async () => {
    const scroller = document.createElement('div');
    scroller.className = 'page-scroll-wrap';
    scroller.scrollTop = 700;
    const scrollTo = vi.fn();
    scroller.scrollTo = scrollTo as unknown as typeof scroller.scrollTo;
    document.body.appendChild(scroller);
    try {
      await mountBar({ visible: true });
      selectTabHandler!({ id: 'posts' });
      expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
      expect(nav.goto).not.toHaveBeenCalled();
    } finally {
      scroller.remove();
    }
  });

  it('a tap from deeper in the place navigates back to it', async () => {
    route.page.url = new URL('https://canari.emse.fr/posts/abc');
    try {
      await mountBar({ visible: true });
      selectTabHandler!({ id: 'posts' });
      expect(nav.goto).toHaveBeenCalledWith('/posts');
    } finally {
      route.page.url = new URL('https://canari.emse.fr/posts');
    }
  });

  it('a status bar tap runs the same scroll-to-top', async () => {
    const scroller = document.createElement('div');
    scroller.className = 'page-scroll-wrap';
    scroller.scrollTop = 300;
    const scrollTo = vi.fn();
    scroller.scrollTo = scrollTo as unknown as typeof scroller.scrollTo;
    document.body.appendChild(scroller);
    try {
      await mountBar({ visible: true });
      const call = core.addPluginListener.mock.calls.find(([, event]) => event === 'statusBarTap');
      expect(call?.[0]).toBe('system-components');
      call![2]();
      expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    } finally {
      scroller.remove();
    }
  });

  it('reserves the space the plugin measures, exactly', async () => {
    await mountBar({ visible: true });
    expect(document.documentElement.style.getPropertyValue('--bottom-nav-reserve')).toBe('83px');
  });

  it('a short first measure is re-taken when the safe area settles, and every consumer ends on the settled number', async () => {
    const { currentNativeTabBarInset } = await import('$lib/navigation/nativeTabBarState.svelte');
    const callbacks: Array<() => void> = [];
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(cb: () => void) {
        callbacks.push(cb);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
    try {
      // Read before UIKit applied the home-indicator inset: 49 instead of 83.
      plugin.getTabBarInsets.mockResolvedValue({ bottom: 49 });
      await mountBar({ visible: true });
      const reserve = () => document.documentElement.style.getPropertyValue('--bottom-nav-reserve');
      expect(reserve()).toBe('49px');
      expect(currentNativeTabBarInset()).toBe(49);

      // The inset settles: the probe's box changes, the bar is measured again.
      plugin.getTabBarInsets.mockResolvedValue({ bottom: 83 });
      callbacks.forEach((cb) => cb());
      for (let i = 0; i < 4; i++) {
        await tick();
        await Promise.resolve();
      }
      expect(reserve()).toBe('83px');
      expect(nativeTabBar.inset).toBe(83);
      expect(currentNativeTabBarInset()).toBe(83);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  it('publishes the band as state too, so a floating panel ends above the bar (iPhone 12, 2026-11-16)', async () => {
    const { currentNativeTabBarInset } = await import('$lib/navigation/nativeTabBarState.svelte');
    await mountBar({ visible: true });
    expect(currentNativeTabBarInset()).toBe(83);
  });

  it('hides with the layout rule, and shows again', async () => {
    const state = await mountBar({ visible: false });
    expect(callsOf(HIDE)).toHaveLength(1);

    state.visible = true;
    for (let i = 0; i < 4; i++) await tick();
    expect(callsOf(SHOW)).toHaveLength(1);
    // Both stamped from the one rising sequence Swift orders them by: the show is the newer call.
    const seqOf = ([, args]: unknown[]) => (args as { options: { seq: number } }).options.seq;
    expect(seqOf(callsOf(SHOW)[0])).toBeGreaterThan(seqOf(callsOf(HIDE)[0]));
  });

  it('draws the unread dot as an empty badge, and sends nothing that did not change', async () => {
    badges.placeBadge.mockImplementation((id: string) =>
      id === 'chat' ? { kind: 'new', count: 3 } : { kind: 'none', count: 0 }
    );
    await mountBar({ visible: true });

    expect(plugin.setBadge).toHaveBeenCalledWith('chat', '');
    expect(plugin.setBadge).toHaveBeenCalledWith('posts', undefined);
    expect(plugin.setBadge).toHaveBeenCalledTimes(MOBILE_NAV_PLACES.length);
  });

  it('hands the bottom back to the web bar, loudly, when the native bar cannot be configured', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    plugin.configureTabBar.mockRejectedValue(new Error('host view controller unavailable'));

    await mountBar({ visible: true });

    expect(nativeTabBar.status).toBe('failed');
    expect(error.mock.calls.flat().join(' ')).toContain('web bar');
    error.mockRestore();
  });

  it('a remount after sign-out sends nothing to the plugin before its own configuration answered', async () => {
    // iPhone 12, 2026-11-08: the first mount's `native` outlived it, so the sign-in's mount sent
    // hide / interaction / badge calls into a bar the plugin had removed ("not configured").
    await mountBar({ visible: false });
    expect(nativeTabBar.status).toBe('native');
    while (mounted.length) mounted.pop()!();
    expect(nativeTabBar.status).toBe('pending');
    expect(plugin.removeTabBar).toHaveBeenCalledTimes(1);

    let answerConfigure: () => void = () => {};
    plugin.configureTabBar.mockReturnValue(new Promise<void>((r) => (answerConfigure = r)));
    core.invoke.mockClear();
    plugin.setBadge.mockClear();
    badges.placeBadge.mockReturnValue({ kind: 'new', count: 1 });
    await mountBar({ visible: false });

    expect(callsOf(HIDE)).toHaveLength(0);
    expect(callsOf(INTERACTIVE)).toHaveLength(0);
    expect(plugin.setBadge).not.toHaveBeenCalled();

    answerConfigure();
    await settle();
    expect(nativeTabBar.status).toBe('native');
    expect(callsOf(HIDE)).toHaveLength(1);
    expect(plugin.setBadge).toHaveBeenCalled();
  });

  it('takes no touch while a modal web layer covers the page, and takes them again after', async () => {
    // iPhone 12, `1.6.3-alpha.7`: a tab tapped under the tour's backdrop left the tour.
    await mountBar({ visible: true });
    // Sent once the bar is configured, whatever it was: the overlay outlives a WebView reload.
    expect(callsOf(INTERACTIVE)).toEqual([
      [INTERACTIVE, { options: { interactive: true, seq: expect.any(Number) } }],
    ]);

    modalWebLayer.covering = true;
    await settle();
    expect(callsOf(INTERACTIVE).at(-1)).toEqual([
      INTERACTIVE,
      { options: { interactive: false, seq: expect.any(Number) } },
    ]);

    modalWebLayer.covering = false;
    await settle();
    expect(callsOf(INTERACTIVE).at(-1)).toEqual([
      INTERACTIVE,
      { options: { interactive: true, seq: expect.any(Number) } },
    ]);
    expect(callsOf(INTERACTIVE)).toHaveLength(3);
    // Every call carries a rising sequence, which Swift orders the async calls by.
    const seqs = core.invoke.mock.calls.map(
      (c) => (c[1] as { options: { seq: number } }).options.seq
    );
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    // Still drawn throughout: the tour's steps point at its band.
    expect(callsOf(HIDE)).toHaveLength(0);
  });

  it('blocks a bar that comes up under a modal layer already on screen', async () => {
    modalWebLayer.covering = true;
    await mountBar({ visible: true });
    expect(callsOf(INTERACTIVE)).toEqual([
      [INTERACTIVE, { options: { interactive: false, seq: expect.any(Number) } }],
    ]);
  });

  it('retries a block the plugin refused on the next change', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await mountBar({ visible: true });
    core.invoke.mockRejectedValueOnce(new Error('tab bar is not configured'));
    modalWebLayer.covering = true;
    await settle();
    expect(warn).toHaveBeenCalled();
    core.invoke.mockClear();

    // The refused block was never recorded as sent: the plugin still holds `interactive: true`, so
    // the layer going away asks nothing, and the next one sends the block again.
    modalWebLayer.covering = false;
    await settle();
    expect(callsOf(INTERACTIVE)).toHaveLength(0);
    modalWebLayer.covering = true;
    await settle();
    expect(callsOf(INTERACTIVE)).toEqual([
      [INTERACTIVE, { options: { interactive: false, seq: expect.any(Number) } }],
    ]);
    warn.mockRestore();
  });
});
