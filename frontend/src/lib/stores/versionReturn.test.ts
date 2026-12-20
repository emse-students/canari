// @vitest-environment happy-dom
/**
 * ONE READ PER RETURN TO THE APP (backlog `repeated-reads-of-the-same-answer`, item 1). A return is
 * announced by `focus`, `visibilitychange` and the shell's foreground edge together; only the first
 * after a departure asks.
 */
import type { Mock } from 'vitest';
import { watchVersionReturns } from './versionReturn';

const setVisibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  document.dispatchEvent(new Event('visibilitychange'));
};
// The shell writes the flag, then fires the event (appForeground.ts).
const foreground = (on: boolean) => {
  (window as unknown as Record<string, unknown>).__canariForeground = on;
  window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground: on } }));
};

describe('watchVersionReturns', () => {
  let refresh: Mock<() => void>;
  let stop: () => void;

  beforeEach(() => {
    setVisibility('visible');
    refresh = vi.fn<() => void>();
    stop = watchVersionReturns(refresh);
  });
  afterEach(() => {
    stop();
    delete (window as unknown as Record<string, unknown>).__canariForeground;
  });

  it('a tab coming back (blur, hidden, visible, focus) asks ONCE, not twice', () => {
    window.dispatchEvent(new Event('blur'));
    setVisibility('hidden');
    setVisibility('visible');
    window.dispatchEvent(new Event('focus'));

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('a phone coming back (foreground edge, then focus) asks ONCE', () => {
    foreground(false);
    foreground(true);
    window.dispatchEvent(new Event('focus'));

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('a focus with no departure before it asks nothing', () => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));

    expect(refresh).not.toHaveBeenCalled();
  });

  it('two separate departures ask twice', () => {
    for (let i = 0; i < 2; i++) {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    }

    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('stops listening', () => {
    stop();
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));

    expect(refresh).not.toHaveBeenCalled();
  });
});
