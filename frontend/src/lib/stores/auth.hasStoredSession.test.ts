import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `hasStoredSession` on a Tauri runtime with no saved user asks the server once - the recovery of a
 * localStorage an OS process kill wiped while the credential survived. After a sign-out in THIS
 * process the identity was emptied on purpose and the credential revoked, so the request has a known
 * answer and is not sent (Mi 9T and iPhone 12, 2026-11-08: `refresh✗401` ~100 ms after `logout✓200`).
 * The root `load` asks the same question through `recoverSessionWithoutSavedUser`.
 *
 * A sign-out is permanent for the module's process, so every case imports a FRESH `auth` module
 * (`vi.resetModules`): no case depends on the order the others ran in.
 */

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn() }));
vi.mock('$lib/services/PushNotificationService', () => ({
  endPushRegistration: () => Promise.resolve(),
}));

const currentUserId = vi.fn<() => string | null>(() => null);
vi.mock('$lib/stores/user', () => ({
  currentUserId: () => currentUserId(),
  getSavedUserId: () => currentUserId(),
  saveUserLocally: vi.fn(),
  clearUserLocally: () => currentUserId.mockReturnValue(null),
}));

// Whether this runtime's session can live only in the credential it carries (iOS), whether it
// carries one at all (it does on iOS), and that copy.
const onlyCarried = vi.fn(() => false);
const bodyTransport = vi.fn(() => false);
const carried = vi.fn<() => Promise<string | null>>(async () => null);
const parkCarried = vi.fn<() => Promise<string | null>>(async () => null);
vi.mock('$lib/stores/nativeRefreshToken', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/nativeRefreshToken')>()),
  onlyCarriedCredentialCanExist: () => onlyCarried(),
  usesBodyRefreshTransport: () => bodyTransport(),
  readNativeRefreshToken: () => carried(),
  parkNativeRefreshTokenForRevocation: () => parkCarried(),
  settlePendingRevocation: vi.fn(async () => {}),
}));

const fetchMock = vi.fn<(...args: unknown[]) => Promise<Response>>();

/** A fresh `auth` module: its own sign-out generation, untouched by any other case. */
const freshAuth = async () => {
  vi.resetModules();
  return import('$lib/stores/auth');
};

/** iOS: no cookie can exist, so the credential the app carries is the only one there is. */
const onIos = (copy: string | null) => {
  onlyCarried.mockReturnValue(true);
  bodyTransport.mockReturnValue(true);
  carried.mockResolvedValue(copy);
};

/** The `X-Canari-Refresh` header a request carried, or null. */
const refreshHeaderOf = (call: unknown[]): string | null => {
  const headers = (call[1] as RequestInit | undefined)?.headers as
    | Record<string, string>
    | undefined;
  return headers?.['X-Canari-Refresh'] ?? null;
};

beforeEach(() => {
  currentUserId.mockReturnValue(null);
  onlyCarried.mockReturnValue(false);
  bodyTransport.mockReturnValue(false);
  carried.mockResolvedValue(null);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  // The stubbed fetch and the console spy must not outlive the case that installed them.
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('recoverSessionWithoutSavedUser - the root load asks the same question', () => {
  // The root `load` of a cold start with no saved user calls this, not `refresh`: until 2026-12-02
  // it called `refresh` directly, so a signed-out iPhone sent a refresh with no credential at every
  // launch, and production logged `Refresh refused for the NATIVE app ... x-canari-refresh=absent`.
  it('sends nothing where only a carried credential can exist and none is held (iOS), and says so', async () => {
    const { recoverSessionWithoutSavedUser } = await freshAuth();
    onIos(null);
    await expect(recoverSessionWithoutSavedUser()).resolves.toBe('not-sent-no-credential');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the refresh there when a carried credential is held, and carries it', async () => {
    const { recoverSessionWithoutSavedUser } = await freshAuth();
    onIos('rt-1');
    fetchMock.mockResolvedValue(new Response('', { status: 401 }));
    await expect(recoverSessionWithoutSavedUser()).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refreshHeaderOf(fetchMock.mock.calls[0])).toBe('rt-1');
  });

  it('sends the refresh where a cookie may carry the session, through the fetch it is handed', async () => {
    const { recoverSessionWithoutSavedUser } = await freshAuth();
    const handed = vi.fn<(...args: unknown[]) => Promise<Response>>(
      async () => new Response('', { status: 401 })
    );
    await expect(recoverSessionWithoutSavedUser(handed as typeof fetch)).rejects.toThrow();
    expect(handed).toHaveBeenCalledTimes(1);
    expect(String(handed.mock.calls[0][0])).toContain('/api/auth/refresh');
    expect(refreshHeaderOf(handed.mock.calls[0])).toBeNull();
  });

  it('sends nothing once this process has signed out, and says so', async () => {
    const { clearAuth, recoverSessionWithoutSavedUser } = await freshAuth();
    fetchMock.mockResolvedValue(new Response('', { status: 200 }));
    await clearAuth('chosen');
    const sent = fetchMock.mock.calls.length; // the logout itself
    await expect(recoverSessionWithoutSavedUser()).resolves.toBe('not-sent-signed-out');
    expect(fetchMock.mock.calls.length).toBe(sent);
  });
});

describe('a sign-out whose credential store cannot be parked', () => {
  it('still completes: the revocation still presents the token as read and the refusal is accused, not thrown', async () => {
    const { clearAuth } = await freshAuth();
    const { NativeCredentialUnreadableError } = await import('$lib/stores/nativeRefreshToken');
    onIos('rt-1');
    parkCarried.mockRejectedValueOnce(new NativeCredentialUnreadableError('park', 'locked'));
    fetchMock.mockResolvedValue(new Response('', { status: 200 }));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(clearAuth('chosen')).resolves.toBeUndefined();

    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/auth/logout');
    expect(refreshHeaderOf(fetchMock.mock.calls[0])).toBe('rt-1');
    expect(parkCarried).toHaveBeenCalledTimes(1);
    expect(error.mock.calls.some((c) => String(c[0]).includes('could not be parked'))).toBe(true);
  });
});

describe('hasStoredSession - the recovery refresh of a wiped identity', () => {
  it('is sent at a cold start, where a process kill may have wiped the identity', async () => {
    const { hasStoredSession } = await freshAuth();
    fetchMock.mockResolvedValue(new Response('', { status: 401 }));
    expect(await hasStoredSession()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/auth/refresh');
  });

  it('is NOT sent where only a carried credential can exist and none is held (iOS)', async () => {
    // WKWebView keeps no cookie, so the stored credential is the only one there is: with none, the
    // server could only refuse - a request whose answer is known.
    const { hasStoredSession } = await freshAuth();
    onIos(null);
    expect(await hasStoredSession()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('IS sent there when a carried credential is held, carrying it', async () => {
    const { hasStoredSession } = await freshAuth();
    onIos('rt-1');
    fetchMock.mockResolvedValue(new Response('', { status: 401 }));
    expect(await hasStoredSession()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refreshHeaderOf(fetchMock.mock.calls[0])).toBe('rt-1');
  });

  it('IS sent where a cookie may carry the session (macOS, Linux, Android), even with no copy', async () => {
    const { hasStoredSession } = await freshAuth();
    fetchMock.mockResolvedValue(new Response('', { status: 401 }));
    expect(await hasStoredSession()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('is NOT sent once this process has signed out', async () => {
    const { clearAuth, hasStoredSession } = await freshAuth();
    fetchMock.mockResolvedValue(new Response('', { status: 200 }));
    await clearAuth('chosen');
    const sent = fetchMock.mock.calls.length; // the logout itself
    expect(await hasStoredSession()).toBe(false);
    expect(fetchMock.mock.calls.length).toBe(sent);
  });
});
