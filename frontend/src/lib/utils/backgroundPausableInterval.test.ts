// @vitest-environment happy-dom
/**
 * The interval that stops when the app leaves the screen - by the screen fact, not the visibility API.
 *
 * 1.8.4-alpha.1 reading (Mi 9T, 2026-11-29): an Android activity was paused for 17-36 s while its
 * WebView kept reporting `visible`. The presence poll, keyed on `visibilitychange`, kept running into
 * the link the OS was starving, and its request was logged as `server unreachable`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_FOREGROUND_EVENT } from './appForeground';
import { createPausableInterval } from './backgroundPausableInterval';

const FLAG = '__canariForeground';

/** What the Android activity does on `onPause` / `onResume`: the flag, then the event. */
function nativeForeground(foreground: boolean): void {
  (window as unknown as Record<string, unknown>)[FLAG] = foreground;
  window.dispatchEvent(new CustomEvent(APP_FOREGROUND_EVENT, { detail: { foreground } }));
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});

afterEach(() => {
  vi.useRealTimers();
  delete (window as unknown as Record<string, unknown>)[FLAG];
});

describe('createPausableInterval', () => {
  it('stops on a native background the WebView reports as still visible, and restarts on the return', () => {
    const fn = vi.fn();
    const stop = createPausableInterval(fn, 1_000);
    expect(fn).toHaveBeenCalledTimes(1);

    nativeForeground(false);
    // The document never changes: this is the Android activity paused with its page `visible`.
    expect(document.visibilityState).toBe('visible');
    vi.advanceTimersByTime(30_000);
    expect(fn).toHaveBeenCalledTimes(1);

    nativeForeground(true);
    expect(fn).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1_000);
    expect(fn).toHaveBeenCalledTimes(3);
    stop();
  });

  it('still stops on a hidden page (web, desktop, iOS)', () => {
    const fn = vi.fn();
    const stop = createPausableInterval(fn, 1_000);
    setVisibility('hidden');
    vi.advanceTimersByTime(5_000);
    expect(fn).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    expect(fn).toHaveBeenCalledTimes(2);
    stop();
  });

  it('does not start when created while the app is off screen', () => {
    (window as unknown as Record<string, unknown>)[FLAG] = false;
    const fn = vi.fn();
    const stop = createPausableInterval(fn, 1_000);
    vi.advanceTimersByTime(5_000);
    expect(fn).not.toHaveBeenCalled();
    nativeForeground(true);
    expect(fn).toHaveBeenCalledTimes(1);
    stop();
  });

  it('one start per return when both signals speak (iOS): never two timers', () => {
    const fn = vi.fn();
    const stop = createPausableInterval(fn, 1_000);
    nativeForeground(false);
    setVisibility('hidden');
    setVisibility('visible');
    nativeForeground(true);
    vi.advanceTimersByTime(1_000);
    // One call at creation, one at the return, one tick: a second timer would make it four.
    expect(fn).toHaveBeenCalledTimes(3);
    stop();
  });

  it('the cleanup removes the listener: no restart after it', () => {
    const fn = vi.fn();
    const stop = createPausableInterval(fn, 1_000);
    stop();
    nativeForeground(false);
    nativeForeground(true);
    vi.advanceTimersByTime(5_000);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
