/**
 * What a picked picture REALLY is, read from its first bytes, and the typed refusal for one that
 * cannot be cleaned of its metadata. `File.type` is the picker's guess (an extension, a provider's
 * label) and is never what decides whether a file may leave as it is (charter principle 1).
 */
import { m } from '$lib/paraglide/messages';

/** The formats told apart; `unknown` is anything else, including a corrupt or empty file. */
export type ImageFormat =
  | 'jpeg'
  | 'png'
  | 'webp'
  | 'gif'
  | 'heic'
  | 'avif'
  | 'tiff'
  | 'bmp'
  | 'unknown';

/** How many leading bytes {@link sniffImageFormat} needs. */
export const IMAGE_SNIFF_BYTES = 4096;

const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'];

const ascii = (b: Uint8Array, at: number, len: number): string =>
  String.fromCharCode(...b.subarray(at, at + len));

/** The format of `head` (the first {@link IMAGE_SNIFF_BYTES} bytes or more) by its magic bytes. */
export function sniffImageFormat(head: Uint8Array): ImageFormat {
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg';
  if (head[0] === 0x89 && ascii(head, 1, 3) === 'PNG') return 'png';
  if (ascii(head, 0, 3) === 'GIF') return 'gif';
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 4) === 'WEBP') return 'webp';
  if (ascii(head, 4, 4) === 'ftyp') {
    // An `ftyp` box also opens every MP4 and MOV: only the still-image brands are a picture here.
    const brand = ascii(head, 8, 4);
    if (brand === 'avif' || brand === 'avis') return 'avif';
    return HEIC_BRANDS.includes(brand) ? 'heic' : 'unknown';
  }
  if (ascii(head, 0, 2) === 'BM') return 'bmp';
  const tiff = ascii(head, 0, 4);
  if (tiff === 'II*\u0000' || tiff === 'MM\u0000*') return 'tiff';
  return 'unknown';
}

/**
 * A picture this device cannot re-encode, so its metadata (position, device, time) cannot be removed:
 * it is REFUSED, never sent whole. Typed so every screen that prepares a picture says why in words
 * ({@link imageNotCleanableMessage}) instead of branching on a message.
 */
export class ImageNotCleanableError extends Error {
  constructor(
    /** The sniffed format, for the log line whose rate says how often a format is refused. */
    readonly format: ImageFormat,
    readonly reason: 'undecodable' | 'no-canvas' | 'no-encoder'
  ) {
    super(`a ${format} picture cannot be cleaned of its metadata here (${reason})`);
    this.name = 'ImageNotCleanableError';
  }
}

/** The sentence for a refused picture, or `null` when `error` is anything else. */
export function imageNotCleanableMessage(error: unknown): string | null {
  return error instanceof ImageNotCleanableError ? m.image_not_cleanable() : null;
}

/**
 * Whether `head` is a picture that can carry TRANSPARENCY, so a JPEG re-encode (which has no alpha)
 * would paint it black. PNG: colour type 4 or 6 in the IHDR, or a palette (3, which may carry a
 * `tRNS`); WebP: the VP8X alpha flag, or the alpha bit of a lossless VP8L header; AVIF: assumed.
 */
export function mayHaveAlpha(head: Uint8Array, format: ImageFormat): boolean {
  if (format === 'png') return [3, 4, 6].includes(head[25]);
  if (format === 'avif') return true;
  if (format === 'webp') {
    const chunk = ascii(head, 12, 4);
    if (chunk === 'VP8X') return (head[20] & 0x10) !== 0;
    if (chunk === 'VP8L') return ((head[24] >> 4) & 1) === 1;
  }
  return false;
}

/**
 * Whether `head` is an ANIMATED picture a canvas would flatten to one frame: an animated WebP (the
 * VP8X animation flag) or an APNG (an `acTL` chunk before the image data). Kept as it is, like a GIF.
 */
export function isAnimatedImage(head: Uint8Array, format: ImageFormat): boolean {
  if (format === 'webp') return ascii(head, 12, 4) === 'VP8X' && (head[20] & 0x02) !== 0;
  if (format === 'png') {
    const text = ascii(head, 0, head.length);
    const animation = text.indexOf('acTL');
    return animation !== -1 && (text.indexOf('IDAT') === -1 || animation < text.indexOf('IDAT'));
  }
  return false;
}
