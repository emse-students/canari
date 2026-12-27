import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ratchetTreeBase64OfGroupInfo, ratchetTreeOfGroupInfo } from './groupInfoRatchetTree';
import vectors from './test/fixtures/staged-base-trees.json';
import { toBase64 } from '$lib/utils/hex';

const unhex = (h: string): Uint8Array =>
  Uint8Array.from(h.match(/../g)!.map((b) => Number.parseInt(b, 16)));

/** A one-byte-length vector (content under 64 bytes). */
const vec = (...content: number[]): number[] => [content.length, ...content];

/** A GroupInfo message with the given GroupInfo extensions, every other field minimal. */
function baseWith(extensions: number[]): Uint8Array {
  return Uint8Array.from([
    0x00,
    0x01,
    0x00,
    0x04, // MLSMessage: version 1.0, group_info
    0x00,
    0x01,
    0x00,
    0x01, // GroupContext: protocol version, cipher suite
    ...vec(1, 2, 3), // group_id
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    7, // epoch
    ...vec(9), // tree_hash
    ...vec(8), // confirmed_transcript_hash
    ...vec(), // GroupContext extensions
    extensions.length,
    ...extensions, // GroupInfo extensions
    ...vec(5), // confirmation_tag
    0,
    0,
    0,
    0, // signer
    ...vec(6), // signature
  ]);
}

describe('ratchetTreeOfGroupInfo', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  // THE VECTORS ARE OPENMLS'S OWN: the base a stage returned, and the tree `export_ratchet_tree`
  // returned once the commit was merged (mls-core/tests/staged_base_carries_the_welcome_tree.rs).
  for (const [label, v] of Object.entries(vectors)) {
    it(`reads the tree a merge exports out of the base of an ${label}`, () => {
      const tree = ratchetTreeOfGroupInfo(unhex(v.base), v.epoch);
      expect(tree).not.toBeNull();
      expect(Array.from(tree!)).toEqual(Array.from(unhex(v.tree)));
      expect(warn).not.toHaveBeenCalled();
    });
  }

  it('answers null, said once, for a base of another epoch than the one expected', () => {
    const v = vectors['add-1'];
    expect(ratchetTreeOfGroupInfo(unhex(v.base), v.epoch + 1)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('returns it as base64 for a submission', () => {
    const v = vectors['add-2'];
    expect(ratchetTreeBase64OfGroupInfo(unhex(v.base))).toBe(toBase64(unhex(v.tree)));
  });

  it('finds the tree among other extensions', () => {
    const base = baseWith([
      0x00,
      0x05,
      ...vec(1, 1), // another type first
      0x00,
      0x02,
      ...vec(0xaa, 0xbb, 0xcc), // the ratchet tree
      0x00,
      0x09,
      ...vec(), // and one after
    ]);
    expect(Array.from(ratchetTreeOfGroupInfo(base)!)).toEqual([0xaa, 0xbb, 0xcc]);
  });

  it('reads a two-byte length (a tree over 63 bytes)', () => {
    const body = Array.from({ length: 300 }, (_, i) => i % 251);
    const ext = [0x00, 0x02, 0x40 | (300 >> 8), 300 & 0xff, ...body];
    // The extensions vector itself is longer than 63 bytes: give it a two-byte length too.
    const total = ext.length;
    const base = Uint8Array.from([
      0x00,
      0x01,
      0x00,
      0x04,
      0x00,
      0x01,
      0x00,
      0x01,
      ...vec(1),
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      1,
      ...vec(9),
      ...vec(8),
      ...vec(),
      0x40 | (total >> 8),
      total & 0xff,
      ...ext,
      ...vec(5),
      0,
      0,
      0,
      0,
      ...vec(6),
    ]);
    expect(Array.from(ratchetTreeOfGroupInfo(base)!)).toEqual(body);
  });

  it.each([
    ['no ratchet-tree extension', () => baseWith([0x00, 0x05, ...vec(1)])],
    ['two ratchet-tree extensions', () => baseWith([0x00, 0x02, ...vec(1), 0x00, 0x02, ...vec(2)])],
    ['an extension longer than its vector', () => baseWith([0x00, 0x02, 40, 1, 2])],
    [
      'a wire format that is not group_info',
      () => {
        const b = baseWith([0x00, 0x02, ...vec(1)]);
        b[3] = 3;
        return b;
      },
    ],
    [
      'a protocol version that is not 1.0',
      () => {
        const b = baseWith([0x00, 0x02, ...vec(1)]);
        b[1] = 2;
        return b;
      },
    ],
    ['a length prefix wider than its value needs', () => baseWith([0x00, 0x02, 0x40, 0x01, 1])],
    ['a length prefix of the invalid 0b11 form', () => baseWith([0x00, 0x02, 0xc0, 1, 2])],
    ['an empty input', () => new Uint8Array(0)],
  ])('answers null, said once, for %s', (_label, make) => {
    expect(ratchetTreeOfGroupInfo(make())).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('answers null for every truncation of a real base, and never throws', () => {
    const base = unhex(vectors['add-2'].base);
    for (let n = 0; n < base.length; n++) {
      expect(ratchetTreeOfGroupInfo(base.subarray(0, n))).toBeNull();
    }
    // ...and a base with a byte more than the GroupInfo is not read either.
    expect(ratchetTreeOfGroupInfo(Uint8Array.from([...base, 0]))).toBeNull();
  });
});
