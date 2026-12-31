import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gunzipBytes } from './gunzip';

afterEach(() => vi.restoreAllMocks());

describe('gunzipBytes', () => {
  it('inflates what a gzip file holds, byte for byte', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const original = new Uint8Array(5000).map((_, i) => (i * 7) % 251);
    const gz = gzipSync(original);
    const copy = gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength) as ArrayBuffer;
    expect(await gunzipBytes(copy)).toEqual(original);
  });
});
