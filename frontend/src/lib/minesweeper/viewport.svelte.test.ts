// @vitest-environment happy-dom
/**
 * THE SHARED ZOOM AND PAN (owner, 2026-12-01): the game and the replay drive this one class. Pinned with synthetic pointer
 * events: the order of the owner hooks (a view gesture starts, a release comes after the pointer is forgotten), the
 * swallowed trailing click that clears itself, a pinch held to the game zoom bounds, and the one double-tap detector.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_SCALE, minScaleFor } from './view';
import { DOUBLE_TAP_MS, MinesweeperViewport, PAN_THRESHOLD_PX } from './viewport.svelte';

const INSETS = { top: 8, right: 8, bottom: 8, left: 8 };

/** A viewport 400 x 600 over a board layer of 231 x 231 px, as the replay draws it. */
function make(
  hooks: { onViewGesture?: (k: 'pan' | 'pinch') => void; onRelease?: () => void } = {}
) {
  const viewportEl = document.createElement('div');
  const layerEl = document.createElement('div');
  Object.defineProperty(viewportEl, 'clientWidth', { value: 400 });
  Object.defineProperty(viewportEl, 'clientHeight', { value: 600 });
  Object.defineProperty(layerEl, 'offsetWidth', { value: 231 });
  Object.defineProperty(layerEl, 'offsetHeight', { value: 231 });
  viewportEl.setPointerCapture = () => {};
  const vp = new MinesweeperViewport({ insets: INSETS, transitionMs: () => 220, ...hooks });
  vp.viewportEl = viewportEl;
  vp.layerEl = layerEl;
  vp.centerView();
  return vp;
}

const ptr = (id: number, x: number, y: number, extra: Partial<PointerEvent> = {}) =>
  ({
    pointerId: id,
    clientX: x,
    clientY: y,
    button: 0,
    altKey: false,
    pointerType: 'touch',
    type: 'pointerdown',
    preventDefault() {},
    ...extra,
  }) as unknown as PointerEvent;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('MinesweeperViewport gestures', () => {
  it('calls onViewGesture("pan") once the drag passes the threshold, and onRelease after the pointer is forgotten', () => {
    const log: string[] = [];
    let release: { count: number; justPanned: boolean } | null = null;
    const vp = make({
      onViewGesture: (k) => log.push(k),
      onRelease: () => {
        release = { count: vp.pointerCount, justPanned: vp.justPanned };
        log.push('release');
      },
    });
    vp.handlePointerDown(ptr(1, 100, 100));
    vp.handlePointerMove(ptr(1, 100 + PAN_THRESHOLD_PX - 1, 100, { type: 'pointermove' }));
    expect(log).toEqual([]);
    vp.handlePointerMove(ptr(1, 100 + PAN_THRESHOLD_PX + 5, 100, { type: 'pointermove' }));
    expect(log).toEqual(['pan']);
    expect(vp.justPanned).toBe(true);
    vp.handlePointerUp(ptr(1, 120, 100, { type: 'pointerup', pointerType: 'mouse' }));
    expect(log).toEqual(['pan', 'release']);
    // The pointer was already deleted, and the pan flag was still up (the trailing click is swallowed).
    expect(release).toEqual({ count: 0, justPanned: true });
  });

  it('clears the swallowed-click flag on the next tick, so the NEXT tap is a real one', () => {
    const vp = make();
    vp.handlePointerDown(ptr(1, 100, 100));
    vp.handlePointerMove(ptr(1, 160, 100, { type: 'pointermove' }));
    vp.handlePointerUp(ptr(1, 160, 100, { type: 'pointerup', pointerType: 'mouse' }));
    expect(vp.justPanned).toBe(true);
    vi.advanceTimersByTime(1);
    expect(vp.justPanned).toBe(false);
  });

  it('a plain tap is never a view gesture', () => {
    const log: string[] = [];
    const vp = make({ onViewGesture: (k) => log.push(k) });
    vp.handlePointerDown(ptr(1, 100, 100));
    vp.handlePointerUp(ptr(1, 100, 100, { type: 'pointerup' }));
    expect(log).toEqual([]);
    expect(vp.justPanned).toBe(false);
  });

  it('a second finger starts a pinch, held between the fit floor and MAX_SCALE', () => {
    const log: string[] = [];
    const vp = make({ onViewGesture: (k) => log.push(k) });
    const fit = vp.fitScale;
    vp.handlePointerDown(ptr(1, 190, 300));
    vp.handlePointerDown(ptr(2, 210, 300));
    expect(log).toEqual(['pinch']);
    // Spread far apart: capped at the game maximum.
    vp.handlePointerMove(ptr(1, 0, 300, { type: 'pointermove' }));
    vp.handlePointerMove(ptr(2, 400, 300, { type: 'pointermove' }));
    expect(vp.scale).toBe(MAX_SCALE);
    // Squeeze them together: never below the floor (`minScaleFor` of the fit).
    vp.handlePointerMove(ptr(1, 199, 300, { type: 'pointermove' }));
    vp.handlePointerMove(ptr(2, 201, 300, { type: 'pointermove' }));
    expect(vp.scale).toBe(minScaleFor(fit));
    vp.handlePointerUp(ptr(1, 199, 300, { type: 'pointerup' }));
    vp.handlePointerUp(ptr(2, 201, 300, { type: 'pointerup' }));
    expect(vp.pointerCount).toBe(0);
  });
});

describe('MinesweeperViewport double-tap', () => {
  it('zooms on the second tap of the same key within the window, and only then', () => {
    const vp = make();
    const fit = vp.scale;
    expect(vp.doubleTap('a', 200, 300)).toBe(false);
    expect(vp.doubleTap('b', 200, 300)).toBe(false);
    expect(vp.doubleTap('b', 200, 300)).toBe(true);
    expect(vp.scale).toBeGreaterThan(fit);
    // A tap that follows a pair starts a new pair.
    expect(vp.doubleTap('b', 200, 300)).toBe(false);
  });

  it('does not zoom when the second tap is too late, or after resetTap', () => {
    const vp = make();
    const now = performance.now();
    vp.doubleTap('a', 200, 300);
    vi.spyOn(performance, 'now').mockReturnValue(now + DOUBLE_TAP_MS + 10);
    expect(vp.doubleTap('a', 200, 300)).toBe(false);
    vp.resetTap();
    expect(vp.doubleTap('a', 200, 300)).toBe(false);
  });

  it('layerStyle carries the view, and a transition only while a zoom animates', () => {
    const vp = make();
    expect(vp.layerStyle).toContain('scale(');
    expect(vp.layerStyle).toContain('transition: none');
    vp.toggleZoomAt(200, 300);
    expect(vp.layerStyle).toContain('transition: transform 220ms ease-out');
    vp.dispose();
    expect(vp.layerStyle).toContain('transition: none');
  });
});
