/**
 * ISO BMFF boxes built by hand, for the tests that read a container's structure
 * (`mp4Metadata.test.ts`, `prepareVideoForUpload.test.ts`): one writer, so no test spells a box's
 * header itself.
 */

/** A box: a 32-bit size, a four-character type (Latin-1, so `©xyz` is one byte per char), a payload. */
export function box(type: string, ...payloads: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const length = payloads.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(8 + length);
  new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i) & 0xff;
  let at = 8;
  for (const p of payloads) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A full box: `box` with a version/flags word before its payload. */
export function fullBox(type: string, version: number, ...payloads: Uint8Array[]): Uint8Array {
  return box(type, new Uint8Array([version, 0, 0, 0]), ...payloads);
}

/** The bytes of `text` in UTF-8. */
export const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A big-endian 32-bit integer. */
export function u32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
}
