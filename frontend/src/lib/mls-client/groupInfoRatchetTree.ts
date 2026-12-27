import { toBase64 } from '$lib/utils/hex';

/**
 * The ratchet tree carried by a staged commit's external-join base, read WITHOUT merging anything.
 *
 * ## Why this exists (backlog: a foreground Add stores its Welcome in the same transaction)
 *
 * A Welcome travels WITH its commit so the server stores both in one transaction, and the joiner
 * needs the tree of the epoch the commit CREATES. The merge that makes that tree exportable happens
 * only after the server accepted, which is after the Welcome has to be sent. The stage already
 * returns the external-join base (a GroupInfo) for that very epoch, and OpenMLS builds it with the
 * ratchet-tree extension (`mls-core/src/members.rs` refuses a base without one): the extension's
 * payload is the same TLS-serialised tree `export_ratchet_tree` returns after the merge. That claim
 * is pinned in Rust by `mls-core/tests/staged_base_carries_the_welcome_tree.rs`, and the vectors of
 * `groupInfoRatchetTree.test.ts` come from it.
 *
 * ## What this is NOT
 *
 * It touches no key and decides nothing about trust. It splits public bytes (RFC 9420, 6 and 12.4.3):
 * the joiner checks the tree it is handed against the tree hash inside the Welcome's own encrypted
 * GroupInfo, so a wrong tree is refused by the joiner and never joined with. A base this cannot read
 * answers `null` (said at WARN) and the caller sends no inline Welcome: the Welcome then travels in
 * its own request after the accept, as it did before this existed.
 *
 * ## The layout read (all lengths are the MLS variable-length integer, RFC 9420 section 2.1.2)
 *
 * ```
 * MLSMessage      { u16 version = 1, u16 wire_format = 4 (group_info), GroupInfo }
 * GroupInfo       { GroupContext, Extension extensions<V>, opaque confirmation_tag<V>,
 *                   u32 signer, opaque signature<V> }
 * GroupContext    { u16 version, u16 cipher_suite, opaque group_id<V>, u64 epoch,
 *                   opaque tree_hash<V>, opaque confirmed_transcript_hash<V>,
 *                   Extension extensions<V> }
 * Extension       { u16 extension_type, opaque extension_data<V> }
 * ```
 *
 * The tree is the `extension_data` of the GroupInfo extension of type {@link RATCHET_TREE_EXTENSION}.
 */

/** The extension type of the ratchet tree (RFC 9420, section 17.3). */
export const RATCHET_TREE_EXTENSION = 0x0002;

const MLS_VERSION_10 = 1;
const WIRE_FORMAT_GROUP_INFO = 4;
/** The longest length the variable-length integer can carry (30 bits); one past it is a corrupt prefix. */
const VARINT_MAX = 0x3fffffff;

/** A cursor over the bytes that throws {@link ReadError} instead of reading past the end. */
class Reader {
  private at = 0;
  constructor(private readonly bytes: Uint8Array) {}

  get offset(): number {
    return this.at;
  }

  get length(): number {
    return this.bytes.length;
  }

  u16(): number {
    this.need(2);
    const v = (this.bytes[this.at] << 8) | this.bytes[this.at + 1];
    this.at += 2;
    return v;
  }

  /** A u64 as a number; one above 2^53 is a corrupt epoch for this reader. */
  u64(): number {
    this.need(8);
    const hi =
      ((this.bytes[this.at] << 24) |
        (this.bytes[this.at + 1] << 16) |
        (this.bytes[this.at + 2] << 8) |
        this.bytes[this.at + 3]) >>>
      0;
    const lo =
      ((this.bytes[this.at + 4] << 24) |
        (this.bytes[this.at + 5] << 16) |
        (this.bytes[this.at + 6] << 8) |
        this.bytes[this.at + 7]) >>>
      0;
    this.at += 8;
    const v = hi * 2 ** 32 + lo;
    if (!Number.isSafeInteger(v)) throw new ReadError(`an epoch of ${hi}:${lo}`);
    return v;
  }

  skip(n: number): void {
    this.need(n);
    this.at += n;
  }

  /** The MLS variable-length integer: the two high bits of the first byte give its width. */
  varint(): number {
    this.need(1);
    const first = this.bytes[this.at];
    const width = 1 << (first >> 6);
    if (width === 8) throw new ReadError('a length prefix that starts with 0b11 (invalid)');
    this.need(width);
    let v = first & 0x3f;
    for (let i = 1; i < width; i++) v = v * 256 + this.bytes[this.at + i];
    this.at += width;
    if (v > VARINT_MAX) throw new ReadError(`a length of ${v} bytes`);
    // RFC 9420 section 2.1.2: the shortest encoding is the only valid one.
    if ((width === 2 && v < 64) || (width === 4 && v < 16384)) {
      throw new ReadError('a length prefix wider than its value needs');
    }
    return v;
  }

  /** The bytes of an `opaque x<V>`. */
  vector(): Uint8Array {
    const n = this.varint();
    this.need(n);
    const out = this.bytes.subarray(this.at, this.at + n);
    this.at += n;
    return out;
  }

  private need(n: number): void {
    if (this.at + n > this.bytes.length) {
      throw new ReadError(`needs ${n} byte(s) at ${this.at} of ${this.bytes.length}`);
    }
  }
}

/** The base is not the shape this reader knows. Never escapes {@link ratchetTreeOfGroupInfo}. */
class ReadError extends Error {}

/**
 * The TLS-serialised ratchet tree inside `groupInfo` (an `MlsMessageOut` GroupInfo, as a stage
 * returns it), or `null` - logged - when it is not a GroupInfo of protocol version 1.0, carries no
 * ratchet-tree extension, or - when `expectedEpoch` is given - is the base of another epoch. Pure and total: it never throws.
 */
export function ratchetTreeOfGroupInfo(
  groupInfo: Uint8Array,
  expectedEpoch?: number
): Uint8Array | null {
  try {
    const r = new Reader(groupInfo);
    if (r.u16() !== MLS_VERSION_10) throw new ReadError('not MLS protocol version 1.0');
    if (r.u16() !== WIRE_FORMAT_GROUP_INFO) throw new ReadError('not a group_info message');
    // GroupContext: only to step over it.
    r.skip(2 + 2); // protocol version, cipher suite
    r.vector(); // group_id
    const epoch = r.u64();
    // THE BASE OF THE EPOCH THE COMMIT CREATES, and no other: a stage that handed back a base for
    // another epoch would carry a tree the Welcome's joiner could never use.
    if (expectedEpoch !== undefined && epoch !== expectedEpoch) {
      throw new ReadError(`epoch ${epoch}, expected ${expectedEpoch}`);
    }
    r.vector(); // tree_hash
    r.vector(); // confirmed_transcript_hash
    r.vector(); // GroupContext extensions
    const extensions = new Reader(r.vector());
    let found: Uint8Array | null = null;
    while (extensions.offset < extensions.length) {
      const type = extensions.u16();
      const data = extensions.vector();
      if (type !== RATCHET_TREE_EXTENSION) continue;
      // Two of them would make the choice ours: the base is malformed, say so.
      if (found) throw new ReadError('two ratchet-tree extensions');
      found = data;
    }
    // The rest of the GroupInfo, stepped over so a base cut short or carrying trailing bytes is not
    // read at all: this reader answers for a WHOLE GroupInfo or for none.
    r.vector(); // confirmation_tag
    r.skip(4); // signer
    r.vector(); // signature
    if (r.offset !== r.length) throw new ReadError('bytes after the GroupInfo');
    if (!found) throw new ReadError('no ratchet-tree extension');
    return found.slice();
  } catch (e) {
    console.warn(
      `[COMMIT] the staged base's ratchet tree could not be read (${String(e instanceof Error ? e.message : e)}) - no inline Welcome`
    );
    return null;
  }
}

/** {@link ratchetTreeOfGroupInfo}, base64 in and out - the form a submission carries. */
export function ratchetTreeBase64OfGroupInfo(
  groupInfo: Uint8Array,
  expectedEpoch?: number
): string | null {
  const tree = ratchetTreeOfGroupInfo(groupInfo, expectedEpoch);
  return tree ? toBase64(tree) : null;
}
