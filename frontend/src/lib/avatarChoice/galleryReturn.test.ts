// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {} } }));
const { watchReturnFromGallery } = await import('./galleryReturn');

let stop: (() => void) | null = null;
const setVisibility = (state: 'visible' | 'hidden') =>
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });

afterEach(() => {
  stop?.();
  stop = null;
  setVisibility('visible');
});

describe('watchReturnFromGallery', () => {
  it('fires once when the page becomes visible again', () => {
    const back = vi.fn();
    stop = watchReturnFromGallery(back);
    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(back).not.toHaveBeenCalled(); // going away is not coming back
    setVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('fires when the window takes the focus back (a second window on the web)', () => {
    const back = vi.fn();
    stop = watchReturnFromGallery(back);
    window.dispatchEvent(new Event('focus'));
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('a second click re-arms instead of stacking: one return, one call', () => {
    const first = vi.fn();
    const second = vi.fn();
    watchReturnFromGallery(first);
    stop = watchReturnFromGallery(second);
    window.dispatchEvent(new Event('focus'));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
