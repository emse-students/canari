import { describe, expect, it } from 'vitest';
import {
  fingerprintFault,
  fingerprintOf,
  groupedHex,
  decideWrite,
  fingerprintIfJudged,
  readPins,
  rootReadsMatch,
  shortFingerprint,
  withPin,
} from './pinText';
import { SCHEME_PINS } from './pins';

const ID = '07070707-0707-0707-0707-070707070707';
const OTHER = '0a0a0a0a-0a0a-0a0a-0a0a-0a0a0a0a0a0a';
/** Entries are opaque bytes here: only their SHA-256 matters. "abc" and "" have well-known digests. */
const ABC = btoa('abc');
const ABC_HASH = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const EMPTY = '';
const EMPTY_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const SOURCE = `export const SCHEME_PINS: Readonly<Record<string, SchemePin>> = {};\n`;

describe('the fingerprint of a served chain', () => {
  it('hashes the entry bytes: genesis is the first, the checkpoint the one at its length', async () => {
    const chain = [ABC, EMPTY];
    expect(await fingerprintOf(ID, chain, 1)).toEqual({
      id: ID,
      genesis: ABC_HASH,
      length: 1,
      hash: ABC_HASH,
    });
    expect(await fingerprintOf(ID.toUpperCase(), chain)).toEqual({
      id: ID,
      genesis: ABC_HASH,
      length: 2,
      hash: EMPTY_HASH,
    });
  });

  it('refuses a checkpoint outside the chain and an id that is no UUID', async () => {
    await expect(fingerprintOf(ID, [ABC], 2)).rejects.toThrow(/outside/);
    await expect(fingerprintOf(ID, [ABC], 0)).rejects.toThrow(/outside/);
    await expect(fingerprintOf('nope', [ABC])).rejects.toThrow(/not a dispositif id/);
  });

  it('is read aloud in groups of four, genesis then checkpoint', () => {
    expect(groupedHex('abcdef0123')).toBe('abcd ef01 23');
    expect(shortFingerprint({ genesis: 'a'.repeat(64), hash: 'b'.repeat(64), length: 4 })).toBe(
      '4 · aaaaa aaaaa aaaaa aaaaa / bbbbb bbbbb bbbbb bbbbb'
    );
  });
});

describe('what the root reads aloud', () => {
  const pin = { genesis: 'a1'.repeat(32), hash: 'b2'.repeat(32), length: 3 };

  it('matches the short form however it is spoken, typed or spaced', () => {
    const short = shortFingerprint(pin);
    expect(rootReadsMatch(short, pin)).toBe(true);
    expect(rootReadsMatch(short.toUpperCase().replaceAll(' ', ''), pin)).toBe(true);
  });

  it('refuses another code, another length, a part of it and nothing at all', () => {
    expect(rootReadsMatch(shortFingerprint({ ...pin, hash: 'c3'.repeat(32) }), pin)).toBe(false);
    expect(rootReadsMatch(shortFingerprint({ ...pin, length: 4 }), pin)).toBe(false);
    expect(rootReadsMatch(shortFingerprint(pin).slice(0, 20), pin)).toBe(false);
    expect(rootReadsMatch('  ', pin)).toBe(false);
  });
});

describe('what the pin tool writes', () => {
  const pin = { id: ID, genesis: ABC_HASH, length: 1, hash: ABC_HASH };

  it('never prints the computed code, on refusal or on success', () => {
    const code = shortFingerprint(pin);
    const digits = [code, groupedHex(ABC_HASH), ABC_HASH, ABC_HASH.slice(0, 20), 'ba781'];
    const refused = decideWrite(
      pin,
      '1 · 00000 00000 00000 00000 / 00000 00000 00000 00000',
      SOURCE
    );
    const absent = decideWrite(pin, undefined, SOURCE);
    const written = decideWrite(pin, code, SOURCE);
    expect([refused.ok, absent.ok, written.ok]).toEqual([false, false, true]);
    for (const verdict of [refused, absent, written]) {
      for (const piece of digits) expect(verdict.message).not.toContain(piece);
    }
    expect(written.ok && readPins(written.source)).toEqual([pin]);
  });

  it('refuses what the root did not read', () => {
    expect(decideWrite(pin, 'nonsense', SOURCE)).toEqual({
      ok: false,
      message: expect.stringContaining('refused'),
    });
  });

  it('does not treat a dot or a dash as a separator the root may have read', () => {
    expect(rootReadsMatch(shortFingerprint(pin).replaceAll(' ', '.'), pin)).toBe(false);
    expect(rootReadsMatch(shortFingerprint(pin).replaceAll(' ', '-'), pin)).toBe(false);
  });
});

describe('a chain checked against the head the phone judged', () => {
  it('returns the fingerprint on agreement, and null with a log line when the server differs', async () => {
    const lines: string[] = [];
    const ok = await fingerprintIfJudged(ID, [ABC], 1, ABC_HASH, (l) => lines.push(l));
    expect(ok?.hash).toBe(ABC_HASH);
    expect(lines).toEqual([]);
    expect(await fingerprintIfJudged(ID, [ABC], 1, EMPTY_HASH, (l) => lines.push(l))).toBeNull();
    expect(lines).toHaveLength(1);
  });
});

describe('entering a pin into pins.ts', () => {
  const pin = { id: ID, genesis: ABC_HASH, length: 1, hash: ABC_HASH };

  it('writes a pin that the reader reads back, and keeps the file a declaration', () => {
    const written = withPin(SOURCE, pin);
    expect(readPins(written)).toEqual([pin]);
    expect(written.startsWith('export const SCHEME_PINS')).toBe(true);
    expect(written.endsWith('};\n')).toBe(true);
  });

  it('raises a checkpoint of the same chain, and keeps the other schemes', () => {
    const other = { id: OTHER, genesis: EMPTY_HASH, length: 1, hash: EMPTY_HASH };
    const later = { ...pin, length: 4, hash: EMPTY_HASH };
    const written = withPin(withPin(withPin(SOURCE, pin), other), later);
    expect(readPins(written)).toEqual([later, other]);
  });

  it('refuses to rewrite a pins.ts it cannot read in full', () => {
    const odd = `${SOURCE.slice(0, -4)}{\n  '${ID}': { genesis: 'xyz' },\n};\n`;
    expect(() => withPin(odd, pin)).toThrow(/by hand/);
  });

  it('refuses a silent overwrite by another genesis, a shorter checkpoint and a malformed pin', () => {
    const written = withPin(SOURCE, { ...pin, length: 3, hash: EMPTY_HASH });
    expect(() => withPin(written, { ...pin, genesis: EMPTY_HASH, length: 5 })).toThrow(
      /another genesis/
    );
    expect(() => withPin(written, pin)).toThrow(/longer than/);
    expect(() => withPin(SOURCE, { ...pin, hash: 'xyz' })).toThrow(/refused pin/);
    expect(() => withPin(SOURCE, { ...pin, length: 1, hash: EMPTY_HASH })).toThrow(
      /genesis itself/
    );
    expect(fingerprintFault({ ...pin, id: 'x' })).toMatch(/UUID/);
  });
});

describe('what this release actually pins', () => {
  it('holds only well-formed pins, keyed by a lowercase dispositif id', () => {
    for (const [id, pin] of Object.entries(SCHEME_PINS)) {
      expect(fingerprintFault({ id, ...pin })).toBeNull();
    }
  });
});
