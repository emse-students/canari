import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COARSE_STEP_SECONDS,
  MIN_TRIM_SECONDS,
  formatClock,
  getVideoTrim,
  isWholeVideo,
  keyTarget,
  moveHandle,
  rangeSeconds,
  setVideoTrim,
} from './videoTrim';

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

describe('moveHandle', () => {
  const whole = { startSeconds: 0, endSeconds: 60 };
  it('moves a handle inside the video', () => {
    expect(moveHandle(whole, 'start', 12, 60)).toEqual({ startSeconds: 12, endSeconds: 60 });
    expect(moveHandle(whole, 'end', 30, 60)).toEqual({ startSeconds: 0, endSeconds: 30 });
  });
  it('clamps to the video', () => {
    expect(moveHandle(whole, 'start', -5, 60).startSeconds).toBe(0);
    expect(moveHandle(whole, 'end', 99, 60).endSeconds).toBe(60);
  });
  it('never lets a handle cross the other nor close the gap under the minimum', () => {
    const r = { startSeconds: 10, endSeconds: 20 };
    expect(moveHandle(r, 'start', 50, 60).startSeconds).toBe(20 - MIN_TRIM_SECONDS);
    expect(moveHandle(r, 'end', 0, 60).endSeconds).toBe(10 + MIN_TRIM_SECONDS);
  });
  it('a video shorter than the minimum keeps itself', () => {
    const r = { startSeconds: 0, endSeconds: 0.5 };
    expect(moveHandle(r, 'end', 0.1, 0.5)).toEqual({ startSeconds: 0, endSeconds: 0.5 });
  });
});

describe('keyTarget', () => {
  it('arrows step one second, Shift and PageUp/PageDown ten', () => {
    expect(keyTarget('ArrowRight', false, 5, 60)).toBe(6);
    expect(keyTarget('ArrowLeft', false, 5, 60)).toBe(4);
    expect(keyTarget('ArrowRight', true, 5, 60)).toBe(5 + COARSE_STEP_SECONDS);
    expect(keyTarget('PageDown', false, 25, 60)).toBe(15);
  });
  it('Home and End go to the ends; other keys are ignored', () => {
    expect(keyTarget('Home', false, 5, 60)).toBe(0);
    expect(keyTarget('End', false, 5, 60)).toBe(60);
    expect(keyTarget('a', false, 5, 60)).toBeNull();
  });
});

describe('the clock and the registry', () => {
  it('formats m:ss and h:mm:ss', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(75)).toBe('1:15');
    expect(formatClock(3725)).toBe('1:02:05');
  });
  it('knows a whole-video range and the kept length', () => {
    expect(isWholeVideo({ startSeconds: 0.01, endSeconds: 59.98 }, 60)).toBe(true);
    expect(isWholeVideo({ startSeconds: 1, endSeconds: 60 }, 60)).toBe(false);
    expect(rangeSeconds({ startSeconds: 4, endSeconds: 10 })).toBe(6);
  });
  it('remembers a trim per File object and forgets it on null', () => {
    const a = new File(['x'], 'a.mp4');
    const b = new File(['x'], 'a.mp4');
    setVideoTrim(a, { startSeconds: 1, endSeconds: 4 });
    expect(getVideoTrim(a)).toEqual({ startSeconds: 1, endSeconds: 4 });
    expect(getVideoTrim(b)).toBeUndefined();
    setVideoTrim(a, null);
    expect(getVideoTrim(a)).toBeUndefined();
  });
});
