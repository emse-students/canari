// @vitest-environment happy-dom
/**
 * NO PICTURE LEAVES AS ITS PICKED BYTES (owner, 2026-11-29): `compressImage` re-encodes through a
 * canvas on every path, so no EXIF, GPS, trailer or provenance manifest survives, and refuses what
 * the engine cannot re-encode. The engine is faked (decode outcome, canvas output sizes) so each path
 * is exact; that a real canvas drops metadata and applies the orientation is measured in the wiki.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compressImage } from '$lib/media';
import { ImageNotCleanableError, sniffImageFormat } from '$lib/utils/imageFormat';
import { m } from '$lib/paraglide/messages';
import { imageNotCleanableMessage } from '$lib/utils/imageFormat';

const text = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('');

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

const GIF = new TextEncoder().encode('GIF89a\u0001\u0000\u0001\u0000');
const HEIC = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode('ftypheic'), 0, 0, 0, 0]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const file = (bytes: Uint8Array, type: string, name = 'p.jpg') =>
  new File([bytes as BlobPart], name, { type });

/** What the fake canvas encodes, in bytes, per output type; a missing type produces nothing. */
let sizes: Record<string, number>;
let decodes: boolean;
let hasContext: boolean;

beforeEach(() => {
  sizes = { 'image/webp': 100, 'image/jpeg': 100, 'image/png': 100 };
  decodes = true;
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
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) =>
    hasContext && kind === '2d' ? { drawImage: () => {} } : null) as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(((type: string) => {
    const n = sizes[type];
    return n ? `data:${type};base64,${btoa('e'.repeat(n))}` : 'data:,';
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
    const original = file(jpegWithGps(), 'image/jpeg');
    const out = await compressImage(original, 1600, 1600, 0.85);
    expect(out.file.type).toBe('image/jpeg');
    expect(out.file.size).toBe(300);
    expect(out.file.name.endsWith('.jpg')).toBe(true);
  });

  it('both re-encodes larger than the original: the smaller re-encode is still sent', async () => {
    sizes = { 'image/webp': 9000, 'image/jpeg': 8000 };
    const original = file(jpegWithGps(), 'image/jpeg');
    const out = await compressImage(original, 1600, 1600, 0.85);
    expect(out.file).not.toBe(original);
    expect(out.file.size).toBe(8000);
  });

  it('a PNG is encoded as WebP at quality 1 and as PNG, the smaller one sent', async () => {
    sizes = { 'image/webp': 700, 'image/png': 400 };
    const out = await compressImage(file(PNG, 'image/png', 's.png'), 1600, 1600, 0.85);
    expect(out.file.type).toBe('image/png');
    expect(out.file.size).toBe(400);
  });

  it('a JPEG labelled image/gif is caught by the sniff and re-encoded', async () => {
    const original = file(jpegWithGps(), 'image/gif', 'p.gif');
    const out = await compressImage(original);
    expect(out.file).not.toBe(original);
    expect(text(await bytesOf(out.file))).not.toContain('GPS');
  });

  it('a GIF is the allowlist: kept as it is whatever its label says', async () => {
    const original = file(GIF, 'image/jpeg', 'a.jpg');
    expect((await compressImage(original)).file).toBe(original);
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

describe('sniffImageFormat', () => {
  it('reads the format from the bytes', () => {
    expect(sniffImageFormat(jpegWithGps())).toBe('jpeg');
    expect(sniffImageFormat(PNG)).toBe('png');
    expect(sniffImageFormat(GIF)).toBe('gif');
    expect(sniffImageFormat(HEIC)).toBe('heic');
    expect(sniffImageFormat(new Uint8Array(16))).toBe('unknown');
  });
});
