// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runtime = vi.hoisted(() => ({ android: false, ios: false }));
vi.mock('$lib/utils/appVersion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/appVersion')>()),
  isAndroidTauriRuntime: () => runtime.android,
  isIosTauriRuntime: () => runtime.ios,
}));

import { holdStatusBarHidden, resetStatusBarForTest } from './nativeStatusBar';

const win = window as Window & { canariTheme?: { setStatusBarHidden: (h: boolean) => void } };
const globals = globalThis as unknown as { webkit?: unknown };

let android: boolean[];
let ios: string[];

beforeEach(() => {
  resetStatusBarForTest();
  runtime.android = false;
  runtime.ios = false;
  android = [];
  ios = [];
  win.canariTheme = { setStatusBarHidden: (h) => android.push(h) };
  globals.webkit = {
    messageHandlers: { canariStatusBar: { postMessage: (b: string) => ios.push(b) } },
  };
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  delete win.canariTheme;
  delete globals.webkit;
  vi.restoreAllMocks();
});

describe('holdStatusBarHidden', () => {
  it('tells Android to hide, then to show on release', () => {
    runtime.android = true;
    const release = holdStatusBarHidden('test');
    expect(android).toEqual([true]);
    release();
    release();
    expect(android).toEqual([true, false]);
  });

  it('leaves iOS to the OS: nothing is posted, and it says so', () => {
    runtime.ios = true;
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    holdStatusBarHidden('test')();
    expect(ios).toEqual([]);
    expect(android).toEqual([]);
    expect(debug.mock.calls.some((c) => String(c[0]).includes('iOS leaves the bar'))).toBe(true);
  });

  it('counts holders: the bar returns when the last one lets go', () => {
    runtime.android = true;
    const a = holdStatusBarHidden('a');
    const b = holdStatusBarHidden('b');
    a();
    expect(android).toEqual([true]);
    b();
    expect(android).toEqual([true, false]);
  });

  it('does nothing in a browser', () => {
    holdStatusBarHidden('web')();
    expect(android).toEqual([]);
    expect(ios).toEqual([]);
  });

  it('logs and survives a native refusal', () => {
    runtime.android = true;
    win.canariTheme = {
      setStatusBarHidden: () => {
        throw new Error('refused');
      },
    };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => holdStatusBarHidden('test')).not.toThrow();
    expect(error).toHaveBeenCalled();
  });

  it('still posts "show" on release after a refused "hide"', () => {
    runtime.android = true;
    const calls: boolean[] = [];
    win.canariTheme = {
      setStatusBarHidden: (h) => {
        calls.push(h);
        if (h) throw new Error('refused');
      },
    };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const release = holdStatusBarHidden('test');
    expect(error).toHaveBeenCalledTimes(1);
    release();
    expect(calls).toEqual([true, false]);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
