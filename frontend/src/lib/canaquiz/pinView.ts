import { MAX_PIN_RATIO, MIN_PIN_RADIUS, MIN_PIN_RATIO } from './limits';

/**
 * How a pin question is drawn and answered. Pure, so the arithmetic is tested without a screen.
 * Every position is a SHARE of the image (0 to 1 across its width and down its height); the circle of
 * a pin question is a centre and a radius that is a share of the image WIDTH, with `ratio` (height over
 * width) turning that radius into a true circle on the picture (`pinDistance`, social-service).
 */

/** A spot on the image, as shares of its width and height. */
export interface PinPoint {
  x: number;
  y: number;
}

/** The correct area of a pin question, as the server sends it. */
export interface PinArea {
  cx: number;
  cy: number;
  r: number;
  ratio: number;
}

/** The smallest and the largest radius the author's slider offers (shares of the image width). */
export const PIN_RADIUS_MIN = MIN_PIN_RADIUS;
export const PIN_RADIUS_MAX = 0.5;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** A tap at client coordinates, as shares of the box it landed in (clamped: a tap on the border stays on the image). */
export function shareOf(
  clientX: number,
  clientY: number,
  box: { left: number; top: number; width: number; height: number }
): PinPoint {
  if (box.width <= 0 || box.height <= 0) return { x: 0.5, y: 0.5 };
  return {
    x: clamp((clientX - box.left) / box.width, 0, 1),
    y: clamp((clientY - box.top) / box.height, 0, 1),
  };
}

/** Moves a pin by `dx` and `dy` steps of `step` (a share), staying on the image: the keyboard way to place it. */
export function nudge(point: PinPoint | null, dx: number, dy: number, step = 0.02): PinPoint {
  const from = point ?? { x: 0.5, y: 0.5 };
  return { x: clamp(from.x + dx * step, 0, 1), y: clamp(from.y + dy * step, 0, 1) };
}

/** The `ratio` (height over width) of an image from its natural size; 1 when the size is unknown, clamped to what the server accepts. */
export function ratioOf(naturalWidth: number, naturalHeight: number): number {
  if (!(naturalWidth > 0) || !(naturalHeight > 0)) return 1;
  return clamp(naturalHeight / naturalWidth, MIN_PIN_RATIO, MAX_PIN_RATIO);
}

/** A radius (share of the width) from the author's range input, a whole percent of the width. */
export function radiusFromPercent(percent: number): number {
  if (!Number.isFinite(percent)) return PIN_RADIUS_MIN;
  return clamp(percent / 100, PIN_RADIUS_MIN, PIN_RADIUS_MAX);
}

/** The percent of the width a radius stands for, rounded, for the range input. */
export function radiusToPercent(r: number): number {
  return Math.round(clamp(r, PIN_RADIUS_MIN, PIN_RADIUS_MAX) * 100);
}

/**
 * The box of the circle on the picture, in percent of the picture: an ellipse `r` wide and `r / ratio`
 * tall in image shares, which is a circle once drawn on an image of that ratio.
 */
export function ellipseBox(area: PinArea): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  const rx = area.r;
  const ry = area.r / (area.ratio > 0 ? area.ratio : 1);
  return {
    left: (area.cx - rx) * 100,
    top: (area.cy - ry) * 100,
    width: rx * 2 * 100,
    height: ry * 2 * 100,
  };
}

/** A marker's position as CSS percentages. */
export function markerStyle(point: PinPoint): string {
  return `left:${(point.x * 100).toFixed(2)}%;top:${(point.y * 100).toFixed(2)}%`;
}

/** A point as whole percents across and down, for the spoken position. */
export function percentsOf(point: PinPoint): { x: number; y: number } {
  return { x: Math.round(point.x * 100), y: Math.round(point.y * 100) };
}
