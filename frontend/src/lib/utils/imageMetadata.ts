/**
 * Strips the metadata a photo carries (EXIF, XMP, text chunks: GPS position, device, time) from the
 * bytes of a JPEG, a WebP or a PNG, WITHOUT re-encoding them. Charter principle 1: a photo that
 * leaves as the picked original used to go out with its GPS intact (`already-small`, 2026-11-29).
 *
 * The one thing an EXIF block does that a reader needs is the ORIENTATION: removing it turns a
 * portrait shot sideways. So a JPEG or WebP whose orientation is not "normal" keeps a MINIMAL EXIF
 * block holding that single tag and nothing else; a canvas re-encode applies it by itself, but a
 * lossless strip does not.
 */

/** The EXIF orientation tag value (1 = upright) found in `tiff`, or 1 when absent or unreadable. */
function readOrientation(tiff: Uint8Array): number {
  if (tiff.length < 8) return 1;
  const little = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (!little && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) return 1;
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const ifd = view.getUint32(4, little);
  if (ifd + 2 > tiff.length) return 1;
  const count = view.getUint16(ifd, little);
  for (let i = 0; i < count; i += 1) {
    const at = ifd + 2 + i * 12;
    if (at + 12 > tiff.length) return 1;
    if (view.getUint16(at, little) === 0x0112) {
      const value = view.getUint16(at + 8, little);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/** A TIFF block holding only the orientation tag (little-endian, one IFD entry). */
function orientationOnlyTiff(orientation: number): Uint8Array {
  const out = new Uint8Array(26);
  const view = new DataView(out.buffer);
  out.set([0x49, 0x49, 0x2a, 0x00]);
  view.setUint32(4, 8, true);
  view.setUint16(8, 1, true);
  view.setUint16(10, 0x0112, true);
  view.setUint16(12, 3, true);
  view.setUint32(14, 1, true);
  view.setUint16(18, orientation, true);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];

function startsWith(bytes: Uint8Array, at: number, sig: number[]): boolean {
  return sig.every((b, i) => bytes[at + i] === b);
}

function stripJpeg(bytes: Uint8Array): Uint8Array {
  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let orientation = 1;
  let removed = false;
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    // Start of scan: what follows is entropy-coded data up to the end of the file.
    if (marker === 0xda) break;
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) return bytes;
    const isExif = marker === 0xe1 && startsWith(bytes, at + 4, EXIF_HEADER);
    // APP1 is EXIF or XMP; APP13 is Photoshop/IPTC; COM is a free comment.
    const isMeta = marker === 0xe1 || marker === 0xed || marker === 0xfe;
    if (isMeta) {
      if (isExif) orientation = readOrientation(bytes.subarray(at + 10, end));
      removed = true;
    } else {
      kept.push(bytes.subarray(at, end));
    }
    at = end;
  }
  if (!removed) return bytes;
  if (orientation !== 1) {
    const tiff = orientationOnlyTiff(orientation);
    const length = 2 + EXIF_HEADER.length + tiff.length;
    kept.splice(
      1,
      0,
      new Uint8Array([0xff, 0xe1, length >> 8, length & 0xff, ...EXIF_HEADER]),
      tiff
    );
  }
  kept.push(bytes.subarray(at));
  return concat(kept);
}

function ascii(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
}

function stripWebp(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 12 || ascii(bytes, 0) !== 'RIFF' || ascii(bytes, 8) !== 'WEBP') return bytes;
  const kept: Uint8Array[] = [];
  let orientation = 1;
  let removed = false;
  let at = 12;
  while (at + 8 <= bytes.length) {
    const tag = ascii(bytes, at);
    const size = new DataView(bytes.buffer, bytes.byteOffset + at + 4, 4).getUint32(0, true);
    const end = at + 8 + size + (size & 1);
    if (end > bytes.length) return bytes;
    if (tag === 'EXIF' || tag === 'XMP ') {
      if (tag === 'EXIF') {
        const body = bytes.subarray(at + 8, at + 8 + size);
        orientation = readOrientation(startsWith(body, 0, EXIF_HEADER) ? body.subarray(6) : body);
      }
      removed = true;
    } else {
      kept.push(bytes.subarray(at, end));
    }
    at = end;
  }
  if (!removed) return bytes;
  if (orientation !== 1) {
    const tiff = orientationOnlyTiff(orientation);
    const chunk = new Uint8Array(8 + tiff.length);
    chunk.set([0x45, 0x58, 0x49, 0x46]);
    new DataView(chunk.buffer).setUint32(4, tiff.length, true);
    chunk.set(tiff, 8);
    kept.push(chunk);
  }
  const body = concat(kept);
  // The VP8X header (the first kept chunk) flags which optional chunks exist: EXIF 0x08, XMP 0x04.
  if (ascii(body, 0) === 'VP8X') {
    body[8] = (body[8] & ~0x0c) | (orientation !== 1 ? 0x08 : 0);
  }
  const out = new Uint8Array(12 + body.length);
  out.set(bytes.subarray(0, 12));
  out.set(body, 12);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

function stripPng(bytes: Uint8Array): Uint8Array {
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  let removed = false;
  let at = 8;
  while (at + 12 <= bytes.length) {
    const size = new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0, false);
    const end = at + 12 + size;
    if (end > bytes.length) return bytes;
    const tag = ascii(bytes, at + 4);
    if (tag === 'eXIf' || tag === 'tEXt' || tag === 'zTXt' || tag === 'iTXt') removed = true;
    else kept.push(bytes.subarray(at, end));
    at = end;
  }
  return removed ? concat(kept) : bytes;
}

/**
 * `bytes` without their metadata, or the SAME array when there was none (or the format is not one
 * of JPEG, WebP, PNG). A malformed file is returned untouched rather than half-cut.
 */
export function stripImageMetadata(bytes: Uint8Array, mime: string): Uint8Array {
  try {
    if (mime === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8) return stripJpeg(bytes);
    if (mime === 'image/webp') return stripWebp(bytes);
    if (mime === 'image/png' && bytes[0] === 0x89 && bytes[1] === 0x50) return stripPng(bytes);
  } catch (error) {
    console.warn('[media] metadata strip failed, keeping the bytes as they are:', error);
  }
  return bytes;
}
