// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { edgeBackOff } from './edgeBackOff';

function install() {
  const bridge = {
    setRightBand: vi.fn(),
    clearRightBand: vi.fn(),
    setLeftBand: vi.fn(),
    clearLeftBand: vi.fn(),
  };
  (window as unknown as { canariGestures?: unknown }).canariGestures = bridge;
  return bridge;
}

function board(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  el.getBoundingClientRect = () => ({ top: 0, bottom: 600 }) as DOMRect;
  return el;
}

describe('edgeBackOff', () => {
  afterEach(() => {
    delete (window as unknown as { canariGestures?: unknown }).canariGestures;
    vi.unstubAllGlobals();
  });

  it('excludes both edges and marks the node while mounted, and undoes both on destroy', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
    const bridge = install();
    const node = board();
    const action = edgeBackOff(node);
    expect(bridge.setLeftBand).toHaveBeenCalledWith(0, 600);
    expect(bridge.setRightBand).toHaveBeenCalledWith(0, 600);
    expect(node.hasAttribute('data-swipe-back-off')).toBe(true);
    action.destroy();
    expect(bridge.clearLeftBand).toHaveBeenCalledTimes(1);
    expect(bridge.clearRightBand).toHaveBeenCalledTimes(1);
    expect(node.hasAttribute('data-swipe-back-off')).toBe(false);
  });

  it('still marks the node and does not throw without a native bridge', () => {
    const node = board();
    const action = edgeBackOff(node);
    expect(node.hasAttribute('data-swipe-back-off')).toBe(true);
    expect(() => action.destroy()).not.toThrow();
  });
});
