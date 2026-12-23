// Prints, and with `write` enters, the PIN of a reporting scheme (docs/wiki/vss-first-scheme.md).
//
//   bun tools/vss-pin/pin.mjs list  [--url https://canari.emse.fr]
//   bun tools/vss-pin/pin.mjs write <dispositif id> --length N --root-reads "<code the root read>" [--url ...]
//   bun tools/vss-pin/pin.mjs show  <dispositif id> [--length N] [--url ...]   (AUDIT, after the fact)
//
// DO NOT run `show` before `write`: the root reads the code from HER phone, you type it into `write`, and the
// tool compares. `write` never prints the code it computed.
//
// The chain is read from the served route, which is NOT the trust anchor: `show` prints the short
// code the root reads on its own phone (Team page, "Code de verification"). `write` takes what the root
// READ ALOUD (`--root-reads "<code>"`) and refuses unless it equals the code computed from the chain.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  decideWrite,
  fingerprintOf,
  groupedHex,
  shortFingerprint,
} from '../../frontend/src/lib/vss/pinText.ts';

const PINS = fileURLToPath(new URL('../../frontend/src/lib/vss/pins.ts', import.meta.url));

function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1];
}

async function get(base, path) {
  const url = `${base}/api/public/vss/${path}`;
  console.error(`[vss-pin] GET ${path}`);
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${path} answered ${answer.status}`);
  return answer.json();
}

const [, , command, id] = process.argv;
const base = option('url', 'https://canari.emse.fr').replace(/\/$/, '');

if (command === 'list') {
  for (const row of await get(base, 'dispositifs')) console.log(`${row.id}  ${row.name}`);
} else if (command === 'show') {
  // AUDIT ONLY, after the fact: `write` must never be preceded by this, or the operator reads the code
  // off the screen instead of from the root's phone.
  if (!id) throw new Error('give the dispositif id (bun tools/vss-pin/pin.mjs list)');
  const { chain } = await get(base, `dispositifs/${encodeURIComponent(id)}`);
  const length = option('length') === undefined ? undefined : Number(option('length'));
  const pin = await fingerprintOf(id, chain, length);
  console.log(`scheme      ${pin.id}`);
  console.log(`entries     ${chain.length} served, checkpoint at ${pin.length}`);
  console.log(`genesis     ${groupedHex(pin.genesis)}`);
  console.log(`checkpoint  ${groupedHex(pin.hash)}`);
  console.log(`SHORT: ${shortFingerprint(pin)}`);
} else if (command === 'write') {
  // Prints NOTHING of the computed code, on refusal or success (`decideWrite`).
  if (!id) throw new Error('give the dispositif id (bun tools/vss-pin/pin.mjs list)');
  const { chain } = await get(base, `dispositifs/${encodeURIComponent(id)}`);
  const length = option('length') === undefined ? undefined : Number(option('length'));
  const pin = await fingerprintOf(id, chain, length);
  const verdict = decideWrite(pin, option('root-reads'), readFileSync(PINS, 'utf8'));
  if (!verdict.ok) {
    console.error(`[vss-pin] ${verdict.message}`);
    process.exit(1);
  }
  writeFileSync(PINS, verdict.source);
  console.log(`[vss-pin] ${verdict.message}; now: cd frontend && bun run format`);
} else {
  throw new Error('usage: pin.mjs list | show <id> | write <id> --length N --root-reads "..." [--url BASE]');
}
