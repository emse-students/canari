import { Log } from '$lib/utils/Log';

/**
 * THE AVATAR THE WEB DRAWS, AS A BITMAP FOR A NATIVE BUTTON (WP-G2's centre pill).
 *
 * The native pill cannot host the web's `Avatar`, `GroupAvatar` or channel glyph, and redrawing
 * each of them natively would be a second copy of three components. So this reads the RENDERED
 * node and paints what it shows: the photo when one has loaded, the glyph when it is an icon, and
 * otherwise the initials on their own background - plus the presence dot when the web shows one.
 * The colours are the node's computed ones, so they are the design tokens of the current theme.
 * A PLACEHOLDER (`.avatar-placeholder`, a gradient since #2776) has no `background-color` to read:
 * its two stops are read from the custom properties `app.css` resolves for its `data-hue`, and
 * painted as the same 135deg gradient - no second copy of the palette lives here.
 */

/** The bitmap's side in CSS pixels (the web pill's `h-8` avatar), drawn at 3x like the tab icons. */
const SIDE = 32;
const SCALE = 3;

/**
 * The loaded photo inside `root`, if any - a still-loading or broken one draws nothing, and so does
 * one the page may not READ: the avatar cache hands the `<img>` an API URL itself when its own
 * fetch got no answer (`AvatarDisplay.direct`), and on the native apps that URL is another origin,
 * whose pixels would taint the canvas and make `toDataURL` throw.
 *
 * ONE EXCEPTION, DECIDED AT THE IMAGE AND NOT HERE: an `<img crossorigin="anonymous">`
 * (`GroupAvatar`'s named-group picture, whose public media URL is another origin on the native
 * apps) only loads when the server granted CORS, and its pixels are then clean, so the canvas may
 * read it as it is. No second request is made: a `fetch` of the URL the `<img>` loaded without
 * CORS could be answered from the HTTP cache by an entry that carries no
 * `Access-Control-Allow-Origin`, and would be rejected.
 */
function loadedPhoto(root: HTMLElement): HTMLImageElement | null {
  const img = root.querySelector('img');
  if (!img || !img.complete || img.naturalWidth === 0) return null;
  if (img.crossOrigin === 'anonymous') return img;
  if (!/^(blob|data):/.test(img.currentSrc || img.src)) {
    Log.d('avatarBitmap', 'the photo is not readable here (a direct URL) - drawn without it');
    return null;
  }
  return img;
}

/** An SVG as an image, with `currentColor` resolved - an SVG loaded as an image has no context. */
async function svgImage(svg: SVGSVGElement): Promise<HTMLImageElement> {
  const color = getComputedStyle(svg).color;
  const markup = svg.outerHTML.replaceAll('currentColor', color);
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  await image.decode();
  return image;
}

/** The deepest element in `root` carrying text - the initials' own box, with their colours. */
function initialsBox(root: HTMLElement): HTMLElement | null {
  const boxes = [root, ...root.querySelectorAll<HTMLElement>('*')].filter(
    (el) => el.children.length === 0 && (el.textContent ?? '').trim().length > 0
  );
  return boxes.at(-1) ?? null;
}

/**
 * The colour the initials are drawn ON: the first painted background from their box up to `root`.
 * The box itself is usually transparent - `Avatar` paints its disc on a `div` and puts the initials
 * in a `span` inside it (`text-zoom-exempt`, since 2026-10-01) - and reading the span alone drew
 * bare yellow initials on the light glass, with no disc (iPhone 12, 2026-10-01).
 */
function paintedBackground(box: HTMLElement, root: HTMLElement): string | null {
  for (let el: HTMLElement | null = box; el; el = el === root ? null : el.parentElement) {
    const colour = getComputedStyle(el).backgroundColor;
    if (colour && colour !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(colour)) return colour;
  }
  return null;
}

/**
 * The two gradient stops the CSS paints on the placeholder inside `root`, or null when `root` holds
 * none. They are the COMPUTED `--avatar-hue-from/to` of the `.avatar-placeholder[data-hue]` rule,
 * so `app.css` stays the one source of the palette.
 */
export function placeholderStops(root: HTMLElement): { from: string; to: string } | null {
  const node = root.matches('.avatar-placeholder')
    ? root
    : root.querySelector<HTMLElement>('.avatar-placeholder');
  if (!node) return null;
  const style = getComputedStyle(node);
  const from = style.getPropertyValue('--avatar-hue-from').trim();
  const to = style.getPropertyValue('--avatar-hue-to').trim();
  if (!from || !to) {
    Log.i('avatarBitmap', `the placeholder (hue ${node.dataset.hue}) resolved no gradient stops`);
    return null;
  }
  return { from, to };
}

/** Fills the square with CSS's `linear-gradient(135deg, from, to)`: corner to corner on a square. */
function fillPlaceholderGradient(
  ctx: CanvasRenderingContext2D,
  side: number,
  stops: { from: string; to: string }
): void {
  const gradient = ctx.createLinearGradient(0, 0, side, side);
  gradient.addColorStop(0, stops.from);
  gradient.addColorStop(1, stops.to);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, side, side);
}

/** The web's `ring-2` around each face of an unnamed group, in CSS pixels. */
const FACE_RING = 2;

/**
 * Paints the avatar `root` shows into the circle of diameter `side` whose top-left corner is `(x, y)`
 * of `ctx`: the photo when one has loaded, the glyph when it is an icon, otherwise the initials on
 * their own background. Returns false (nothing painted) when `root` shows nothing yet.
 */
async function paintAvatarCircle(
  ctx: CanvasRenderingContext2D,
  root: HTMLElement,
  x: number,
  y: number,
  side: number
): Promise<boolean> {
  const photo = loadedPhoto(root);
  const svg = photo ? null : root.querySelector('svg');
  const initials = photo || svg ? null : initialsBox(root);
  if (!photo && !svg && !initials) return false;

  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.arc(side / 2, side / 2, side / 2, 0, Math.PI * 2);
  ctx.clip();
  if (photo) {
    const crop = Math.min(photo.naturalWidth, photo.naturalHeight);
    ctx.drawImage(
      photo,
      (photo.naturalWidth - crop) / 2,
      (photo.naturalHeight - crop) / 2,
      crop,
      crop,
      0,
      0,
      side,
      side
    );
  } else if (svg) {
    const stops = placeholderStops(root);
    if (stops) fillPlaceholderGradient(ctx, side, stops);
    // A glyph (a channel's `#`) sits in the middle of the circle at the size the web gives it.
    const image = await svgImage(svg);
    const glyph =
      (svg.getBoundingClientRect().width || SIDE * 0.56) * SCALE * (side / (SIDE * SCALE));
    ctx.drawImage(image, (side - glyph) / 2, (side - glyph) / 2, glyph, glyph);
  } else if (initials) {
    const style = getComputedStyle(initials);
    const stops = placeholderStops(root);
    const ground = stops ? null : paintedBackground(initials, root);
    if (stops) {
      fillPlaceholderGradient(ctx, side, stops);
    } else if (ground) {
      ctx.fillStyle = ground;
      ctx.fillRect(0, 0, side, side);
    } else {
      Log.d('avatarBitmap', 'the initials have no painted ground up to the avatar node');
    }
    ctx.fillStyle = style.color;
    ctx.font = `${style.fontWeight} ${side * 0.42}px ${style.fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((initials.textContent ?? '').trim(), side / 2, side / 2);
  }
  ctx.restore();
  return true;
}

/**
 * The faces of an UNNAMED group (`GroupAvatar`: the first member top-left, the second bottom-right,
 * each two thirds of the circle, a `ring-2` gap around it), painted the way the header draws them.
 * The gap is transparent, like the presence dot's, so the glass shows through where the web paints
 * its surface colour. Returns false when no face shows anything yet.
 */
async function paintUnnamedGroupFaces(
  ctx: CanvasRenderingContext2D,
  faces: HTMLElement[],
  side: number
): Promise<boolean> {
  Log.d('avatarBitmap', `an unnamed group: ${faces.length} face(s) drawn, not the first only`);
  const face = (side * 2) / 3;
  let painted = false;
  for (const [i, node] of faces.entries()) {
    const x = i === 0 ? 0 : side - face;
    const y = i === 0 ? 0 : side - face;
    if (i > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath();
      ctx.arc(x + face / 2, y + face / 2, face / 2 + FACE_RING * SCALE, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    painted = (await paintAvatarCircle(ctx, node, x, y, face)) || painted;
  }
  return painted;
}

/**
 * `root` (the node the web avatar is drawn in) as a PNG data URL, or null when it shows nothing
 * yet. The circle is the pill's; a square photo is cropped to it like `object-cover`. An unnamed
 * group draws its member faces, like the web header ([paintUnnamedGroupFaces]).
 */
export async function renderedAvatarPng(root: HTMLElement): Promise<string | null> {
  const side = SIDE * SCALE;
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d canvas to rasterise an avatar');

  const faces = [...root.querySelectorAll<HTMLElement>('[data-unnamed-group-face]')];
  const painted =
    faces.length > 0
      ? await paintUnnamedGroupFaces(ctx, faces, side)
      : await paintWholeCircle(ctx, root, side);
  if (!painted) {
    Log.d('avatarBitmap', 'the avatar draws nothing yet');
    return null;
  }

  // The presence dot, where the web draws it: bottom right, with a transparent gap around it so
  // the glass shows through - where the web draws that gap as a ring in the surface colour.
  const dot = root.querySelector<HTMLElement>('[data-presence-dot]');
  if (dot) {
    const radius = side * 0.16;
    const centre = side - radius * 1.25;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.arc(centre, centre, radius + SCALE * 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    ctx.beginPath();
    ctx.arc(centre, centre, radius, 0, Math.PI * 2);
    ctx.fillStyle = getComputedStyle(dot).backgroundColor;
    ctx.fill();
  }
  return canvas.toDataURL('image/png');
}

/** One avatar filling the whole bitmap. */
function paintWholeCircle(
  ctx: CanvasRenderingContext2D,
  root: HTMLElement,
  side: number
): Promise<boolean> {
  return paintAvatarCircle(ctx, root, 0, 0, side);
}
