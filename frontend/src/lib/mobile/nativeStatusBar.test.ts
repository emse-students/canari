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

  it('tells iOS "hide" then "show"', () => {
    runtime.ios = true;
    holdStatusBarHidden('test')();
    expect(ios).toEqual(['hide', 'show']);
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
});
