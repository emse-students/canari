import { describe, expect, it } from 'vitest';
import { isAnimatedImage, mayHaveAlpha, sniffImageFormat } from './imageFormat';

const enc = (s: string) => Array.from(new TextEncoder().encode(s));
const pad = (bytes: number[], to = 32) =>
  new Uint8Array([...bytes, ...Array.from({ length: to }, () => 0)]);

const JPEG = pad([0xff, 0xd8, 0xff, 0xe1]);
const PNG = (colour: number) =>
  pad([
    0x89,
    ...enc('PNG'),
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    0,
    0,
    0,
    13,
    ...enc('IHDR'),
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    1,
    8,
    colour,
  ]);
const GIF = pad(enc('GIF89a'));
const WEBP = (chunk: string, flags: number) =>
  pad([...enc('RIFF'), 0, 0, 0, 0, ...enc('WEBP'), ...enc(chunk), 10, 0, 0, 0, flags]);
const FTYP = (brand: string) => pad([0, 0, 0, 24, ...enc('ftyp'), ...enc(brand)]);

describe('sniffImageFormat: every format, from the bytes', () => {
  it.each([
    ['jpeg', JPEG],
    ['png', PNG(2)],
    ['gif', GIF],
    ['webp', WEBP('VP8 ', 0)],
    ['heic', FTYP('heic')],
    ['heic', FTYP('mif1')],
    ['avif', FTYP('avif')],
    ['bmp', pad(enc('BM'))],
    ['tiff', pad([0x49, 0x49, 0x2a, 0])],
    ['tiff', pad([0x4d, 0x4d, 0, 0x2a])],
    ['unknown', pad(enc('%PDF-1.7'))],
    ['unknown', new Uint8Array(0)],
  ] as const)('%s', (format, bytes) => {
    expect(sniffImageFormat(bytes)).toBe(format);
  });

  it('does not take an MP4 or a MOV for a picture: their ftyp brands are not image brands', () => {
    for (const brand of ['isom', 'mp42', 'qt  ', 'M4A ']) {
      expect(sniffImageFormat(FTYP(brand))).toBe('unknown');
    }
  });

  it('ignores any label: only the bytes are read', () => {
    // A JPEG body is a JPEG whatever name or type it was given; the function takes no label at all.
    expect(sniffImageFormat(JPEG)).toBe('jpeg');
    expect(sniffImageFormat.length).toBe(1);
  });
});

describe('mayHaveAlpha', () => {
  it('reads the PNG colour type, the WebP flag and the VP8L bit', () => {
    expect(mayHaveAlpha(PNG(6), 'png')).toBe(true);
    expect(mayHaveAlpha(PNG(4), 'png')).toBe(true);
    expect(mayHaveAlpha(PNG(3), 'png')).toBe(true);
    expect(mayHaveAlpha(PNG(2), 'png')).toBe(false);
    expect(mayHaveAlpha(WEBP('VP8X', 0x10), 'webp')).toBe(true);
    expect(mayHaveAlpha(WEBP('VP8X', 0), 'webp')).toBe(false);
    expect(mayHaveAlpha(JPEG, 'jpeg')).toBe(false);
  });
});

describe('isAnimatedImage', () => {
  it('sees an animated WebP and an APNG, and not a still one', () => {
    expect(isAnimatedImage(WEBP('VP8X', 0x02), 'webp')).toBe(true);
    expect(isAnimatedImage(WEBP('VP8X', 0), 'webp')).toBe(false);
    const apng = pad([
      ...PNG(6),
      0,
      0,
      0,
      8,
      ...enc('acTL'),
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      ...enc('IDAT'),
    ]);
    expect(isAnimatedImage(apng, 'png')).toBe(true);
    const still = pad([...PNG(6), 0, 0, 0, 8, ...enc('IDAT'), 0, 0, ...enc('acTL')]);
    expect(isAnimatedImage(still, 'png')).toBe(false);
  });
});
