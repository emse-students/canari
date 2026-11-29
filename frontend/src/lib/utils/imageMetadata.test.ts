// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stripImageMetadata } from './imageMetadata';
import { compressImage } from '$lib/media';

const text = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('');

/** A TIFF block with an orientation tag and a GPS IFD pointer, plus a "GPSLATITUDE" marker string. */
function exifTiff(orientation: number): Uint8Array {
  const marker = new TextEncoder().encode('GPSLATITUDE48.8566N');
  const tiff = new Uint8Array(8 + 2 + 24 + 4 + marker.length);
  const v = new DataView(tiff.buffer);
  tiff.set([0x49, 0x49, 0x2a, 0]);
  v.setUint32(4, 8, true);
  v.setUint16(8, 2, true);
  v.setUint16(10, 0x0112, true);
  v.setUint16(12, 3, true);
  v.setUint32(14, 1, true);
  v.setUint16(18, orientation, true);
  v.setUint16(22, 0x8825, true); // GPSInfo pointer
  v.setUint16(24, 4, true);
  v.setUint32(26, 1, true);
  v.setUint32(30, 40, true);
  tiff.set(marker, 38);
  return tiff;
}

function jpegWithExif(orientation: number): Uint8Array {
  const tiff = exifTiff(orientation);
  const body = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]);
  const len = body.length + 2;
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0,
    4,
    0x4a,
    0x46,
    0xff,
    0xe1,
    len >> 8,
    len & 255,
    ...body,
    0xff,
    0xda,
    0,
    4,
    1,
    2,
    9,
    9,
    9,
    0xff,
    0xd9,
  ]);
}

describe('stripImageMetadata', () => {
  it('removes the EXIF of a JPEG, GPS included, and keeps the picture data', () => {
    const out = stripImageMetadata(jpegWithExif(1), 'image/jpeg');
    expect(text(out)).not.toContain('Exif');
    expect(text(out)).not.toContain('GPS');
    expect(Array.from(out.subarray(-8))).toEqual(
      [0xff, 0xda, 0, 4, 1, 2, 9, 9, 9, 0xff, 0xd9].slice(-8)
    );
    expect(out[0]).toBe(0xff);
    expect(out[1]).toBe(0xd8);
  });

  it('keeps ONLY the orientation when the photo is not upright', () => {
    const out = stripImageMetadata(jpegWithExif(6), 'image/jpeg');
    expect(text(out)).not.toContain('GPS');
    expect(text(out)).toContain('Exif');
    // A minimal block: header + 26 bytes of TIFF, with the orientation 6 in it.
    const at = text(out).indexOf('Exif');
    expect(out[at + 6 + 10]).toBe(0x12);
    expect(out[at + 6 + 18]).toBe(6);
  });

  it('returns the same bytes when there is nothing to strip, or the format is unknown', () => {
    const clean = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2, 0xff, 0xd9]);
    expect(stripImageMetadata(clean, 'image/jpeg')).toBe(clean);
    expect(stripImageMetadata(clean, 'image/heic')).toBe(clean);
  });

  it('strips the EXIF chunk of a WebP and fixes its RIFF size', () => {
    const tiff = exifTiff(1);
    const chunk = (tag: string, data: Uint8Array) => {
      const out = new Uint8Array(8 + data.length + (data.length & 1));
      out.set(new TextEncoder().encode(tag));
      new DataView(out.buffer).setUint32(4, data.length, true);
      out.set(data, 8);
      return out;
    };
    const vp8x = new Uint8Array(10);
    vp8x[0] = 0x08;
    const parts = [chunk('VP8X', vp8x), chunk('EXIF', tiff), chunk('VP8 ', new Uint8Array(4))];
    const body = parts.reduce((n, p) => n + p.length, 4);
    const webp = new Uint8Array(8 + body);
    webp.set(new TextEncoder().encode('RIFF'));
    new DataView(webp.buffer).setUint32(4, body, true);
    webp.set(new TextEncoder().encode('WEBP'), 8);
    let at = 12;
    for (const p of parts) {
      webp.set(p, at);
      at += p.length;
    }
    const out = stripImageMetadata(webp, 'image/webp');
    expect(text(out)).not.toContain('GPS');
    expect(text(out)).not.toContain('EXIF');
    expect(new DataView(out.buffer).getUint32(4, true)).toBe(out.length - 8);
    expect(out[12 + 8] & 0x08).toBe(0);
  });

  it('strips the text and EXIF chunks of a PNG', () => {
    const chunk = (tag: string, data: number[]) => {
      const out = new Uint8Array(12 + data.length);
      new DataView(out.buffer).setUint32(0, data.length, false);
      out.set(new TextEncoder().encode(tag), 4);
      out.set(data, 8);
      return out;
    };
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const png = new Uint8Array([
      ...sig,
      ...chunk(
        'IHDR',
        Array.from({ length: 13 }, () => 0)
      ),
      ...chunk('eXIf', [1, 2, 3]),
      ...chunk('tEXt', Array.from(new TextEncoder().encode('GPS=1'))),
      ...chunk('IEND', []),
    ]);
    const out = stripImageMetadata(png, 'image/png');
    expect(text(out)).not.toContain('eXIf');
    expect(text(out)).not.toContain('GPS');
    expect(text(out)).toContain('IHDR');
    expect(text(out)).toContain('IEND');
  });
});

describe('compressImage never hands back the original with its EXIF', () => {
  /** An engine whose decoder answers `outcome` at once, with a 4x4 picture. */
  function stubImage(outcome: 'load' | 'error') {
    class FakeImage {
      width = 4;
      height = 4;
      naturalWidth = 4;
      naturalHeight = 4;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => (outcome === 'load' ? this.onload?.() : this.onerror?.()));
      }
    }
    vi.stubGlobal('Image', FakeImage);
  }
  afterEach(() => vi.unstubAllGlobals());

  const gpsJpeg = () => new File([jpegWithExif(1) as BlobPart], 'p.jpg', { type: 'image/jpeg' });

  async function assertStripped(file: File) {
    const out = await compressImage(file);
    const bytes = new Uint8Array(await out.file.arrayBuffer());
    expect(text(bytes)).not.toContain('GPS');
    expect(text(bytes)).not.toContain('Exif');
  }

  it('strips a small photo kept as it is (already-small)', async () => {
    stubImage('load');
    await assertStripped(gpsJpeg());
  });

  it('strips a photo this engine cannot decode (decode-failed)', async () => {
    stubImage('error');
    await assertStripped(gpsJpeg());
  });
});
