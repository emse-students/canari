import { describe, expect, it, vi } from 'vitest';
import { Log } from '$lib/utils/Log';
import { PART_CHARS, PartReader, codeParts } from './qrParts';

/** The size of a device card's QR text: its base64 holds a 1216-byte X-Wing key. */
const card = `canari-vss-card:${'0'.repeat(32)}:${'QUJD'.repeat(450)}`;

describe('a code in several parts', () => {
  const readAll = async (reader: PartReader, parts: string[]) => {
    const reads = [];
    for (const part of parts) reads.push(await reader.read(part));
    return reads;
  };

  it('leaves a short code as it is', async () => {
    expect(await codeParts('canari-vss-invite:ab:1:cd')).toEqual(['canari-vss-invite:ab:1:cd']);
    expect(await new PartReader().read('anything')).toEqual({ text: 'anything' });
  });

  it('cuts a card into parts no denser than a code was, and rebuilds it in any order', async () => {
    const parts = await codeParts(card);
    expect(parts.length).toBe(Math.ceil(card.length / PART_CHARS));
    expect(Math.max(...parts.map((p) => p.length))).toBeLessThan(PART_CHARS + 50);
    const reads = await readAll(
      new PartReader(),
      [...parts].reverse().flatMap((p) => [p, p])
    );
    expect(reads.at(-2)).toEqual({ text: card });
    expect(reads[0]).toEqual({ done: 1, total: parts.length });
    expect(reads[1]).toEqual({ done: 1, total: parts.length });
  });

  it('starts over on a part of another code, and never mixes the two', async () => {
    const other = card.replace('QUJD', 'WFla');
    const reader = new PartReader();
    await reader.read((await codeParts(card))[0]);
    const theirs = await codeParts(other);
    expect(await reader.read(theirs[1])).toEqual({ done: 1, total: theirs.length });
    const rest = await readAll(
      reader,
      theirs.filter((_, i) => i !== 1)
    );
    expect(rest.at(-1)).toEqual({ text: other });
  });

  it('gives nothing for a substituted frame carrying the same tag, and says so', async () => {
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    const parts = await codeParts(card);
    const theirs = await codeParts(card.replaceAll('QUJD', 'WFla'));
    // Another card's second chunk under this card's header.
    const header = parts[1].split(':').slice(0, 4).join(':');
    const substituted = `${header}:${theirs[1].split(':').slice(4).join(':')}`;
    const reads = await readAll(new PartReader(), [parts[0], substituted, ...parts.slice(2)]);
    expect(reads.at(-1)).toEqual({ done: 0, total: parts.length });
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
