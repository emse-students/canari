import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { VssChain, isRetiredChain } from './vss-chain';
import { SEALING_KEY_BYTES, SEAL_BYTES, VssRefusal, isDeadKey } from './vss-codec';
import { VssDossier, dossierIdOf } from './vss-dossier';

/** The sealing suite as the server reads it (`mls-core/src/vss/suite_tests.rs` is the apps' side). */
const fixture = (file: string) =>
  readFileSync(
    join(__dirname, '../../../../frontend/mls-core/tests/fixtures', file),
    'utf8'
  ).trim();
const DISPOSITIF = '07'.repeat(16);
const genesis = () => {
  const line = fixture('vss-vectors.txt')
    .split(/\r?\n/)
    .find((l) => l.startsWith('chain '));
  return Buffer.from(line!.split(' ')[2], 'hex');
};

function codeOf(run: () => unknown): string {
  try {
    run();
    return 'accepted';
  } catch (e) {
    if (!(e instanceof VssRefusal)) throw e;
    return e.code;
  }
}

describe('the sealing suite', () => {
  it('reads the hybrid genesis, and refuses a classical one as retired', () => {
    expect(codeOf(() => new VssChain(DISPOSITIF).push(genesis()))).toBe('accepted');
    const classical = Buffer.from(fixture('vss-classical-genesis.hex'), 'hex');
    expect(codeOf(() => new VssChain(DISPOSITIF).push(classical))).toBe('retired-format');
    expect(isRetiredChain([classical])).toBe(true);
    expect(isRetiredChain([genesis()])).toBe(false);
    expect(isRetiredChain([])).toBe(false);
  });

  it('refuses a classical dossier entry as retired', () => {
    const open = Buffer.from(fixture('vss-classical-open.hex'), 'hex');
    expect(codeOf(() => dossierIdOf(open))).toBe('retired-format');
    const chain = new VssChain(DISPOSITIF);
    expect(codeOf(() => new VssDossier(DISPOSITIF, '').push(chain, open))).toBe('retired-format');
  });

  it('refuses a card whose key names a suite it does not know, and does not call it void', () => {
    const entry = genesis();
    // The id byte of the root's card: its key follows it, then the platform and the consent, before
    // the entry's signature.
    const at = entry.length - 64 - 64 - 1 - SEALING_KEY_BYTES - 1;
    expect(entry[at]).toBe(1);
    entry[at] = 2;
    expect(codeOf(() => new VssChain(DISPOSITIF).push(entry))).toBe('unknown-suite');
  });

  it('holds the sizes of the suite', () => {
    expect([SEALING_KEY_BYTES, SEAL_BYTES]).toEqual([1216, 1169]);
  });

  it('calls dead an ML-KEM half out of range, and an X25519 half of small order', () => {
    const sound = Buffer.alloc(SEALING_KEY_BYTES);
    sound.fill(9, 1184);
    expect(isDeadKey(sound.toString('hex'))).toBe(false);
    const wide = Buffer.from(sound);
    wide.set([0xff, 0x0f], 0);
    expect(isDeadKey(wide.toString('hex'))).toBe(true);
    const low = Buffer.from(sound);
    low.fill(0, 1184);
    expect(isDeadKey(low.toString('hex'))).toBe(true);
  });
});
