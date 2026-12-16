import { describe, expect, it } from 'vitest';
import {
  MAX_PNG_CHUNKS_BEFORE_IDAT,
  PngChunkFloodError,
  isAnimatedWebp,
  scanPng,
  sniffImageFormat,
  webpMayHaveAlpha,
} from './imageFormat';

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

describe('webpMayHaveAlpha and isAnimatedWebp', () => {
  it('read the VP8X flags and the VP8L alpha bit', () => {
    expect(webpMayHaveAlpha(WEBP('VP8X', 0x10))).toBe(true);
    expect(webpMayHaveAlpha(WEBP('VP8X', 0))).toBe(false);
    expect(isAnimatedWebp(WEBP('VP8X', 0x02))).toBe(true);
    expect(isAnimatedWebp(WEBP('VP8X', 0))).toBe(false);
    expect(isAnimatedWebp(WEBP('VP8 ', 0))).toBe(false);
  });
});

/** A PNG as bytes: signature, IHDR of the colour type, then the given chunks as [type, length]. */
function pngBytes(
  colour: number,
  chunks: [string, number][],
  dataOf?: (type: string) => number[] | undefined
) {
  const chunk = (type: string, length: number, data?: number[]) => [
    (length >>> 24) & 0xff,
    (length >>> 16) & 0xff,
    (length >>> 8) & 0xff,
    length & 0xff,
    ...enc(type),
    ...(data ?? dataOf?.(type) ?? Array.from({ length }, () => 0)),
    0,
    0,
    0,
    0,
  ];
  return new Uint8Array([
    0x89,
    ...enc('PNG'),
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk('IHDR', 13, [0, 0, 0, 1, 0, 0, 0, 1, 8, colour, 0, 0, 0]),
    ...chunks.flatMap(([type, length]) => chunk(type, length)),
  ]);
}
const readerOf = (bytes: Uint8Array) => async (at: number, length: number) =>
  bytes.slice(at, at + length);
const scan = (bytes: Uint8Array) => scanPng(readerOf(bytes), bytes.length);

describe('scanPng', () => {
  it('refuses a crafted run of chunks before the first IDAT, and takes one just under the cap', async () => {
    const run = (n: number) =>
      pngBytes(
        2,
        Array.from({ length: n }, () => ['tEXt', 0] as [string, number])
      );
    await expect(scan(run(MAX_PNG_CHUNKS_BEFORE_IDAT + 10))).rejects.toBeInstanceOf(
      PngChunkFloodError
    );
    // IHDR counts as one chunk, so cap - 2 text chunks plus the IDAT stays inside.
    const ok = pngBytes(2, [
      ...Array.from(
        { length: MAX_PNG_CHUNKS_BEFORE_IDAT - 3 },
        () => ['tEXt', 0] as [string, number]
      ),
      ['IDAT', 1],
    ]);
    await expect(scan(ok)).resolves.toMatchObject({ animated: false });
  });

  it('reads transparency from the colour type, and from tRNS on the types that need it', async () => {
    expect((await scan(pngBytes(6, [['IDAT', 1]]))).alpha).toBe(true);
    expect((await scan(pngBytes(4, [['IDAT', 1]]))).alpha).toBe(true);
    expect((await scan(pngBytes(2, [['IDAT', 1]]))).alpha).toBe(false);
    expect(
      (
        await scan(
          pngBytes(2, [
            ['tRNS', 6],
            ['IDAT', 1],
          ])
        )
      ).alpha
    ).toBe(true);
    expect(
      (
        await scan(
          pngBytes(0, [
            ['tRNS', 2],
            ['IDAT', 1],
          ])
        )
      ).alpha
    ).toBe(true);
    expect(
      (
        await scan(
          pngBytes(3, [
            ['PLTE', 3],
            ['IDAT', 1],
          ])
        )
      ).alpha
    ).toBe(false);
    expect(
      (
        await scan(
          pngBytes(3, [
            ['PLTE', 3],
            ['tRNS', 1],
            ['IDAT', 1],
          ])
        )
      ).alpha
    ).toBe(true);
  });

  it('sees acTL only as a chunk type, and however far the first IDAT is', async () => {
    expect(
      (
        await scan(
          pngBytes(2, [
            ['acTL', 8],
            ['IDAT', 1],
          ])
        )
      ).animated
    ).toBe(true);
    // 20 KB of ICC profile before the animation chunk: far past any fixed read.
    expect(
      (
        await scan(
          pngBytes(2, [
            ['iCCP', 20_000],
            ['acTL', 8],
            ['IDAT', 1],
          ])
        )
      ).animated
    ).toBe(true);
    // The four letters inside another chunk's DATA are not a chunk.
    const hidden = pngBytes(
      2,
      [
        ['tEXt', 8],
        ['IDAT', 1],
      ],
      (type) => (type === 'tEXt' ? [...enc('acTL'), 0, 0, 0, 0] : undefined)
    );
    expect((await scan(hidden)).animated).toBe(false);
    // An acTL AFTER the first IDAT is not an animation.
    expect(
      (
        await scan(
          pngBytes(2, [
            ['IDAT', 1],
            ['acTL', 8],
          ])
        )
      ).animated
    ).toBe(false);
  });
});
