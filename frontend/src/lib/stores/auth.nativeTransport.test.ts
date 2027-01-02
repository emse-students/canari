import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The refresh credential on a runtime that cannot keep the cookie.
 *
 * Measured on production 2026-08-27: an iPhone presented `cookies=[]` on 120 consecutive refreshes,
 * while A1 (Android) kept its session across an `am force-stop` with a single `refresh 200`. The gap
 * is the cookie, so on those runtimes the credential is carried explicitly - and the two things that
 * make that safe are pinned here: it is SENT, and the rotated value is on DISK before the refresh
 * resolves. The second is not a detail. Rotation makes durability part of the protocol: a lost write
 * hands the next cold start a spent token, which the server reads as a replay once the new one is used and answers
 * by deleting the session row (WP-ANDROID-SESS-1).
 */

const usesBodyRefreshTransport = vi.fn(() => true);
const onlyCarriedCredentialCanExist = vi.fn(() => false);
const whyNoNativeRefreshToken = vi.fn<() => Promise<string>>(async () => 'never-written');
const readNativeRefreshToken = vi.fn<() => Promise<string | null>>(async () => 'stored-credential');

/** Records both the ORDER and the fact of the write, which is what these cases are really about. */
const events: string[] = [];
const writeNativeRefreshToken = vi.fn(async (token: string) => {
  events.push('write:' + token);
});

vi.mock('$lib/stores/nativeRefreshToken', async (orig) => ({
  NativeCredentialUnreadableError: (await orig<typeof import('$lib/stores/nativeRefreshToken')>())
    .NativeCredentialUnreadableError,
  REFRESH_HEADER: 'X-Canari-Refresh',
  usesBodyRefreshTransport: () => usesBodyRefreshTransport(),
  onlyCarriedCredentialCanExist: () => onlyCarriedCredentialCanExist(),
  readNativeRefreshToken: () => readNativeRefreshToken(),
  writeNativeRefreshToken: (t: string) => writeNativeRefreshToken(t),
  parkNativeRefreshTokenForRevocation: vi.fn(async () => null),
  whyNoNativeRefreshToken: () => whyNoNativeRefreshToken(),
}));

/** What `localStorage` names as signed in, as opposed to this tab's memory (`currentUserId`). */
const getSavedUserId = vi.fn<() => string | null>(() => 'user-1');

vi.mock('$lib/stores/user', () => ({
  currentUserId: () => 'user-1',
  getSavedUserId: () => getSavedUserId(),
  saveUserLocally: vi.fn(),
  clearUserLocally: vi.fn(),
}));

const { refresh, setToken, getToken, SessionExpiredError, setSessionExpiredHandler } =
  await import('$lib/stores/auth');
const { NativeCredentialUnreadableError } = await import('$lib/stores/nativeRefreshToken');

function jwtWith(exp: number): string {
  return 'h.' + btoa(JSON.stringify({ sub: 'user-1', exp })) + '.s';
}

/** A rotation response, optionally carrying the new credential the way the server now does. */
function rotation(withCredential: boolean): Response {
  const body: Record<string, string> = {
    access_token: jwtWith(Math.floor(Date.now() / 1000) + 3600),
  };
  if (withCredential) body.refresh_token = 'rotated-credential';
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

beforeEach(() => {
  events.length = 0;
  fetchMock.mockReset();
  writeNativeRefreshToken.mockClear();
  readNativeRefreshToken.mockClear();
  readNativeRefreshToken.mockResolvedValue('stored-credential');
  onlyCarriedCredentialCanExist.mockReturnValue(false);
  usesBodyRefreshTransport.mockReturnValue(true);
  getSavedUserId.mockReturnValue('user-1');
  vi.stubGlobal('fetch', fetchMock);
  // A live session whose access token has expired. Said explicitly because the auth store is a
  // MODULE and carries its state between cases: a 401 latches "this credential is dead" and every
  // later refresh is then answered from that fact without a request.
  setToken(jwtWith(Math.floor(Date.now() / 1000) - 10));
});

describe('the refresh credential a native runtime carries itself', () => {
  it('sends the stored credential in the header', async () => {
    fetchMock.mockImplementation(async () => {
      events.push('request');
      return rotation(true);
    });

    await expect(refresh()).resolves.toContain('.');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['X-Canari-Refresh']).toBe('stored-credential');
  });

  it('persists the ROTATED credential before the refresh resolves', async () => {
    fetchMock.mockImplementation(async () => {
      events.push('request');
      return rotation(true);
    });

    await refresh();

    // Order, not merely occurrence: returning first would let a caller act on a session whose only
    // durable credential is the one the server has just stopped accepting.
    expect(events).toEqual(['request', 'write:rotated-credential']);
  });

  // THE SERVER READS THE ACCESS TOKEN'S FIRST USE AS THE PROOF THE ROTATED CREDENTIAL WAS RECEIVED,
  // and stops answering the previous one from then on (docs/wiki/sessions.md). Handed out while the
  // write is still pending, a request could prove a receipt that a process death then undoes.
  it('hands the new access token to no caller until the rotated credential is on disk', async () => {
    let finishWrite: () => void = () => {};
    writeNativeRefreshToken.mockImplementationOnce(
      (token: string) =>
        new Promise<void>((resolve) => {
          events.push('write-start:' + token);
          finishWrite = () => {
            events.push('write-done');
            resolve();
          };
        })
    );
    const fresh = rotation(true);
    const freshToken = ((await fresh.clone().json()) as { access_token: string }).access_token;
    fetchMock.mockResolvedValue(fresh);

    const pending = refresh();
    await vi.waitFor(() => expect(events).toContain('write-start:rotated-credential'));
    // A caller arriving mid-write joins the refresh in flight instead of reading the token early.
    const caller = getToken().then((t) => {
      events.push('caller');
      return t;
    });
    await Promise.resolve();
    expect(events).not.toContain('caller');

    finishWrite();
    await expect(pending).resolves.toBe(freshToken);
    await expect(caller).resolves.toBe(freshToken);
    expect(events).toEqual(['write-start:rotated-credential', 'write-done', 'caller']);
  });

  it('does not touch the store on a runtime whose cookie works', async () => {
    usesBodyRefreshTransport.mockReturnValue(false);
    fetchMock.mockResolvedValue(rotation(true));

    await refresh();

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toBeUndefined();
    expect(writeNativeRefreshToken).not.toHaveBeenCalled();
    expect(readNativeRefreshToken).not.toHaveBeenCalled();
  });

  it('still asks when the store is EMPTY, because an HttpOnly cookie is invisible from here', async () => {
    // `tauri://` is the desktop origin too, where the cookie may work. Treating an empty store as
    // proof of no session would log those installs out on the very update that introduced the store.
    readNativeRefreshToken.mockResolvedValue(null);
    fetchMock.mockResolvedValue(rotation(true));

    await expect(refresh()).resolves.toContain('.');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toBeUndefined();
  });

  it('states the build that is asking, on EVERY platform and not just this one', async () => {
    // The server's refusal has two causes it cannot otherwise tell apart, and this parameter is the
    // discriminator: `apps/core-service/src/auth/auth.controller.ts` logs it as `client=`. Asserted
    // with the body transport OFF on purpose - the version is not transport-specific, and a refresh
    // that stops stating it makes that log line unreadable again with nothing failing anywhere.
    usesBodyRefreshTransport.mockReturnValue(false);
    fetchMock.mockResolvedValue(rotation(true));

    await refresh();

    const [url] = fetchMock.mock.calls[0] as [string];
    // Matched on the string rather than parsed: `coreUrl()` is relative in this environment, and a
    // URL constructor would fail on the shape rather than on the claim.
    expect(url).toMatch(/[?&]clientVersion=[^&\s]+/);
  });

  it('declares the receipt protocol on every refresh, so the server labels its lines by the build', async () => {
    // A label since 2026-12-06 (one rule judges every client): it is what tells a replay line from an
    // old build apart from one from this code, so a refresh that stops sending it blinds the reading.
    usesBodyRefreshTransport.mockReturnValue(false);
    fetchMock.mockResolvedValue(rotation(true));

    await refresh();

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toMatch(/[?&]receipt=1(&|$)/);
  });

  it('states that a signed-in user is held, so an empty cookie jar is not read as a visitor', async () => {
    usesBodyRefreshTransport.mockReturnValue(false);
    fetchMock.mockResolvedValue(rotation(true));

    await refresh();

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toMatch(/[?&]held=1(&|$)/);
  });

  /** The URL of one cookie-transport refresh, the access token expired again so one is sent. */
  async function refreshedUrl(): Promise<string> {
    usesBodyRefreshTransport.mockReturnValue(false);
    fetchMock.mockResolvedValueOnce(rotation(true));
    setToken(jwtWith(Math.floor(Date.now() / 1000) - 10));
    await refresh();
    return fetchMock.mock.calls.at(-1)![0];
  }

  it('states nothing when no user is saved', async () => {
    getSavedUserId.mockReturnValue(null);

    expect(await refreshedUrl()).not.toContain('held=');
  });

  it('stops stating it once another tab has signed out, this tab still naming the account', async () => {
    expect(await refreshedUrl()).toContain('&held=1');

    getSavedUserId.mockReturnValue(null);

    expect(await refreshedUrl()).not.toContain('held=');
  });

  it('states nothing for a saved passing-computer account', async () => {
    const { visitorAccountKey } = await import('$lib/stores/visitorSession');
    const mark = visitorAccountKey('visitor-1');
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === mark ? '1' : null),
      setItem: () => {},
      removeItem: () => {},
    });
    getSavedUserId.mockReturnValue('visitor-1');

    expect(await refreshedUrl()).not.toContain('held=');
    vi.unstubAllGlobals();
  });

  // THE LOST ANSWER (production, 2026-12-02 and 2026-12-05): iOS freezes the app with the rotation in
  // flight and the connection dies, so the server rotated and the answer never arrived. The client's
  // half of the protocol is to KEEP the credential it sent and present it again: the server answers
  // that previous token with the current one until the current one is proven received - and the
  // proof is the use of an access token this client never published.
  it('keeps the credential it sent when the rotation answer is lost, publishes nothing, and presents it again', async () => {
    fetchMock.mockImplementationOnce(async () => {
      events.push('request');
      throw new TypeError('Load failed');
    });

    const lost = refresh();
    await expect(lost).rejects.toBeDefined();
    await expect(lost).rejects.not.toBeInstanceOf(SessionExpiredError);
    expect(writeNativeRefreshToken).not.toHaveBeenCalled();

    // Hours later: the server answers the previous token from the grace with the CURRENT one.
    fetchMock.mockImplementation(async () => {
      events.push('request');
      return rotation(true);
    });
    await expect(refresh()).resolves.toContain('.');

    const headers = fetchMock.mock.calls.map(
      ([, init]) => (init?.headers as Record<string, string> | undefined)?.['X-Canari-Refresh']
    );
    expect(new Set(headers)).toEqual(new Set(['stored-credential']));
    expect(events.at(-1)).toBe('write:rotated-credential');
  });

  it('survives a server that sends no credential back, and does not pretend it stored one', async () => {
    // A server older than this transport. The rotation still happened, so this run is fine; the next
    // cold start would have only the cookie, which is worth a warning rather than a crash.
    fetchMock.mockResolvedValue(rotation(false));

    await expect(refresh()).resolves.toContain('.');
    expect(writeNativeRefreshToken).not.toHaveBeenCalled();
  });
});

describe('a refresh that carries no credential says why', () => {
  it('logs the recorded cause when the store is empty', async () => {
    readNativeRefreshToken.mockResolvedValue(null);
    whyNoNativeRefreshToken.mockResolvedValueOnce('lost');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    fetchMock.mockResolvedValue(rotation(true));

    await refresh();

    expect(log.mock.calls.some((c) => String(c[0]).includes('cause=lost'))).toBe(true);
    log.mockRestore();
  });

  it('logs read-failed and still fails the refresh when the store cannot be read', async () => {
    readNativeRefreshToken.mockRejectedValueOnce(new Error('disk gone'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(refresh()).rejects.toThrow('disk gone');

    expect(warn.mock.calls.some((c) => String(c[0]).includes('cause=read-failed'))).toBe(true);
    warn.mockRestore();
  });
});

// A RESUME OR PUSH-WAKE `getToken` ON AN IPHONE WHOSE STORE IS EMPTY (production, 2026-12-11: a 1.10.0
// build sent `x-canari-refresh=absent` at night). No cookie can exist there, so the request has a
// known answer and is not sent - whatever the caller, because `refresh()` is where all of them pass.
describe('a refresh where only a carried credential can exist and none is held', () => {
  beforeEach(() => {
    onlyCarriedCredentialCanExist.mockReturnValue(true);
    readNativeRefreshToken.mockResolvedValue(null);
  });

  it('sends nothing and ends as the 401 would have, naming the cause', async () => {
    whyNoNativeRefreshToken.mockResolvedValue('lost');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(refresh()).rejects.toBeInstanceOf(SessionExpiredError);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      warn.mock.calls.some(
        (c) => String(c[0]).includes('not sent') && String(c[0]).includes('cause=lost')
      )
    ).toBe(true);
    warn.mockRestore();
    whyNoNativeRefreshToken.mockResolvedValue('never-written');
  });

  it('answers a later caller from the latch: no request AND no second read of the store', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(getToken()).rejects.toBeInstanceOf(SessionExpiredError);
    expect(readNativeRefreshToken).toHaveBeenCalledTimes(1);
    await expect(getToken()).rejects.toBeInstanceOf(SessionExpiredError);
    // Deleting the latch makes the second call read the store again and fail this count.
    expect(readNativeRefreshToken).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.some((c) => String(c[0]).includes('refresh✗latched'))).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('reaches the registered session-expired handler for a saved user, as the 401 does', async () => {
    const handler = vi.fn();
    setSessionExpiredHandler(handler);
    try {
      await expect(refresh()).rejects.toBeInstanceOf(SessionExpiredError);
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      setSessionExpiredHandler(null);
    }
  });

  // THE EMPTY STORE IS FALSE EVIDENCE: an UNREADABLE file (iOS before the first unlock) is not a sign-out.
  it('reaches NO verdict, latches nothing and sends nothing when the store is unreadable', async () => {
    const handler = vi.fn();
    setSessionExpiredHandler(handler);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      readNativeRefreshToken.mockRejectedValueOnce(
        new NativeCredentialUnreadableError('read', 'PermissionDenied errno=1')
      );
      const err = await refresh().catch((e) => e);
      expect(err).toBeInstanceOf(NativeCredentialUnreadableError);
      expect(err).not.toBeInstanceOf(SessionExpiredError);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(handler).not.toHaveBeenCalled();
      expect(warn.mock.calls.some((c) => String(c[0]).includes('not readable now'))).toBe(true);

      // Read again later (the next resume), now unlocked: the credential is there and is sent.
      readNativeRefreshToken.mockResolvedValue('stored-credential');
      fetchMock.mockResolvedValue(rotation(true));
      await expect(refresh()).resolves.toContain('.');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      setSessionExpiredHandler(null);
      warn.mockRestore();
    }
  });

  it('still sends where a cookie may exist (the same empty store, no proof)', async () => {
    onlyCarriedCredentialCanExist.mockReturnValue(false);
    fetchMock.mockResolvedValue(rotation(true));

    await expect(refresh()).resolves.toContain('.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('still sends when a credential IS held', async () => {
    readNativeRefreshToken.mockResolvedValue('stored-credential');
    fetchMock.mockResolvedValue(rotation(true));

    await expect(refresh()).resolves.toContain('.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
