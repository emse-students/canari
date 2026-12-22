// @vitest-environment happy-dom
/**
 * THE ROOT LOAD SENDS AN OWED PASSING LEAVE BEFORE ANYTHING ELSE, AND NEVER SETTLES WHILE IT GOES
 * (P1, 2026-12-04, docs/wiki/visitor-sign-in.md): no session check, no cold-start reset, and no route
 * mounted - a mounted `/auth/callback` could finish a sign-in whose adoption forgets the leave, and
 * the school CAS hop would be skipped. The leave here is the REAL one (`stores/passingLeave.ts`); only
 * the auth store's thin wrapper is replaced, to spare the test the whole store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const went = vi.hoisted(() => [] as string[]);
const boot = vi.hoisted(() => ({ start: vi.fn() }));
const recover = vi.hoisted(() => vi.fn());
const checkSession = vi.hoisted(() => vi.fn());

vi.mock('$lib/stores/user', () => ({ currentUserId: () => 'alice' }));
vi.mock('$lib/stores/auth', async () => {
  const leave = await import('$lib/stores/passingLeave');
  return {
    recoverSessionWithoutSavedUser: recover,
    startPendingRevocationRetry: () => {},
    leaveAfterPassingEnding: (arrivedAt: URL | null) =>
      leave.continueOwedPassingLeave({
        authentikBase: 'https://auth.example',
        loginUrl: 'https://canari.example/login',
        arrivedAt,
        navigate: (url) => went.push(url),
      }),
  };
});
vi.mock('$lib/utils/sessionProfileCheck', () => ({ checkSessionUserInBackground: checkSession }));
vi.mock('$lib/stores/bootSession.svelte', () => ({
  startBootSession: boot.start,
  settleBootSession: vi.fn(),
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: { isLoggedIn: false, isLoginInProgress: false },
}));
vi.mock('$lib/mobile/inAppBrowserGuard', () => ({ inAppBrowserGuard: () => false }));

import { load } from './+layout';
import {
  OIDC_ID_TOKEN_KEY,
  PASSING_LEAVE_KEY,
  owePassingLeave,
  startNewPageForTests,
} from '$lib/stores/passingLeave';

const ISSUER = 'https://auth.example/application/o/canari/';
const ID_TOKEN = `h.${btoa(JSON.stringify({ iss: ISSUER })).replace(/=+$/, '')}.s`;

/** Whether the load's promise settles within a macrotask - a pending one never does. */
async function settles(p: Promise<unknown>): Promise<boolean> {
  const marker = Symbol('pending');
  const winner = await Promise.race([
    p.then(() => 'settled'),
    new Promise((r) => setTimeout(() => r(marker), 0)),
  ]);
  return winner !== marker;
}

beforeEach(() => {
  startNewPageForTests();
  went.length = 0;
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => localStorage.clear());

describe('the root load and an owed passing leave', () => {
  it.each(['/chat', '/login', '/auth/callback?code=c&state=s'])(
    'on %s: the leave goes, the session is never checked, and the route never mounts',
    async (path) => {
      localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
      owePassingLeave();

      const loaded = load({ url: new URL(`https://canari.example${path}`), fetch } as never);

      expect(await settles(loaded)).toBe(false);
      expect(went).toHaveLength(1);
      expect(new URL(went[0]!).pathname).toBe('/application/o/canari/end-session/');
      expect(checkSession).not.toHaveBeenCalled();
      expect(boot.start).not.toHaveBeenCalled();
      expect(recover).not.toHaveBeenCalled();
      expect(JSON.parse(localStorage.getItem(PASSING_LEAVE_KEY)!)).toMatchObject({
        sent: [expect.any(String)],
      });
    }
  );

  it("MiConnect's return (`/login?state=`) goes on to the school CAS, still without mounting", async () => {
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    owePassingLeave();
    await Promise.race([load({ url: new URL('https://canari.example/chat'), fetch } as never), 0]);
    const state = new URL(went[0]!).searchParams.get('state');
    startNewPageForTests();

    const loaded = load({
      url: new URL(`https://canari.example/login?state=${state}`),
      fetch,
    } as never);

    expect(await settles(loaded)).toBe(false);
    expect(went[1]).toBe('https://cas.emse.fr/cas/logout');
    expect(localStorage.getItem(PASSING_LEAVE_KEY)).toBeNull();
    expect(localStorage.getItem(OIDC_ID_TOKEN_KEY)).toBeNull();
  });

  it('nothing owed: the load settles and the session is checked as before', async () => {
    const loaded = load({ url: new URL('https://canari.example/chat'), fetch } as never);

    expect(await settles(loaded)).toBe(true);
    expect(went).toEqual([]);
    expect(checkSession).toHaveBeenCalledWith('alice', expect.any(Function));
  });
});
