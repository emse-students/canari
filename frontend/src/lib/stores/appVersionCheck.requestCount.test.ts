// @vitest-environment happy-dom
/**
 * HOW MANY `GET /api/version` A BOOT AND A RETURN COST (backlog `repeated-reads-of-the-same-answer`,
 * item 1: ~6 reads per client on one production day). A reader that only needs a verdict joins the
 * answer the process already holds; the events that can change the answer force their own read.
 */
export {};

vi.mock('$lib/paraglide/messages', () => ({
  m: new Proxy({}, { get: (_t, key) => () => String(key) }),
}));

const SERVER_INFO = {
  version: '0.0.0',
  minClientVersion: '0.0.0',
  maintenance: { enabled: false },
};

const ok = () =>
  new Response(JSON.stringify(SERVER_INFO), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

beforeAll(async () => {
  await import('./appVersionCheck.svelte');
}, 60_000);

describe('refreshAppVersionCheck({ reuseAnswer })', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it('a boot with the layout read and three readers costs ONE request', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    vi.stubGlobal('fetch', fetchMock);
    const mod = await import('./appVersionCheck.svelte');

    await mod.refreshAppVersionCheck(); // the root layout's mount read: forced
    await mod.refreshAppVersionCheck({ reuseAnswer: true }); // login page mount
    await mod.refreshAppVersionCheck({ reuseAnswer: true }); // login page init
    await mod.refreshAppVersionCheck({ reuseAnswer: true }); // an unlock

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a forced read still asks again (a return to the app, an admin save)', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    vi.stubGlobal('fetch', fetchMock);
    const mod = await import('./appVersionCheck.svelte');

    await mod.refreshAppVersionCheck();
    await mod.refreshAppVersionCheck();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('an offline refresh drops the held answer: a reader is not handed the reset defaults', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    vi.stubGlobal('fetch', fetchMock);
    const mod = await import('./appVersionCheck.svelte');
    const { connectivity } = await import('$lib/stores/connectivity.svelte');
    await mod.refreshAppVersionCheck();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const offline = vi.spyOn(connectivity, 'isOffline', 'get').mockReturnValue(true);
    await mod.refreshAppVersionCheck(); // forced, offline: the live modes are reset to defaults
    offline.mockReturnValue(false);

    await mod.refreshAppVersionCheck({ reuseAnswer: true });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('asks when no live answer is held: the last read failed', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockImplementation(async () => ok());
    vi.stubGlobal('fetch', fetchMock);
    vi.useFakeTimers();
    try {
      const mod = await import('./appVersionCheck.svelte');
      const failing = mod.refreshAppVersionCheck();
      await vi.runAllTimersAsync();
      await failing;
      const before = fetchMock.mock.calls.length;

      await mod.refreshAppVersionCheck({ reuseAnswer: true });

      expect(fetchMock.mock.calls.length).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });
});
