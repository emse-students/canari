// @vitest-environment happy-dom
/**
 * "SE CONNECTER" IS NOT OFFERED WHILE A PASSING COMPUTER'S SIGN-OUT FROM ITS IDENTITY PROVIDERS IS
 * OWED (P1, 2026-12-04, docs/wiki/visitor-sign-in.md): a sign-in started then would ride the
 * MiConnect or school CAS session of the person who left. Owed when the page draws, or owed while it
 * is on screen (the listener), the button is disabled; nothing owed, it is usable.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';

const startOidcLogin = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => 'navigating' as const));

vi.mock('$lib/stores/auth', () => ({
  startOidcLogin: (...a: unknown[]) => startOidcLogin(...a),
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
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: () => false }));
vi.mock('$lib/utils/appForeground', () => ({ onAppForegroundChange: () => () => {} }));
vi.mock('$lib/navigation/gotoAppPath', () => ({ gotoAppPath: vi.fn(async () => {}) }));
// The form's fade and slide are not under test, and happy-dom rejects their animation on unmount.
vi.mock('svelte/transition', () => ({ fade: () => ({}), slide: () => ({}) }));

const { default: LoginPage } = await import('./LoginPage.svelte');
const { PASSING_LEAVE_KEY, owePassingLeave } = await import('$lib/stores/passingLeave');

let app: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (app) void unmount(app);
  app = null;
  startOidcLogin.mockClear();
  localStorage.clear();
  document.body.innerHTML = '';
});

/** Settles the promise chain of a click: the version check, the sign-in start, the re-render. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await tick();
  flushSync();
}

async function mountPage(): Promise<HTMLButtonElement> {
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(LoginPage, { target });
  await settle();
  // The MiConnect button is the first one the form draws.
  return document.querySelector('button') as HTMLButtonElement;
}

beforeEach(() => localStorage.clear());

describe('LoginPage - an owed passing leave disables the sign-in', () => {
  it('nothing owed: the sign-in is offered', async () => {
    const button = await mountPage();
    expect(button.disabled).toBe(false);
  });

  it('owed when the page draws: disabled, and a click starts nothing', async () => {
    owePassingLeave();
    const button = await mountPage();

    expect(button.disabled).toBe(true);
    button.click();
    await settle();
    expect(startOidcLogin).not.toHaveBeenCalled();
  });

  it('owed while the page is on screen (a passing session ending under it): disabled at once', async () => {
    const button = await mountPage();
    expect(button.disabled).toBe(false);

    owePassingLeave();
    await settle();

    expect(localStorage.getItem(PASSING_LEAVE_KEY)).not.toBeNull();
    expect(button.disabled).toBe(true);
  });
});
