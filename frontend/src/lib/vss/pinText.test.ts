import { describe, expect, it } from 'vitest';
import {
  fingerprintFault,
  fingerprintOf,
  groupedHex,
  readPins,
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
    expect(shortFingerprint({ genesis: 'a'.repeat(64), hash: 'b'.repeat(64) })).toBe(
      'aaaa aaaa aaaa aaaa / bbbb bbbb bbbb bbbb'
    );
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
