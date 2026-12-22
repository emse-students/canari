/**
 * WHERE THE TIMETABLE HOVER CARD SITS, from the lesson's rectangle and the card's MEASURED height.
 *
 * The card stays beside the lesson, top-aligned with it, and is LIFTED just enough to end inside the
 * viewport: a lesson low on the screen used to push the card's bottom (its note, its description)
 * under the window edge, out of reach (owner, 2026-12-22). A card taller than the viewport is capped
 * to it and scrolls inside ({@link CardPlacement.maxHeight}).
 */

/** The margin kept between the card and the lesson, and between the card and the viewport edges. */
export const CARD_GAP = 8;

/** The card's width (Tailwind `w-72`), the room it needs beside the lesson before it flips left. */
export const CARD_WIDTH = 288;

/** A placement in viewport coordinates, for a `position: fixed` card. */
export interface CardPlacement {
  left: number;
  top: number;
  /** The tallest the card may be: the viewport minus a gap at each end. */
  maxHeight: number;
}

/**
 * Places the card beside `anchor` (right, or left when the right lacks room), top-aligned with it and
 * lifted so its measured `cardHeight` ends inside the viewport. A height of 0 (not yet measured) places
 * it at the lesson's top; the measure that follows lifts it.
 */
export function placeHoverCard(
  anchor: { top: number; left: number; right: number },
  cardHeight: number,
  viewport: { width: number; height: number }
): CardPlacement {
  const fitsRight = anchor.right + CARD_GAP + CARD_WIDTH <= viewport.width;
  const left = fitsRight
    ? anchor.right + CARD_GAP
    : Math.max(CARD_GAP, anchor.left - CARD_GAP - CARD_WIDTH);
  const maxHeight = Math.max(0, viewport.height - 2 * CARD_GAP);
  const height = Math.min(cardHeight, maxHeight);
  const lowest = viewport.height - CARD_GAP - height;
  const top = Math.max(CARD_GAP, Math.min(anchor.top, lowest));
  return { left, top, maxHeight };
}
