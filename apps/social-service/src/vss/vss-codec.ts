import { createHash, createPublicKey, verify } from 'node:crypto';

/**
 * The byte encoding of the VSS structures, as `frontend/mls-core/src/vss/codec.rs` writes it.
 *
 * The rules of these entries live in Rust, and the apps trust nobody else's reading of them. This
 * folder holds the server's copy, so that an entry every app would ignore is refused at the door
 * and cannot decide who is served a dossier. `vss-vectors.txt` is read by both sides' tests.
 */

/** Why the server refuses an entry: `code` goes to the client, which branches on nothing else. */
export class VssRefusal extends Error {
  constructor(readonly code: VssCode) {
    super(code);
  }
}

/** The rules a void entry breaks, named as in Rust. */
export type VoidReason =
  | 'Payload'
  | 'Signature'
  | 'Author'
  | 'Authority'
  | 'Subject'
  | 'Device'
  | 'Proposal'
  | 'Head'
  | 'Generation'
  | 'Readers';

export type VssCode =
  | 'malformed'
  | 'update-required'
  | 'broken-chain'
  | 'chain-behind'
  /** A seal or a sealing key of an algorithm id this server does not know. */
  | 'unknown-suite'
  /** A log of the classical format: its referents hold no post-quantum key. */
  | 'retired-format'
  | `void:${VoidReason}`;

/** An entry that breaks a rule of its log. */
export function voided(reason: VoidReason): VssRefusal {
  return new VssRefusal(`void:${reason}`);
}

export const SIGNATURE_BYTES = 64;
export const ZERO_HASH = '0'.repeat(64);

/** A 32-byte value or an id, as lowercase hexadecimal. */
export type Hex = string;

export function sha256(...parts: Buffer[]): Hex {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  return hash.digest('hex');
}

export function u32(n: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(n);
  return out;
}

/** A 4-byte big-endian length, then the bytes. */
export function lp(bytes: Buffer | string): Buffer {
  const raw = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes;
  return Buffer.concat([u32(raw.length), raw]);
}

/** The one spelling of an account id: 1 to 128 printable ASCII characters, none uppercase. */
const ACCOUNT = /^[\x21-\x40\x5b-\x7e]{1,128}$/;

/** Reads a structure front to back; every short or trailing byte is `malformed`. */
export class Reader {
  private at = 0;

  constructor(private readonly bytes: Buffer) {}

  take(n: number): Buffer {
    if (this.bytes.length - this.at < n) throw new VssRefusal('malformed');
    this.at += n;
    return this.bytes.subarray(this.at - n, this.at);
  }

  hex(n: number): Hex {
    return this.take(n).toString('hex');
  }

  /** A carried sealing key: the suite id, then the X-Wing key, answered without its id. */
  sealingKey(): Hex {
    checkSuite(this.u8());
    return this.hex(SEALING_KEY_BYTES);
  }

  u8(): number {
    return this.take(1)[0];
  }

  u32(): number {
    return this.take(4).readUInt32BE();
  }

  lp(): Buffer {
    return this.take(this.u32());
  }

  /** A list whose elements take at least `minBytes` each, so no count is believed before its bytes. */
  list<T>(minBytes: number, read: () => T): T[] {
    const n = this.u32();
    if (n > Math.floor((this.bytes.length - this.at) / minBytes)) {
      throw new VssRefusal('malformed');
    }
    return Array.from({ length: n }, read);
  }

  account(): string {
    const text = this.lp().toString('latin1');
    if (!ACCOUNT.test(text)) throw new VssRefusal('malformed');
    return text;
  }

  finish(): void {
    if (this.at !== this.bytes.length) throw new VssRefusal('malformed');
  }
}

/** The DER prefix of an Ed25519 public key (RFC 8410). */
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

/**
 * Every encoding of a point of small order, the sign bit aside: 0, 1, -1, the two of order 8, and the
 * two encodings of 0 and 1 above the field's prime.
 */
const SMALL_ORDER = new Set([
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
]);

function isSmallOrder(point: Buffer): boolean {
  const unsigned = Buffer.from(point);
  unsigned[31] &= 0x7f;
  return SMALL_ORDER.has(unsigned.toString('hex'));
}

/**
 * The ONE sealing suite, as `SEAL_SUITE` in `mls-core/src/vss/keys.rs`: X-Wing
 * (draft-connolly-cfrg-xwing-kem-11), HKDF-SHA-256, XChaCha20-Poly1305.
 */
export const SEAL_SUITE = 1;
/** An X-Wing public key: ML-KEM-768 (1184 bytes), then X25519 (32). */
export const SEALING_KEY_BYTES = 1184 + 32;
/** A key sealed to one reader: the suite id, the X-Wing ciphertext, the key and its tag. */
export const SEAL_BYTES = 1 + 1088 + 32 + 32 + 16;
/** ML-KEM's modulus. */
const Q = 3329;

/** Refuses a suite id this server does not know, whatever it is: never read as another. */
export function checkSuite(id: number): void {
  if (id !== SEAL_SUITE) throw new VssRefusal('unknown-suite');
}

/** FIPS 203 section 7.2 on the ML-KEM half: every 12-bit coefficient of the packed vector below q. */
function validMlKemHalf(key: Buffer): boolean {
  for (let i = 0; i < 1152; i += 3) {
    if ((key[i] | ((key[i + 1] & 0x0f) << 8)) >= Q) return false;
    if (((key[i + 1] >> 4) | (key[i + 2] << 4)) >= Q) return false;
  }
  return true;
}

/** The X25519 points nothing can be sealed to (`mls-core/src/vss/keys.rs`, `DEAD_POINTS`). */
const DEAD_POINTS: ReadonlySet<Hex> = new Set([
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800',
  '5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
]);

/**
 * Whether nothing may be sealed to this public key (`is_dead` in Rust): an ML-KEM half out of range would
 * stop every report, an X25519 half of small order would rest the seal on ML-KEM alone.
 */
export function isDeadKey(sealingKey: Hex): boolean {
  const key = Buffer.from(sealingKey, 'hex');
  const point = Buffer.from(key.subarray(1184));
  point[31] &= 0x7f;
  return DEAD_POINTS.has(point.toString('hex')) || !validMlKemHalf(key);
}

/**
 * Whether `signature` is `publicKey`'s over `message`, as STRICTLY as the apps ask. OpenSSL takes a key
 * or an R of small order and they do not; an entry the server kept and every app ignored would leave the
 * two with different lists of readers, for ever.
 */
export function verifies(publicKey: Hex, message: Buffer, signature: Buffer): boolean {
  if (isSmallOrder(Buffer.from(publicKey, 'hex')) || isSmallOrder(signature.subarray(0, 32))) {
    return false;
  }
  try {
    const key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI, Buffer.from(publicKey, 'hex')]),
      format: 'der',
      type: 'spki',
    });
    return verify(null, message, key, signature);
  } catch {
    // Not a point of the curve: no signature is its own.
    return false;
  }
}

/** Splits an entry into what is signed and the signature. */
export function splitEntry(entry: Buffer): { body: Buffer; signature: Buffer } {
  if (entry.length < SIGNATURE_BYTES) throw new VssRefusal('malformed');
  return {
    body: entry.subarray(0, entry.length - SIGNATURE_BYTES),
    signature: entry.subarray(entry.length - SIGNATURE_BYTES),
  };
}

/** Parses a payload: a known type that does not parse is void, an unknown one needs an update. */
export function readPayload<T>(bytes: Buffer, read: (r: Reader) => T): T {
  try {
    const r = new Reader(bytes);
    const value = read(r);
    r.finish();
    return value;
  } catch (e) {
    if (e instanceof VssRefusal && e.code === 'malformed') throw voided('Payload');
    throw e;
  }
}
