// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A SUSPENDED ACCOUNT IS AN ANSWER ABOUT THE ACCOUNT, NEVER ABOUT THE CREDENTIAL (design 2026-12-17).
 * The refresh's `403 ACCOUNT_SUSPENDED` must raise the screen, latch nothing, announce no expired
 * session and keep the stored identity; any OTHER 403 keeps its old meaning (a dead credential). A
 * request answered with the typed 403 raises the screen too and is returned unchanged.
 */

const currentUserId = vi.fn<() => string | null>(() => 'user-1');
const clearUserLocally = vi.fn(() => currentUserId.mockReturnValue(null));
vi.mock('$lib/stores/user', () => ({
  currentUserId: () => currentUserId(),
  getSavedUserId: () => currentUserId(),
  saveUserLocally: (user: { id: string }) => currentUserId.mockReturnValue(user.id),
  clearUserLocally: () => clearUserLocally(),
}));

const auth = await import('$lib/stores/auth');
const { AccountSuspendedError } = await import('$lib/stores/authErrors');
const store = await import('$lib/stores/accountSuspension');
const { apiFetch } = await import('$lib/utils/apiFetch');

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const SUSPENDED = {
  statusCode: 403,
  code: 'ACCOUNT_SUSPENDED',
  message: 'account suspended',
  suspendedAt: '2026-12-20T10:00:00.000Z',
  reason: 'repeated harassment',
};

const liveToken = () => {
  const claims = btoa(JSON.stringify({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 3600 }));
  return `h.${claims}.s`;
};

const fetchMock = vi.fn<(...args: unknown[]) => Promise<Response>>();
const refreshCalls = () =>
  fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/auth/refresh'));

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  currentUserId.mockReturnValue('user-1');
  clearUserLocally.mockClear();
  store.clearAccountSuspension();
  auth.setToken(liveToken());
});

describe('a refresh refused as ACCOUNT_SUSPENDED', () => {
  it('raises the screen with its details and judges nothing about the credential', async () => {
    const expired = vi.fn();
    auth.setSessionExpiredHandler(expired);
    fetchMock.mockResolvedValue(json(403, SUSPENDED));

    const err = await auth.refresh().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AccountSuspendedError);
    expect(err).not.toBeInstanceOf(auth.SessionExpiredError);
    expect(store.getAccountSuspension()).toEqual({
      suspendedAt: SUSPENDED.suspendedAt,
      reason: SUSPENDED.reason,
    });
    expect(auth.isRefreshCredentialProvenDead()).toBe(false);
    expect(expired).not.toHaveBeenCalled();
    expect(clearUserLocally).not.toHaveBeenCalled();
    expect(currentUserId()).toBe('user-1');
  });

  it('asks again the next time (nothing latched), and a live answer lifts the screen', async () => {
    fetchMock.mockResolvedValueOnce(json(403, SUSPENDED));
    await auth.refresh().catch(() => undefined);
    fetchMock.mockResolvedValueOnce(json(200, { access_token: liveToken() }));

    await expect(auth.refresh()).resolves.toMatch(/^h\./);

    expect(refreshCalls()).toHaveLength(2);
    expect(store.getAccountSuspension()).toBeNull();
  });

  it('keeps a plain 403 (no code) as the dead credential it always was', async () => {
    fetchMock.mockResolvedValue(json(403, { statusCode: 403, message: 'Forbidden' }));

    await expect(auth.refresh()).rejects.toBeInstanceOf(auth.SessionExpiredError);

    expect(store.getAccountSuspension()).toBeNull();
    expect(auth.isRefreshCredentialProvenDead()).toBe(true);
  });
});

describe('apiFetch answered 403 ACCOUNT_SUSPENDED by the edge', () => {
  const TARGET = 'https://example.test/api/social/feed';
  const EDGE = { statusCode: 403, code: 'ACCOUNT_SUSPENDED', message: 'account suspended' };

  it('raises the screen from the shared seam, throws the typed error, and signs nobody out', async () => {
    fetchMock.mockImplementation(async (url) =>
      String(url).includes('/api/auth/refresh') ? json(403, SUSPENDED) : json(403, EDGE)
    );

    const failures = await Promise.all(
      [1, 2, 3].map(() => apiFetch(TARGET).catch((e: unknown) => e))
    );

    for (const f of failures) expect(f).toBeInstanceOf(AccountSuspendedError);
    expect(store.getAccountSuspension()).not.toBeNull();
    expect(auth.isRefreshCredentialProvenDead()).toBe(false);
    expect(clearUserLocally).not.toHaveBeenCalled();
  });

  it('leaves any other 403 alone: no screen, no refresh', async () => {
    fetchMock.mockResolvedValue(json(403, { statusCode: 403, message: 'Forbidden' }));

    const answer = await apiFetch(TARGET);

    expect(answer.status).toBe(403);
    expect(store.getAccountSuspension()).toBeNull();
    expect(refreshCalls()).toHaveLength(0);
  });

  it('leaves a 403 with no JSON body alone', async () => {
    fetchMock.mockResolvedValue(new Response('<html>blocked</html>', { status: 403 }));

    const answer = await apiFetch(TARGET);

    expect(answer.status).toBe(403);
    expect(store.getAccountSuspension()).toBeNull();
  });
});
