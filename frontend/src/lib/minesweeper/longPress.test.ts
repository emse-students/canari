import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LongPress } from './longPress';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function make() {
  const onFire = vi.fn();
  return { lp: new LongPress({ delayMs: () => 350, onFire }), onFire };
}

describe('LongPress', () => {
  it('arms, then fires once on the held cell after the delay', () => {
    const { lp, onFire } = make();
    lp.arm(7);
    expect(lp.pending).toBe(true);
    vi.advanceTimersByTime(349);
    expect(onFire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    vi.advanceTimersByTime(2000);
    expect(onFire).toHaveBeenCalledExactlyOnceWith(7);
    expect(lp.pending).toBe(false);
    expect(lp.fired).toBe(true);
  });

  it('cancel and leave stop a pending hold', () => {
    const { lp, onFire } = make();
    lp.arm(1);
    lp.cancel();
    vi.advanceTimersByTime(1000);
    lp.arm(2);
    lp.leave();
    vi.advanceTimersByTime(1000);
    expect(onFire).not.toHaveBeenCalled();
    expect(lp.fired).toBe(false);
  });

  it('consumeFired is true once after a fire, then resets', () => {
    const { lp } = make();
    lp.arm(3);
    vi.advanceTimersByTime(400);
    expect(lp.consumeFired()).toBe(true);
    expect(lp.consumeFired()).toBe(false);
  });

  it('a new arm forgets a previous fired flag; only the primary button arms', () => {
    const { lp } = make();
    lp.arm(3);
    vi.advanceTimersByTime(400);
    lp.arm(4);
    expect(lp.fired).toBe(false);
    expect(LongPress.arms({ button: 0, altKey: false })).toBe(true);
    expect(LongPress.arms({ button: 2, altKey: false })).toBe(false);
    expect(LongPress.arms({ button: 0, altKey: true })).toBe(false);
  });
});
