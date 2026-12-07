// @vitest-environment happy-dom
/**
 * The store badges are offered to a phone-sized WEB visitor only: not on a desktop viewport, and
 * never inside the native app (Tauri), which already IS the app.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';

const env = vi.hoisted(() => ({ tauri: false, phone: false }));

vi.mock('$lib/stores/auth', () => ({
  startOidcLogin: vi.fn(),
  hasStoredSession: async () => false,
  getToken: async () => 'token',
  PASSWORD_LOGIN_FLOW_SLUG: 'password-login',
}));
vi.mock('$app/state', () => ({
  page: {
    get url() {
      return new URL(window.location.href);
    },
  },
}));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  getAppVersionCheck: () => null,
  isBelowMinClientVersion: () => false,
  refreshAppVersionCheck: async () => {},
}));
vi.mock('$lib/services/biometric', () => ({
  BiometricService: { isAvailable: async () => false },
}));
vi.mock('$lib/services/restoreCredential', () => ({
  attemptRestore: async () => ({ outcome: 'not-applicable' }),
}));
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: () => env.tauri }));
vi.mock('$lib/utils/viewport', () => ({
  PHONE_VIEWPORT_QUERY: '(max-width: 767px)',
  isPhoneViewport: () => env.phone,
  onViewportChange: () => () => {},
}));
vi.mock('$lib/utils/appForeground', () => ({ onAppForegroundChange: () => () => {} }));
vi.mock('$lib/navigation/gotoAppPath', () => ({ gotoAppPath: vi.fn(async () => {}) }));
vi.mock('svelte/transition', () => ({ fade: () => ({}), slide: () => ({}) }));

const { default: LoginPage } = await import('./LoginPage.svelte');

let app: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (app) void unmount(app);
  app = null;
  document.body.innerHTML = '';
});

async function badgesShown(tauri: boolean, phone: boolean): Promise<boolean> {
  env.tauri = tauri;
  env.phone = phone;
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(LoginPage, { target });
  for (let i = 0; i < 10; i++) await tick();
  flushSync();
  return document.querySelector('[data-store-badges]') !== null;
}

describe('LoginPage store badges gate', () => {
  it('offers the badges on a phone-sized web visit', async () => {
    expect(await badgesShown(false, true)).toBe(true);
  });

  it('offers none on a desktop viewport', async () => {
    expect(await badgesShown(false, false)).toBe(false);
  });

  it('offers none inside the native app, even on a phone-sized viewport', async () => {
    expect(await badgesShown(true, true)).toBe(false);
  });
});
