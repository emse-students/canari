import { describe, expect, it } from 'vitest';
import { PART_CHARS, PartReader, codeParts } from './qrParts';

/** The size of a device card's QR text: its base64 holds a 1216-byte X-Wing key. */
const card = `canari-vss-card:${'0'.repeat(32)}:${'QUJD'.repeat(450)}`;

describe('a code in several parts', () => {
  it('leaves a short code as it is', () => {
    expect(codeParts('canari-vss-invite:ab:1:cd')).toEqual(['canari-vss-invite:ab:1:cd']);
    expect(new PartReader().read('anything')).toEqual({ text: 'anything' });
  });

  it('cuts a card into parts no denser than a code was, and rebuilds it in any order', () => {
    const parts = codeParts(card);
    expect(parts.length).toBe(Math.ceil(card.length / PART_CHARS));
    expect(Math.max(...parts.map((p) => p.length))).toBeLessThan(PART_CHARS + 40);
    const reader = new PartReader();
    const order = [...parts].reverse();
    const reads = order.flatMap((p) => [reader.read(p), reader.read(p)]);
    expect(reads.at(-2)).toEqual({ text: card });
    expect(reads[0]).toEqual({ done: 1, total: parts.length });
    expect(reads[1]).toEqual({ done: 1, total: parts.length });
  });

  it('starts over on a part of another code, and never mixes the two', () => {
    const other = card.replace('QUJD', 'WFla');
    const reader = new PartReader();
    reader.read(codeParts(card)[0]);
    const theirs = codeParts(other);
    expect(reader.read(theirs[1])).toEqual({ done: 1, total: theirs.length });
    const rest = theirs.filter((_, i) => i !== 1).map((p) => reader.read(p));
    expect(rest.at(-1)).toEqual({ text: other });
  });

  it('gives nothing for parts that do not make their text', () => {
    const parts = codeParts(card);
    const reader = new PartReader();
    const forged = parts[0].slice(0, -1) + 'x';
    const reads = [forged, ...parts.slice(1)].map((p) => reader.read(p));
    expect(reads.at(-1)).toEqual({ done: 0, total: parts.length });
  });
});
