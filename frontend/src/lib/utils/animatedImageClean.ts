/**
 * Rewrites an ANIMATED WebP or an APNG keeping ONLY what draws it (charter principle 1): the two
 * pictures a canvas cannot re-encode (one frame would be left), so each is an ALLOWLIST of chunks.
 * Both are chunk containers, so ONE walker ({@link walkChunks}) reads them; only the chunk framing
 * (RIFF: little-endian size and even padding; PNG: big-endian length and a CRC) differs. A chunk
 * that is not on the list is DROPPED (EXIF, XMP, text, time, unknown); anything irregular throws
 * {@link IrregularAnimatedImageError} and the caller refuses the file - the original bytes are
 * never the fallback. Kept chunks are copied byte for byte (a PNG CRC is therefore unchanged).
 */

/** An animated WebP or APNG whose structure is not the regular one this rewriter accepts. */
export class IrregularAnimatedImageError extends Error {
  constructor(
    /** Which container was being read, for the refusal log line. */
    readonly container: 'webp' | 'png',
    reason: string
  ) {
    super(`irregular ${container}: ${reason}`);
    this.name = 'IrregularAnimatedImageError';
  }
}

type Container = 'riff' | 'png';

interface Chunk {
  type: string;
  /** Offset of the chunk's header. */
  start: number;
  /** Offset of its payload, and the payload's length. */
  body: number;
  length: number;
  /** Offset just past the chunk (payload, then the padding byte or the CRC). */
  end: number;
}

const ascii = (b: Uint8Array, at: number, len: number): string =>
  String.fromCharCode(...b.subarray(at, at + len));

/**
 * The chunks of `bytes` between `at` and `limit`, in order. EVERY chunk is bounds-checked before it
 * is yielded and costs at least 8 bytes, so the walk is bounded by the file, never by a counter.
 */
function* walkChunks(
  bytes: Uint8Array,
  layout: Container,
  at: number,
  limit: number
): Generator<Chunk> {
  const container = layout === 'riff' ? 'webp' : 'png';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let pos = at;
  while (pos < limit) {
    if (pos + 8 > limit) throw new IrregularAnimatedImageError(container, 'chunk header is cut');
    const little = layout === 'riff';
    const length = view.getUint32(little ? pos + 4 : pos, little);
    const type = ascii(bytes, little ? pos : pos + 4, 4);
    const body = pos + 8;
    const end = body + length + (little ? length & 1 : 4);
    if (end > limit)
      throw new IrregularAnimatedImageError(container, `chunk ${type} runs past the end`);
    yield { type, start: pos, body, length, end };
    pos = end;
  }
}

/** Joins byte ranges into one array. */
export function concatParts(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const WEBP_TOP = new Set(['ICCP', 'ANIM', 'ANMF', 'ALPH', 'VP8 ', 'VP8L']);
const WEBP_FRAME = new Set(['ALPH', 'VP8 ', 'VP8L']);
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;
const ANMF_HEADER = 16;

const u32le = (n: number): Uint8Array => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n, true);
  return out;
};

/** A RIFF chunk header followed by `body`, padded to an even length. */
function riffChunk(type: string, body: Uint8Array[]): Uint8Array {
  const payload = concatParts(body);
  const parts = [new TextEncoder().encode(type), u32le(payload.length), payload];
  if (payload.length & 1) parts.push(new Uint8Array(1));
  return concatParts(parts);
}

/**
 * `bytes` (an animated WebP) without EXIF, XMP or any chunk off the allowlist; the `VP8X` flags for
 * them are cleared and the RIFF size rewritten. Throws {@link IrregularAnimatedImageError}.
 */
export function cleanWebp(bytes: Uint8Array): Uint8Array {
  console.debug(`[media] cleanWebp: ${bytes.length} bytes`);
  const fail = (reason: string): never => {
    console.warn(`[media] cleanWebp refused: ${reason}`);
    throw new IrregularAnimatedImageError('webp', reason);
  };
  if (bytes.length < 12 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') {
    fail('signature');
  }
  const riffEnd = 8 + new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(4, true);
  if (riffEnd > bytes.length || riffEnd < 12) fail('RIFF size does not fit the file');
  const kept: Uint8Array[] = [];
  let first = true;
  let frames = 0;
  for (const chunk of walkChunks(bytes, 'riff', 12, riffEnd)) {
    if (first && chunk.type !== 'VP8X') fail('the first chunk is not VP8X');
    if (chunk.type === 'VP8X') {
      if (!first || chunk.length !== 10) fail('VP8X is misplaced or of the wrong size');
      const body = bytes.slice(chunk.body, chunk.body + 10);
      body[0] &= ~(VP8X_EXIF | VP8X_XMP);
      kept.push(riffChunk('VP8X', [body]));
    } else if (chunk.type === 'ANMF') {
      if (chunk.length < ANMF_HEADER) fail('ANMF is shorter than its frame header');
      const inner: Uint8Array[] = [bytes.subarray(chunk.body, chunk.body + ANMF_HEADER)];
      let images = 0;
      for (const sub of walkChunks(
        bytes,
        'riff',
        chunk.body + ANMF_HEADER,
        chunk.body + chunk.length
      )) {
        if (!WEBP_FRAME.has(sub.type)) continue;
        if (sub.type !== 'ALPH') images += 1;
        inner.push(bytes.subarray(sub.start, sub.end));
      }
      if (images === 0) fail('a frame holds no image');
      frames += 1;
      kept.push(riffChunk('ANMF', inner));
    } else if (WEBP_TOP.has(chunk.type)) {
      if (chunk.type === 'VP8 ' || chunk.type === 'VP8L') frames += 1;
      kept.push(bytes.subarray(chunk.start, chunk.end));
    } else {
      console.debug(`[media] cleanWebp: dropped chunk ${chunk.type}`);
    }
    first = false;
  }
  if (first) fail('no chunk');
  if (frames === 0) fail('no frame');
  const body = concatParts(kept);
  return concatParts([
    new TextEncoder().encode('RIFF'),
    u32le(body.length + 4),
    new TextEncoder().encode('WEBP'),
    body,
  ]);
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_KEEP = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'acTL',
  'fcTL',
  'fdAT',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'iCCP',
]);

/**
 * `bytes` (an APNG) without `eXIf`, text, time, `caBX` or any ancillary chunk off the allowlist;
 * trailing bytes after `IEND` go too. An unknown CRITICAL chunk cannot be dropped without breaking
 * the picture, so it is refused. Throws {@link IrregularAnimatedImageError}.
 */
export function cleanApng(bytes: Uint8Array): Uint8Array {
  console.debug(`[media] cleanApng: ${bytes.length} bytes`);
  const fail = (reason: string): never => {
    console.warn(`[media] cleanApng refused: ${reason}`);
    throw new IrregularAnimatedImageError('png', reason);
  };
  if (bytes.length < 8 || PNG_SIGNATURE.some((v, i) => bytes[i] !== v)) fail('signature');
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  let first = true;
  let ended = false;
  let idat = false;
  for (const chunk of walkChunks(bytes, 'png', 8, bytes.length)) {
    if (first && (chunk.type !== 'IHDR' || chunk.length !== 13))
      fail('the first chunk is not IHDR');
    first = false;
    if (PNG_KEEP.has(chunk.type)) {
      kept.push(bytes.subarray(chunk.start, chunk.end));
      if (chunk.type === 'IDAT') idat = true;
    } else if (chunk.type.charCodeAt(0) < 0x61) {
      fail(`unknown critical chunk ${chunk.type}`);
    } else {
      console.debug(`[media] cleanApng: dropped chunk ${chunk.type}`);
    }
    if (chunk.type === 'IEND') {
      ended = true;
      break;
    }
  }
  if (!ended) fail('no IEND');
  if (!idat) fail('no IDAT');
  return concatParts(kept);
}
