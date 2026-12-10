// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pkceChallenge } from '$lib/utils/pkce';

/**
 * THE MICONNECT SIGN-IN CARRIES PKCE WHEN THE SERVER CAN REDEEM IT. The authorize request sends an
 * S256 challenge, the verifier stays on the device, and the callback hands it to core-service with
 * the code - but only after `/api/version` said `oidcPkce`: an older core-service drops the verifier
 * and MiConnect would refuse the challenged code, so against it no challenge is sent at all.
 *
 * WHERE THE VERIFIER LIVES. On the web, `sessionStorage` (the redirect stays in one tab); in a native
 * app, the plugin store file, which survives the WebView's navigation.
 */

const invokeMock = vi.hoisted(() => vi.fn<(cmd: string, args?: unknown) => Promise<unknown>>());
const env = vi.hoisted(() => ({ native: false, oidcPkce: true as boolean | undefined }));
const nativeStore = vi.hoisted(() => new Map<string, unknown>());

vi.mock('$lib/stores/user', () => ({
  currentUserId: () => 'user-1',
  saveUserLocally: vi.fn(),
  clearUserLocally: vi.fn(),
}));
// The authorize URL is opened through the in-app browser command, which is where it is read back.
vi.mock('$lib/utils/appVersion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/appVersion')>()),
  isMobileTauriRuntime: () => true,
  isAndroidTauriRuntime: () => false,
}));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => env.native }));
vi.mock('@tauri-apps/plugin-store', () => ({
  load: async () => ({
    set: async (k: string, v: unknown) => void nativeStore.set(k, v),
    get: async (k: string) => nativeStore.get(k),
    delete: async (k: string) => nativeStore.delete(k),
    save: async () => {},
  }),
}));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  getAppVersionCheck: () => (env.oidcPkce === undefined ? null : { oidcPkce: env.oidcPkce }),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: unknown) => invokeMock(cmd, args),
  isTauri: () => false,
}));

vi.stubEnv('VITE_AUTHENTIK_URL', 'https://auth.example');
vi.stubEnv('VITE_AUTHENTIK_CLIENT_ID', 'client');

const {
  startOidcLogin,
  handleOidcCallback,
  OidcSignInError,
  refresh,
  getToken,
  setToken,
  SessionExpiredError,
} = await import('$lib/stores/auth');
type OidcSignInError = InstanceType<typeof OidcSignInError>;

const VERIFIER_KEY = 'canari_oidc_verifier';
const CHALLENGED_KEY = 'canari_oidc_challenged';

/** The authorize URL the last sign-in opened in the in-app browser. */
function openedAuthorizeUrl(): URL {
  const [, args] = invokeMock.mock.calls.at(-1)!;
  return new URL((args as { url: string }).url);
}

/** Runs the callback with core-service answering, and returns the body it was POSTed. */
async function callbackBody(state: string): Promise<Record<string, unknown>> {
  const fetchMock = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ access_token: 'h.e30.s', user: { id: 'user-1' } }), {
        status: 200,
      })
  );
  vi.stubGlobal('fetch', fetchMock);
  await handleOidcCallback('code', state);
  const call = fetchMock.mock.calls.find(([url]) => String(url).includes('/oidc/callback'))!;
  return JSON.parse(String(call[1]!.body)) as Record<string, unknown>;
}

describe('PKCE on the MiConnect sign-in', () => {
  beforeEach(() => {
    invokeMock.mockReset().mockResolvedValue({ outcome: 'completed' });
    localStorage.clear();
    sessionStorage.clear();
    nativeStore.clear();
    env.native = false;
    env.oidcPkce = true;
  });

  it('sends an S256 challenge, and redeems the code with the verifier it hashes', async () => {
    await startOidcLogin('/chat');
    const url = openedAuthorizeUrl();
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const challenge = url.searchParams.get('code_challenge');
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const body = await callbackBody(url.searchParams.get('state')!);
    expect(typeof body.code_verifier).toBe('string');
    expect(await pkceChallenge(body.code_verifier as string)).toBe(challenge);
  });

  it('keeps the verifier in sessionStorage on the web, never in localStorage', async () => {
    await startOidcLogin('/chat');
    expect(sessionStorage.getItem(VERIFIER_KEY)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(localStorage.getItem(VERIFIER_KEY)).toBeNull();
  });

  it('keeps the verifier in the native store in an app, and spends it there', async () => {
    env.native = true;
    await startOidcLogin('/chat');
    const url = openedAuthorizeUrl();
    const held = nativeStore.get(VERIFIER_KEY);
    expect(held).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sessionStorage.getItem(VERIFIER_KEY)).toBeNull();
    expect(localStorage.getItem(VERIFIER_KEY)).toBeNull();

    const body = await callbackBody(url.searchParams.get('state')!);
    expect(body.code_verifier).toBe(held);
    expect(await pkceChallenge(held as string)).toBe(url.searchParams.get('code_challenge'));
    expect(nativeStore.has(VERIFIER_KEY)).toBe(false);
  });

  it.each([
    ['says it has no oidcPkce', false],
    ['has not answered', undefined],
  ])('sends no challenge and no verifier when the server %s', async (_n, offered) => {
    env.oidcPkce = offered;
    sessionStorage.setItem(VERIFIER_KEY, 'left-by-a-sign-in-that-never-came-back');
    await startOidcLogin('/chat');
    const url = openedAuthorizeUrl();
    expect(url.searchParams.has('code_challenge')).toBe(false);
    expect(url.searchParams.has('code_challenge_method')).toBe(false);

    const body = await callbackBody(url.searchParams.get('state')!);
    expect(body).not.toHaveProperty('code_verifier');
  });

  it('marks a challenged sign-in beside its state, and spends the mark with the code', async () => {
    await startOidcLogin('/chat');
    expect(localStorage.getItem(CHALLENGED_KEY)).toBe('S256');
    await callbackBody(openedAuthorizeUrl().searchParams.get('state')!);
    expect(localStorage.getItem(CHALLENGED_KEY)).toBeNull();
    expect(sessionStorage.getItem(VERIFIER_KEY)).toBeNull();
  });

  it('does not post a challenged code that came back to a context without its verifier', async () => {
    await startOidcLogin('/chat');
    const state = openedAuthorizeUrl().searchParams.get('state')!;
    // A new tab or a PWA handing off: localStorage (state + mark) is shared, sessionStorage is not.
    sessionStorage.clear();
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const err = await handleOidcCallback('code', state).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OidcSignInError);
    expect((err as OidcSignInError).failure).toBe('verifier-lost');
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/oidc/callback'))).toBe(
      false
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('without the PKCE verifier'));
    expect(localStorage.getItem(CHALLENGED_KEY)).toBeNull();
    warn.mockRestore();
  });

  it('types a callback whose state is already spent, and never posts it', async () => {
    await startOidcLogin('/chat');
    const state = openedAuthorizeUrl().searchParams.get('state')!;
    await callbackBody(state);
    // The replay: the same callback again, once the first exchange spent the state.
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const err = await handleOidcCallback('code', state).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OidcSignInError);
    expect((err as OidcSignInError).failure).toBe('no-sign-in-pending');
    expect(fetchMock).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('still posts an unchallenged code from any context, and clears a stale mark', async () => {
    env.oidcPkce = false;
    localStorage.setItem(CHALLENGED_KEY, 'S256');
    await startOidcLogin('/chat');
    expect(localStorage.getItem(CHALLENGED_KEY)).toBeNull();
    const state = openedAuthorizeUrl().searchParams.get('state')!;
    sessionStorage.clear();
    const body = await callbackBody(state);
    expect(body).not.toHaveProperty('code_verifier');
  });

  it.each(['OIDC_PKCE_REFUSED', 'OIDC_CODE_REFUSED'])(
    'turns the typed refusal %s into a localized sign-in error, not the server text',
    async (code) => {
      await startOidcLogin('/chat');
      const state = openedAuthorizeUrl().searchParams.get('state')!;
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({ statusCode: 401, code, message: 'MiConnect refused the code' }),
              { status: 401 }
            )
        )
      );
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const err = await handleOidcCallback('code', state).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(OidcSignInError);
      expect((err as OidcSignInError).failure).toBe('code-refused');
      expect((err as Error).message).not.toContain('MiConnect refused the code');
      warn.mockRestore();
    }
  );

  it('spends the verifier with the code: a second callback has none to send', async () => {
    await startOidcLogin('/chat');
    const state = openedAuthorizeUrl().searchParams.get('state')!;
    await callbackBody(state);

    localStorage.setItem('canari_oidc_state', state);
    const second = await callbackBody(state);
    expect(second).not.toHaveProperty('code_verifier');
  });
});

/**
 * ON A PHONE THE SIGN-IN ANSWERS HOW ITS BROWSER ENDED (2026-11-04): an iOS sheet the user closed
 * raises no page event, so `startOidcLogin` is the only way the login page learns of it.
 */
describe('startOidcLogin on a phone answers the in-app browser outcome', () => {
  beforeEach(() => {
    env.oidcPkce = true;
    localStorage.clear();
    sessionStorage.clear();
  });

  it.each(['completed', 'cancelled', 'handedOff'] as const)('returns %s as answered', async (o) => {
    invokeMock.mockReset().mockResolvedValue({ outcome: o });
    await expect(startOidcLogin('/chat')).resolves.toBe(o);
  });

  it('refuses an answer that names no known outcome', async () => {
    invokeMock.mockReset().mockResolvedValue(undefined);
    await expect(startOidcLogin('/chat')).rejects.toThrow(/no known outcome/);
  });

  it('passes the plugin refusal through', async () => {
    invokeMock.mockReset().mockRejectedValue(new Error('ASWebAuthenticationSession failed'));
    await expect(startOidcLogin('/chat')).rejects.toThrow(/failed/);
  });
});

/**
 * A PASSING SIGN-IN OF AN ACCOUNT THIS BROWSER KEEPS DURABLY IS REFUSED (review of #4427, owner
 * decisions of 2026-12-03 item 6): the account is known only from the server's answer, so the session
 * it just opened is ended at once, nothing is adopted, and nothing local is touched.
 */
describe('a passing sign-in on a browser that keeps the account', () => {
  beforeEach(() => {
    invokeMock.mockReset().mockResolvedValue({ outcome: 'completed' });
    env.native = false;
    env.oidcPkce = true;
    localStorage.clear();
    sessionStorage.clear();
  });

  function serverAnswers(visitor: boolean) {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      String(url).includes('/oidc/callback')
        ? new Response(
            JSON.stringify({
              access_token: 'h.e30.s',
              user: { id: 'user-1' },
              ...(visitor ? { visitor: true } : {}),
            }),
            { status: 200 }
          )
        : new Response('', { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('ends the session just opened and says why - the durable account is untouched', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.setItem('mls_device_id_user-1', 'web-durable-1');
    await startOidcLogin('/chat');
    const state = openedAuthorizeUrl().searchParams.get('state')!;
    sessionStorage.setItem('canari.visitor.choice', '1');
    const fetchMock = serverAnswers(true);

    const err = await handleOidcCallback('code', state).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(OidcSignInError);
    expect((err as OidcSignInError).failure).toBe('visitor-refused');
    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.endsWith('/api/auth/logout'))).toBe(true);
    // Nothing local changed: the durable device stays, no passing mark was written.
    expect(localStorage.getItem('mls_device_id_user-1')).toBe('web-durable-1');
    expect(localStorage.getItem('canari.visitor.account.user-1')).toBeNull();
  });

  it('a LOST logout: the passing cookie met by the next load is refused there too (review of #4427)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    localStorage.setItem('mls_device_id_user-1', 'web-durable-1');
    await startOidcLogin('/chat');
    const state = openedAuthorizeUrl().searchParams.get('state')!;
    sessionStorage.setItem('canari.visitor.choice', '1');
    // The callback is answered; the logout never arrives.
    const claims = btoa(
      JSON.stringify({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 3600 })
    );
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/oidc/callback')) {
        return new Response(
          JSON.stringify({ access_token: 'h.e30.s', user: { id: 'user-1' }, visitor: true }),
          { status: 200 }
        );
      }
      if (u.endsWith('/api/auth/logout')) throw new TypeError('Failed to fetch');
      if (u.includes('/api/auth/refresh')) {
        return new Response(JSON.stringify({ access_token: `h.${claims}.s`, visitor: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const err = await handleOidcCallback('code', state).catch((e: unknown) => e);
    expect((err as OidcSignInError).failure).toBe('visitor-refused');

    // The next load: the passing cookie lives on, and the refresh says what it is.
    const refused = await refresh().catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(SessionExpiredError);
    expect(await getToken().catch((e: unknown) => e)).toBeInstanceOf(SessionExpiredError);
    const logouts = fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/api/auth/logout'));
    expect(logouts).toHaveLength(2);
    // Nothing local changed, and the account was never marked as a passing one.
    expect(localStorage.getItem('mls_device_id_user-1')).toBe('web-durable-1');
    expect(localStorage.getItem('canari.visitor.account.user-1')).toBeNull();
  });

  it('a refresh that refuses a passing session KEEPS the sign-in source the sign-in stored', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    localStorage.setItem('mls_device_id_user-1', 'web-durable-1');
    // What the sign-in this refresh continues kept: it came through the Alumni source.
    localStorage.setItem('canari_oidc_signin_via_alumni', 'yes');
    const claims = btoa(
      JSON.stringify({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 3600 })
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, _init?: RequestInit) =>
        String(url).includes('/api/auth/refresh')
          ? new Response(JSON.stringify({ access_token: `h.${claims}.s`, visitor: true }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          : new Response('', { status: 200 })
      )
    );
    setToken('h.e30.s');

    expect(await refresh().catch((e: unknown) => e)).toBeInstanceOf(SessionExpiredError);

    // A refresh names no source: erasing the stored one would send the leave to the CAS hop.
    expect(localStorage.getItem('canari_oidc_signin_via_alumni')).toBe('yes');
  });

  it.each([
    ['a reload of a passing session: its own device and its mark are here', true],
    ['a first load of a passing session: nothing of the account is here yet', false],
  ])('a LEGITIMATE passing refresh is ADOPTED - %s (review of #4427)', async (_case, reload) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    if (reload) {
      localStorage.setItem('mls_device_id_user-1', 'web-passing-1');
      localStorage.setItem('canari.visitor.account.user-1', '1');
    }
    const claims = btoa(
      JSON.stringify({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 3600 })
    );
    const token = `h.${claims}.s`;
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      String(url).includes('/api/auth/refresh')
        ? new Response(JSON.stringify({ access_token: token, visitor: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : new Response('', { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);
    // A fresh page load: the module state a previous case latched (a credential proven dead) is
    // not this browser's - a live session is what this case starts from.
    setToken('h.e30.s');

    await expect(refresh()).resolves.toBe(token);

    // Adopted: the token is the session's, nothing was ended, the account is marked as passing.
    await expect(getToken()).resolves.toBe(token);
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/api/auth/logout'))).toBe(false);
    expect(localStorage.getItem('canari.visitor.account.user-1')).toBe('1');
    // The passing device this browser recorded is kept: it is the session's own.
    expect(localStorage.getItem('mls_device_id_user-1')).toBe(reload ? 'web-passing-1' : null);
  });

  it('a passing sign-in of an account this browser does NOT keep goes through', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await startOidcLogin('/chat');
    const state = openedAuthorizeUrl().searchParams.get('state')!;
    sessionStorage.setItem('canari.visitor.choice', '1');
    const fetchMock = serverAnswers(true);

    await expect(handleOidcCallback('code', state)).resolves.toEqual(
      expect.objectContaining({ id: 'user-1' })
    );
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/api/auth/logout'))).toBe(false);
    expect(localStorage.getItem('canari.visitor.account.user-1')).toBe('1');
  });
});
