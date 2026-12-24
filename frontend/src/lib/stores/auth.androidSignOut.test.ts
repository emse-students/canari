// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ANDROID: the session is an HttpOnly cookie, so a sign-out the server never heard of needs the
 * credential read from the jar at sign-out, parked in the protected file, the jar cookie expired,
 * and a retry that presents that exact value in the header (docs/wiki/sessions.md).
 */

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn() }));
vi.mock('$lib/services/PushNotificationService', () => ({
  endPushRegistration: () => Promise.resolve(),
}));
vi.mock('$lib/stores/user', () => ({
  currentUserId: () => null,
  saveUserLocally: vi.fn(),
  clearUserLocally: vi.fn(),
}));
vi.mock('$lib/utils/appVersion', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/appVersion')>()),
  isAndroidTauriRuntime: () => true,
}));

const jar = { cookie: 'rt-android' as string | null, expired: 0 };
vi.mock('$lib/utils/androidCookies', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/androidCookies')>()),
  flushAndroidCookies: async () => {},
  readAndroidRefreshCookie: async () => jar.cookie,
  expireAndroidRefreshCookie: async () => {
    jar.expired++;
    jar.cookie = null;
    return true;
  },
}));

const disk = { pending: [] as string[], parkRefuses: false };
vi.mock('$lib/stores/nativeRefreshToken', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/nativeRefreshToken')>()),
  usesBodyRefreshTransport: () => false,
  onlyCarriedCredentialCanExist: () => false,
  parkCarriedTokenForRevocation: async (t: string) => {
    if (disk.parkRefuses) throw new Error('store unreadable');
    if (!disk.pending.includes(t)) disk.pending.push(t);
  },
  readPendingRevocations: async () => [...disk.pending],
  settlePendingRevocation: async (t: string) => {
    disk.pending = disk.pending.filter((x) => x !== t);
  },
}));

const gatewayAnswer = (status: number) =>
  new Response(JSON.stringify({ ok: true }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const fetchMock = vi.fn<(...args: unknown[]) => Promise<Response>>();
const freshAuth = async () => {
  vi.resetModules();
  return import('$lib/stores/auth');
};
const headerOf = (call: unknown[]): string | null =>
  ((call[1] as RequestInit).headers as Record<string, string> | undefined)?.['X-Canari-Refresh'] ??
  null;

const credentialsOf = (call: unknown[]): string | undefined => (call[1] as RequestInit).credentials;

beforeEach(() => {
  jar.cookie = 'rt-android';
  jar.expired = 0;
  disk.pending = [];
  disk.parkRefuses = false;
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('an Android sign-out', () => {
  it('presents the jar credential in the header, expires the jar cookie, erases once answered', async () => {
    const { clearAuth } = await freshAuth();
    fetchMock.mockResolvedValue(gatewayAnswer(200));
    await clearAuth('chosen');
    expect(headerOf(fetchMock.mock.calls[0])).toBe('rt-android');
    expect(jar.expired).toBe(1);
    expect(disk.pending).toEqual([]);
  });

  it('keeps the parked credential when the server never answers, then retries it and erases it', async () => {
    const first = await freshAuth();
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await first.clearAuth('chosen');
    expect(disk.pending).toEqual(['rt-android']);
    expect(jar.cookie).toBeNull();

    const next = await freshAuth();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(gatewayAnswer(200));
    await next.retryPendingRevocations('start');
    expect(headerOf(fetchMock.mock.calls[0])).toBe('rt-android');
    // The retry must not carry the jar: its cookie belongs to whoever signed in since, and the
    // answer's Set-Cookie would expire it.
    expect(credentialsOf(fetchMock.mock.calls[0])).toBe('omit');
    expect(disk.pending).toEqual([]);
  });

  it('leaves the jar cookie alone when the credential could not be parked', async () => {
    disk.parkRefuses = true;
    const { clearAuth } = await freshAuth();
    fetchMock.mockResolvedValue(gatewayAnswer(200));
    await clearAuth('chosen');
    expect(jar.expired).toBe(0);
    expect(headerOf(fetchMock.mock.calls[0])).toBeNull();
  });

  it('sends nothing parked when the jar holds no cookie', async () => {
    jar.cookie = null;
    const { clearAuth } = await freshAuth();
    fetchMock.mockResolvedValue(gatewayAnswer(200));
    await clearAuth('chosen');
    expect(disk.pending).toEqual([]);
    expect(headerOf(fetchMock.mock.calls[0])).toBeNull();
  });
});
