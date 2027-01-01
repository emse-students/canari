import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gunzipBytes, InflateLimitError, inflateLimit } from './gunzip';

afterEach(() => vi.restoreAllMocks());

describe('gunzipBytes', () => {
  it('inflates what a gzip file holds, byte for byte', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const original = new Uint8Array(5000).map((_, i) => (i * 7) % 251);
    const gz = gzipSync(original);
    const copy = gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength) as ArrayBuffer;
    expect(await gunzipBytes(copy, 10_000)).toEqual(original);
  });

  it('refuses a file that inflates past the bound (a gzip bomb), and derives the bound from the size', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const gz = gzipSync(new Uint8Array(2_000_000));
    const copy = gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength) as ArrayBuffer;
    expect(gz.byteLength).toBeLessThan(10_000);
    await expect(gunzipBytes(copy, 100_000)).rejects.toBeInstanceOf(InflateLimitError);
    expect((await gunzipBytes(copy, inflateLimit(gz.byteLength))).length).toBe(2_000_000);
    expect(inflateLimit(32_000_000)).toBe(256_000_000);
    expect(inflateLimit(10)).toBe(16 * 1024 * 1024);
  });
});
