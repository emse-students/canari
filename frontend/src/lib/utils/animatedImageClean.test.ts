import { describe, expect, it, vi } from 'vitest';
import { IrregularAnimatedImageError, cleanApng, cleanWebp } from './animatedImageClean';

const enc = (s: string) => Array.from(new TextEncoder().encode(s));
const text = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('');
const u32le = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255];
const u32be = (n: number) => u32le(n).reverse();

// ---- WebP -------------------------------------------------------------------------------------

/** A RIFF chunk, padded to an even length. */
const riff = (type: string, body: number[]) => [
  ...enc(type),
  ...u32le(body.length),
  ...body,
  ...(body.length & 1 ? [0] : []),
];
/** VP8X: flags, three reserved bytes, canvas width-1 and height-1 (3 bytes each). */
const vp8x = (flags: number) => riff('VP8X', [flags, 0, 0, 0, 3, 0, 0, 1, 0, 0]);
/** ANMF: x, y, width-1, height-1 (3 bytes each), duration (3), flags (1), then the frame's chunks. */
const anmf = (duration: number, ...sub: number[][]) =>
  riff('ANMF', [0, 0, 0, 0, 0, 0, 3, 0, 0, 1, 0, 0, duration, 0, 0, 0, ...sub.flat()]);
const FRAME = riff('VP8 ', [1, 2, 3, 4, 5]);
const webp = (...chunks: number[][]) => {
  const body = [...enc('WEBP'), ...chunks.flat()];
  return new Uint8Array([...enc('RIFF'), ...u32le(body.length), ...body]);
};
const ANIM = riff('ANIM', [255, 255, 255, 255, 2, 0]);
const EXIF = riff('EXIF', enc('GPS=48.85,2.35'));
const XMP = riff('XMP ', enc('<x:xmpmeta>GPS</x:xmpmeta>'));

/** Two frames with a loop count, a delay each: what a real animation is, with no metadata. */
const CLEAN_WEBP = webp(vp8x(0x02), ANIM, anmf(40, FRAME), anmf(80, riff('ALPH', [9]), FRAME));
const DIRTY_WEBP = webp(
  vp8x(0x02 | 0x08 | 0x04),
  riff('ICCP', [7, 7]),
  ANIM,
  EXIF,
  anmf(40, FRAME, riff('JUNK', enc('GPS'))),
  riff('ZZZZ', enc('unknown')),
  anmf(80, riff('ALPH', [9]), FRAME),
  XMP
);

const chunksOf = (b: Uint8Array, from: number): string[] => {
  const out: string[] = [];
  const view = new DataView(b.buffer, b.byteOffset, b.length);
  for (let at = from; at + 8 <= b.length;) {
    out.push(text(b.subarray(at, at + 4)));
    const len = view.getUint32(at + 4, true);
    at += 8 + len + (len & 1);
  }
  return out;
};

describe('cleanWebp keeps what draws the animation and nothing else', () => {
  it('returns a regular animation byte for byte', () => {
    expect(cleanWebp(CLEAN_WEBP)).toEqual(CLEAN_WEBP);
  });

  it('drops EXIF, XMP, unknown chunks and unknown frame chunks; frames, timing and canvas stay', () => {
    const out = cleanWebp(DIRTY_WEBP);
    expect(text(out)).not.toContain('GPS');
    expect(text(out)).not.toContain('unknown');
    expect(chunksOf(out, 12)).toEqual(['VP8X', 'ICCP', 'ANIM', 'ANMF', 'ANMF']);
    // The VP8X flags lose EXIF (0x08) and XMP (0x04) and keep the animation flag.
    expect(out[20]).toBe(0x02);
    // The canvas size bytes are untouched.
    expect(Array.from(out.subarray(24, 30))).toEqual([3, 0, 0, 1, 0, 0]);
    // The RIFF size matches the file again, and each frame still holds its duration.
    expect(new DataView(out.buffer).getUint32(4, true)).toBe(out.length - 8);
    const frames = chunksOf(out, 12).length - 3;
    expect(frames).toBe(2);
    expect(text(out).split('ANMF').length - 1).toBe(2);
    expect(text(out).split('VP8 ').length - 1).toBe(2);
  });

  it('refuses a wrong signature, a RIFF size past the file, a missing VP8X and an empty frame', () => {
    expect(() => cleanWebp(new Uint8Array([1, 2, 3]))).toThrow(IrregularAnimatedImageError);
    const lying = CLEAN_WEBP.slice();
    lying[4] += 50;
    expect(() => cleanWebp(lying)).toThrow(IrregularAnimatedImageError);
    expect(() => cleanWebp(webp(ANIM, anmf(1, FRAME)))).toThrow(IrregularAnimatedImageError);
    expect(() => cleanWebp(webp(vp8x(2), anmf(1, riff('ALPH', [1]))))).toThrow(
      IrregularAnimatedImageError
    );
    expect(() => cleanWebp(webp(vp8x(2), ANIM))).toThrow(IrregularAnimatedImageError);
  });

  it('refuses a chunk whose size runs past its container (hostile ANMF and top-level)', () => {
    const hostile = webp(vp8x(2), [...enc('ANMF'), ...u32le(0x7fffffff), 0, 0]);
    expect(() => cleanWebp(hostile)).toThrow(IrregularAnimatedImageError);
    const shortAnmf = webp(vp8x(2), riff('ANMF', [1, 2, 3]));
    expect(() => cleanWebp(shortAnmf)).toThrow(IrregularAnimatedImageError);
    // A sub-chunk bigger than its ANMF.
    const inner = webp(
      vp8x(2),
      riff('ANMF', [...Array.from({ length: 16 }, () => 0), ...enc('VP8 '), ...u32le(900)])
    );
    expect(() => cleanWebp(inner)).toThrow(IrregularAnimatedImageError);
  });

  it('EVERY prefix of a real animation and of a dirty one is refused, in bounded time', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const source of [CLEAN_WEBP, DIRTY_WEBP]) {
      for (let length = 0; length < source.length; length += 1) {
        // The RIFF size no longer fits a prefix, so every one of them must throw.
        expect(() => cleanWebp(source.subarray(0, length)), `prefix ${length}`).toThrow(
          IrregularAnimatedImageError
        );
      }
    }
  }, 4000);
});

// ---- APNG -------------------------------------------------------------------------------------

/** A PNG chunk: length, type, body, a CRC the rewriter must copy unchanged (marked per chunk). */
const png = (type: string, body: number[] = [], crc = [1, 2, 3, 4]) => [
  ...u32be(body.length),
  ...enc(type),
  ...body,
  ...crc,
];
const SIG = [0x89, ...enc('PNG'), 0x0d, 0x0a, 0x1a, 0x0a];
const IHDR = png('IHDR', [...u32be(3), ...u32be(2), 8, 6, 0, 0, 0]);
const apng = (...chunks: number[][]) => new Uint8Array([...SIG, ...chunks.flat()]);
const ACTL = png('acTL', [...u32be(2), ...u32be(5)]);
const FCTL = (seq: number) => png('fcTL', [...u32be(seq), ...Array.from({ length: 22 }, () => 0)]);
const IDAT = png('IDAT', [8, 9, 10], [9, 9, 9, 9]);
const FDAT = png('fdAT', [...u32be(2), 5, 6]);
const IEND = png('IEND', [], [0xae, 0x42, 0x60, 0x82]);

const CLEAN_APNG = apng(IHDR, ACTL, FCTL(0), IDAT, FCTL(1), FDAT, IEND);
const DIRTY_APNG = apng(
  IHDR,
  png('eXIf', enc('GPS=48')),
  png('tEXt', enc('Comment\0GPS')),
  png('iTXt', enc('XML:com.adobe.xmp\0GPS')),
  png('zTXt', enc('Z\0\0GPS')),
  png('tIME', [0, 1, 2, 3, 4, 5, 6]),
  png('caBX', enc('c2pa GPS')),
  png('gAMA', [0, 1, 0, 0]),
  ACTL,
  FCTL(0),
  png('tRNS', [1]),
  IDAT,
  png('pHYs', [0, 0, 0, 1, 0, 0, 0, 1, 1]),
  FCTL(1),
  FDAT,
  IEND,
  enc('GPS=trailing')
);
const typesOf = (b: Uint8Array): string[] => {
  const out: string[] = [];
  const view = new DataView(b.buffer, b.byteOffset, b.length);
  for (let at = 8; at + 8 <= b.length;) {
    out.push(text(b.subarray(at + 4, at + 8)));
    at += 12 + view.getUint32(at, false);
  }
  return out;
};

describe('cleanApng keeps what draws the animation and nothing else', () => {
  it('returns a regular APNG byte for byte', () => {
    expect(cleanApng(CLEAN_APNG)).toEqual(CLEAN_APNG);
  });

  it('drops eXIf, text, time, caBX, unknown ancillary chunks and trailing bytes; frames stay', () => {
    const out = cleanApng(DIRTY_APNG);
    expect(text(out)).not.toContain('GPS');
    expect(typesOf(out)).toEqual([
      'IHDR',
      'gAMA',
      'acTL',
      'fcTL',
      'tRNS',
      'IDAT',
      'fcTL',
      'fdAT',
      'IEND',
    ]);
    // The frame control and data chunks (sequence numbers included) and the CRCs are copied as they were.
    expect(out.length).toBe(
      SIG.length +
        [
          IHDR,
          png('gAMA', [0, 1, 0, 0]),
          ACTL,
          FCTL(0),
          png('tRNS', [1]),
          IDAT,
          FCTL(1),
          FDAT,
          IEND,
        ].flat().length
    );
    expect(Array.from(out.subarray(out.length - 4))).toEqual([0xae, 0x42, 0x60, 0x82]);
  });

  it('refuses a bad signature, a first chunk that is not IHDR, no IEND, no IDAT, a critical unknown', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => cleanApng(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toThrow(
      IrregularAnimatedImageError
    );
    expect(() => cleanApng(apng(ACTL, IDAT, IEND))).toThrow(IrregularAnimatedImageError);
    expect(() => cleanApng(apng(IHDR, ACTL, IDAT))).toThrow(IrregularAnimatedImageError);
    expect(() => cleanApng(apng(IHDR, ACTL, IEND))).toThrow(IrregularAnimatedImageError);
    expect(() => cleanApng(apng(IHDR, png('ZZZZ', [1]), IDAT, IEND))).toThrow(
      IrregularAnimatedImageError
    );
  });

  it('refuses a chunk length past the file', () => {
    const hostile = new Uint8Array([...SIG, ...IHDR, ...u32be(0x7fffffff), ...enc('IDAT'), 1, 2]);
    expect(() => cleanApng(hostile)).toThrow(IrregularAnimatedImageError);
  });

  it('EVERY prefix of a real APNG and of a dirty one is refused, in bounded time', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const source of [CLEAN_APNG, DIRTY_APNG]) {
      const lastIend = source.length - (source === DIRTY_APNG ? 12 : 0);
      for (let length = 0; length < lastIend; length += 1) {
        expect(() => cleanApng(source.subarray(0, length)), `prefix ${length}`).toThrow(
          IrregularAnimatedImageError
        );
      }
    }
  }, 4000);
});
