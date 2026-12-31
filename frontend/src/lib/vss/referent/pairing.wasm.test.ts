/**
 * The browser core's pairing functions against the values the native core is held to
 * (`vss::pairing_tests`): one derivation, one spelling, no second copy.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as wasm from '$lib/wasm/mls_wasm.js';

beforeAll(() => {
  const bytes = readFileSync(
    fileURLToPath(new URL('../../wasm/mls_wasm_bg.wasm', import.meta.url))
  );
  wasm.initSync({ module: bytes });
});

describe('the pairing functions of the browser core', () => {
  it('derives the mailbox address the native core freezes for s = [5; 16]', () => {
    expect(wasm.vss_pair_address(new Uint8Array(16).fill(5))).toBe(
      'f1ed73e12a9a485c660e6c73d6a14671afce880761f4b2de17e7c0bfd50360fe'
    );
  });

  it('draws a 16-byte secret, and refuses any other length', () => {
    expect(wasm.vss_pair_new_secret()).toHaveLength(16);
    expect(() => wasm.vss_pair_address(new Uint8Array(15))).toThrow();
  });

  it('writes the QR the phone parses: prefix, dispositif, card, s', () => {
    const dispositif = '01'.repeat(16);
    const text = wasm.vss_pair_qr(
      dispositif,
      new Uint8Array([1, 2, 3]),
      new Uint8Array(16).fill(5)
    );
    expect(text).toBe(`canari-vss-pccard:${dispositif}:AQID:${'05'.repeat(16)}`);
  });

  it('keeps nothing when no message is believed', () => {
    expect(() =>
      wasm.vss_pair_choose_anchor(
        new Uint8Array(16).fill(5),
        '01'.repeat(16),
        '02'.repeat(32),
        'root',
        [],
        [btoa('x'.repeat(64))]
      )
    ).toThrow('refused');
  });
});
