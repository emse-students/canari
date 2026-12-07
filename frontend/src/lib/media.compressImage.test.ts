// @vitest-environment happy-dom
/**
 * NO PICTURE LEAVES AS ITS PICKED BYTES (owner, 2026-11-29): `compressImage` re-encodes through a
 * canvas on every path, so no EXIF, GPS, trailer or provenance manifest survives, and refuses what
 * the engine cannot re-encode. The engine is faked (decode outcome, what the canvas answers) so each
 * path is exact; that a real canvas drops metadata and applies the orientation is measured in the wiki.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compressImage, looksLikeImage, looksLikeVideo } from '$lib/media';
import { ImageNotCleanableError, imageNotCleanableMessage } from '$lib/utils/imageFormat';
import { m } from '$lib/paraglide/messages';

const text = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('');
const enc = (s: string) => Array.from(new TextEncoder().encode(s));

/** A JPEG carrying a GPS marker in an APP1 EXIF segment. */
function jpegWithGps(): Uint8Array {
  const body = new TextEncoder().encode('Exif\u0000\u0000GPSLATITUDE48.8566N');
  const len = body.length + 2;
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe1,
    len >> 8,
    len & 255,
    ...body,
    0xff,
    0xda,
    0,
    2,
    1,
    2,
    3,
    0xff,
    0xd9,
  ]);
}

/** A regular 1x1 GIF, optionally with an XMP application extension and a comment (both carry "GPS"). */
function gif(withMetadata: boolean): Uint8Array {
  return new Uint8Array([
    ...enc('GIF89a'),
    1,
    0,
    1,
    0,
    0x80,
    0,
    0,
    0,
    0,
    0,
    255,
    255,
    255, // screen descriptor + 2-colour palette
    0x21,
    0xf9,
    4,
    0,
    0,
    0,
    0,
    0, // graphic control
    ...(withMetadata
      ? [
          0x21,
          0xff,
          11,
          ...enc('XMP DataXMP'),
          3,
          ...enc('GPS'),
          0,
          0x21,
          0xfe,
          3,
          ...enc('GPS'),
          0,
        ]
      : []),
    0x2c,
    0,
    0,
    0,
    0,
    1,
    0,
    1,
    0,
    0,
    2,
    2,
    0x4c,
    1,
    0, // image
    0x3b,
  ]);
}

const HEIC = new Uint8Array([0, 0, 0, 24, ...enc('ftypheic'), 0, 0, 0, 0]);
const MP4 = new Uint8Array([0, 0, 0, 24, ...enc('ftypisom'), 0, 0, 0, 0]);
/** A PNG header with the given IHDR colour type (6 = RGBA, 2 = RGB). */
const png = (colourType: number, extra: number[] = []) =>
  new Uint8Array([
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
    colourType,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    ...extra,
  ]);
/** A chunk of a PNG: length, type, `length` zero bytes, a zero CRC. */
const chunk = (type: string, length = 0) => [
  0,
  0,
  0,
  length,
  ...enc(type),
  ...Array.from({ length }, () => 0),
  0,
  0,
  0,
  0,
];
const AVIF = new Uint8Array([0, 0, 0, 24, ...enc('ftypavif'), 0, 0, 0, 0]);

/** A WebP header whose VP8X flags byte is `flags` (0x02 animation, 0x10 alpha). */
const webp = (flags: number) =>
  new Uint8Array([
    ...enc('RIFF'),
    30,
    0,
    0,
    0,
    ...enc('WEBPVP8X'),
    10,
    0,
    0,
    0,
    flags,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ]);

const file = (bytes: Uint8Array, type: string, name = 'p.jpg') =>
  new File([bytes as BlobPart], name, { type });

/** What the fake canvas encodes per REQUESTED type; `answers` makes it answer another type. */
let sizes: Record<string, number>;
let answers: Record<string, string>;
let requested: string[];
let decodes: boolean;
/** The alpha bytes the fake canvas holds: one transparent pixel, or all opaque. */
let transparent: boolean;
let hasContext: boolean;

beforeEach(() => {
  sizes = { 'image/webp': 100, 'image/jpeg': 100, 'image/png': 100 };
  answers = {};
  requested = [];
  decodes = true;
  transparent = false;
  hasContext = true;
  class FakeImage {
    width = 4000;
    height = 3000;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_v: string) {
      queueMicrotask(() => (decodes ? this.onload?.() : this.onerror?.()));
    }
  }
  vi.stubGlobal('Image', FakeImage);
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) =>
    hasContext && kind === '2d'
      ? {
          drawImage: () => {},
          getImageData: () => ({
            data: new Uint8ClampedArray(transparent ? [0, 0, 0, 0] : [0, 0, 0, 255]),
          }),
        }
      : null) as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(((type: string) => {
    requested.push(type);
    const n = sizes[type];
    const answered = answers[type] ?? type;
    return n ? `data:${answered};base64,${btoa('e'.repeat(n))}` : 'data:,';
  }) as never);
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function bytesOf(f: File): Promise<Uint8Array> {
  return new Uint8Array(await f.arrayBuffer());
}

describe('a picture is always re-encoded, never handed back', () => {
  it('a small JPEG with GPS comes out as the canvas output, with no EXIF', async () => {
    const original = file(jpegWithGps(), 'image/jpeg');
    const out = await compressImage(original, 1600, 1600, 0.85);
    expect(out.file).not.toBe(original);
    expect(text(await bytesOf(out.file))).not.toContain('GPS');
    expect(text(await bytesOf(out.file))).not.toContain('Exif');
    expect(out.file.type).toBe('image/webp');
  });

  it('WebP not smaller: the JPEG at the same quality wins when it is smaller', async () => {
    sizes = { 'image/webp': 5000, 'image/jpeg': 300 };
    const out = await compressImage(file(jpegWithGps(), 'image/jpeg'), 1600, 1600, 0.85);
    expect(out.file.type).toBe('image/jpeg');
    expect(out.file.size).toBe(300);
    expect(out.file.name.endsWith('.jpg')).toBe(true);
  });

  it('keeps the picked name stem, with the extension of the new type (owner, 2026-12-05)', async () => {
    const camera = file(jpegWithGps(), 'image/jpeg', 'IMG_20261129_143012.jpg');
    const out = await compressImage(camera, 1600, 1600, 0.85);
    expect(out.file.name).toBe('IMG_20261129_143012.webp');
  });

  it('both re-encodes larger than the original: the smaller re-encode is still sent', async () => {
    sizes = { 'image/webp': 9000, 'image/jpeg': 8000 };
    const original = file(jpegWithGps(), 'image/jpeg');
    const out = await compressImage(original, 1600, 1600, 0.85);
    expect(out.file).not.toBe(original);
    expect(out.file.size).toBe(8000);
  });

  it('WEBKIT: a PNG answered to a WebP request is not counted as WebP, the JPEG is tried and wins', async () => {
    // iOS cannot encode WebP: `toDataURL('image/webp')` silently returns a PNG, here far larger.
    sizes = { 'image/webp': 3_000_000, 'image/jpeg': 400_000 };
    answers = { 'image/webp': 'image/png' };
    // The PNG answer is SMALLER than the original here, which used to pass the 85% test alone.
    const original = file(
      new Uint8Array([...jpegWithGps(), ...Array.from({ length: 4_000_000 }, () => 0)]),
      'image/jpeg'
    );
    const out = await compressImage(original, 1600, 1600, 0.85);
    expect(requested).toContain('image/jpeg');
    expect(out.file.type).toBe('image/jpeg');
    expect(out.file.size).toBe(400_000);
  });

  it('a PNG screenshot is encoded as WebP at quality 1 and as PNG, the smaller one sent', async () => {
    sizes = { 'image/webp': 700, 'image/png': 400 };
    const out = await compressImage(file(png(2), 'image/png', 's.png'), 1600, 1600, 0.85);
    expect(out.file.type).toBe('image/png');
    expect(out.file.size).toBe(400);
  });

  it('a PNG WITH ALPHA is never tried as a JPEG, which would paint its transparency black', async () => {
    sizes = { 'image/webp': 700, 'image/png': 400, 'image/jpeg': 50 };
    const out = await compressImage(file(png(6), 'image/png', 's.png'), 1600, 1600, 0.85);
    expect(requested).not.toContain('image/jpeg');
    expect(out.file.type).toBe('image/png');
  });

  it('a WebP with alpha is not tried as a JPEG either', async () => {
    sizes = { 'image/webp': 90_000, 'image/jpeg': 10 };
    await compressImage(file(webp(0x10), 'image/webp', 'a.webp'), 1600, 1600, 0.85);
    expect(requested).not.toContain('image/jpeg');
  });
});

describe('the BYTES decide, not the label', () => {
  it.each(['', 'application/octet-stream', 'image/gif', 'text/plain'])(
    'a JPEG labelled %j is re-encoded, with no GPS left',
    async (label) => {
      const original = file(jpegWithGps(), label, 'p');
      expect(await looksLikeImage(original)).toBe(true);
      const out = await compressImage(original);
      expect(out.file).not.toBe(original);
      expect(text(await bytesOf(out.file))).not.toContain('GPS');
    }
  );

  it('a file that is not a picture is returned as it is, and so is an MP4 (its ftyp is not an image brand)', async () => {
    const pdf = file(new Uint8Array(enc('%PDF-1.7 hello')), 'application/pdf', 'd.pdf');
    expect((await compressImage(pdf)).file).toBe(pdf);
    const video = file(MP4, 'video/mp4', 'v.mp4');
    expect(await looksLikeImage(video)).toBe(false);
    expect((await compressImage(video)).file).toBe(video);
  });

  it.each(['', 'application/octet-stream'])(
    'an MP4 labelled %j is a video by its bytes, so it goes to the video seam',
    async (label) => {
      expect(await looksLikeVideo(file(MP4, label, 'VID_20261129_143012'))).toBe(true);
    }
  );

  it('a label that says what it is is believed, and an audio-only or picture ftyp is no video', async () => {
    expect(await looksLikeVideo(file(new Uint8Array(), 'video/quicktime', 'v.mov'))).toBe(true);
    // A voice note: its own label, never sniffed.
    expect(await looksLikeVideo(file(MP4, 'audio/mp4', 'vocal.m4a'))).toBe(false);
    const m4a = new Uint8Array([0, 0, 0, 24, ...enc('ftypM4A '), 0, 0, 0, 0]);
    expect(await looksLikeVideo(file(m4a, '', 'a'))).toBe(false);
    const heic = new Uint8Array([0, 0, 0, 24, ...enc('ftypheic'), 0, 0, 0, 0]);
    expect(await looksLikeVideo(file(heic, '', 'h'))).toBe(false);
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]);
    expect(await looksLikeVideo(file(webm, 'application/octet-stream', 'w'))).toBe(true);
    expect(await looksLikeVideo(file(new Uint8Array(enc('%PDF-1.7')), '', 'd'))).toBe(false);
  });

  it('an SVG is kept as it is', async () => {
    const svg = file(
      new Uint8Array(enc('<svg xmlns="http://www.w3.org/2000/svg"/>')),
      'image/svg+xml',
      'a.svg'
    );
    expect(await looksLikeImage(svg)).toBe(true);
    expect((await compressImage(svg)).file).toBe(svg);
    expect(requested).toEqual([]);
  });

  it('a GIF is cleaned (XMP and comment dropped), not re-encoded, whatever its label', async () => {
    const original = file(gif(true), 'image/jpeg', 'a.jpg');
    const out = await compressImage(original);
    const bytes = await bytesOf(out.file);
    expect(out.file.type).toBe('image/gif');
    expect(text(bytes)).not.toContain('GPS');
    expect(text(bytes)).not.toContain('XMP');
    expect(text(bytes)).toContain('GIF89a');
    expect(requested).toEqual([]);
  });

  it('a regular GIF without metadata comes back byte for byte', async () => {
    const clean = gif(false);
    const out = await compressImage(file(clean, 'image/gif', 'a.gif'));
    expect(await bytesOf(out.file)).toEqual(clean);
  });

  it('an irregular GIF is refused, never leaked', async () => {
    const broken = new Uint8Array([...gif(false).subarray(0, 25), 0x21, 0x01, 0]);
    await expect(compressImage(file(broken, 'image/gif'))).rejects.toBeInstanceOf(
      ImageNotCleanableError
    );
  });

  it('an APNG is rewritten without its metadata, and never sent as it was', async () => {
    const dirty = png(6, [
      ...chunk('tEXt', 4),
      ...chunk('acTL', 8),
      ...chunk('IDAT', 1),
      ...chunk('eXIf', 3),
      ...chunk('IEND'),
    ]);
    const out = (await compressImage(file(dirty, 'image/png', 'a.png'))).file;
    const types = new TextDecoder().decode(new Uint8Array(await out.arrayBuffer()));
    expect(types).toContain('acTL');
    expect(types).not.toContain('tEXt');
    expect(types).not.toContain('eXIf');
    expect(out.size).toBeLessThan(dirty.length);
    expect(requested).toEqual([]);
  });

  it('an animated WebP or APNG that is not regular is refused, never kept as it is', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(compressImage(file(webp(0x02), 'image/webp', 'a.webp'))).rejects.toBeInstanceOf(
      ImageNotCleanableError
    );
    const cut = file(png(6, [...chunk('acTL', 8), ...chunk('IDAT', 1)]), 'image/png');
    await expect(compressImage(cut)).rejects.toBeInstanceOf(ImageNotCleanableError);
    expect(warn.mock.calls.flat().join(' ')).toContain('reason=undecodable');
  });
});

describe('a picture this engine cannot re-encode is refused', () => {
  it('an undecodable HEIC is refused with its format named, and the notice is the Paraglide one', async () => {
    decodes = false;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = await compressImage(file(HEIC, 'image/heic', 'p.heic')).catch((e) => e);
    expect(error).toBeInstanceOf(ImageNotCleanableError);
    expect((error as ImageNotCleanableError).format).toBe('heic');
    expect(imageNotCleanableMessage(error)).toBe(m.image_not_cleanable());
    expect(warn.mock.calls.flat().join(' ')).toContain('format=heic');
  });

  it('a JPEG whose decode fails is refused, not sent whole', async () => {
    decodes = false;
    await expect(compressImage(file(jpegWithGps(), 'image/jpeg'))).rejects.toBeInstanceOf(
      ImageNotCleanableError
    );
  });

  it('is refused when there is no canvas, or the canvas encodes nothing', async () => {
    hasContext = false;
    await expect(compressImage(file(jpegWithGps(), 'image/jpeg'))).rejects.toMatchObject({
      reason: 'no-canvas',
    });
    hasContext = true;
    sizes = {};
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(compressImage(file(jpegWithGps(), 'image/jpeg'))).rejects.toMatchObject({
      reason: 'no-encoder',
    });
  });
});

describe('formats and rules added by the round-5 review', () => {
  it('a PNG with colour type 2 and a tRNS chunk has transparency: no JPEG', async () => {
    sizes = { 'image/webp': 700, 'image/png': 400, 'image/jpeg': 50 };
    const withTrns = file(png(2, [...chunk('tRNS', 6), ...chunk('IDAT', 1)]), 'image/png');
    await compressImage(withTrns, 1600, 1600, 0.85);
    expect(requested).not.toContain('image/jpeg');
  });

  it('a text chunk that merely CONTAINS "acTL" is not an animation', async () => {
    const text = chunk('tEXt', 4);
    text.splice(8, 4, ...enc('acTL'));
    const still = file(png(2, [...text, ...chunk('IDAT', 1)]), 'image/png');
    const out = await compressImage(still, 1600, 1600, 0.85);
    expect(out.reencoded).toBe(true);
  });

  it('IOS: a PNG screenshot stays a PNG when WebP is unavailable, unless it is over 3x the JPEG', async () => {
    answers = { 'image/webp': 'image/png' };
    sizes = { 'image/webp': 500, 'image/png': 500, 'image/jpeg': 200 };
    const kept = await compressImage(file(png(2), 'image/png', 's.png'), 1600, 1600, 0.85);
    expect(kept.file.type).toBe('image/png');
    sizes = { 'image/webp': 900, 'image/png': 900, 'image/jpeg': 200 };
    const photo = await compressImage(file(png(2), 'image/png', 's.png'), 1600, 1600, 0.85);
    expect(photo.file.type).toBe('image/jpeg');
  });

  it('AVIF: a JPEG is tried when the decoded canvas has no transparent pixel, and not otherwise', async () => {
    sizes = { 'image/webp': 900, 'image/jpeg': 300 };
    answers = { 'image/webp': 'image/png' };
    await compressImage(file(AVIF, 'image/avif', 'a.avif'), 1600, 1600, 0.85);
    expect(requested).toContain('image/jpeg');
    requested.length = 0;
    transparent = true;
    await compressImage(file(AVIF, 'image/avif', 'a.avif'), 1600, 1600, 0.85);
    expect(requested).not.toContain('image/jpeg');
  });

  it('a file LABELLED as a picture that the sniff does not know is tried, then refused, never sent whole', async () => {
    const jxl = file(new Uint8Array(enc('unknown codestream')), 'image/jxl', 'a.jxl');
    expect(await looksLikeImage(jxl)).toBe(true);
    const out = await compressImage(jxl);
    expect(out.file).not.toBe(jxl);
    decodes = false;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(compressImage(jxl)).rejects.toBeInstanceOf(ImageNotCleanableError);
  });

  it('only a re-encoded picture is flagged as such: a GIF is a pass-through, so no HD switch for it', async () => {
    const out = await compressImage(file(gif(false), 'image/gif', 'a.gif'));
    expect(out.reencoded).toBeUndefined();
    const photo = await compressImage(file(jpegWithGps(), 'image/jpeg'));
    expect(photo.reencoded).toBe(true);
  });
});
