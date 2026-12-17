import { describe, expect, it } from 'vitest';
import { uploadBody, uploadByteLength } from './mailUploadBody';

describe('uploadBody', () => {
  it('reads exact slices of a Uint8Array without copying it whole', async () => {
    const bytes = Uint8Array.from({ length: 10 }, (_, i) => i);
    const body = uploadBody(bytes);
    expect(body.length).toBe(10);
    expect([...(await body.read(3, 4))]).toEqual([3, 4, 5, 6]);
    expect([...(await body.read(8, 2))]).toEqual([8, 9]);
  });

  it('reads exact slices of a Blob, so a File is never held whole', async () => {
    const blob = new Blob([Uint8Array.from({ length: 10 }, (_, i) => i)]);
    const body = uploadBody(blob);
    expect(body.length).toBe(10);
    expect([...(await body.read(2, 3))]).toEqual([2, 3, 4]);
    expect(uploadByteLength(blob)).toBe(10);
  });

  it('hands the progress callback through unchanged', () => {
    const seen: number[] = [];
    const body = uploadBody(new Uint8Array(4), (sent) => seen.push(sent));
    body.onSent?.(4, 4);
    expect(seen).toEqual([4]);
  });
});
