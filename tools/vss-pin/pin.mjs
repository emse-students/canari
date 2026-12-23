// Prints, and with `write` enters, the PIN of a reporting scheme (docs/wiki/vss-first-scheme.md).
//
//   bun tools/vss-pin/pin.mjs list  [--url https://canari.emse.fr]
//   bun tools/vss-pin/pin.mjs show  <dispositif id> [--length N] [--url ...]
//   bun tools/vss-pin/pin.mjs write <dispositif id> [--length N] [--url ...]
//
// The chain is read from the served route, which is NOT the trust anchor: `show` prints the short
// code the root reads on its own phone (Team page, "Code de verification"). `write` takes what the root
// READ ALOUD (`--root-reads "<code>"`) and refuses unless it equals the code computed from the chain.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  fingerprintOf,
  groupedHex,
  rootReadsMatch,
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
  console.log(`SHORT (the root reads this on her phone): ${shortFingerprint(pin)}`);
  if (command === 'write') {
    const read = option('root-reads');
    if (read === undefined || !rootReadsMatch(read, pin)) {
      console.error('[vss-pin] refused: what the root reads does not match the chain served');
      throw new Error('give --root-reads "<the code the root reads aloud>", identical to the SHORT line');
    }
    writeFileSync(PINS, withPin(readFileSync(PINS, 'utf8'), pin));
    console.log(`written to ${PINS}; now: cd frontend && bun run format`);
  }
} else {
  throw new Error('usage: pin.mjs list | show <id> | write <id> --length N --root-reads "..." [--url BASE]');
}
