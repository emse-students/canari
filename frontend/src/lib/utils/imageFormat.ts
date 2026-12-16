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

/** Whether a WebP `head` declares transparency: the VP8X alpha flag, or the alpha bit of a VP8L header. */
export function webpMayHaveAlpha(head: Uint8Array): boolean {
  const chunk = ascii(head, 12, 4);
  if (chunk === 'VP8X') return (head[20] & 0x10) !== 0;
  if (chunk === 'VP8L') return ((head[24] >> 4) & 1) === 1;
  return false;
}

/** Whether a WebP `head` is ANIMATED (the VP8X animation flag): a canvas would keep one frame. */
export function isAnimatedWebp(head: Uint8Array): boolean {
  return ascii(head, 12, 4) === 'VP8X' && (head[20] & 0x02) !== 0;
}

/** What the chunks of a PNG, up to its first `IDAT`, say about it. */
export interface PngScan {
  /** An `acTL` chunk is present at a chunk boundary: an APNG, which a canvas would flatten. */
  animated: boolean;
  /** Transparency: colour type 4 or 6, or a colour type 0, 2 or 3 with a `tRNS` chunk. */
  alpha: boolean;
}

/** More chunks than this before the first `IDAT` is not a picture a camera or an editor wrote. */
export const MAX_PNG_CHUNKS_BEFORE_IDAT = 256;

/** A PNG with an absurd run of chunks before its pixels, refused by {@link scanPng}. */
export class PngChunkFloodError extends Error {
  constructor(readonly chunks: number) {
    super(`a PNG with more than ${chunks} chunks before its first IDAT`);
    this.name = 'PngChunkFloodError';
  }
}

/**
 * Walks a PNG chunk by chunk (never searching bytes, so a text chunk that merely CONTAINS `acTL` is
 * not an animation) until the first `IDAT`, at most {@link MAX_PNG_CHUNKS_BEFORE_IDAT} chunks far.
 * `read(at, length)` returns the bytes at an offset (a file slice), `size` is the file's length.
 * @throws PngChunkFloodError past the cap (each chunk is a slice read: a crafted run of empty chunks
 *   would cost one read per 12 bytes of the file)
 */
export async function scanPng(
  read: (at: number, length: number) => Promise<Uint8Array>,
  size: number
): Promise<PngScan> {
  let colour = -1;
  let animated = false;
  let trns = false;
  let at = 8;
  let walked = 0;
  while (at + 8 <= size) {
    if (walked++ >= MAX_PNG_CHUNKS_BEFORE_IDAT) {
      console.warn(
        `[media] PNG refused: more than ${MAX_PNG_CHUNKS_BEFORE_IDAT} chunks before IDAT`
      );
      throw new PngChunkFloodError(MAX_PNG_CHUNKS_BEFORE_IDAT);
    }
    const header = await read(at, 8);
    const length = new DataView(header.buffer, header.byteOffset, 8).getUint32(0, false);
    const type = ascii(header, 4, 4);
    if (type === 'IDAT' || type === 'IEND') break;
    if (type === 'IHDR' && length >= 10) colour = (await read(at + 8, 10))[9];
    else if (type === 'acTL') animated = true;
    else if (type === 'tRNS') trns = true;
    at += 12 + length;
  }
  return { animated, alpha: colour === 4 || colour === 6 || ([0, 2, 3].includes(colour) && trns) };
}
