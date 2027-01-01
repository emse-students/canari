/**
 * Test 1 of docs/wiki/protocols/vss-referent-pc-slices.md, the web half: one device secret gives the
 * same device id, sealing key and card bytes in the BUILT browser core as in the native core the phone
 * apps run. Both read ONE frozen file, `mls-core/tests/fixtures/vss-referent-device.json`; the native
 * half is `vss::referent_tests` in mls-core. The WASM is a build artefact (`bun run generate`) and is
 * required, never skipped.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as wasm from '$lib/wasm/mls_wasm.js';

const vector = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL('../../../mls-core/tests/fixtures/vss-referent-device.json', import.meta.url)
    ),
    'utf8'
  )
) as {
  secret: string;
  dispositif: string;
  account: string;
  platform: number;
  id: string;
  sealingKey: string;
  card: string;
};

const fromHex = (text: string) =>
  Uint8Array.from(text.match(/../g) ?? [], (byte) => parseInt(byte, 16));
const toHex = (bytes: Uint8Array) =>
  [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

beforeAll(() => {
  const bytes = readFileSync(fileURLToPath(new URL('../wasm/mls_wasm_bg.wasm', import.meta.url)));
  wasm.initSync({ module: bytes });
});

describe('VssDevice, the built WASM, on the vector the native core is held to', () => {
  it('derives the frozen id, sealing key and card from the one secret', () => {
    const secret = fromHex(vector.secret);
    const device = wasm.VssDevice.from_secret(secret);
    secret.fill(0);
    expect(device.id()).toBe(vector.id);
    expect(device.sealing_public()).toBe(vector.sealingKey);
    expect(toHex(device.card(vector.dispositif, vector.account))).toBe(vector.card);
    device.free();
  });

  it('gives another device for another secret', () => {
    const secret = new Uint8Array(32).fill(8);
    const other = wasm.VssDevice.from_secret(secret);
    secret.fill(0);
    expect(other.id()).not.toBe(vector.id);
    other.free();
  });

  it('refuses a secret that is not 32 bytes, as malformed', () => {
    expect(() => wasm.VssDevice.from_secret(new Uint8Array(31))).toThrow();
    expect(() => wasm.VssDevice.from_secret(new Uint8Array(33))).toThrow();
  });
});
