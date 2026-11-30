// @vitest-environment happy-dom
/**
 * THE PRIVACY POLICY NEVER CLAIMS LESS THAN THE ESTATE SENDS (content-free push, reading 5).
 *
 * `serverPushMode()` is what the policy's Google paragraph renders. It says `wake` only while the
 * LATEST refresh of this process got a live `wake`: before any answer, from the session cache, and
 * after a refresh that failed or started offline it is `full` - so a switch put back to `full` is
 * never outlived by an earlier `wake` (docs/wiki/protocols/content-free-push.md).
 */
export {};

// The paraglide barrel is the import cost and nothing here asserts a message (see
// appVersionCheck.importIsQuiet.test.ts).
vi.mock('$lib/paraglide/messages', () => ({
  m: new Proxy({}, { get: (_t, key) => () => String(key) }),
}));

/** A server older than any client build, so the verdict never blocks. */
function serverInfo(mode: unknown) {
  return {
    version: '0.0.0',
    minClientVersion: '0.0.0',
    maintenance: { enabled: false },
    push: { mode },
  };
}

function answering(body: unknown) {
  return vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  );
}

// The first import fetches the module graph, which a loaded machine can make outlast the 5 s test
// timeout; it is paid once here (docs/wiki/test-suite-reform.md).
beforeAll(async () => {
  await import('./appVersionCheck.svelte');
}, 60_000);

describe('serverPushMode', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it('is full before any server has answered this session', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')));
    const mod = await import('./appVersionCheck.svelte');
    expect(mod.serverPushMode()).toBe('full');
  });

  it('follows the live answer, both ways', async () => {
    vi.stubGlobal('fetch', answering(serverInfo('wake')));
    const mod = await import('./appVersionCheck.svelte');
    await mod.refreshAppVersionCheck();
    expect(mod.serverPushMode()).toBe('wake');

    vi.stubGlobal('fetch', answering(serverInfo('full')));
    await mod.refreshAppVersionCheck();
    expect(mod.serverPushMode()).toBe('full');
  });

  it('reads an older server, which publishes no switch, as full', async () => {
    const { push: _absent, ...older } = serverInfo('wake');
    vi.stubGlobal('fetch', answering(older));
    const mod = await import('./appVersionCheck.svelte');
    await mod.refreshAppVersionCheck();
    expect(mod.serverPushMode()).toBe('full');
  });

  it('a live wake, then a refresh that FAILS -> full: an earlier answer never outlives a revert', async () => {
    vi.stubGlobal('fetch', answering(serverInfo('wake')));
    const mod = await import('./appVersionCheck.svelte');
    await mod.refreshAppVersionCheck();
    expect(mod.serverPushMode()).toBe('wake');

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')));
    // The failing probe walks its retry ladder, whose pauses are timers: faked, so it costs no
    // real seconds inside the test's deadline.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const refreshed = mod.refreshAppVersionCheck();
    expect(mod.serverPushMode()).toBe('full');
    await vi.runAllTimersAsync();
    await refreshed;
    expect(mod.serverPushMode()).toBe('full');
  });

  it('a cached wake in a new process -> full until its own live answer', async () => {
    vi.stubGlobal('fetch', answering(serverInfo('wake')));
    await (await import('./appVersionCheck.svelte')).refreshAppVersionCheck();

    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')));
    const mod = await import('./appVersionCheck.svelte');
    expect(mod.serverPushMode()).toBe('full');
  });
});
