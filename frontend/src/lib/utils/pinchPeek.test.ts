import { describe, expect, it } from 'vitest';
import {
  PEEK_MAX_SCALE,
  PEEK_SCRIM_MAX_OPACITY,
  nextPeekPhase,
  peekScrimOpacity,
  peekStart,
  peekTransform,
  peekTransformCss,
} from './pinchPeek';

const pt = (x: number, y: number) => ({ clientX: x, clientY: y });
const RECT = { left: 0, top: 100, width: 400, height: 300 };

describe('nextPeekPhase: the pointer count decides, never a clock', () => {
  it('one finger is never a peek', () => {
    expect(nextPeekPhase('idle', 1)).toBe('idle');
    expect(nextPeekPhase('idle', 0)).toBe('idle');
  });

  it('the second finger starts it, the third or a lift ends it', () => {
    expect(nextPeekPhase('idle', 2)).toBe('peeking');
    expect(nextPeekPhase('peeking', 2)).toBe('peeking');
    expect(nextPeekPhase('peeking', 1)).toBe('releasing');
    expect(nextPeekPhase('peeking', 3)).toBe('releasing');
    expect(nextPeekPhase('peeking', 0)).toBe('releasing');
  });

  it('a release is final for its sequence: the finger left on the glass does not restart it', () => {
    expect(nextPeekPhase('releasing', 1)).toBe('releasing');
    expect(nextPeekPhase('releasing', 2)).toBe('releasing');
    expect(nextPeekPhase('releasing', 0)).toBe('idle');
  });
});

describe('peekTransform', () => {
  const start = peekStart(pt(150, 250), pt(250, 250), RECT);

  it('measures the midpoint, the distance and the photo centre', () => {
    expect(start).toEqual({ midX: 200, midY: 250, distance: 100, centreX: 200, centreY: 250 });
  });

  it('is the identity while the fingers have not moved', () => {
    expect(peekTransform(start, pt(150, 250), pt(250, 250))).toEqual({ scale: 1, tx: 0, ty: 0 });
  });

  it('scales by the ratio of the finger distances, about the pinch centre', () => {
    // Spread to 200 about the same midpoint, which is the photo's centre: no translation.
    const t = peekTransform(start, pt(100, 250), pt(300, 250));
    expect(t.scale).toBeCloseTo(2);
    expect(t.tx).toBeCloseTo(0);
    expect(t.ty).toBeCloseTo(0);
  });

  it('keeps the point under the starting midpoint under the fingers', () => {
    // Pinch left of the centre: midpoint (100, 250) is 100px left of the centre (200, 250).
    const s = peekStart(pt(50, 250), pt(150, 250), RECT);
    const t = peekTransform(s, pt(0, 250), pt(200, 250));
    // The content point at -100 from the centre, scaled x2, sits at -200 + tx: tx must put it back at -100.
    expect(t.scale).toBeCloseTo(2);
    expect(-100 * t.scale + t.tx).toBeCloseTo(-100);
  });

  it('follows the midpoint as it travels', () => {
    const t = peekTransform(start, pt(170, 290), pt(270, 290));
    expect(t.scale).toBeCloseTo(1);
    expect(t.tx).toBeCloseTo(20);
    expect(t.ty).toBeCloseTo(40);
  });

  it('never shrinks the photo and never passes the ceiling', () => {
    expect(peekTransform(start, pt(190, 250), pt(210, 250)).scale).toBe(1);
    expect(peekTransform(start, pt(-1000, 250), pt(1000, 250)).scale).toBe(PEEK_MAX_SCALE);
  });

  it('returns the identity rather than a NaN transform on degenerate input', () => {
    const same = peekStart(pt(10, 10), pt(10, 10), RECT);
    expect(peekTransform(same, pt(0, 0), pt(50, 50))).toEqual({ scale: 1, tx: 0, ty: 0 });
    expect(peekTransform(start, pt(NaN, 0), pt(1, 1))).toEqual({ scale: 1, tx: 0, ty: 0 });
  });
});

describe('peekScrimOpacity and peekTransformCss', () => {
  it('fades the scrim in with the enlargement, capped', () => {
    expect(peekScrimOpacity(1)).toBe(0);
    expect(peekScrimOpacity(1.5)).toBeCloseTo(PEEK_SCRIM_MAX_OPACITY / 2);
    expect(peekScrimOpacity(3)).toBe(PEEK_SCRIM_MAX_OPACITY);
    expect(peekScrimOpacity(NaN)).toBe(0);
  });

  it('writes a CSS transform', () => {
    expect(peekTransformCss({ scale: 2, tx: 3, ty: -4 })).toBe('translate(3px, -4px) scale(2)');
  });
});
