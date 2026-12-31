import { describe, expect, it } from 'vitest';
import {
  PIN_RADIUS_MAX,
  PIN_RADIUS_MIN,
  ellipseBox,
  markerStyle,
  nudge,
  percentsOf,
  ratioOf,
  radiusFromPercent,
  radiusToPercent,
  shareOf,
} from './pinView';

const box = { left: 100, top: 50, width: 200, height: 100 };

describe('shareOf', () => {
  it('turns a tap into shares of the image box', () => {
    expect(shareOf(200, 100, box)).toEqual({ x: 0.5, y: 0.5 });
    expect(shareOf(100, 50, box)).toEqual({ x: 0, y: 0 });
  });
  it('keeps a tap beyond the border on the image', () => {
    expect(shareOf(900, -40, box)).toEqual({ x: 1, y: 0 });
  });
  it('falls back to the middle for an empty box', () => {
    expect(shareOf(5, 5, { left: 0, top: 0, width: 0, height: 0 })).toEqual({ x: 0.5, y: 0.5 });
  });
});

describe('nudge', () => {
  it('starts from the middle and stays on the image', () => {
    expect(nudge(null, 1, 0)).toEqual({ x: 0.52, y: 0.5 });
    expect(nudge({ x: 0.99, y: 0.01 }, 5, -5)).toEqual({ x: 1, y: 0 });
  });
});

describe('ratioOf', () => {
  it('is height over width, clamped to what the server accepts', () => {
    expect(ratioOf(800, 600)).toBe(0.75);
    expect(ratioOf(100, 5000)).toBe(10);
    expect(ratioOf(5000, 100)).toBe(0.1);
  });
  it('is 1 when the size is unknown', () => {
    expect(ratioOf(0, 0)).toBe(1);
    expect(ratioOf(NaN, 10)).toBe(1);
  });
});

describe('radius', () => {
  it('maps the range input to a share within the offered bounds', () => {
    expect(radiusFromPercent(10)).toBe(0.1);
    expect(radiusFromPercent(0)).toBe(PIN_RADIUS_MIN);
    expect(radiusFromPercent(99)).toBe(PIN_RADIUS_MAX);
    expect(radiusFromPercent(NaN)).toBe(PIN_RADIUS_MIN);
  });
  it('round-trips a whole percent', () => {
    expect(radiusToPercent(radiusFromPercent(23))).toBe(23);
  });
});

describe('ellipseBox', () => {
  it('draws a circle of radius r on a square image', () => {
    expect(ellipseBox({ cx: 0.5, cy: 0.5, r: 0.1, ratio: 1 })).toEqual({
      left: 40,
      top: 40,
      width: 20,
      height: 20,
    });
  });
  it('is flatter in image shares on a wide picture so it stays a circle', () => {
    const b = ellipseBox({ cx: 0.5, cy: 0.5, r: 0.1, ratio: 0.5 });
    expect(b.width).toBeCloseTo(20);
    expect(b.height).toBeCloseTo(40);
  });
});

describe('marker', () => {
  it('is placed in percent and spoken in whole percents', () => {
    expect(markerStyle({ x: 0.255, y: 1 })).toBe('left:25.50%;top:100.00%');
    expect(percentsOf({ x: 0.255, y: 0.5 })).toEqual({ x: 26, y: 50 });
  });
});
