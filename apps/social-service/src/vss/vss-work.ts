import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { type Hex, lp } from './vss-codec';

/**
 * The proof of work of an anonymous deposit (docs/wiki/protocols/vss-dossiers-anonymous-path.md, "The anonymous path"):
 * what a deposit costs, with no captcha provider learning that somebody files a report.
 *
 * The challenge is STATELESS, an expiry and a MAC over the hash of the very entry it is for. It is
 * spent once because that entry creates its dossier once: nothing has to remember it.
 */

const WORK_LABEL = 'canari-vss-work-v1';
/** Leading zero bits asked in a quiet hour: about 260 000 hashes, a second on a phone. */
const WORK_BITS = 18;
/** And under a flood: a minute on a phone. */
const MAX_WORK_BITS = 24;
/** Each bit doubles the price: one more for every so many reports filed in the hour. */
const DEPOSITS_PER_BIT = 30;
/** Long enough for a slow phone, and for the person to hesitate on the last screen. */
const CHALLENGE_MS = 60 * 60 * 1000;
const EXPIRY_BYTES = 8;
/** The expiry, then the bits asked: what the MAC signs, so neither can be changed. */
const TERMS_BYTES = EXPIRY_BYTES + 1;

/**
 * The price of a report, given how many were filed this hour. It makes a flood dearer, and stops nobody
 * who pays: a graphics card pays it in seconds.
 */
export function bitsFor(filed: number): number {
  return Math.min(MAX_WORK_BITS, WORK_BITS + Math.floor(filed / DEPOSITS_PER_BIT));
}

/** The MAC key, derived from the platform's secret under its own label, so neither opens the other. */
function macKey(): Buffer {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is required');
  return Buffer.from(hkdfSync('sha256', secret, 'canari-vss', 'vss-work/v1', 32));
}

function seal(dispositif: Hex, openHash: Hex, terms: Buffer): Buffer {
  return createHmac('sha256', macKey())
    .update(Buffer.from(dispositif + openHash, 'hex'))
    .update(terms)
    .digest();
}

/** A challenge for one `open` entry, by its hash. */
export function mintChallenge(
  dispositif: Hex,
  openHash: Hex,
  bits: number,
  now = Date.now()
): Buffer {
  const terms = Buffer.alloc(TERMS_BYTES);
  terms.writeBigUInt64BE(BigInt(now + CHALLENGE_MS));
  terms[EXPIRY_BYTES] = bits;
  return Buffer.concat([terms, seal(dispositif, openHash, terms)]);
}

/** Whether a hash of `challenge` and `nonce` begins with `bits` zero bits. */
export function isWork(challenge: Buffer, nonce: bigint, bits: number): boolean {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(nonce);
  const digest = createHash('sha256')
    .update(lp(WORK_LABEL))
    .update(lp(challenge))
    .update(counter)
    .digest();
  return digest.readUInt32BE() >>> (32 - bits) === 0;
}

/**
 * Whether a challenge asked enough, whenever it was minted: otherwise a flood buys all its challenges
 * before it starts. One bit of slack, for whoever was writing as the price rose.
 */
export function isPriceOf(challenge: Buffer, filed: number): boolean {
  return (challenge[EXPIRY_BYTES] ?? 0) >= bitsFor(filed) - 1;
}

/** Whether the work was done, for this entry and in time. */
export function isPaid(
  dispositif: Hex,
  openHash: Hex,
  challenge: Buffer,
  nonce: bigint,
  now = Date.now()
): boolean {
  const terms = challenge.subarray(0, TERMS_BYTES);
  const expected = Buffer.concat([terms, seal(dispositif, openHash, terms)]);
  return (
    challenge.length === expected.length &&
    timingSafeEqual(challenge, expected) &&
    terms.readBigUInt64BE() >= BigInt(now) &&
    isWork(challenge, nonce, terms[EXPIRY_BYTES])
  );
}
