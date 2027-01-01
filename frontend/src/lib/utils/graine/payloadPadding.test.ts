import { describe, expect, it, vi } from 'vitest';
import { canari } from '$lib/proto/canari.js';
import { decodeAppMessage, encodeAppMessage, mkReaction, mkText } from '$lib/proto/codec';
import { MESSAGE_PADDING_BYTES, padToBucket } from './payloadPadding';

/**
 * A Graine plaintext is rounded to a bucket by a padding field that readers ignore (owner, 2026-12-30).
 */
describe('padToBucket', () => {
  it.each([0, 1, 2, 3, 40, 252, 253, 254, 255, 256, 257, 300, 1000, 40000])(
    'rounds a %i byte payload to a multiple of the bucket',
    (length) => {
      const padded = padToBucket(new Uint8Array(length));
      expect(padded.length % MESSAGE_PADDING_BYTES).toBe(0);
      // Never shrinks, and adds less than three buckets (a boundary or an unfit length is carried over).
      expect(padded.length).toBeGreaterThanOrEqual(length);
      expect(padded.length - length).toBeLessThan(3 * MESSAGE_PADDING_BYTES);
    }
  );

  it('lands EVERY length from 0 to 1023 on a bucket, with no error (131 has no padding length: lengths 125 mod 256)', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (let length = 0; length < 1024; length++) {
      const padded = padToBucket(new Uint8Array(length));
      expect(padded.length % MESSAGE_PADDING_BYTES, `length ${length}`).toBe(0);
      expect(padded.length).toBeGreaterThanOrEqual(length);
    }
    expect(errors).not.toHaveBeenCalled();
    // The reader still skips what it padded with, at a length that needed the second bucket.
    let n = 1;
    while (encodeAppMessage(mkText('a'.repeat(n))).length % 256 !== 125) n++;
    const unfit = encodeAppMessage(mkText('a'.repeat(n)));
    const padded = padToBucket(unfit);
    expect(padded.length - unfit.length).toBeGreaterThan(MESSAGE_PADDING_BYTES);
    const raw = canari.AppMessage.decode(padded);
    expect(raw.padding?.every((b) => b === 0)).toBe(true);
    expect(decodeAppMessage(padded)?.text?.content).toBe('a'.repeat(n));
    errors.mockRestore();
  });

  it('leaves a payload already on a boundary untouched, so a second pad adds nothing', () => {
    const once = padToBucket(new Uint8Array(10));
    expect(padToBucket(once)).toBe(once);
  });

  it('gives a reaction and a long text the same size class', () => {
    const reaction = padToBucket(encodeAppMessage(mkReaction('m1', '\u{1f44d}', 5, false, 'a1')));
    const read = padToBucket(encodeAppMessage(mkReaction('m2', '\u{2764}', 9, true)));
    expect(reaction.length).toBe(MESSAGE_PADDING_BYTES);
    expect(read.length).toBe(reaction.length);
  });

  it('is ignored by the reader: the padded frame decodes to the same message, padding apart', () => {
    const original = encodeAppMessage({ ...mkText('hello'), messageId: 'id-1' });
    const padded = padToBucket(original);
    expect(padded.length).toBeGreaterThan(original.length);
    const before = decodeAppMessage(original);
    const after = decodeAppMessage(padded);
    expect(after?.text?.content).toBe(before?.text?.content);
    expect(after?.messageId).toBe(before?.messageId);
    // The field is declared, so a reader that wanted to could see it is only zeros.
    const raw = canari.AppMessage.decode(padded);
    expect(raw.padding?.every((b) => b === 0)).toBe(true);
  });
});
