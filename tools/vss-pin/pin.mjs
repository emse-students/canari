// Prints, and with `write` enters, the PIN of a reporting scheme (docs/wiki/vss-first-scheme.md).
//
//   bun tools/vss-pin/pin.mjs list  [--url https://canari.emse.fr]
//   bun tools/vss-pin/pin.mjs show  <dispositif id> [--length N] [--url ...]
//   bun tools/vss-pin/pin.mjs write <dispositif id> [--length N] [--url ...]
//
// The chain is read from the served route, which is NOT the trust anchor: `show` prints the short
// fingerprint the root reads on its own phone (Team page, "Empreinte"), and nothing is written until a
// human has compared the two. `write` therefore refuses without `--confirmed-on-the-root-phone`.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  fingerprintOf,
  groupedHex,
  shortFingerprint,
  withPin,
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
} else if (command === 'show' || command === 'write') {
  if (!id) throw new Error('give the dispositif id (bun tools/vss-pin/pin.mjs list)');
  const { chain } = await get(base, `dispositifs/${encodeURIComponent(id)}`);
  const length = option('length') === undefined ? undefined : Number(option('length'));
  const pin = await fingerprintOf(id, chain, length);
  console.log(`scheme      ${pin.id}`);
  console.log(`entries     ${chain.length} served, checkpoint at ${pin.length}`);
  console.log(`genesis     ${groupedHex(pin.genesis)}`);
  console.log(`checkpoint  ${groupedHex(pin.hash)}`);
  console.log(`SHORT (compare with the root's screen): ${shortFingerprint(pin)}`);
  if (command === 'write') {
    if (!process.argv.includes('--confirmed-on-the-root-phone')) {
      throw new Error('compare the SHORT form with the root phone first, then add --confirmed-on-the-root-phone');
    }
    writeFileSync(PINS, withPin(readFileSync(PINS, 'utf8'), pin));
    console.log(`written to ${PINS}; now: cd frontend && bun run format`);
  }
} else {
  throw new Error('usage: pin.mjs list | show <id> | write <id> [--length N] [--url BASE]');
}
