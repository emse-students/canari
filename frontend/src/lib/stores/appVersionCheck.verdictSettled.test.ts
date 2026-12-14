// @vitest-environment happy-dom
/**
 * WHETHER THE VERSION VERDICT HAS SETTLED - the fact the announcement waits for before it draws its
 * device copy (2026-11-11), so a below-minimum gate decided a moment later never has the modal
 * flash in front of it. `lastCheck` cannot say it: it stays `null` after a non-blocking verdict.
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

// Each test resets the module registry, so its `import()` evaluates the module again; the FIRST one
// also fetches the graph from the runner's main process, which on a loaded machine outlasts the 5 s
// test timeout. It is paid once here, outside any test (docs/wiki/test-suite-reform.md).
beforeAll(async () => {
  await import('./appVersionCheck.svelte');
}, 60_000);

describe('isVersionVerdictSettled', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it('is false while the check is on the wire, true once it answered', async () => {
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn().mockReturnValue(new Promise<Response>((resolve) => (answer = resolve)))
    );
    const mod = await import('./appVersionCheck.svelte');
    expect(mod.isVersionVerdictSettled()).toBe(false);

    const checking = mod.refreshAppVersionCheck();
    await Promise.resolve();
    expect(mod.isVersionVerdictSettled()).toBe(false);

    answer(
      new Response(JSON.stringify(SERVER_INFO), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    await checking;
    expect(mod.isVersionVerdictSettled()).toBe(true);
  });

  it('awaitVersionFirstAttempt resolves on the first failed attempt, while the ladder retries', async () => {
    // First rung: no answer (a captive portal's 404). Every later rung never comes back, so only the
    // first attempt can be what the awaiter was released by.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockReturnValue(new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const mod = await import('./appVersionCheck.svelte');

    await mod.awaitVersionFirstAttempt();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mod.isVersionVerdictSettled()).toBe(false);
    expect(mod.serverLiveReplaysMode()).toBe('off');
  });

  it('awaitVersionFirstAttempt returns at once when the verdict is already settled', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(SERVER_INFO), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const mod = await import('./appVersionCheck.svelte');
    await mod.refreshAppVersionCheck();
    fetchMock.mockClear();

    await mod.awaitVersionFirstAttempt();

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
