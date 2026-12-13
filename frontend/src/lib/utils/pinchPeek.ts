/**
 * PINCH-TO-PEEK, the pure half (owner, 2026-12-13): two fingers on a photo enlarge it under the
 * fingers, it follows them, and it goes back when they lift - Instagram's gesture, in the feed and in
 * the CanaReels viewer. The DOM half is `actions/pinchPeek.ts`; everything that can be said without a
 * browser is here, so the arithmetic and the decisions are pinned by `pinchPeek.test.ts`.
 *
 * THE SCALE MATHS IS NOT RE-WRITTEN: the transform that holds the pinch's starting midpoint under the
 * fingers is `zoomAboutPivot` of `pinchZoom.ts`, the one the photo viewer and the PDF reader share,
 * and the midpoint / distance of two touches are its `touchMidpoint` / `touchDistance`. What this
 * file adds is the FOLLOWING (the midpoint's travel since the start) and the phase decision.
 */
import { zoomAboutPivot, touchDistance, touchMidpoint, type ZoomTransform } from './pinchZoom';
import { clamp } from './viewerGestures';

/** A pointer on screen, in viewport coordinates. */
export interface PeekPointer {
  clientX: number;
  clientY: number;
}

/** The largest enlargement while peeking: a photo is read, not inspected (the viewer does that). */
export const PEEK_MAX_SCALE = 4;

/** The scrim behind the enlarged photo is never darker than this fraction of full opacity. */
export const PEEK_SCRIM_MAX_OPACITY = 0.6;

/** The scale at which the scrim has reached {@link PEEK_SCRIM_MAX_OPACITY}. */
export const PEEK_SCRIM_FULL_AT = 2;

/**
 * What the gesture is doing, decided from the POINTER COUNT alone - never from a clock:
 * - `idle`: fewer than two pointers on the photo, and no peek under way - the page's own gestures
 *   (scroll, tap, double tap, swipe) own the touch;
 * - `peeking`: exactly two pointers - the photo is enlarged and follows them;
 * - `releasing`: a peek was under way and a finger lifted - the photo goes back, whatever the other
 *   finger does next.
 */
export type PeekPhase = 'idle' | 'peeking' | 'releasing';

/** The phase after a pointer count change, given the phase before. */
export function nextPeekPhase(phase: PeekPhase, pointers: number): PeekPhase {
  if (phase === 'peeking') return pointers === 2 ? 'peeking' : 'releasing';
  // A release is final for its sequence: the finger left on the glass does not restart a peek.
  if (phase === 'releasing') return pointers === 0 ? 'idle' : 'releasing';
  return pointers === 2 ? 'peeking' : 'idle';
}

/** Where the pinch began, measured once when the second finger landed. */
export interface PeekStart {
  /** Midpoint of the two fingers, viewport coordinates. */
  midX: number;
  midY: number;
  /** Distance between the two fingers. */
  distance: number;
  /** Centre of the photo's box, viewport coordinates. */
  centreX: number;
  centreY: number;
}

/** Measures {@link PeekStart} from the two pointers and the photo's rect. */
export function peekStart(
  a: PeekPointer,
  b: PeekPointer,
  rect: { left: number; top: number; width: number; height: number }
): PeekStart {
  const mid = touchMidpoint(a, b);
  return {
    midX: mid.x,
    midY: mid.y,
    distance: touchDistance(a, b),
    centreX: rect.left + rect.width / 2,
    centreY: rect.top + rect.height / 2,
  };
}

/**
 * The transform of the enlarged photo for the fingers where they are NOW.
 *
 * The content point under the starting midpoint stays under the midpoint as it travels: scale about
 * that point (`zoomAboutPivot` from the identity), then add the midpoint's displacement. The scale
 * never goes under 1 (a peek enlarges; it never shrinks the photo) nor over {@link PEEK_MAX_SCALE}.
 * Degenerate input (fingers on the same point at the start, non-finite numbers) yields the identity
 * rather than a NaN transform, which CSS would drop silently.
 */
export function peekTransform(start: PeekStart, a: PeekPointer, b: PeekPointer): ZoomTransform {
  const identity: ZoomTransform = { scale: 1, tx: 0, ty: 0 };
  const now = touchMidpoint(a, b);
  const distance = touchDistance(a, b);
  if (![start.distance, distance, now.x, now.y].every(Number.isFinite)) return identity;
  if (!(start.distance > 0)) return identity;

  const zoomed = zoomAboutPivot({
    ...identity,
    nextScale: distance / start.distance,
    pivotX: start.midX - start.centreX,
    pivotY: start.midY - start.centreY,
    minScale: 1,
    maxScale: PEEK_MAX_SCALE,
  });
  return {
    scale: zoomed.scale,
    tx: zoomed.tx + (now.x - start.midX),
    ty: zoomed.ty + (now.y - start.midY),
  };
}

/** Opacity of the scrim for a scale: nothing at 1, full at {@link PEEK_SCRIM_FULL_AT}. */
export function peekScrimOpacity(scale: number): number {
  if (!Number.isFinite(scale)) return 0;
  const progress = clamp((scale - 1) / (PEEK_SCRIM_FULL_AT - 1), 0, 1);
  return progress * PEEK_SCRIM_MAX_OPACITY;
}

/** The CSS `transform` of a {@link ZoomTransform}, about the box's centre. */
export function peekTransformCss(t: ZoomTransform): string {
  return `translate(${t.tx}px, ${t.ty}px) scale(${t.scale})`;
}
