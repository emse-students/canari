// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * NO REFERENT'S READING IN THE LOG RING, ON ANY BRANCH (docs/wiki/vss-referents-space.md, "The
 * screens"). The ring keeps log, info, warn and error, outside the key store, in the log a member
 * exports; so for the two routes that tie a dossier to an account - the signer's name under
 * `/api/vss/` and the device key lookup - no line at those levels and no thrown message may carry the
 * dossier, the account or the device, whatever failed. Every branch that turns a request URL into
 * text is run here against both, and `requestPath.ts` is the one function they all go through.
 */

const auth = vi.hoisted(() => ({
  getToken: vi.fn(),
  refresh: vi.fn(),
  SessionExpiredError: class SessionExpiredError extends Error {},
  SignOutInProgressError: class SignOutInProgressError extends Error {},
}));
// The token is the test's: the store's own refresh path is not what this file is about.
vi.mock('$lib/stores/auth', () => ({
  getToken: () => auth.getToken(),
  refresh: () => auth.refresh(),
  SessionExpiredError: auth.SessionExpiredError,
  SignOutInProgressError: auth.SignOutInProgressError,
}));

const { SessionExpiredError } = auth;
const { IdentitySplitError } = await import('$lib/stores/tokenIdentity.svelte');
const { apiFetch } = await import('./apiFetch');
const { describeRequest } = await import('./renewOn401');
const { NotFromApiError } = await import('./apiJson');
const { loggedRequestPath, redactRequestText } = await import('./requestPath');
const { assertJsonLeafBudget } = await import('./jsonLeafBudget');
const { MlsDeliveryApi } = await import('$lib/mls-client/mlsDeliveryApi');

const DOSSIER = 'c0ffee11'.repeat(8);
const ACCOUNT = 'acct7f3a9b21';
const DEVICE = 'dev91b2c3d4';
const SECRETS = [DOSSIER, ACCOUNT, DEVICE].flatMap((id) => [id, id.slice(0, 8)]);
const ORIGIN = 'https://example.test';
const ROUTES = {
  names: `/api/vss/dossiers/${DOSSIER}/names/${ACCOUNT}`,
  keys: `/api/mls/devices/${ACCOUNT}/${DEVICE}/signature-keys`,
};

const json = (status: number) =>
  new Response('{}', { status, headers: { 'content-type': 'application/json' } });
const hanging = (_url: string, init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('x', 'AbortError')));
  });

/** The app comes on screen (`true`) or leaves it, as the native shell says it. */
const edge = (foreground: boolean) => {
  (window as unknown as Record<string, unknown>).__canariForeground = foreground;
  window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground } }));
};

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json(200));
let said: string[] = [];

beforeEach(() => {
  edge(true);
  said = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => json(200));
  vi.stubGlobal('fetch', fetchMock);
  auth.getToken.mockReset().mockResolvedValue('token-1');
  auth.refresh.mockReset().mockResolvedValue('token-2');
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      said.push(args.map(String).join(' '));
    });
  }
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/**
 * Runs `run`, then asserts nothing said at log level or above, nor `thrown`, names an id. `silent`:
 * an ordinary branch (no defect, no refusal) says nothing of the route there at all, not even
 * redacted - a line would date the reading.
 */
async function namesNobody(run: () => Promise<unknown>, silent = false): Promise<void> {
  const thrown = await run().then(
    () => null,
    (e: unknown) => e
  );
  const texts = [...said];
  if (thrown instanceof Error) texts.push(thrown.message, String(thrown));
  for (const text of texts) for (const secret of SECRETS) expect(text).not.toContain(secret);
  if (silent) expect(said.filter((l) => /\/api\/vss\/|signature-keys/.test(l))).toEqual([]);
}

describe.each(Object.entries(ROUTES))('the %s route names nobody', (_name, path) => {
  const url = `${ORIGIN}${path}`;

  it('when it is answered', () => namesNobody(() => apiFetch(url), true));

  it('when it stalls, is retried, and stalls again', async () => {
    fetchMock.mockImplementation(hanging);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.useFakeTimers();
    await namesNobody(async () => {
      const pending = apiFetch(url, { deadlineMs: 30 });
      pending.catch(() => {});
      await vi.advanceTimersByTimeAsync(1_000);
      return pending;
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('when the app suspension cuts it', async () => {
    await apiFetch(`${ORIGIN}/api/social/feed`); // installs the suspension listener
    said = [];
    fetchMock.mockImplementationOnce(hanging);
    vi.useFakeTimers();
    try {
      await namesNobody(async () => {
        const pending = apiFetch(url, { deadlineMs: 30 });
        edge(false);
        await vi.advanceTimersByTimeAsync(450);
        edge(true);
        return pending;
      }, true);
    } finally {
      edge(true);
    }
  });

  it('when something not the API answers it 2xx', async () => {
    fetchMock.mockImplementation(
      async () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } })
    );
    await namesNobody(() => apiFetch(url));
  });

  it('when it is relative', () => namesNobody(() => apiFetch(path)));

  it('when it is answered 401 and sent again with a renewed token', async () => {
    fetchMock.mockImplementationOnce(async () => json(401));
    await namesNobody(() => apiFetch(url), true);
    expect(auth.refresh).toHaveBeenCalledTimes(1);
  });

  it('when the renewed token is refused too', async () => {
    fetchMock.mockImplementation(async () => json(401));
    await namesNobody(() => apiFetch(url));
  });

  it('when the session is over', async () => {
    auth.getToken.mockRejectedValue(new SessionExpiredError());
    await namesNobody(() => apiFetch(url));
  });

  it('when the token names another account', async () => {
    auth.getToken.mockRejectedValue(new IdentitySplitError({ tokenSub: 'a', localId: 'b' }));
    await namesNobody(() => apiFetch(url));
  });

  it('in the 401 renewal, a not-the-API answer, and any text quoting it', () => {
    const texts = [
      describeRequest(url, { method: 'GET' }),
      new NotFromApiError(`GET ${url}`, 200, 'text/html').message,
      new NotFromApiError(`GET ${url}`, 200, 'text/html').where,
      redactRequestText(`TypeError: Failed to fetch ${url}?x=1 (offline)`),
      // Punctuation touching the url is a sentence's, not the url's.
      redactRequestText(`TypeError: Failed to fetch (${url})`),
      redactRequestText(`GET ${path}: boom`),
      redactRequestText(`it failed at ${url}.`),
      redactRequestText(`"${path}", then [${url}];`),
      redactRequestText(`<${url}> and {${path}}`),
      redactRequestText(`\u00ab ${path}\u00bb, \u201c${url}\u201d, \u2018${path}\u2019`),
    ];
    for (const text of texts) for (const secret of SECRETS) expect(text).not.toContain(secret);
    expect(redactRequestText(`(${path}): boom`)).toMatch(/^\(\/api\/[^)]*\): boom$/);
  });

  it('in a body refused for its JSON leaves', () => {
    const body = JSON.stringify({ entries: Array.from({ length: 1_000 }, (_, i) => i) });
    let thrown: unknown = null;
    try {
      assertJsonLeafBudget('POST', url, body);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(Error);
    const texts = [...said, (thrown as Error).message, (thrown as { endpoint: string }).endpoint];
    for (const text of texts) for (const secret of SECRETS) expect(text).not.toContain(secret);
  });
});

describe('the MLS key lookup, through its own code', () => {
  it('names nobody in the detail of a failure that quoted its url', async () => {
    const api = new MlsDeliveryApi({
      environment: testServiceEnvironment(),
      historyUrl: ORIGIN,
      getToken: async () => 'token',
      fetchImpl: vi.fn(async (input: RequestInfo | URL) => {
        throw new TypeError(`Failed to fetch (${String(input)})`);
      }) as unknown as typeof fetch,
    });
    const answer = await api.fetchDeviceSignatureKeys(ACCOUNT, DEVICE);
    expect(answer.kind).toBe('unanswered');
    const detail = (answer as { detail: string }).detail;
    expect(detail).toContain('signature-keys');
    for (const text of [detail, ...said]) {
      for (const secret of SECRETS) expect(text).not.toContain(secret);
    }
  });
});

describe('a spelling nginx still routes there', () => {
  it('is redacted too', () => {
    for (const spelled of [
      `//api/vss/dossiers/${DOSSIER}/names/${ACCOUNT}`,
      `/api//vss/dossiers/${DOSSIER}/names/${ACCOUNT}`,
      `/api/vss%2Fdossiers/${DOSSIER}/names/${ACCOUNT}`,
      `/api/mls/devices/${ACCOUNT}%2F${DEVICE}/x/signature-keys`,
    ]) {
      const logged = loggedRequestPath(spelled);
      for (const secret of SECRETS) expect(logged).not.toContain(secret);
    }
  });

  it('and every other path is named as it always was', () => {
    expect(loggedRequestPath(`${ORIGIN}/api/users/u1?full=1`)).toBe('/api/users/u1');
    expect(loggedRequestPath('/api/users//u1#x')).toBe('/api/users//u1#x');
    expect(loggedRequestPath('ws://h/api/users/u1')).toBe('ws://h/api/users/u1');
    expect(redactRequestText('GET /api/users/u1 had no response')).toBe(
      'GET /api/users/u1 had no response'
    );
  });
});
