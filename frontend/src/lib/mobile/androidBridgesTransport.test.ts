// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * THE SIX ANDROID BRIDGES ARE ONE WEB MESSAGE LISTENER, NOT SIX JAVASCRIPT INTERFACES
 * (docs/wiki/frontend/mobile.md#the-android-bridges-six-objects-became-one-origin-checked-message-port-2026-12-25).
 *
 * `MainActivity` injects `assets/canari-bridges.js` at document start for the app's own origin only.
 * Pinned here, by running the REAL shim against a recording port: every method keeps the call shape
 * its callers use and posts one JSON message; the three things a one-way message cannot do as a
 * call (the pushed ringer mode, the volume pull, the Promise) behave as documented; a missing port
 * is said at error level and the call dropped. The Kotlin side is read as text (no compiler checks
 * it against the shim): every method of the shim has a dispatch entry, and no bridge of the six is
 * a JavaScript interface any more.
 */
const here = dirname(fileURLToPath(import.meta.url));
const APP = resolve(here, '../../../src-tauri/gen/android/app/src/main');
const shimSource = readFileSync(resolve(APP, 'assets/canari-bridges.js'), 'utf8');
const mainActivity = readFileSync(resolve(APP, 'java/fr/emse/canari/MainActivity.kt'), 'utf8');
const contract = JSON.parse(
  readFileSync(resolve(here, '../../../../libs/contracts/android-page-bridges.json'), 'utf8')
) as {
  port: string;
  shellBridges: string[];
  bridges: Record<string, Record<string, { args: string[]; ask?: boolean; internal?: boolean }>>;
};

type Install = (win: Record<string, unknown>, names: string[]) => void;
const load = new Function(
  `${shimSource}\nreturn { canariBridgesInstall, CANARI_BRIDGE_SPEC };`
) as () => {
  canariBridgesInstall: Install;
  CANARI_BRIDGE_SPEC: Record<string, { fire?: string[]; ask?: string[] }>;
};
const { canariBridgesInstall, CANARI_BRIDGE_SPEC } = load();

const ALL = Object.keys(CANARI_BRIDGE_SPEC);

/** A page window with a recording `canariBridge` port, the shim installed for [names]. */
function page(names: string[] = ALL, withPort = true) {
  const posted: Array<{ b: string; m: string; a: unknown[]; i?: number; n?: number }> = [];
  const win: Record<string, unknown> = {};
  if (withPort) win.canariBridge = { postMessage: (s: string) => posted.push(JSON.parse(s)) };
  canariBridgesInstall(win, names);
  // What the install itself posted (the page's hello), kept apart from what the test then does.
  const atInstall = posted.splice(0);
  return { win, posted, atInstall };
}

afterEach(() => vi.restoreAllMocks());

describe('the four bridges that joined the port keep the API their callers use', () => {
  it('canariIme, canariPrivacyScreen and canariCamera post one message each', () => {
    const { win, posted } = page();
    (win.canariIme as { pageReady(): void }).pageReady();
    (win.canariPrivacyScreen as { set(hold: boolean): void }).set(true);
    (win.canariCamera as { set(state: string): void }).set('on');
    expect(posted).toEqual([
      { b: 'canariIme', m: 'pageReady', a: [] },
      { b: 'canariPrivacyScreen', m: 'set', a: [true] },
      { b: 'canariCamera', m: 'set', a: ['on'] },
    ]);
  });

  it('canariDeviceLock.unlockedAndActive() is a Promise settled by the shell answer', async () => {
    const { win, posted } = page();
    const ask = (
      win.canariDeviceLock as { unlockedAndActive(): Promise<boolean> }
    ).unlockedAndActive();
    const asked = posted.at(-1)!;
    expect(asked).toMatchObject({ b: 'canariDeviceLock', m: 'unlockedAndActive', a: [] });
    expect(typeof asked.i).toBe('number');
    (win.__canariBridgeAnswer as (id: number, nonce: number, v: boolean) => void)(
      asked.i!,
      asked.n!,
      false
    );
    await expect(ask).resolves.toBe(false);
  });

  it('their Kotlin dispatch reads each argument typed and answers the keyguard off the UI thread', () => {
    expect(mainActivity).toContain('"set" -> PrivacyScreenBridge().set(c.bool(0) ?: return false)');
    expect(mainActivity).toContain('"set" -> CameraBridge().set(c.str(0) ?: return false)');
    expect(mainActivity).toContain('"pageReady" -> ImeBridge().pageReady()');
    const ask = mainActivity.slice(
      mainActivity.indexOf('private fun answerDeviceLock(id: Int, nonce: Int) {')
    );
    expect(ask.slice(0, ask.indexOf('\n    }\n'))).toContain('bridgeIo.execute');
  });
});

describe('canariDeepLink and canariProcessExit joined the port as Promise requests', () => {
  it('canariDeepLink.claim(url) asks with the url and settles with the shell boolean', async () => {
    const { win, posted } = page();
    const ask = (win.canariDeepLink as { claim(u: string): Promise<boolean> }).claim('x://a');
    const asked = posted.at(-1)!;
    expect(asked).toMatchObject({ b: 'canariDeepLink', m: 'claim', a: ['x://a'] });
    (win.__canariBridgeAnswer as (i: number, n: number, v: unknown) => void)(
      asked.i!,
      asked.n!,
      true
    );
    await expect(ask).resolves.toBe(true);
  });

  it('claims keep the order the page made them in (the port is one queue)', () => {
    const { win, posted } = page();
    const bridge = win.canariDeepLink as { claim(u: string): Promise<boolean> };
    void bridge.claim('x://1');
    void bridge.claim('x://2');
    expect(posted.map((p) => p.a[0])).toEqual(['x://1', 'x://2']);
  });

  it('canariProcessExit.take() settles with the verdict text', async () => {
    const { win, posted } = page();
    const ask = (win.canariProcessExit as { take(): Promise<string> }).take();
    const asked = posted.at(-1)!;
    expect(asked).toMatchObject({ b: 'canariProcessExit', m: 'take', a: [] });
    (win.__canariBridgeAnswer as (i: number, n: number, v: unknown) => void)(
      asked.i!,
      asked.n!,
      '{"inFront":false}'
    );
    await expect(ask).resolves.toBe('{"inFront":false}');
  });

  it('canariWakes.begin() and proven(begun) are Promise requests answered by the shell', async () => {
    const { win, posted } = page();
    const wakes = win.canariWakes as {
      begin(): Promise<number>;
      proven(b: number): Promise<boolean>;
    };
    const answer = win.__canariBridgeAnswer as (i: number, n: number, v: unknown) => void;
    const begun = wakes.begin();
    const askedBegin = posted.at(-1)!;
    expect(askedBegin).toMatchObject({ b: 'canariWakes', m: 'begin', a: [] });
    answer(askedBegin.i!, askedBegin.n!, 12);
    await expect(begun).resolves.toBe(12);
    const proof = wakes.proven(12);
    const askedProof = posted.at(-1)!;
    expect(askedProof).toMatchObject({ b: 'canariWakes', m: 'proven', a: [12] });
    answer(askedProof.i!, askedProof.n!, true);
    await expect(proof).resolves.toBe(true);
  });

  it('a request still pending when the document hides is REJECTED, never left hanging', async () => {
    const listeners: Record<string, (e?: unknown) => void> = {};
    const posted: unknown[] = [];
    const win: Record<string, unknown> = {
      canariBridge: { postMessage: (s: string) => posted.push(JSON.parse(s)) },
      addEventListener: (type: string, fn: (e?: unknown) => void) => (listeners[type] = fn),
    };
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    canariBridgesInstall(win, ['canariProcessExit']);
    const ask = (win.canariProcessExit as { take(): Promise<string> }).take();
    listeners.pagehide({ persisted: true } as never);
    // Classified by the typed field the callers read, never by the message.
    await expect(ask).rejects.toMatchObject({ pageHidden: true, name: 'PageHiddenError' });
    expect(info).toHaveBeenCalledWith(expect.stringContaining('back/forward cache'));
    // A late answer for the settled request is ignored with a warning, never a second settle.
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    (win.__canariBridgeAnswer as (i: number, n: number, v: unknown) => void)(1, 0, 'x');
  });

  it('canariDeepLink.acknowledge is a plain notification carrying the url', () => {
    const { win, posted } = page();
    (win.canariDeepLink as { acknowledge(u: string): void }).acknowledge('x://a');
    expect(posted).toEqual([{ b: 'canariDeepLink', m: 'acknowledge', a: ['x://a'] }]);
  });

  it('their Kotlin dispatch answers the claim in place and the exit read off the UI thread', () => {
    expect(mainActivity).toContain('"claim" -> answerDeepLinkClaim(');
    expect(mainActivity).toContain('"take" -> answerProcessExit(');
    const exit = mainActivity.slice(mainActivity.indexOf('private fun answerProcessExit('));
    expect(exit.slice(0, exit.indexOf('\n    }\n'))).toContain('bridgeIo.execute');
    expect(mainActivity).not.toContain('ProcessExitBridge');
  });
});

describe('the page API is the one the callers use', () => {
  it('canariTheme: set, setStatusBarHidden and setGround post one message each', () => {
    const { win, posted } = page();
    const theme = win.canariTheme as Record<string, (...a: unknown[]) => void>;
    theme.set('dark');
    theme.setStatusBarHidden(true);
    theme.setGround('#112233');
    expect(posted).toEqual([
      { b: 'canariTheme', m: 'set', a: ['dark'] },
      { b: 'canariTheme', m: 'setStatusBarHidden', a: [true] },
      { b: 'canariTheme', m: 'setGround', a: ['#112233'] },
    ]);
  });

  it('canariGestures, canariBack, canariOrientation carry their arguments in order', () => {
    const { win, posted } = page();
    (win.canariGestures as { setRightBand(t: number, b: number): void }).setRightBand(120, 2000);
    (win.canariGestures as { clearLeftBand(): void }).clearLeftBand();
    (win.canariBack as { setOverlayDepth(n: number): void }).setOverlayDepth(2);
    (win.canariOrientation as { set(m: string): void }).set('landscape');
    expect(posted.map((p) => [p.b, p.m, p.a])).toEqual([
      ['canariGestures', 'setRightBand', [120, 2000]],
      ['canariGestures', 'clearLeftBand', []],
      ['canariBack', 'setOverlayDepth', [2]],
      ['canariOrientation', 'set', ['landscape']],
    ]);
  });

  it('canariCall: every method the page calls exists and posts', () => {
    const { win, posted } = page();
    const call = win.canariCall as Record<string, (...a: unknown[]) => unknown>;
    call.start('{"callId":"c"}');
    call.stop('c', 'hangup');
    call.ringStop('c', 'answered');
    call.pageLoaded();
    expect(posted.map((p) => [p.m, p.a])).toEqual([
      ['start', ['{"callId":"c"}']],
      ['stop', ['c', 'hangup']],
      ['ringStop', ['c', 'answered']],
      ['pageLoaded', []],
    ]);
  });

  it('a method is still usable detached from its bridge (callers may destructure)', () => {
    const { win, posted } = page();
    const { set } = win.canariTheme as { set(t: string): void };
    set('light');
    expect(posted).toEqual([{ b: 'canariTheme', m: 'set', a: ['light'] }]);
  });

  it('canariCall exists only when the build asks for it', () => {
    const { win } = page(ALL.filter((n) => n !== 'canariCall'));
    expect(win.canariCall).toBeUndefined();
    expect(win.canariTheme).toBeDefined();
  });
});

describe('what a one-way message cannot do as a call', () => {
  it('ringerMode() returns the pushed value, and says untold (-2) before the first push', () => {
    const { win } = page();
    const audio = win.canariAudio as { ringerMode(): number };
    expect(audio.ringerMode()).toBe(-2);
    win.__canariRinger = 1;
    expect(audio.ringerMode()).toBe(1);
  });

  it('the page says hello at install, so the shell pushes the mode', () => {
    const { atInstall } = page();
    expect(atInstall).toEqual([{ b: 'canariAudio', m: 'hello', a: [] }]);
    expect(atInstall).toContainEqual({ b: 'canariAudio', m: 'hello', a: [] });
  });

  it('pullMediaVolume() posts a request and returns nothing (the answer is an event)', () => {
    const { win, posted } = page();
    expect((win.canariAudio as { pullMediaVolume(): unknown }).pullMediaVolume()).toBeUndefined();
    expect(posted.at(-1)).toEqual({ b: 'canariAudio', m: 'pullMediaVolume', a: [] });
  });

  it('isDndRegrantOwed() is a Promise settled by the shell answer carrying its id', async () => {
    const { win, posted } = page();
    const ask = (win.canariCall as { isDndRegrantOwed(): Promise<boolean> }).isDndRegrantOwed();
    const asked = posted.at(-1)!;
    expect(asked).toMatchObject({ b: 'canariCall', m: 'isDndRegrantOwed' });
    expect(typeof asked.i).toBe('number');
    (win.__canariBridgeAnswer as (id: number, nonce: number, v: boolean) => void)(
      asked.i!,
      asked.n!,
      true
    );
    await expect(ask).resolves.toBe(true);
  });

  it('two requests in flight are answered each by its own id', async () => {
    const { win, posted } = page();
    const call = win.canariCall as { isDndRegrantOwed(): Promise<boolean> };
    const first = call.isDndRegrantOwed();
    const second = call.isDndRegrantOwed();
    const [a, b] = posted.slice(-2);
    expect(a.i).not.toBe(b.i);
    const answer = win.__canariBridgeAnswer as (id: number, nonce: number, v: boolean) => void;
    answer(b.i!, b.n!, false);
    answer(a.i!, a.n!, true);
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(false);
  });

  it('an answer for no pending request is said, never thrown', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { win, posted } = page();
    void (win.canariCall as { isDndRegrantOwed(): Promise<boolean> }).isDndRegrantOwed();
    (win.__canariBridgeAnswer as (id: number, nonce: number, v: boolean) => void)(
      99,
      posted.at(-1)!.n!,
      true
    );
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('an answer addressed to the PREVIOUS document never settles this one (ids restart at 1)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const before = page();
    void (
      before.win.canariDeviceLock as { unlockedAndActive(): Promise<boolean> }
    ).unlockedAndActive();
    const oldAsk = before.posted.at(-1)!;
    // A reloaded document: same id 1, its own nonce.
    vi.spyOn(Math, 'random').mockReturnValue(0.123);
    const after = page();
    const ask = (
      after.win.canariDeviceLock as { unlockedAndActive(): Promise<boolean> }
    ).unlockedAndActive();
    const newAsk = after.posted.at(-1)!;
    expect(newAsk.i).toBe(oldAsk.i);
    expect(newAsk.n).not.toBe(oldAsk.n);
    const answer = after.win.__canariBridgeAnswer as (
      id: number,
      nonce: number,
      v: boolean
    ) => void;
    answer(oldAsk.i!, oldAsk.n!, true);
    expect(warn).toHaveBeenCalledTimes(1);
    answer(newAsk.i!, newAsk.n!, false);
    await expect(ask).resolves.toBe(false);
  });
});

describe('a missing port is an accusation, never a silent fallback', () => {
  it('says so ONCE at error level and drops the calls', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { win } = page(ALL, false);
    const theme = win.canariTheme as { set(t: string): void };
    theme.set('dark');
    theme.set('light');
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toContain('window.canariBridge is absent');
  });

  it('a Promise request rejects when there is no port', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { win } = page(ALL, false);
    await expect(
      (win.canariCall as { isDndRegrantOwed(): Promise<boolean> }).isDndRegrantOwed()
    ).rejects.toThrow('port is absent');
  });

  it('a port that throws is said and the call dropped', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const win: Record<string, unknown> = {
      canariBridge: {
        postMessage: () => {
          throw new Error('detached');
        },
      },
    };
    canariBridgesInstall(win, ['canariTheme']);
    expect(() => (win.canariTheme as { set(t: string): void }).set('dark')).not.toThrow();
    expect(error).toHaveBeenCalled();
  });
});

describe('the Kotlin side agrees with the shim (read as text)', () => {
  it('every method of the shim has a dispatch entry under its bridge', () => {
    for (const [bridge, spec] of Object.entries(CANARI_BRIDGE_SPEC)) {
      const start = mainActivity.indexOf(`"${bridge}" -> `);
      expect(start, `${bridge} is dispatched`).toBeGreaterThan(-1);
      const next = mainActivity.indexOf('\n            "canari', start + 1);
      const block = mainActivity.slice(start, next === -1 ? undefined : next);
      for (const method of [...(spec.fire ?? []), ...(spec.ask ?? [])]) {
        expect(block, `${bridge}.${method}`).toContain(`"${method}" ->`);
      }
    }
  });

  it('the six are NOT JavaScript interfaces any more', () => {
    for (const name of ALL) {
      expect(mainActivity).not.toMatch(new RegExp(`addJavascriptInterface\\([^\\n]*"${name}"`));
    }
  });

  it('the listener obeys the app origin only, through the shared origin rule, top frame only', () => {
    expect(mainActivity).toContain(
      'mailBridgeOrigins(BuildConfig.DEBUG, BuildConfig.MAIL_DEV_HOST)'
    );
    expect(mainActivity).toContain(
      'WebViewCompat.addWebMessageListener(webView, BRIDGE_PORT, origins)'
    );
    expect(mainActivity).toContain(
      'WebViewCompat.addDocumentStartJavaScript(webView, pageBridgeScript(source, names), origins)'
    );
    expect(mainActivity).toContain(
      'pageBridgeMessageAccepted(isMainFrame, origin, pageBridgeOrigins)'
    );
  });

  it('a WebView without the feature gets NO bridge and an error line, never an interface', () => {
    const start = mainActivity.indexOf('private fun registerPageBridges');
    const body = mainActivity.slice(
      start,
      mainActivity.indexOf('private fun onPageBridgeMessage', start)
    );
    expect(body).toContain('WebViewFeature.WEB_MESSAGE_LISTENER');
    expect(body).toContain('WebViewFeature.DOCUMENT_START_SCRIPT');
    // The privacy screen fails SAFE: no bridge means the page cannot ask, so the shell secures the window.
    expect(body).toMatch(
      /if \(!listener \|\| !documentStart\) \{\s*secureWithoutBridges\([^\n]*\)\s*Log\.e\([\s\S]*?return false\s*\}/
    );
    expect(mainActivity).toMatch(
      /private fun secureWithoutBridges[\s\S]*?window\.addFlags\(WindowManager\.LayoutParams\.FLAG_SECURE\)/
    );
    expect(body).not.toContain('addJavascriptInterface(');
  });
});

describe('one contract (libs/contracts/android-page-bridges.json) for the shim and the dispatch', () => {
  it('the shim defines exactly the bridges and methods of the contract, asks included', () => {
    const shimmed = Object.entries(contract.bridges).filter(
      ([bridge]) => !contract.shellBridges.includes(bridge)
    );
    expect(Object.keys(CANARI_BRIDGE_SPEC).sort()).toEqual(shimmed.map(([b]) => b).sort());
    for (const [bridge, methods] of shimmed) {
      const callable = Object.entries(methods).filter(([, m]) => !m.internal);
      const fire = callable.filter(([, m]) => !m.ask).map(([n]) => n);
      const ask = callable.filter(([, m]) => m.ask).map(([n]) => n);
      expect([...(CANARI_BRIDGE_SPEC[bridge].fire ?? [])].sort(), `${bridge} fire`).toEqual(
        fire.sort()
      );
      expect([...(CANARI_BRIDGE_SPEC[bridge].ask ?? [])].sort(), `${bridge} ask`).toEqual(
        ask.sort()
      );
    }
  });

  it('the dispatch reads every argument at the contract index with the contract type', () => {
    const accessor: Record<string, string> = {
      string: 'str',
      int: 'int',
      bool: 'bool',
      number: 'num',
    };
    for (const [bridge, methods] of Object.entries(contract.bridges)) {
      const start = mainActivity.indexOf(`"${bridge}" -> `);
      const next = mainActivity.indexOf('\n            "canari', start + 1);
      const block = mainActivity.slice(start, next === -1 ? undefined : next);
      for (const [method, spec] of Object.entries(methods)) {
        if (spec.internal) continue;
        const line = block.split('\n').find((l) => l.trim().startsWith(`"${method}" ->`));
        expect(line, `${bridge}.${method} has a dispatch line`).toBeDefined();
        const read = [...line!.matchAll(/\bc\.(str|int|bool|num)\((\d+)\)/g)].map(
          (m) => `${m[1]}(${m[2]})`
        );
        expect(read, `${bridge}.${method} arguments`).toEqual(
          spec.args.map((t, i) => `${accessor[t]}(${i})`)
        );
      }
    }
  });

  it('canariTurn rides the port, and the legacy interface exists only in the measurement build', () => {
    expect(contract.shellBridges).toEqual(['canariTurn']);
    expect(mainActivity).toContain('val overPort = !BuildConfig.TURN_LEGACY');
    expect(mainActivity).toContain(
      'if (!overPort) webView.addJavascriptInterface(TurnBridge(), "canariTurn")'
    );
    expect(mainActivity.match(/addJavascriptInterface\(/g)).toHaveLength(1);
    const gradle = readFileSync(resolve(APP, '../../../app/build.gradle.kts'), 'utf8');
    expect(gradle).toContain('providers.environmentVariable("CANARI_TURN_LEGACY")');
    // The hold needs the port UP (registerPageBridges' answer) and a page the port serves.
    expect(mainActivity).toMatch(/private fun registerPageBridges\([^)]*\): Boolean/);
    expect(mainActivity).toContain('if (overPort && (!portUp || !documentStart))');
    expect(mainActivity).toContain(
      'turned && turnOverPort && !turnPortReaches(webView.url, pageBridgeOrigins)'
    );
    // A shipped build never has the legacy interface: nothing in CI sets the measurement variable.
    const ci = resolve(here, '../../../../.github');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const f = resolve(dir, e.name);
        if (e.isDirectory()) walk(f);
        else if (
          /\.(ya?ml|sh)$/.test(e.name) &&
          !f.includes('/tests/') &&
          !f.includes('\\tests\\')
        ) {
          if (readFileSync(f, 'utf8').includes('CANARI_TURN_LEGACY')) offenders.push(f);
        }
      }
    };
    walk(ci);
    expect(offenders).toEqual([]);
  });

  it('a call is dispatched only after its signature was checked against the table', () => {
    expect(mainActivity).toContain('!call.matchesSignature() || !dispatchPageBridgeCall(call)');
  });

  it('the port is the contract\u0027s', () => {
    expect(contract.port).toBe('canariBridge');
    expect(shimSource).toContain('win.canariBridge');
  });
});

describe('the shim stays out of every frame but the top one', () => {
  it('a same-origin iframe gets no bridge, posts nothing and says nothing', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const posted: string[] = [];
    const parent = {};
    const frame: Record<string, unknown> = {
      top: parent,
      canariBridge: { postMessage: (s: string) => posted.push(s) },
    };
    canariBridgesInstall(frame, ALL);
    expect(frame.canariTheme).toBeUndefined();
    expect(frame.__canariBridgeAnswer).toBeUndefined();
    expect(posted).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  it('the top frame (top === itself) installs as usual', () => {
    const win: Record<string, unknown> = { canariBridge: { postMessage: () => {} } };
    win.top = win;
    canariBridgesInstall(win, ALL);
    expect(win.canariTheme).toBeDefined();
  });
});
