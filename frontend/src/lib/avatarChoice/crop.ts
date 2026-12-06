/**
 * THE SQUARE A MEMBER CUTS OUT OF ONE OF THEIR MIGALLERY PHOTOS (owner, 2026-12-06).
 *
 * The client chooses the square and sends three integers, never pixels: `x` and `y` are per-mille of
 * the preview's width and height (the square's left and top), `s` is per-mille of its SHORTER side.
 * MiGallery cuts it and refuses one that leaves the photo or does not hold the member's whole face,
 * so a crop can never be aimed at the bystanders. This module is the same rule applied BEFORE the
 * request, so the picker never offers a square the server would refuse.
 */

/** A square, in the per-mille integers the server takes. */
export interface Square {
  x: number;
  y: number;
  s: number;
}

/** The member's face in a photo, as fractions 0..1 of the image. */
export interface FaceBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The face is shown with this share of the square around it by default (as MiGallery's own crop). */
const DEFAULT_FACE_SHARE = 0.62;

/** Headroom over the face's own extent, so per-mille rounding can never put an edge of the face outside. */
const FACE_MARGIN = 1.04;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** The smallest side (px) a square may have: the face's larger extent, with headroom, within the photo. */
export function minSidePx(face: FaceBox, width: number, height: number): number {
  return Math.min(Math.max(face.w * width, face.h * height) * FACE_MARGIN, Math.min(width, height));
}

/** The square in pixels of the preview, for drawing it. */
export function squarePx(sq: Square, width: number, height: number) {
  return {
    left: (sq.x / 1000) * width,
    top: (sq.y / 1000) * height,
    side: (sq.s / 1000) * Math.min(width, height),
  };
}

/**
 * The integer per-mille nearest to `px` (of `extent`) that stays within the legal pixel range
 * [`lo`, `hi`]. When rounding leaves no integer in a very tight range (a tiny face), the nearest
 * integer to the middle is taken - the server's one pixel of slack covers it.
 */
function perMille(px: number, extent: number, lo: number, hi: number): number {
  const first = Math.ceil((lo / extent) * 1000);
  const last = Math.floor((hi / extent) * 1000);
  const want = Math.round((px / extent) * 1000);
  if (first > last) return clamp(Math.round(((lo + hi) / 2 / extent) * 1000), 0, 1000);
  return clamp(want, first, last);
}

/**
 * The legal square nearest to the one asked for: its side between the face's extent and the
 * photo's shorter side, inside the photo, and holding the whole face box. Pure and idempotent.
 * The side is rounded FIRST, and the position is then chosen among the integers that keep the
 * face inside the rounded side, so rounding can never push an edge of the face out of the square.
 */
export function legalSquare(
  want: { leftPx: number; topPx: number; sidePx: number },
  face: FaceBox,
  width: number,
  height: number
): Square {
  const shorter = Math.min(width, height);
  const minS = Math.min(1000, Math.ceil((minSidePx(face, width, height) / shorter) * 1000));
  const s = clamp(Math.floor((want.sidePx / shorter) * 1000), minS, 1000);
  const side = (s / 1000) * shorter;
  const fx1 = face.x * width;
  const fy1 = face.y * height;
  const fx2 = (face.x + face.w) * width;
  const fy2 = (face.y + face.h) * height;
  // The face must stay inside: left in [fx2 - side, fx1], and the square inside the photo.
  return {
    x: perMille(want.leftPx, width, Math.max(0, fx2 - side), Math.min(fx1, width - side)),
    y: perMille(want.topPx, height, Math.max(0, fy2 - side), Math.min(fy1, height - side)),
    s,
  };
}

/** Where a square starts: centred on the face, the face filling about 62% of it. */
export function defaultSquare(face: FaceBox, width: number, height: number): Square {
  const side = Math.max(face.w * width, face.h * height) / DEFAULT_FACE_SHARE;
  const cx = (face.x + face.w / 2) * width;
  const cy = (face.y + face.h / 2) * height;
  return legalSquare(
    { leftPx: cx - side / 2, topPx: cy - side / 2, sidePx: side },
    face,
    width,
    height
  );
}

/** Whether a stored or computed square holds the face and stays in the photo (the server's rule, one pixel of slack). */
export function squareIsLegal(sq: Square, face: FaceBox, width: number, height: number): boolean {
  const { left, top, side } = squarePx(sq, width, height);
  if (sq.s < 1 || left + side > width + 1 || top + side > height + 1) return false;
  return (
    face.x * width >= left - 1 &&
    face.y * height >= top - 1 &&
    (face.x + face.w) * width <= left + side + 1 &&
    (face.y + face.h) * height <= top + side + 1
  );
}
