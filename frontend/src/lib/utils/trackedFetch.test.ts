// @vitest-environment happy-dom
import { connectivity } from '$lib/stores/connectivity.svelte';
import { trackedFetch } from '$lib/utils/trackedFetch';
import { RequestDeadlineError } from '$lib/utils/requestDeadline';

/**
 * ONLY OUR API'S ANSWER PROVES THE SERVER IS THERE. Each edge page below is something a device meets
 * in front of the estate, and each used to clear `isOffline` and fire the reconnect listeners (the
 * outbox flush, the owed archive replays) on the say-so of something that is not the server.
 */
const html = (status: number, body: string) => () =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });

const EDGE_PAGES: Array<[string, () => Response]> = [
  ["a captive portal's 511", html(511, '<html>Network Authentication Required</html>')],
  ["the WAF's HTML 403", html(403, '<html><body>Access denied (Ban)</body></html>')],
  ["an edge's 5xx page", html(502, '<html><h1>502 Bad Gateway</h1></html>')],
];

describe('trackedFetch counts as answered only a response proven to come from our API', () => {
  beforeEach(() => connectivity.reset());

  it.each(EDGE_PAGES)('%s neither clears offline nor fires a reconnect', async (_name, page) => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    connectivity.notifyServerUnreachable('test');
    const reconnect = vi.fn();
    const off = connectivity.onReconnect(reconnect);
    const res = await trackedFetch(vi.fn(async () => page()) as unknown as typeof fetch, '/x', {});
    // The caller still gets the response: who answered is ITS question to act on.
    expect(res.status).toBe(page().status);
    expect(connectivity.isOffline).toBe(true);
    expect(reconnect).not.toHaveBeenCalled();
    off();
    debug.mockRestore();
  });

  it.each(EDGE_PAGES)('%s does not mark a reachable server down either', async (_name, page) => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    await trackedFetch(vi.fn(async () => page()) as unknown as typeof fetch, '/x', {});
    expect(connectivity.isOffline).toBe(false);
    debug.mockRestore();
  });

  it.each([
    ['a 204', () => new Response(null, { status: 204 })],
    ['an empty 200', () => new Response(null, { status: 200 })],
  ])('%s proves nothing about reachability, yet ends a stall streak', async (_n, answer) => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stall = () =>
      connectivity.trackRequest().failed(new RequestDeadlineError('read', 20000, 'GET', '/a', 0));
    stall();
    await trackedFetch(vi.fn(async () => answer()) as unknown as typeof fetch, '/x', {});
    stall();
    expect(connectivity.isOffline).toBe(false);
    stall();
    expect(connectivity.isOffline).toBe(true);
    await trackedFetch(vi.fn(async () => answer()) as unknown as typeof fetch, '/x', {});
    expect(connectivity.isOffline).toBe(true);
    debug.mockRestore();
    warn.mockRestore();
  });

  it("the API's JSON answer, whatever its status, clears offline and fires the reconnect", async () => {
    for (const answer of [
      () => Response.json({ ok: true }),
      () => Response.json({ statusCode: 403, message: 'Forbidden' }, { status: 403 }),
      () => Response.json({ statusCode: 502, message: 'Bad Gateway' }, { status: 502 }),
    ]) {
      connectivity.reset();
      connectivity.notifyServerUnreachable('test');
      const reconnect = vi.fn();
      const off = connectivity.onReconnect(reconnect);
      await trackedFetch(vi.fn(async () => answer()) as unknown as typeof fetch, '/x', {});
      expect(connectivity.isOffline).toBe(false);
      expect(reconnect).toHaveBeenCalledTimes(1);
      off();
    }
  });
});

describe('an unproven answer is logged by its path, never its query', () => {
  beforeEach(() => connectivity.reset());

  it("drops the query - a sender's address hash must not reach the uploaded log", async () => {
    const lines: string[] = [];
    const spies = (['debug', 'info', 'log', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(' '));
      })
    );
    const hash = 'ab'.repeat(32);
    const image = () =>
      new Response(new Uint8Array([0x89]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    await trackedFetch(
      vi.fn(async () => image()) as unknown as typeof fetch,
      `/api/mls/mail/gravatar?h=${hash}`,
      {}
    );
    spies.forEach((s) => s.mockRestore());
    expect(lines.some((l) => l.includes('/api/mls/mail/gravatar'))).toBe(true);
    expect(lines.join('\n')).not.toContain(hash);
  });

  it("a marked image answer (the relay's face) is the API's: no 'not proven' line", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'debug').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
    const face = (headers: Record<string, string>) =>
      vi.fn(
        async () => new Response(new Uint8Array([0x89]), { status: 200, headers })
      ) as unknown as typeof fetch;
    await trackedFetch(face({ 'content-type': 'image/png', 'x-canari-api': '1' }), '/api/x', {});
    expect(lines.filter((l) => l.includes('not proven'))).toEqual([]);
    await trackedFetch(face({ 'content-type': 'image/png' }), '/api/x', {});
    spy.mockRestore();
    expect(lines.filter((l) => l.includes('not proven'))).toHaveLength(1);
  });
});

/**
 * A CAPTIVE PORTAL STANDING IN FOR THE SERVER (review of #2428): nothing marked the server down, so
 * its end brought no reconnect edge and a kept send waited on its backoff ladder. A route that
 * ALWAYS answers JSON (`jsonRoutes.ts`) knows a page is not its server.
 */
describe('a non-JSON answer on a JSON-only route marks the server down', () => {
  beforeEach(() => connectivity.reset());

  const portal = () => html(200, '<html>Sign in to the network</html>')();
  const fetching = (answer: () => Response) =>
    vi.fn(async () => answer()) as unknown as typeof fetch;

  it('marks it down on the send, fires the resume ONCE when the server answers again, and a portal-answered poll in between changes nothing', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const reconnect = vi.fn();
    const off = connectivity.onReconnect(reconnect);

    await trackedFetch(fetching(portal), 'https://api.test/api/mls/send', { method: 'POST' });
    expect(connectivity.isOffline, 'the portal stood in for the send').toBe(true);

    // The next poll is answered by the same portal: unproven, it neither flips the store back nor resumes.
    await trackedFetch(fetching(portal), 'https://api.test/api/posts?feed=foryou', {});
    expect(connectivity.isOffline).toBe(true);
    expect(reconnect).not.toHaveBeenCalled();

    // The portal ends: the probe is answered by the API.
    await trackedFetch(
      fetching(() => Response.json({ version: '1' })),
      'https://api.test/api/version',
      {}
    );
    expect(connectivity.isOffline).toBe(false);
    expect(reconnect).toHaveBeenCalledTimes(1);
    off();
    debug.mockRestore();
    warn.mockRestore();
    log.mockRestore();
  });

  it.each(['/api/version', '/api/mls/commit'])(
    'marks it down on %s, query or not',
    async (path) => {
      const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      await trackedFetch(fetching(portal), `https://api.test${path}?x=1`, {});
      expect(connectivity.isOffline).toBe(true);
      debug.mockRestore();
      warn.mockRestore();
      log.mockRestore();
    }
  );

  it.each([
    ['an HTML 401 (nginx auth_request)', 401],
    ['an HTML 403', 403],
    ['an HTML 413', 413],
  ])('%s is an answer: it does not flip the store', async (_n, status) => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    await trackedFetch(
      fetching(() => html(status, '<html>nginx</html>')()),
      'https://api.test/api/mls/send',
      { method: 'POST' }
    );
    expect(connectivity.isOffline).toBe(false);
    debug.mockRestore();
  });

  it('keeps a 204 on such a route unproven, and an unlisted route unproven', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    await trackedFetch(
      fetching(() => new Response(null, { status: 204 })),
      '/api/mls/send',
      {}
    );
    await trackedFetch(fetching(portal), '/api/media/abc', {});
    expect(connectivity.isOffline).toBe(false);
    debug.mockRestore();
  });
});
