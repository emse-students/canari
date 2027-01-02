// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OIDC_MOBILE_HTTPS_REDIRECT_URI,
  OIDC_MOBILE_REDIRECT_URI,
} from '$lib/mobile/appSiteAssociation';
import type { HttpsCallbackRequest } from '$lib/services/customTabsCommands';

/**
 * THE WIRING OF THE PHONE SIGN-IN'S RETURN. `signInCallback.ts` decides; this holds that the store
 * sends what it decides, redeems the code with the same URI, and routes the address the iOS session
 * answers with into the deep-link pipeline.
 */

const usesHttps = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
const openCustomTab = vi.hoisted(() =>
  vi.fn<(url: string, https?: HttpsCallbackRequest) => Promise<string>>()
);
const processAppLinks = vi.hoisted(() => vi.fn(async (_urls: string[]) => {}));

vi.mock('$lib/stores/user', () => ({
  currentUserId: () => 'user-1',
  getSavedUserId: () => 'user-1',
  saveUserLocally: vi.fn(),
  clearUserLocally: vi.fn(),
}));
vi.mock('$lib/utils/appVersion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/appVersion')>()),
  isMobileTauriRuntime: () => true,
  isAndroidTauriRuntime: () => false,
}));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => false }));
vi.mock('$lib/mobile/signInCallback', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/mobile/signInCallback')>()),
  usesHttpsSignInCallback: () => usesHttps(),
}));
vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'ios', version: () => '18.0' }));
vi.mock('$lib/services/customTabsCommands', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/services/customTabsCommands')>()),
  openCustomTab,
}));
vi.mock('$lib/mobile/appLinkRouter', () => ({ processAppLinks }));

vi.stubEnv('VITE_AUTHENTIK_URL', 'https://auth.example');
vi.stubEnv('VITE_AUTHENTIK_CLIENT_ID', 'client');

const { startOidcLogin, handleOidcCallback } = await import('$lib/stores/auth');

/** What the last sign-in opened: the authorize URL, and the https return asked of the session. */
function opened(): { url: URL; https: HttpsCallbackRequest | undefined } {
  const [url, https] = openCustomTab.mock.calls.at(-1)!;
  return { url: new URL(url), https };
}

describe("the phone sign-in's https return, as the store wires it", () => {
  beforeEach(() => {
    usesHttps.mockReset();
    openCustomTab.mockReset().mockResolvedValue('completed');
    processAppLinks.mockClear();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('asks for the https return, and redeems the code with the same URI', async () => {
    usesHttps.mockResolvedValue(true);
    await startOidcLogin('/chat');
    const { url, https } = opened();
    expect(url.searchParams.get('redirect_uri')).toBe(OIDC_MOBILE_HTTPS_REDIRECT_URI);
    expect(https?.redirectUri).toBe(OIDC_MOBILE_HTTPS_REDIRECT_URI);

    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ access_token: 'h.e30.s', user: { id: 'user-1' } }), {
          status: 200,
        })
    );
    vi.stubGlobal('fetch', fetchMock);
    // The device's verdict changes while the browser is open: the code still goes with the URI sent.
    usesHttps.mockResolvedValue(false);
    await handleOidcCallback('code', url.searchParams.get('state')!);
    const call = fetchMock.mock.calls.find(([to]) => String(to).includes('/oidc/callback'))!;
    expect(JSON.parse(String(call[1]!.body)).redirect_uri).toBe(OIDC_MOBILE_HTTPS_REDIRECT_URI);
  });

  it('routes the address the session answers with into the deep-link pipeline', async () => {
    usesHttps.mockResolvedValue(true);
    await startOidcLogin('/chat');
    const address = `${OIDC_MOBILE_HTTPS_REDIRECT_URI}?code=c&state=s`;
    opened().https!.onCallback(address);
    await vi.waitFor(() => expect(processAppLinks).toHaveBeenCalledWith([address]));
  });

  it('otherwise sends the custom scheme and asks nothing of the session', async () => {
    usesHttps.mockResolvedValue(false);
    await startOidcLogin('/chat');
    const { url, https } = opened();
    expect(url.searchParams.get('redirect_uri')).toBe(OIDC_MOBILE_REDIRECT_URI);
    expect(https).toBeUndefined();
  });
});
