/**
 * Rewrites a GIF keeping ONLY what draws it: the header, the screen descriptor and its palette, the
 * Graphic Control extensions (timing, transparency), the `NETSCAPE2.0` loop count and the image blocks.
 * XMP and every other application extension, comments and trailing bytes are dropped. A GIF is
 * the one picture the canvas cannot re-encode (one frame would be left), so this is its allowlist
 * (charter principle 1); ANYTHING irregular makes it throw, and the caller refuses the file - the
 * original bytes are never the fallback.
 */

/** A GIF whose structure is not the regular one this rewriter accepts. */
export class IrregularGifError extends Error {
  constructor(reason: string) {
    super(`irregular GIF: ${reason}`);
    this.name = 'IrregularGifError';
  }
}

const ascii = (b: Uint8Array, at: number, len: number): string =>
  String.fromCharCode(...b.subarray(at, at + len));

/** Throws unless `n` bytes exist from `at`: EVERY read below is preceded by one of these. */
function need(bytes: Uint8Array, at: number, n: number, what: string): void {
  if (!Number.isInteger(at) || at < 0 || at + n > bytes.length) {
    throw new IrregularGifError(`${what} runs past the end`);
  }
}

/** The end (exclusive) of the data sub-blocks starting at `at`, or a throw when they are cut. */
function endOfSubBlocks(bytes: Uint8Array, at: number): number {
  // A non-integer start would make the loop below never end (NaN compares false with everything).
  if (!Number.isInteger(at) || at < 0) throw new IrregularGifError('sub-blocks start is invalid');
  let i = at;
  for (;;) {
    need(bytes, i, 1, 'sub-block');
    const size = bytes[i];
    i += 1 + size;
    if (size === 0) return i;
  }
}

/** `bytes` as a GIF without metadata; throws {@link IrregularGifError} on any irregularity. */
export function cleanGif(bytes: Uint8Array): Uint8Array {
  need(bytes, 0, 13, 'header');
  const signature = ascii(bytes, 0, 6);
  if (signature !== 'GIF87a' && signature !== 'GIF89a') throw new IrregularGifError('signature');
  const kept: Uint8Array[] = [];
  let at = 13 + (bytes[10] & 0x80 ? 3 * 2 ** ((bytes[10] & 7) + 1) : 0);
  need(bytes, 0, at, 'palette');
  kept.push(bytes.subarray(0, at));
  let images = 0;
  for (;;) {
    need(bytes, at, 1, 'block');
    const marker = bytes[at];
    if (marker === 0x3b) {
      kept.push(bytes.subarray(at, at + 1));
      break;
    }
    if (marker === 0x2c) {
      need(bytes, at, 10, 'image descriptor');
      const start = at;
      const palette = bytes[at + 9] & 0x80 ? 3 * 2 ** ((bytes[at + 9] & 7) + 1) : 0;
      at += 10;
      need(bytes, at, palette + 1, 'local palette');
      at += palette + 1; // the palette, then the LZW minimum code size
      at = endOfSubBlocks(bytes, at);
      kept.push(bytes.subarray(start, at));
      images += 1;
    } else if (marker === 0x21) {
      need(bytes, at, 2, 'extension');
      const label = bytes[at + 1];
      const start = at;
      if (label === 0xf9) {
        need(bytes, at, 8, 'graphic control');
        if (bytes[at + 2] !== 4) throw new IrregularGifError('graphic control size');
        at += 8;
        kept.push(bytes.subarray(start, at));
      } else if (label === 0xff) {
        need(bytes, at, 3, 'application extension');
        const idSize = bytes[at + 2];
        const end = endOfSubBlocks(bytes, at + 3 + idSize);
        // Only now is the identifier known to lie inside the file.
        if (idSize === 11 && ascii(bytes, at + 3, 11) === 'NETSCAPE2.0') {
          kept.push(bytes.subarray(start, end));
        }
        at = end;
      } else if (label === 0xfe) {
        at = endOfSubBlocks(bytes, at + 2);
      } else {
        // A plain-text extension (or any unknown one) is irregular here: refused, never leaked.
        throw new IrregularGifError(`extension 0x${label.toString(16)}`);
      }
    } else {
      throw new IrregularGifError(`block 0x${marker.toString(16)}`);
    }
  }
  if (images === 0) throw new IrregularGifError('no image');
  const out = new Uint8Array(kept.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of kept) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
