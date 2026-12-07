// @vitest-environment happy-dom
/**
 * A SIGN-IN THAT SUCCEEDED NEVER ENDS ON "THE EXCHANGE FAILED" BECAUSE OF WHERE IT WAS GOING
 * (SvelteKit 3, #2613).
 *
 * The callback's `returnTo` is the page the reader asked for before signing in - of unknown origin,
 * and possibly a page this build does not have (a link to a newer build's page). Kit 3's `goto`
 * rejects such a path, and the rejection landed in the callback's catch, which tells the reader
 * the code exchange failed after it had succeeded. It now goes through `gotoAppPath`, OUTSIDE the
 * exchange's `try`, so no navigation failure is ever reported as an exchange failure.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';

const nav = vi.hoisted(() => ({ goto: vi.fn(async (_href: string, _opts?: unknown) => {}) }));
vi.mock('$app/navigation', () => nav);
const auth = vi.hoisted(() => ({ returnTo: '/posts' }));
vi.mock('$lib/stores/auth', () => {
  class OidcSignInError extends Error {
    constructor(readonly failure: string) {
      super(`sign-in refused: ${failure}`);
    }
  }
  return {
    handleOidcCallback: vi.fn(async () => ({ id: 'u1' })),
    getOidcReturnTo: vi.fn(async () => auth.returnTo),
    OidcSignInError,
  };
});
const saved = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => saved.userId }));
import { handleOidcCallback, OidcSignInError } from '$lib/stores/auth';

import Page from './+page.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  nav.goto.mockClear();
  sessionStorage.clear();
  saved.userId = null;
  vi.restoreAllMocks();
});

async function signInReturningTo(returnTo: string) {
  auth.returnTo = returnTo;
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  window.history.replaceState({}, '', `/auth/callback?code=c-${returnTo}&state=s`);
  const app = mount(Page, { target: document.body });
  mounted.push(() => void unmount(app));
  for (let i = 0; i < 6; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

describe('the OIDC callback, going back where the reader was', () => {
  it('routes a page this build has, replacing the callback', async () => {
    await signInReturningTo('/calendar');
    await vi.waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/calendar', { replace: true }));
    expect(document.body.textContent).not.toContain(m.auth_callback_exchange_failed());
  });

  it('loads a page this build lacks as a document, and never says the exchange failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {});
    await signInReturningTo('/a-newer-builds-page');
    await vi.waitFor(() =>
      expect(replace).toHaveBeenCalledWith(
        new URL('/a-newer-builds-page', window.location.href).href
      )
    );
    expect(nav.goto).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain(m.auth_callback_exchange_failed());
  });

  it('never says the exchange failed when the navigation itself rejects', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    nav.goto.mockRejectedValueOnce(new Error('a navigation that failed'));
    await signInReturningTo('/calendar');
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('navigation to the return target failed'),
        expect.any(Error)
      )
    );
    expect(document.body.textContent).not.toContain(m.auth_callback_exchange_failed());
  });
});

describe('the OIDC callback, a sign-in refused', () => {
  it.each([
    ['visitor-refused', 'info'],
    ['verifier-lost', 'error'],
    ['code-refused', 'error'],
  ] as const)('%s is logged at %s and its sentence is shown', async (failure, level) => {
    const spies = {
      info: vi.spyOn(console, 'info').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
    };
    vi.mocked(handleOidcCallback).mockRejectedValueOnce(new OidcSignInError(failure));
    await signInReturningTo(`/refused-${failure}`);
    const other = level === 'info' ? 'error' : 'info';
    await vi.waitFor(() => expect(spies[level]).toHaveBeenCalled());
    expect(spies[other]).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(`sign-in refused: ${failure}`);
  });
});

describe('a callback replayed by a recreated activity (Mi 9T, 2026-12-07)', () => {
  it('leaves for the return target, with no failure screen, when an identity is saved here', async () => {
    saved.userId = 'u1';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(handleOidcCallback).mockRejectedValueOnce(new OidcSignInError('no-sign-in-pending'));
    await signInReturningTo('/posts');
    await vi.waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/posts', { replace: true }));
    expect(document.body.textContent).not.toContain(m.auth_callback_exchange_failed());
    expect(document.body.textContent).not.toContain(m.auth_callback_error_title());
  });

  it('still says so when nothing is saved here: a stale link is a real dead end', async () => {
    saved.userId = null;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(handleOidcCallback).mockRejectedValueOnce(new OidcSignInError('no-sign-in-pending'));
    await signInReturningTo('/posts');
    expect(nav.goto).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(m.auth_callback_error_title());
  });
});
