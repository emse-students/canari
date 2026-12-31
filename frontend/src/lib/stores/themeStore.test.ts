// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  attachNativeSystemTheme,
  parseSystemTheme,
  SYSTEM_THEME_EVENT,
  themeStore,
} from './themeStore.svelte';

/** OS dark-mode flag driven by the test, read by the matchMedia stub. */
let osDark = false;
/**
 * Listeners the store registered on the media query, so a test can fire an OS switch. Never reset:
 * the store attaches its ONE listener for the module's life, in whichever test first arms it.
 */
const osListeners: Array<(e: { matches: boolean }) => void> = [];

beforeEach(() => {
  osDark = false;
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  (window as any).matchMedia = vi.fn((query: string) => ({
    matches: query.includes('dark') ? osDark : false,
    media: query,
    addEventListener: vi.fn((_t: string, cb: (e: { matches: boolean }) => void) => {
      osListeners.push(cb);
    }),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
});

describe('themeStore', () => {
  it("en mode 'system', un changement d'OS pendant que l'app est ouverte est suivi en direct", () => {
    osDark = false;
    themeStore.setPreference('system');
    expect(document.documentElement.dataset.theme).toBe('light');
    for (const cb of osListeners) cb({ matches: true });
    expect(themeStore.isDark).toBe(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it("une préférence explicite ignore un changement d'OS", () => {
    themeStore.setPreference('light');
    for (const cb of osListeners) cb({ matches: true });
    expect(themeStore.isDark).toBe(false);
  });

  it('le script avant-premier-paint de app.html décide comme le store', () => {
    const html = readFileSync(resolve(process.cwd(), 'src/app.html'), 'utf8');
    const script =
      /<script>\s*\(function \(\) \{\s*try \{\s*var saved = localStorage[\s\S]*?<\/script>/.exec(
        html
      );
    expect(script).not.toBeNull();
    const body = script![0].replace(/^<script>/, '').replace(/<\/script>$/, '');
    for (const saved of [null, 'system', 'light', 'dark'] as const) {
      for (const os of [false, true]) {
        osDark = os;
        localStorage.clear();
        if (saved) localStorage.setItem('canari-theme', saved);
        document.documentElement.dataset.theme = 'light';
        new Function(body)();
        const early = document.documentElement.dataset.theme;
        themeStore.init();
        expect(early, `saved=${saved} os=${os}`).toBe(themeStore.isDark ? 'dark' : 'light');
      }
    }
  });

  it("setPreference('dark') active le mode sombre, persiste et applique data-theme", () => {
    themeStore.setPreference('dark');
    expect(themeStore.isDark).toBe(true);
    expect(themeStore.preference).toBe('dark');
    expect(localStorage.getItem('canari-theme')).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it("setPreference('light') désactive le mode sombre", () => {
    themeStore.setPreference('light');
    expect(themeStore.isDark).toBe(false);
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it("en mode 'system', isDark suit la préférence OS", () => {
    osDark = true;
    themeStore.setPreference('system');
    expect(themeStore.preference).toBe('system');
    expect(themeStore.isDark).toBe(true);

    osDark = false;
    themeStore.setPreference('system');
    expect(themeStore.isDark).toBe(false);
  });

  it("init() sans préférence sauvée → défaut 'system'", () => {
    osDark = true;
    themeStore.init();
    expect(themeStore.preference).toBe('system');
    expect(themeStore.isDark).toBe(true);
  });

  it('prévient le shell natif iOS du thème, quand il écoute', () => {
    const postMessage = vi.fn();
    (window as any).webkit = { messageHandlers: { canariTheme: { postMessage } } };
    themeStore.setPreference('dark');
    themeStore.setPreference('light');
    expect(postMessage.mock.calls).toEqual([['dark'], ['light']]);
    delete (window as any).webkit;
  });

  it('prévient le shell Android du thème, y compris au changement du thème OS en direct', () => {
    const set = vi.fn();
    (window as any).canariTheme = { set };
    themeStore.setPreference('dark');
    themeStore.setPreference('light');
    expect(set.mock.calls).toEqual([['dark'], ['light']]);
    delete (window as any).canariTheme;
  });

  it('tient les barres natives en icônes claires pour un écran plein cadre, puis les rend', () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const set = vi.fn();
    (window as any).canariTheme = { set };
    themeStore.setPreference('light');
    set.mockClear();
    const release = themeStore.holdNativeBar('dark');
    // a theme change while held does not take the icons back from the screen holding them
    themeStore.setPreference('light');
    release();
    expect(set.mock.calls).toEqual([['dark'], ['dark'], ['light']]);
    delete (window as any).canariTheme;
  });

  it("sur iOS, la caméra ne bascule pas l'app en sombre : l'écho du style de fenêtre n'est pas l'OS", () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    // The iOS shell: a posted theme becomes the window's style, which WKWebView's media query follows.
    const postMessage = vi.fn((theme: string) => {
      const dark = theme === 'dark';
      if (dark === osDark) return;
      osDark = dark;
      for (const cb of osListeners) cb({ matches: dark });
    });
    (window as any).webkit = { messageHandlers: { canariTheme: { postMessage } } };
    themeStore.init();
    expect(document.documentElement.dataset.theme).toBe('light');

    const release = themeStore.holdNativeBar('dark');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(themeStore.isDark).toBe(false);
    release();

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(postMessage.mock.calls).toEqual([['light'], ['dark'], ['light']]);
    expect(themeStore.preference).toBe('system');
    expect(localStorage.getItem('canari-theme')).toBeNull();
    delete (window as any).webkit;
  });

  it('ne fait rien sans shell natif (navigateur)', () => {
    delete (window as any).webkit;
    expect(() => themeStore.setPreference('dark')).not.toThrow();
  });
});

describe('the iOS shell carries the phone theme (canari:system-theme)', () => {
  const fire = (detail: unknown) =>
    window.dispatchEvent(new CustomEvent(SYSTEM_THEME_EVENT, { detail }));

  it('parses only a boolean flag', () => {
    expect(parseSystemTheme({ dark: true })).toBe(true);
    expect(parseSystemTheme({ dark: false })).toBe(false);
    expect(parseSystemTheme({ dark: 'yes' })).toBeNull();
    expect(parseSystemTheme(null)).toBeNull();
  });

  it("follows a live switch in the 'system' preference", () => {
    const detach = attachNativeSystemTheme(window);
    themeStore.setPreference('system');
    expect(themeStore.isDark).toBe(false);
    fire({ dark: true });
    expect(themeStore.isDark).toBe(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
    fire({ dark: false });
    expect(document.documentElement.dataset.theme).toBe('light');
    detach();
  });

  it('ignores the phone under an explicit preference, and a malformed detail', () => {
    const detach = attachNativeSystemTheme(window);
    themeStore.setPreference('light');
    fire({ dark: true });
    expect(themeStore.isDark).toBe(false);
    themeStore.setPreference('system');
    fire({ dark: 'x' });
    expect(themeStore.isDark).toBe(false);
    detach();
  });

  it('reads the value the shell left on the window before the page attached', () => {
    themeStore.setPreference('system');
    (window as any).__canariSystemDark = true;
    const detach = attachNativeSystemTheme(window);
    expect(themeStore.isDark).toBe(true);
    delete (window as any).__canariSystemDark;
    detach();
  });
});
