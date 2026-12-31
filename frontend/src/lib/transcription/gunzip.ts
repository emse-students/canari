/** Thrown when a gzip file inflates past the bound its compressed size allows. */
export class InflateLimitError extends Error {
  constructor(limit: number) {
    super(`inflated data exceeds ${limit} bytes`);
    this.name = 'InflateLimitError';
  }
}

/**
 * The most a gzip file of `compressedBytes` may inflate to: 8 times its size, never less than 16 MiB.
 * The compressed size is the manifest's (hash-pinned), so the bound is derived from it; real model
 * files compress about 1:1 to 1:2, and a bomb compresses 1000:1.
 */
export function inflateLimit(compressedBytes: number): number {
  return Math.max(16 * 1024 * 1024, compressedBytes * 8);
}

/**
 * Inflates a gzip file in memory, refusing (with {@link InflateLimitError}) output beyond `maxBytes`.
 * The TinyASR packs are stored gzipped in the kit (the bytes the manifest pins are the upstream
 * release's own), so the engine inflates them once per run, in the worker, with the platform's own
 * `DecompressionStream`: no library, no extra bytes in the bundle.
 */
export async function gunzipBytes(bytes: ArrayBuffer, maxBytes: number): Promise<Uint8Array> {
  console.debug('[transcription] gunzip', bytes.byteLength, 'limit', maxBytes);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      console.error('[transcription] a gzip file inflates past its bound', { maxBytes });
      throw new InflateLimitError(maxBytes);
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
