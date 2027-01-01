/**
 * Rounds a Graine plaintext to a size bucket before it is sealed (owner, 2026-12-30: the server sees
 * rounded sizes, never a reaction's few bytes against a long text's).
 *
 * An MLS frame is padded by openmls itself (`mls-core`, `MESSAGE_PADDING_BYTES`); a Graine message is
 * sealed by AES-256-GCM with no padding of its own, so the padding is part of the PLAINTEXT: zero bytes
 * in the one field of `AppMessage` made for it (`padding = 30`). A receiver never reads that field, and
 * a build that does not know it skips it as it skips any unknown one, so no reader changes.
 *
 * Both layers use the same bucket, so a salon and a group look alike on the wire
 * (docs/wiki/protocols/message-size-padding.md).
 */

/** The bucket a sealed size is rounded to: the value of `mls-core`'s `MESSAGE_PADDING_BYTES`. */
export const MESSAGE_PADDING_BYTES = 256;

/** The protobuf tag of `AppMessage.padding` (field 30, wire type 2), as a two-byte varint. */
const PADDING_TAG = [0xf2, 0x01];

/** Bytes a varint takes for `n`. */
function varintLength(n: number): number {
  let length = 1;
  for (let rest = Math.floor(n / 128); rest > 0; rest = Math.floor(rest / 128)) length++;
  return length;
}

/** Appends the varint of `n` to `out`. */
function pushVarint(out: number[], n: number): void {
  let rest = n;
  while (rest >= 128) {
    out.push((rest % 128) | 0x80);
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
}

/**
 * Returns `payload` followed by a padding field so its length is a multiple of `bucket`.
 *
 * IDEMPOTENT: a payload already on a bucket boundary comes back unchanged, so a follower tab that
 * pads and hands the result to the leader, which pads again, adds nothing. The smallest field is three
 * bytes (tag and an empty length), so a payload within two bytes of a boundary is carried to the next.
 *
 * @param payload The encoded `AppMessage`.
 * @param bucket The bucket size in bytes.
 */
export function padToBucket(
  payload: Uint8Array,
  bucket: number = MESSAGE_PADDING_BYTES
): Uint8Array {
  const rest = payload.length % bucket;
  if (rest === 0) return payload;
  let need = bucket - rest;
  // The field is at least tag (2) + length (1): closer than that, the next boundary.
  if (need < 3) need += bucket;
  // The zero count `d` satisfies 2 + varintLength(d) + d === need; at most three candidates. SOME
  // NEEDS HAVE NONE (131 with a 256 bucket: the length 128 takes two bytes, 127 takes one), so the
  // answer is the next boundary: deterministic, and every payload length lands on a bucket.
  let zeros = -1;
  for (let attempt = 0; zeros < 0 && attempt < 3; attempt++) {
    for (let lengthBytes = 1; lengthBytes <= 3; lengthBytes++) {
      const d = need - 2 - lengthBytes;
      if (d >= 0 && varintLength(d) === lengthBytes) {
        zeros = d;
        break;
      }
    }
    if (zeros < 0) {
      console.debug(`[PAD] no padding length fits ${need} bytes - carried to the next bucket`);
      need += bucket;
    }
  }
  if (zeros < 0) {
    // Not reachable for a bucket that is a power of two of at least 8 (checked for every length in the
    // tests); said, not guessed.
    console.error(`[PAD] no padding length fits ${need} bytes - the payload goes out unpadded`);
    return payload;
  }
  const header: number[] = [...PADDING_TAG];
  pushVarint(header, zeros);
  const padded = new Uint8Array(payload.length + header.length + zeros);
  padded.set(payload, 0);
  padded.set(header, payload.length);
  return padded;
}
