#!/usr/bin/env bun
// READ-ONLY. Counts the KeyPackages the delivery service still SERVES whose leaf capabilities lack
// the conversation-kind type 0xF1CA (docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md).
// That count is one of the three conditions that lift CONVERSATION_KIND_MARKER_OPEN: a measured zero.
//
// It prints COUNTS ONLY: never an id, a user or a package. The input is read from stdin, one served
// row per line as `<kind><TAB><base64>` (kind = one_time | fallback), each kind closed by a trailer
// `#count<TAB><kind><TAB><N>` the database counted itself, produced by `served-packages.sql` (see
// README.md for the exact command: `psql -q -v ON_ERROR_STOP=1`, with `pipefail`).
//
//
// Exit code: 0 when the count is ZERO of both lacking and unreadable (the gate may lift), 1 when it
// is not, 2 on an unusable input. A package this parser cannot read is counted as UNREADABLE and
// blocks the zero: never counted as "has the type".

/** The conversation-kind extension type (frontend/mls-core/src/conversation_kind.rs). */
export const CONVERSATION_KIND_EXTENSION_TYPE = 0xf1ca;

const BASIC_CREDENTIAL = 1;

class Reader {
  /** @param {Uint8Array} bytes */
  constructor(bytes) {
    this.bytes = bytes;
    this.pos = 0;
  }

  /** @param {number} n */
  take(n) {
    if (n < 0 || this.pos + n > this.bytes.length) throw new Error('truncated');
    const out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  u16() {
    const b = this.take(2);
    return (b[0] << 8) | b[1];
  }

  /** An MLS variable-length integer (RFC 9420 section 2.1.2), minimal form only. */
  varint() {
    const first = this.take(1)[0];
    const prefix = first >> 6;
    if (prefix === 0) return first;
    if (prefix === 1) {
      const v = ((first & 0x3f) << 8) | this.take(1)[0];
      if (v < 64) throw new Error('non-minimal varint');
      return v;
    }
    if (prefix === 2) {
      const rest = this.take(3);
      const v = ((first & 0x3f) * 2 ** 24) + (rest[0] << 16) + (rest[1] << 8) + rest[2];
      if (v < 16384) throw new Error('non-minimal varint');
      return v;
    }
    throw new Error('unsupported varint');
  }

  /** A `opaque<V>` vector, as a sub-reader. */
  vector() {
    return new Reader(this.take(this.varint()));
  }

  get done() {
    return this.pos === this.bytes.length;
  }
}

/**
 * The extension types a serialised KeyPackage lists in its leaf capabilities.
 *
 * @param {Uint8Array} bytes A TLS-serialised MLS KeyPackage.
 * @returns {number[]}
 * @throws {Error} when the bytes are not a KeyPackage with a basic credential.
 */
export function leafExtensionTypes(bytes) {
  const r = new Reader(bytes);
  r.u16(); // protocol version
  r.u16(); // cipher suite
  r.vector(); // init key
  r.vector(); // encryption key
  r.vector(); // signature key
  const credentialType = r.u16();
  if (credentialType !== BASIC_CREDENTIAL) throw new Error(`credential type ${credentialType}`);
  r.vector(); // identity
  r.vector(); // versions
  r.vector(); // cipher suites
  const extensions = r.vector();
  const types = [];
  while (!extensions.done) types.push(extensions.u16());
  return types;
}

/**
 * Classifies a base64 KeyPackage.
 *
 * @param {string} base64
 * @returns {'lists' | 'lacks' | 'unreadable'}
 */
export function classify(base64) {
  try {
    const bytes = Uint8Array.from(Buffer.from(base64.trim(), 'base64'));
    if (bytes.length === 0) return 'unreadable';
    return leafExtensionTypes(bytes).includes(CONVERSATION_KIND_EXTENSION_TYPE) ? 'lists' : 'lacks';
  } catch {
    return 'unreadable';
  }
}

/**
 * Counts served rows per kind. A line is `<kind><TAB><base64>`; a blank line is skipped, a line of
 * any other shape is counted as `malformed` so it can never hide as a zero.
 *
 * @param {string} text
 */
export function census(text) {
  const kinds = ['one_time', 'fallback'];
  /** @type {Record<string, {served: number, lists: number, lacks: number, unreadable: number}>} */
  const out = Object.fromEntries(
    kinds.map((k) => [k, { served: 0, lists: 0, lacks: 0, unreadable: 0 }])
  );
  let malformed = 0;
  /** @type {Record<string, number>} */
  const trailers = {};
  /** @type {string[]} */
  const trailerProblems = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const [kind, payload, ...extra] = line.split('\t');
    if (kind === '#count') {
      const n = extra.length === 1 && /^\d+$/.test(extra[0]) ? Number(extra[0]) : NaN;
      if (!kinds.includes(payload) || Number.isNaN(n) || payload in trailers) {
        malformed++;
      } else {
        trailers[payload] = n;
      }
      continue;
    }
    if (!kinds.includes(kind) || payload === undefined || extra.length > 0) {
      malformed++;
      continue;
    }
    out[kind].served++;
    out[kind][classify(payload)]++;
  }
  // THE TRAILER IS THE PROOF OF COMPLETENESS: a stream cut short (a failed second statement, a lost
  // pipe) has fewer rows than the database counted, or no trailer at all.
  for (const k of kinds) {
    if (!(k in trailers)) trailerProblems.push(`${k}: trailer missing`);
    else if (trailers[k] !== out[k].served)
      trailerProblems.push(`${k}: database counted ${trailers[k]}, parsed ${out[k].served}`);
  }
  return { ...out, malformed, trailerProblems };
}

/** Whether the census proves the zero the gate asks for. A census of nothing proves nothing. */
export function isZero(c) {
  const served = c.one_time.served + c.fallback.served;
  const bad =
    c.one_time.lacks + c.one_time.unreadable + c.fallback.lacks + c.fallback.unreadable + c.malformed;
  return served > 0 && bad === 0 && c.trailerProblems.length === 0;
}

async function main() {
  const text = await Bun.stdin.text();
  const c = census(text);
  const served = c.one_time.served + c.fallback.served;
  if (served === 0 && c.malformed === 0 && c.trailerProblems.length === 2) {
    console.error('census: no row on stdin - run served-packages.sql first (see the README)');
    process.exit(2);
  }
  for (const kind of ['one_time', 'fallback']) {
    const k = c[kind];
    console.log(
      `${kind}: served=${k.served} lists=${k.lists} lacks=${k.lacks} unreadable=${k.unreadable}`
    );
  }
  console.log(`malformed_lines=${c.malformed}`);
  console.log(`trailer_problems=${c.trailerProblems.length}${c.trailerProblems.map((p) => ` [${p}]`).join('')}`);
  const zero = isZero(c);
  console.log(zero ? 'ZERO: no served package lacks the type' : 'NOT ZERO: the gate stays shut');
  process.exit(zero ? 0 : 1);
}

if (import.meta.main) await main();
