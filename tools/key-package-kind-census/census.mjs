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

// THE PARSER IS THE SERVER'S: the delivery service's filter reads packages with this very code
// (`classifyKeyPackageKind`), so the count measured here is the judgement the server applies.
import {
  CONVERSATION_KIND_EXTENSION_TYPE,
  classifyKeyPackageKind as classify,
  leafExtensionTypes,
} from '../../apps/chat-delivery-service/src/utils/key-package-kind.ts';

export { CONVERSATION_KIND_EXTENSION_TYPE, classify, leafExtensionTypes };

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
