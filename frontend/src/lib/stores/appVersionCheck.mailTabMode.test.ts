// @vitest-environment happy-dom
/**
 * THE MAIL TAB IS KNOWN WITHOUT A NETWORK (Mi 9T, 1.9.0-alpha.6, 2026-12-06): a cold start with no
 * network never got an `/api/version` answer, so `mail_mode` read `off`, the tab was missing and the
 * sealed copy of the mailbox was never opened. The device now keeps the switch it last heard LIVE
 * (`mailModeHint.ts`); `mailTabMode()` reads the live answer, else that hint, else `off`.
 *
 * The strict readers (`serverMailMode`, `serverMailModeKnown`) never see the hint: the new-mail
 * watch and the iOS background-refresh flag still wait for a live answer.
 */
export {};

vi.mock('$lib/paraglide/messages', () => ({
  m: new Proxy({}, { get: (_t, key) => () => String(key) }),
}));

/** A server older than any client build, so the verdict never blocks. */
function serverInfo(mail: unknown) {
  return {
    version: '0.0.0',
    minClientVersion: '0.0.0',
    maintenance: { enabled: false },
    mail,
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

beforeAll(async () => {
  await import('./appVersionCheck.svelte');
}, 60_000);

describe('mailTabMode', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    sessionStorage.clear();
    localStorage.clear();
  });

  it('is off on a device that never heard a live answer', async () => {
    const mod = await import('./appVersionCheck.svelte');
    expect(mod.mailTabMode()).toBe('off');
  });

  it('a live on is kept for the next start, and that start reads on with NO answer', async () => {
    vi.stubGlobal('fetch', answering(serverInfo({ mode: 'on' })));
    await (await import('./appVersionCheck.svelte')).refreshAppVersionCheck();

    vi.resetModules();
    const fetchSpy = vi.fn().mockRejectedValue(new TypeError('network down'));
    vi.stubGlobal('fetch', fetchSpy);
    const mod = await import('./appVersionCheck.svelte');
    expect(mod.mailTabMode()).toBe('on');
    // The strict readers do not believe a hint.
    expect(mod.serverMailMode()).toBe('off');
    expect(mod.serverMailModeKnown()).toBe(false);
  });

  it('a probe that fails its whole ladder keeps the hint, it does not turn the tab off', async () => {
    localStorage.setItem('canari.mail.mode.hint', JSON.stringify({ v: 1, mode: 'on' }));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')));
    const mod = await import('./appVersionCheck.svelte');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const refreshed = mod.refreshAppVersionCheck();
    await vi.runAllTimersAsync();
    await refreshed;
    vi.useRealTimers();
    expect(mod.mailTabMode()).toBe('on');
  });

  it('the first live answer reconciles the hint, both ways, and says so when the hint was wrong', async () => {
    localStorage.setItem('canari.mail.mode.hint', JSON.stringify({ v: 1, mode: 'on' }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', answering(serverInfo({ mode: 'off' })));
    const mod = await import('./appVersionCheck.svelte');
    expect(mod.mailTabMode()).toBe('on');
    await mod.refreshAppVersionCheck();
    expect(mod.mailTabMode()).toBe('off');
    expect(localStorage.getItem('canari.mail.mode.hint')).toBe(
      JSON.stringify({ v: 1, mode: 'off' })
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('hint on, server says off'));

    vi.stubGlobal('fetch', answering(serverInfo({ mode: 'on' })));
    await mod.refreshAppVersionCheck();
    expect(mod.mailTabMode()).toBe('on');
    warn.mockRestore();
  });

  it('an older server that publishes no switch reads off and turns a stale on off', async () => {
    localStorage.setItem('canari.mail.mode.hint', JSON.stringify({ v: 1, mode: 'on' }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', answering(serverInfo(undefined)));
    const mod = await import('./appVersionCheck.svelte');
    await mod.refreshAppVersionCheck();
    expect(mod.mailTabMode()).toBe('off');
  });

  it('a torn or foreign hint is ignored', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.setItem('canari.mail.mode.hint', '{"v":2,"mode":"on"}');
    expect((await import('./appVersionCheck.svelte')).mailTabMode()).toBe('off');
    vi.resetModules();
    localStorage.setItem('canari.mail.mode.hint', 'not json');
    expect((await import('./appVersionCheck.svelte')).mailTabMode()).toBe('off');
  });
});
