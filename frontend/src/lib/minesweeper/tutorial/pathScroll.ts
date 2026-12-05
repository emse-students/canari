/**
 * WHEN THE TUTORIAL PATH MAY MOVE THE PAGE (1.8.4-alpha.1, iPhone: the path opened scrolled by 53 pt, its
 * back link under the header). `scrollIntoView({ block: 'center' })` ALWAYS moves a page that overflows
 * by even a few points, and the basics tab (five tiles) overflows by exactly that much on a phone with
 * a home-indicator inset, while it fits on one without. A target already wholly in the visible band
 * needs no scroll, so the page keeps the top the layout gave it (`onNavigatingToEntry`).
 */

/** The vertical edges of a box, in viewport coordinates (what `getBoundingClientRect` gives). */
export interface VerticalSpan {
  top: number;
  bottom: number;
}

/**
 * Whether `target` lies wholly inside the band `[bandTop, bandBottom]` of the viewport: the scroller's
 * top edge down to the top of the pinned bottom sheet, which covers the rest of the scroller.
 */
export function isWithinBand(target: VerticalSpan, bandTop: number, bandBottom: number): boolean {
  return target.top >= bandTop && target.bottom <= bandBottom;
}
