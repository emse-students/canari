import { describe, expect, it } from 'vitest';
import { IrregularGifError, cleanGif } from './gifClean';

const enc = (s: string) => Array.from(new TextEncoder().encode(s));
const text = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('');

const HEADER = [...enc('GIF89a'), 2, 0, 2, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255];
const LOOP = [0x21, 0xff, 11, ...enc('NETSCAPE2.0'), 3, 1, 0, 0, 0];
const GCE = (delay: number) => [0x21, 0xf9, 4, 0x04, delay, 0, 0, 0];
const XMP = [0x21, 0xff, 11, ...enc('XMP DataXMP'), 6, ...enc('GPS=48'), 0];
const COMMENT = [0x21, 0xfe, 5, ...enc('hello'), 0];
/** An image block: flags 0x40 = interlaced, 0x80 = local palette (of two colours). */
const image = (flags = 0, lzw = [2, 2, 0x4c, 1, 0]) => [
  0x2c,
  0,
  0,
  0,
  0,
  2,
  0,
  2,
  0,
  flags,
  ...(flags & 0x80 ? [9, 9, 9, 8, 8, 8] : []),
  ...lzw,
];
const TRAILER = [0x3b];

/** Two frames with a loop count, a delay each and an interlaced second image: what a real animation is. */
const ANIMATION = new Uint8Array([
  ...HEADER,
  ...LOOP,
  ...GCE(10),
  ...image(0),
  ...GCE(20),
  ...image(0x40 | 0x80),
  ...TRAILER,
]);

describe('cleanGif keeps what draws the picture and nothing else', () => {
  it('returns a regular multi-frame GIF with its loop count and interlaced frame byte for byte', () => {
    expect(cleanGif(ANIMATION)).toEqual(ANIMATION);
  });

  it('drops XMP, comments and trailing bytes, and keeps the frames and the loop count', () => {
    const dirty = new Uint8Array([
      ...HEADER,
      ...XMP,
      ...LOOP,
      ...GCE(10),
      ...COMMENT,
      ...image(0),
      ...GCE(20),
      ...image(0x40 | 0x80),
      ...TRAILER,
      ...enc('GPS=trailing'),
    ]);
    const out = cleanGif(dirty);
    expect(out).toEqual(ANIMATION);
    expect(text(out)).not.toContain('GPS');
    expect(text(out)).toContain('NETSCAPE2.0');
  });

  it('refuses a plain-text extension and an unknown block, never leaks them', () => {
    const plainText = new Uint8Array([...HEADER, 0x21, 0x01, 1, 0, 0, ...image(0), ...TRAILER]);
    expect(() => cleanGif(plainText)).toThrow(IrregularGifError);
    const unknown = new Uint8Array([...HEADER, 0x99, ...image(0), ...TRAILER]);
    expect(() => cleanGif(unknown)).toThrow(IrregularGifError);
    expect(() => cleanGif(new Uint8Array([...HEADER, ...TRAILER]))).toThrow(IrregularGifError);
  });
});

describe('cleanGif never hangs, whatever is cut', () => {
  it('ends with `21 FF` (the reproduced hang): a throw, at once', () => {
    expect(() => cleanGif(new Uint8Array([...HEADER, 0x21, 0xff]))).toThrow(IrregularGifError);
    expect(() => cleanGif(new Uint8Array([...HEADER, 0x21]))).toThrow(IrregularGifError);
    expect(() => cleanGif(new Uint8Array([...HEADER, 0x21, 0xff, 11, ...enc('NETSC')]))).toThrow(
      IrregularGifError
    );
  }, 2000);

  it('cut LZW data and a cut local palette are refused', () => {
    const cutLzw = new Uint8Array([...HEADER, ...image(0, [2, 5, 1, 2])]);
    expect(() => cleanGif(cutLzw)).toThrow(IrregularGifError);
    const cutPalette = new Uint8Array([...HEADER, ...image(0x80).slice(0, 12)]);
    expect(() => cleanGif(cutPalette)).toThrow(IrregularGifError);
  }, 2000);

  it('EVERY prefix of a real animation, and of a dirty one, is refused or cleaned in bounded time', () => {
    const dirty = new Uint8Array([
      ...HEADER,
      ...XMP,
      ...COMMENT,
      ...ANIMATION.slice(HEADER.length),
    ]);
    for (const source of [ANIMATION, dirty]) {
      for (let length = 0; length < source.length; length += 1) {
        // A prefix lacks the trailer, so every one of them must throw - none may return, none may spin.
        expect(() => cleanGif(source.subarray(0, length)), `prefix ${length}`).toThrow(
          IrregularGifError
        );
      }
    }
  }, 5000);
});
