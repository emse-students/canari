// @vitest-environment happy-dom
/**
 * THE CALL-ANSWER SWITCH IS `off` UNTIL A SERVER SAYS `on`, AND A SAID `on` IS HEARD.
 *
 * `serverCallAnswerUnlockMode()` is read by the call-answer unlock after a fresh check. Before any
 * answer it must be `off` - today's lock - and once an answer said `on`, only the live answer
 * of THIS process carries it - never the session's cached copy, which would let a cached `on`
 * outlive an emergency `off`.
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
    callAnswerUnlock: { mode },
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

// Each test resets the module registry on purpose (fresh module state), so each `import()` below
// evaluates the module again. The FIRST one also fetches its graph from the runner's main process,
// which a loaded machine makes outlast the 5 s test timeout; it is paid once here, outside any
// test (docs/wiki/test-suite-reform.md, the sixth load reading).
beforeAll(async () => {
  await import('./appVersionCheck.svelte');
}, 60_000);

describe('serverCallAnswerUnlockMode', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it('is off before any server has answered this session', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')));
    const mod = await import('./appVersionCheck.svelte');
    expect(mod.serverCallAnswerUnlockMode()).toBe('off');
  });

  it('follows the live answer, both ways', async () => {
    vi.stubGlobal('fetch', answering(serverInfo('on')));
    const mod = await import('./appVersionCheck.svelte');
    await mod.refreshAppVersionCheck();
    expect(mod.serverCallAnswerUnlockMode()).toBe('on');

    vi.stubGlobal('fetch', answering(serverInfo('off')));
    await mod.refreshAppVersionCheck();
    expect(mod.serverCallAnswerUnlockMode()).toBe('off');
  });

  it('callAnswerUnlockModeNow asks the server first, so a switch just moved is the one read', async () => {
    vi.stubGlobal('fetch', answering(serverInfo('off')));
    const mod = await import('./appVersionCheck.svelte');
    await mod.refreshAppVersionCheck();
    vi.stubGlobal('fetch', answering(serverInfo('on')));
    await expect(mod.callAnswerUnlockModeNow()).resolves.toBe('on');
    vi.stubGlobal('fetch', answering(serverInfo('off')));
    await expect(mod.callAnswerUnlockModeNow()).resolves.toBe('off');
  });

  it('reads an older server, which publishes no switch, as off', async () => {
    const { callAnswerUnlock: _absent, ...older } = serverInfo('on');
    vi.stubGlobal('fetch', answering(older));
    const mod = await import('./appVersionCheck.svelte');
    await mod.refreshAppVersionCheck();
    expect(mod.serverCallAnswerUnlockMode()).toBe('off');
  });

  it('probe failed, cache says on -> OFF: only a live answer of this process opens the call before the lock', async () => {
    vi.stubGlobal('fetch', answering(serverInfo('on')));
    await (await import('./appVersionCheck.svelte')).refreshAppVersionCheck();

    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')));
    const mod = await import('./appVersionCheck.svelte');

    expect(mod.getAppVersionCheck()).toBeNull();
    expect(mod.serverCallAnswerUnlockMode()).toBe('off');
    // An offline refresh adopts the cache for its verdict, never for the switch. The failing probe
    // walks its whole retry ladder, whose pauses are timers: faked, so the ladder costs no real
    // seconds inside the test's deadline (it was 2.4 s of sleep on every run).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const refreshed = mod.refreshAppVersionCheck();
    await vi.runAllTimersAsync();
    await refreshed;
    expect(mod.serverCallAnswerUnlockMode()).toBe('off');
  });
});
