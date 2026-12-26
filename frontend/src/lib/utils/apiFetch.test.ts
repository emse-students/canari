// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RefreshFailedError,
  SessionExpiredError,
  SignOutInProgressError,
  setToken,
} from '$lib/stores/auth';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { apiFetch, RelativeApiUrlError, releaseParkedApiRequests } from '$lib/utils/apiFetch';
import { isTransportFailure, TransportFailureError } from '$lib/utils/transportFailure';

/**
 * What `apiFetch` does when it cannot get a token: it sends NOTHING, and rethrows what the refresh
 * threw as it came. A `SessionExpiredError` means the server ANSWERED that the session is dead -
 * retrying anonymously turns "you are logged out" into "there is nothing here", which is exactly the
 * empty feed Android showed on a revoked session (WP-ANDROID-SESS-1). A transport failure means the
 * request would go into the same dead link; it used to be sent anyway, unauthenticated, one warn line
 * per request (docs/wiki/frontend/offline-and-weak-network.md).
 *
 * Nothing is mocked but the network: the token really is fetched through the auth store, so the
 * test exercises the seam that broke rather than a stand-in for it.
 */

const TARGET = 'https://example.test/api/social/feed';

/** Routed network: the refresh endpoint answers `refreshStatus`, everything else answers 200. */
let refreshStatus = 200;
let targetStatus = 200;
const fetchMock = vi.fn(async (url: string) => {
  if (String(url).includes('/api/auth/refresh')) {
    if (refreshStatus === 0) throw new TypeError('Failed to fetch');
    if (refreshStatus !== 200)
      return new Response(JSON.stringify({ statusCode: refreshStatus, message: 'refused' }), {
        status: refreshStatus,
        headers: { 'content-type': 'application/json' },
      });
    const claims = btoa(
      JSON.stringify({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 3600 })
    );
    return new Response(JSON.stringify({ access_token: `h.${claims}.s` }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return new Response('{}', { status: targetStatus });
});

const callsTo = (needle: string) =>
  fetchMock.mock.calls.filter(([u]) => String(u).includes(needle));

/**
 * An access token that is already past its expiry: `getToken` drops it and goes to the refresh,
 * which is the seam every case below is about.
 */
function staleAccessToken(): string {
  const claims = btoa(JSON.stringify({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) - 10 }));
  return `h.${claims}.s`;
}

/**
 * A token `getToken` will hand straight back, so the ONLY refresh in the run is the one the 401
 * branch performs.
 *
 * The second group needs this to be measuring what it claims. With a stale token, `getToken`
 * refreshes first and a failure there is caught by the other seam entirely - the request then
 * reaches the 401 branch by a road that makes a green result mean two things at once.
 */
function freshAccessToken(): string {
  const claims = btoa(JSON.stringify({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 3600 }));
  return `h.${claims}.s`;
}

beforeEach(() => {
  fetchMock.mockClear();
  targetStatus = 200;
  vi.stubGlobal('fetch', fetchMock);
  // Each case describes the same starting point and must say so, because the auth store is a
  // MODULE and carries its state between them: a 401 latches "this refresh credential is dead" and
  // every later refresh is then answered from that fact without a request. Handing it a token that
  // is stale but real restores exactly the state these tests mean - a live session whose access
  // token has expired - instead of inheriting the previous case's verdict.
  setToken(staleAccessToken());
});

describe('apiFetch when no token can be obtained', () => {
  it('rethrows a dead session instead of issuing an anonymous request', async () => {
    refreshStatus = 401;

    await expect(apiFetch(TARGET)).rejects.toBeInstanceOf(SessionExpiredError);
    expect(callsTo('/api/social/feed')).toHaveLength(0);
  });

  it('sends nothing when the token failed for a transport reason, and says so by type', async () => {
    // The Mi 9T's offline cold start (2026-10-15): 23 requests went out with no token into the link
    // the refresh had just failed on. The request is not sent; the caller holds the typed failure.
    refreshStatus = 0;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const err = await apiFetch(TARGET).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(TransportFailureError);
    expect(isTransportFailure(err)).toBe(true);
    expect(callsTo('/api/social/feed')).toHaveLength(0);
    expect(warn.mock.calls.map(([m]) => String(m)).some((m) => m.includes('without auth'))).toBe(
      false
    );
    warn.mockRestore();
  });

  it('sends nothing when the refresh was answered with a refusal, and rethrows it as itself', async () => {
    refreshStatus = 502;

    const err = await apiFetch(TARGET).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RefreshFailedError);
    expect(callsTo('/api/social/feed')).toHaveLength(0);
  });
});

/**
 * ONE refresh per no-network spell: the first is sent and its outcome is the proof, every later
 * caller of the spell is answered from it, and the reconnect ends the spell. `navigator.onLine` is
 * driven through the store's own `offline` / `online` listeners.
 */
describe('apiFetch while the browser reports no network', () => {
  const goOffline = () => {
    connectivity.browserReportsNoNetwork(); // installs the window listeners
    window.dispatchEvent(new Event('offline'));
  };
  const goOnline = () => window.dispatchEvent(new Event('online'));

  it('sends ONE refresh for the spell, answers every later caller from its failure, and sends again after the online event', async () => {
    refreshStatus = 0;
    goOffline();
    try {
      const errors = [];
      for (let i = 0; i < 5; i++) errors.push(await apiFetch(TARGET).catch((e: unknown) => e));

      for (const e of errors) expect(e).toBeInstanceOf(TransportFailureError);
      expect(callsTo('/api/auth/refresh')).toHaveLength(1);
      expect(callsTo('/api/social/feed')).toHaveLength(0);

      refreshStatus = 200;
      goOnline();
      await expect(apiFetch(TARGET)).resolves.toHaveProperty('status', 200);
      expect(callsTo('/api/auth/refresh')).toHaveLength(2);
    } finally {
      goOnline();
    }
  });

  it('sends ONE refresh while the app is OFF screen and the OS cuts it, though the browser says online, and sends again at the foreground', async () => {
    // Owner's Android log, 2026-12-09: an off-screen cold start sent 37 refreshes in 40 s, one per
    // caller, each cut by the suspension; `navigator.onLine` was true, so the no-network gate was blind.
    const edge = (foreground: boolean) => {
      (window as unknown as Record<string, unknown>).__canariForeground = foreground;
      window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground } }));
    };
    connectivity.browserReportsNoNetwork(); // installs the listeners
    window.dispatchEvent(new Event('online'));
    refreshStatus = 200;
    await apiFetch(TARGET); // installs the suspension listener on a screen that answered
    setToken(staleAccessToken());
    fetchMock.mockClear();
    refreshStatus = 0;
    edge(false);
    try {
      const errors = [];
      for (let i = 0; i < 5; i++) errors.push(await apiFetch(TARGET).catch((e: unknown) => e));

      for (const e of errors) expect(e).toBeInstanceOf(TransportFailureError);
      expect(callsTo('/api/auth/refresh')).toHaveLength(1);

      refreshStatus = 200;
      edge(true);
      await expect(apiFetch(TARGET)).resolves.toHaveProperty('status', 200);
      expect(callsTo('/api/auth/refresh')).toHaveLength(2);
    } finally {
      edge(true);
    }
  });

  it('does not retry a GET whose deadline the suspension cut: it is replayed ONCE at the foreground', async () => {
    // 1.9.2 log, 2026-12-09: five GETs sent on screen, the app left, each expired at 20 s and was
    // retried into the same freeze; the answers all came in one burst at the return.
    const edge = (foreground: boolean) => {
      (window as unknown as Record<string, unknown>).__canariForeground = foreground;
      window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground } }));
    };
    refreshStatus = 200;
    await apiFetch(TARGET); // installs the suspension listener on a screen that answered
    fetchMock.mockClear();
    // The first target request hangs until its own deadline aborts it.
    fetchMock.mockImplementationOnce(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('x', 'AbortError'))
          );
        })
    );
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.useFakeTimers();
    const pending = apiFetch(TARGET, { deadlineMs: 30 });
    edge(false);
    try {
      await vi.advanceTimersByTimeAsync(450); // past the 250 ms floor of the stall retry

      // Expired while hidden: no second request yet.
      expect(callsTo('/api/social/feed')).toHaveLength(1);
      edge(true);
      await expect(pending).resolves.toHaveProperty('status', 200);
      expect(callsTo('/api/social/feed')).toHaveLength(2);
    } finally {
      edge(true);
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it('re-sends a GET stuck in the resume window ONCE per logical request: no deadline retry after it', async () => {
    const edge = (foreground: boolean) => {
      (window as unknown as Record<string, unknown>).__canariForeground = foreground;
      window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground } }));
    };
    refreshStatus = 200;
    await apiFetch(TARGET); // installs the suspension listener on a screen that answered
    setToken(freshAccessToken());
    fetchMock.mockClear();
    const routed = fetchMock.getMockImplementation();
    // Every attempt at the feed hangs until aborted; the resume window is open (back from a pause).
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (!String(url).includes('/api/social/feed')) return Promise.resolve(new Response('{}'));
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(init.signal?.reason ?? new DOMException('x', 'AbortError'))
        );
      });
    });
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      edge(false);
      edge(true);
      const stuck = apiFetch(TARGET).catch((e: unknown) => e);
      await apiFetch('https://example.test/api/social/other'); // a LATER request answers
      await vi.advanceTimersByTimeAsync(0);
      expect(callsTo('/api/social/feed')).toHaveLength(2); // the original and its ONE re-send
      await vi.advanceTimersByTimeAsync(25_000); // the re-send hits its own deadline
      const err = await stuck;
      expect(err).toMatchObject({ name: 'RequestDeadlineError' });
      await vi.advanceTimersByTimeAsync(5_000);
      // No third attempt from the deadline retry: one re-send per logical request.
      expect(callsTo('/api/social/feed')).toHaveLength(2);
      expect(warn.mock.calls.join('\n')).toContain('already re-sent once');
    } finally {
      warn.mockRestore();
      if (routed) fetchMock.mockImplementation(routed);
      vi.useRealTimers();
      edge(true);
    }
  });

  it('releases a GET parked for the foreground when the session ends, and replays nothing', async () => {
    const edge = (foreground: boolean) => {
      (window as unknown as Record<string, unknown>).__canariForeground = foreground;
      window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground } }));
    };
    refreshStatus = 200;
    await apiFetch(TARGET); // installs the suspension listener on a screen that answered
    fetchMock.mockClear();
    fetchMock.mockImplementationOnce(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('x', 'AbortError'))
          );
        })
    );
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.useFakeTimers();
    const pending = apiFetch(TARGET, { deadlineMs: 30 });
    const settled = pending.then(
      () => 'resolved',
      (e: unknown) => (e instanceof SignOutInProgressError ? 'signed-out' : 'other')
    );
    edge(false);
    try {
      await vi.advanceTimersByTimeAsync(450);
      releaseParkedApiRequests();
      await expect(settled).resolves.toBe('signed-out');
      edge(true);
      await vi.advanceTimersByTimeAsync(10);
      // The foreground edge replays nothing for a session that is gone.
      expect(callsTo('/api/social/feed')).toHaveLength(1);
    } finally {
      edge(true);
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it('recovers from a STALE false: the spell refresh is sent, answered, and ends the spell', async () => {
    // WebKitGTK behind a full-tunnel VPN, or a WebView that missed `online` while suspended: the
    // browser says no network while the server is right there. Refusing on the flag alone would lock
    // a signed-in user out, since no token means no request and nothing would ever answer.
    refreshStatus = 200;
    goOffline();
    try {
      const res = await apiFetch(TARGET);

      expect(res.status).toBe(200);
      expect(callsTo('/api/auth/refresh')).toHaveLength(1);
      const [, init] = callsTo('/api/social/feed')[0] as unknown as [string, RequestInit];
      expect((init.headers as Record<string, string>).Authorization).toMatch(/^Bearer h\./);
      // The answer proved the server reachable: the store no longer believes the browser.
      expect(connectivity.browserReportsNoNetwork()).toBe(false);
    } finally {
      goOnline();
    }
  });

  it("a STALE false that outlives a server outage is ended by the app's own probe, with no online event (cold-start item d)", async () => {
    // The spell's refresh failed while the server was down; the server is back, the browser still
    // says "no network" and fires nothing. A refused caller asks for ONE probe: its answer is the proof.
    const probe = vi.fn(async () => {
      connectivity.notifyServerReachable();
      return true;
    });
    connectivity.setReachabilityProbe(probe);
    refreshStatus = 0;
    goOffline();
    try {
      await apiFetch(TARGET).catch(() => {}); // the spell's own refresh: no answer
      expect(callsTo('/api/auth/refresh')).toHaveLength(1);
      refreshStatus = 200; // the server is back; NO online event follows
      // Refused on the browser's word, which asks the probe; the probe's answer ends the spell.
      await apiFetch(TARGET).catch(() => {});
      await vi.waitFor(() => expect(probe).toHaveBeenCalled());
      await vi.waitFor(() => expect(connectivity.browserReportsNoNetwork()).toBe(false));

      await expect(apiFetch(TARGET)).resolves.toHaveProperty('status', 200);
      expect(callsTo('/api/auth/refresh')).toHaveLength(2);
    } finally {
      connectivity.setReachabilityProbe(null);
      goOnline();
    }
  });

  it('sends the Bearer token once the refresh succeeds', async () => {
    refreshStatus = 200;

    await apiFetch(TARGET);
    const [, init] = callsTo('/api/social/feed')[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toMatch(/^Bearer h\./);
  });
});

/**
 * WHAT A 401 ON THE REQUEST ITSELF LEAVES A CALLER HOLDING.
 *
 * This branch had no test, and it flattened three outcomes into one untyped French sentence:
 * `throw new Error('Session expirée - veuillez vous reconnecter.')` for a dead cookie, for a 502
 * while a container restarted mid-deploy, and for a transport failure that reached nobody.
 * `_doRefresh` is written with some care to keep those apart - only 401/403 prove the cookie dead -
 * and this frame destroyed that one line later. A caller could then tell "you are logged out" from
 * "come back in ten seconds" only by reading the sentence, which is the distinction-in-prose this
 * repository forbids: every logout path tests `instanceof SessionExpiredError` and saw nothing.
 */
describe('apiFetch when the request itself is answered 401', () => {
  beforeEach(() => {
    // Overrides the outer stale token: see `freshAccessToken`. It must run AFTER the outer hook,
    // which is what clears the auth store's "this credential is proven dead" latch between cases.
    setToken(freshAccessToken());
  });

  it('throws SessionExpiredError when the refresh cookie is dead', async () => {
    targetStatus = 401;
    refreshStatus = 401;

    // The request went out authenticated, so the 401 is the SERVER's verdict and not a missing
    // header - which is the situation this branch exists for.
    expect(callsTo('/api/auth/refresh')).toHaveLength(0);

    await expect(apiFetch(TARGET)).rejects.toBeInstanceOf(SessionExpiredError);
  });

  it('rethrows a transient refresh refusal AS ITSELF, so a deploy is not read as a logout', async () => {
    targetStatus = 401;
    refreshStatus = 502;

    const err = await apiFetch(TARGET).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RefreshFailedError);
    expect(err).not.toBeInstanceOf(SessionExpiredError);
    expect((err as RefreshFailedError).status).toBe(502);
  });

  it('rethrows a transport failure as itself rather than as an expired session', async () => {
    targetStatus = 401;
    refreshStatus = 0;

    const err = await apiFetch(TARGET).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TypeError);
    expect(err).not.toBeInstanceOf(SessionExpiredError);
  });

  it('throws SessionExpiredError when a freshly minted token is refused too', async () => {
    // The refresh SUCCEEDED and the retry was answered 401 anyway. Nothing but the session being
    // over explains that, and the logout paths have to be able to see it.
    targetStatus = 401;
    refreshStatus = 200;

    await expect(apiFetch(TARGET)).rejects.toBeInstanceOf(SessionExpiredError);
    expect(callsTo('/api/social/feed')).toHaveLength(2);
  });
});

describe('apiFetch onAuthorization - whose request the server answered', () => {
  it('reports the bearer of the attempt whose response is returned', async () => {
    const fresh = freshAccessToken();
    setToken(fresh);
    const seen: string[] = [];
    await apiFetch(TARGET, { onAuthorization: (t) => seen.push(t) });
    expect(seen).toEqual([fresh]);
  });

  it('reports the REFRESHED bearer after a 401 retry, last', async () => {
    const fresh = freshAccessToken();
    setToken(fresh);
    refreshStatus = 200;
    let targetCalls = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      if (!String(url).includes('/api/auth/refresh')) {
        targetCalls++;
        return new Response('{}', { status: targetCalls === 1 ? 401 : 200 });
      }
      // A refreshed token that differs from the first one by more than its second of issue.
      const claims = btoa(
        JSON.stringify({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 7200 })
      );
      return new Response(JSON.stringify({ access_token: `h.${claims}.refreshed` }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const seen: string[] = [];
    const res = await apiFetch(TARGET, { onAuthorization: (t) => seen.push(t) });
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(fresh);
    expect(seen[1]).toMatch(/\.refreshed$/);
  });
});

describe('apiFetch refuses a relative url', () => {
  it('throws a typed error and sends nothing, so a native app never calls its own asset server', async () => {
    // On Android (`http://tauri.localhost`) and iOS (`tauri://localhost`) `/api/...` resolves
    // against the app shell, which answers 200: the reaction push never reached the API.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    setToken(freshAccessToken());

    const err = await apiFetch('/api/mls/notify-reaction', { method: 'POST' }).catch(
      (e: unknown) => e
    );

    expect(err).toBeInstanceOf(RelativeApiUrlError);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(error.mock.calls.some(([m]) => String(m).includes('/api/mls/notify-reaction'))).toBe(
      true
    );
    error.mockRestore();
  });
});

/**
 * A REFERENT'S READING LEAVES NO LINE IN THE LOG RING (docs/wiki/vss-referents-space.md, "The
 * screens"): the ring keeps `console.log` and above, and a VSS request line, even redacted, would date
 * a reading. Debug never enters it, and even there the ids are gone.
 */
describe("apiFetch on the reporting scheme's routes", () => {
  it('says their request lines at debug only, without a dossier or an account', async () => {
    setToken(freshAccessToken());
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const dossier = 'ab'.repeat(32);

    await apiFetch(`https://example.test/api/vss/dossiers/${dossier}/names/user-42`);

    const said = (spy: typeof log) => spy.mock.calls.map(([m]) => String(m));
    expect(said(log).filter((m) => m.includes('[API]'))).toEqual([]);
    const lines = said(debug).filter((m) => m.includes('[API]'));
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).toContain('/api/vss/dossiers/:id/names/:id');
      expect(line).not.toContain('user-42');
      expect(line).not.toContain(dossier.slice(0, 8));
    }
    log.mockRestore();
    debug.mockRestore();
  });
});
