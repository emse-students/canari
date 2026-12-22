// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A sign-out the server never answered keeps the refresh credential, in the protected store file,
 * until a status answers its revocation (owner, 2026-12-21; docs/wiki/account-restore.md). The file
 * is faked as ONE stateful object so the cases read the outcome on "disk", not the calls.
 *
 * Each case imports a FRESH `auth` module: a sign-out is permanent for the module's process.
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

/** The credential file: the live credential and the revocations still owed. */
const disk = { live: null as string | null, pending: [] as string[], reads: 0 };

vi.mock('$lib/stores/nativeRefreshToken', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/nativeRefreshToken')>()),
  usesBodyRefreshTransport: () => true,
  onlyCarriedCredentialCanExist: () => true,
  readNativeRefreshToken: async () => disk.live,
  parkNativeRefreshTokenForRevocation: async () => {
    const t = disk.live;
    if (t === null) return null;
    disk.pending.push(t);
    disk.live = null;
    return t;
  },
  readPendingRevocations: async () => {
    disk.reads++;
    return [...disk.pending];
  },
  settlePendingRevocation: async (t: string) => {
    disk.pending = disk.pending.filter((x) => x !== t);
  },
}));

/** The gateway's own answer: JSON, in Nest's envelope. */
const gatewayAnswer = (status: number) =>
  new Response(JSON.stringify({ statusCode: status, message: 'x' }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
/** The edge's page (nginx, CDN, WAF): HTML. */
const edgeAnswer = (status: number) =>
  new Response('<html>blocked</html>', { status, headers: { 'Content-Type': 'text/html' } });

const fetchMock = vi.fn<(...args: unknown[]) => Promise<Response>>();

const freshAuth = async () => {
  vi.resetModules();
  return import('$lib/stores/auth');
};

const headerOf = (call: unknown[]): string | null =>
  ((call[1] as RequestInit).headers as Record<string, string> | undefined)?.['X-Canari-Refresh'] ??
  null;

beforeEach(() => {
  disk.live = 'rt-1';
  disk.pending = [];
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('a sign-out whose revocation is answered', () => {
  it('erases the credential from the file when the server answers 200', async () => {
    const { clearAuth } = await freshAuth();
    fetchMock.mockResolvedValue(gatewayAnswer(200));
    await clearAuth('chosen');
    expect(headerOf(fetchMock.mock.calls[0])).toBe('rt-1');
    expect({ live: disk.live, pending: disk.pending }).toEqual({ live: null, pending: [] });
  });

  it.each([401, 403])('erases it on a gateway-origin %i: the server answered', async (status) => {
    const { clearAuth } = await freshAuth();
    fetchMock.mockResolvedValue(gatewayAnswer(status));
    await clearAuth('chosen');
    expect(disk.pending).toEqual([]);
  });

  it.each([
    ['an edge-origin 403 (a ban page)', () => edgeAnswer(403)],
    ['an edge-origin 401', () => edgeAnswer(401)],
    ['a 502 from the proxy', () => edgeAnswer(502)],
    ['a 200 HTML page (captive portal, SPA fallback)', () => edgeAnswer(200)],
    ['a gateway-origin 404 (no such route)', () => gatewayAnswer(404)],
    ['a gateway-origin 500', () => gatewayAnswer(500)],
    ['a gateway-origin 503', () => gatewayAnswer(503)],
  ])('KEEPS it on %s: no verdict of the server', async (_n, make) => {
    const { clearAuth } = await freshAuth();
    fetchMock.mockResolvedValue(make());
    await clearAuth('chosen');
    expect(disk.pending).toEqual(['rt-1']);
  });
});

describe('the retry is armed once per process', () => {
  it('reads the pending revocations once when started twice', async () => {
    disk.pending = ['rt-1'];
    disk.live = null;
    disk.reads = 0;
    const { startPendingRevocationRetry } = await freshAuth();
    fetchMock.mockResolvedValue(gatewayAnswer(200));
    startPendingRevocationRetry();
    startPendingRevocationRetry();
    await vi.waitFor(() => expect(disk.pending).toEqual([]));
    expect(disk.reads).toBe(1);
  });
});

describe('a sign-out the server never answered', () => {
  it('keeps the credential on disk when the request fails at the transport', async () => {
    const { clearAuth } = await freshAuth();
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await clearAuth('chosen');
    expect(disk.live).toBeNull();
    expect(disk.pending).toEqual(['rt-1']);
  });

  it('retries it at the next start, presenting ONLY the parked credential, then erases it', async () => {
    const first = await freshAuth();
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await first.clearAuth('chosen');
    // A new sign-in on the device in between: its own live credential, never confused with the parked one.
    disk.live = 'rt-2';

    const next = await freshAuth();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(gatewayAnswer(200));
    await next.retryPendingRevocations('start');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(headerOf(fetchMock.mock.calls[0])).toBe('rt-1');
    expect({ live: disk.live, pending: disk.pending }).toEqual({ live: 'rt-2', pending: [] });
  });

  it('keeps it through a retry that still gets no answer, and does not loop', async () => {
    disk.pending = ['rt-1', 'rt-0'];
    disk.live = null;
    const { retryPendingRevocations } = await freshAuth();
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await retryPendingRevocations('online');
    expect(fetchMock).toHaveBeenCalledTimes(1); // the pass ends at the first silence
    expect(disk.pending).toEqual(['rt-1', 'rt-0']);
  });

  it('erases an owed revocation the server answers with a status on retry', async () => {
    disk.pending = ['rt-1'];
    disk.live = null;
    const { retryPendingRevocations } = await freshAuth();
    fetchMock.mockResolvedValue(gatewayAnswer(401));
    await retryPendingRevocations('start');
    expect(disk.pending).toEqual([]);
  });

  it('keeps it on a retry answered by the edge or a 502', async () => {
    disk.pending = ['rt-1'];
    disk.live = null;
    const { retryPendingRevocations } = await freshAuth();
    fetchMock.mockResolvedValueOnce(edgeAnswer(403));
    await retryPendingRevocations('start');
    fetchMock.mockResolvedValueOnce(edgeAnswer(502));
    await retryPendingRevocations('online');
    expect(disk.pending).toEqual(['rt-1']);
  });

  it('says nothing and sends nothing when no revocation is owed', async () => {
    disk.pending = [];
    disk.live = null;
    const { retryPendingRevocations } = await freshAuth();
    await retryPendingRevocations('start');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
