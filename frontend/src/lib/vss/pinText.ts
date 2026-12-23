/**
 * THE PIN OF A SCHEME, as text: what the root reads on its own screen, what the pin tool prints from the
 * served chain, and the line that enters `pins.ts` once the two agree
 * (docs/wiki/vss-first-scheme.md). Pure and free of app imports, so the tool under `tools/vss-pin/` runs
 * it with bun as the app does.
 */

/** What `SCHEME_PINS` holds for one scheme, with the scheme's id. */
export interface Fingerprint {
  /** The dispositif id as the server writes it (a UUID, lowercase). */
  id: string;
  /** The hash of its first entry, 64 hex digits. */
  genesis: string;
  /** How many entries the checkpoint covers (at least 1). */
  length: number;
  /** The hash of the entry at that length, 64 hex digits. */
  hash: string;
}

const HEX_32 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** SHA-256 of a base64 entry, as the chain hashes it (`mls-core/src/vss/chain.rs`, `sha256(entry)`). */
async function entryHash(entry: string): Promise<string> {
  const binary = atob(entry);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The fingerprint of a served chain at `length` entries (all of them by default).
 *
 * @throws Error when the id is no UUID or `length` is outside the chain: a pin is never guessed.
 */
export async function fingerprintOf(
  id: string,
  chain: readonly string[],
  length: number = chain.length
): Promise<Fingerprint> {
  const key = id.toLowerCase();
  if (!UUID.test(key)) throw new Error(`not a dispositif id: ${id}`);
  if (!Number.isInteger(length) || length < 1 || length > chain.length) {
    throw new Error(
      `the checkpoint length ${length} is outside the ${chain.length} entries served`
    );
  }
  return {
    id: key,
    genesis: await entryHash(chain[0]),
    length,
    hash: await entryHash(chain[length - 1]),
  };
}

/** Whether `f` is well formed: what `pins.ts` may hold. Said as a reason, or null when it is. */
export function fingerprintFault(f: Fingerprint): string | null {
  if (!UUID.test(f.id)) return 'the id is not a lowercase UUID';
  if (!HEX_32.test(f.genesis)) return 'the genesis hash is not 64 lowercase hex digits';
  if (!HEX_32.test(f.hash)) return 'the checkpoint hash is not 64 lowercase hex digits';
  if (!Number.isInteger(f.length) || f.length < 1)
    return 'the checkpoint length is not a positive integer';
  if (f.length === 1 && f.hash !== f.genesis)
    return 'a checkpoint at length 1 is the genesis itself';
  return null;
}

/** Hex in groups, for reading aloud and comparing by eye: `a1b2 c3d4 ...`. */
export function groupedHex(hex: string, size = 4): string {
  return hex.match(new RegExp(`.{1,${size}}`, 'g'))?.join(' ') ?? '';
}

/** Hex digits of each hash kept in the short form: 20 digits are 80 bits per hash, 160 together. */
const SHORT_DIGITS = 20;

/**
 * The short form two people compare face to face: the checkpoint length, then the first 20 hex digits
 * (80 bits) of the genesis and of the checkpoint, grouped by five. Short enough to read out; long
 * enough that grinding a chain to match one hash costs about 2^80 hashes and both hashes at once more.
 * The full 64 digits are what enters the source; the length is read too, so a different checkpoint is
 * seen at once.
 */
export function shortFingerprint(f: Pick<Fingerprint, 'genesis' | 'hash' | 'length'>): string {
  const part = (hex: string) => groupedHex(hex.slice(0, SHORT_DIGITS), 5);
  return `${f.length} · ${part(f.genesis)} / ${part(f.hash)}`;
}

/** Strips what a person reading aloud or typing varies: case, spaces, the middle dot and the slash. */
const squeeze = (text: string) => text.toLowerCase().replace(/[\s·/]+/g, '');

/**
 * Whether what the root read aloud IS this fingerprint's short form. The pin tool refuses to write unless
 * it does: it takes the root's own word, not the server's chain, as the thing the pin is checked against.
 */
export function rootReadsMatch(
  read: string,
  f: Pick<Fingerprint, 'genesis' | 'hash' | 'length'>
): boolean {
  return squeeze(read) !== '' && squeeze(read) === squeeze(shortFingerprint(f));
}

/**
 * The fingerprint of `chain` at `length`, only when its checkpoint hash IS `head`, the hash a device judged
 * for that length itself. A chain that does not hash to the judged head is the server's word against the
 * phone's: nothing is returned and the refusal is logged by the caller's `log`.
 */
export async function fingerprintIfJudged(
  id: string,
  chain: readonly string[],
  length: number,
  head: string,
  log: (line: string) => void
): Promise<Fingerprint | null> {
  const f = await fingerprintOf(id, chain, length);
  if (f.hash === head) return f;
  log('the served chain does not hash to the head this phone judged: no fingerprint');
  return null;
}

const HEAD = 'export const SCHEME_PINS: Readonly<Record<string, SchemePin>> = ';
const ENTRY =
  /'([0-9a-f-]{36})':\s*\{\s*genesis:\s*'([0-9a-f]{64})',\s*length:\s*(\d+),\s*hash:\s*'([0-9a-f]{64})',?\s*\}/g;

/** The pins a `pins.ts` source holds, in the order written. */
export function readPins(source: string): Fingerprint[] {
  const body = source.slice(source.indexOf(HEAD));
  return [...body.matchAll(ENTRY)].map(([, id, genesis, length, hash]) => ({
    id,
    genesis,
    length: Number(length),
    hash,
  }));
}

/**
 * The `pins.ts` source with `f` entered, replacing the scheme's earlier pin: a later checkpoint of the
 * same scheme (after a cooptation) raises the bound on a rollback, and never changes the genesis.
 *
 * @throws Error when `f` is malformed, or names another genesis than the one already pinned for the
 *   scheme (that is another chain: it is a decision, never a silent overwrite), or a SHORTER checkpoint.
 */
export function withPin(source: string, f: Fingerprint): string {
  const fault = fingerprintFault(f);
  if (fault) throw new Error(`refused pin: ${fault}`);
  const held = readPins(source);
  const before = held.find((p) => p.id === f.id);
  if (before && before.genesis !== f.genesis) {
    throw new Error(`the scheme is already pinned to another genesis (${before.genesis})`);
  }
  if (before && f.length < before.length) {
    throw new Error(`the held checkpoint is at ${before.length}, longer than ${f.length}`);
  }
  const keys = [...source.slice(source.indexOf(HEAD)).matchAll(/'[0-9a-f-]{36}':/g)].length;
  if (keys !== held.length) {
    throw new Error(
      `pins.ts holds ${keys} scheme keys but ${held.length} readable pins: edit it by hand`
    );
  }
  const all = [...held.filter((p) => p.id !== f.id), f].sort((a, b) => a.id.localeCompare(b.id));
  const rendered = all
    .map(
      (p) =>
        `  '${p.id}': {\n    genesis: '${p.genesis}',\n    length: ${p.length},\n    hash: '${p.hash}',\n  },\n`
    )
    .join('');
  const start = source.indexOf(HEAD);
  if (start < 0) throw new Error('pins.ts has no SCHEME_PINS declaration');
  return `${source.slice(0, start)}${HEAD}{\n${rendered}};\n`;
}

/** What `write` answers: a verdict and a message that NEVER carries the computed code. */
export type WriteVerdict =
  | { ok: true; source: string; message: string }
  | { ok: false; message: string };

/**
 * The decision of the pin tool's `write`: the pin enters `source` only when `read` (what the root read
 * aloud from her own phone) equals the code computed from the served chain. The messages say "written" or
 * "refused" and nothing of the code: an operator shown it by the refusal could paste it back, which would be
 * the tool attesting to itself.
 */
export function decideWrite(
  f: Fingerprint,
  read: string | undefined,
  source: string
): WriteVerdict {
  if (read === undefined || !rootReadsMatch(read, f)) {
    return { ok: false, message: 'refused: what the root reads does not match the chain served' };
  }
  return {
    ok: true,
    source: withPin(source, f),
    message: 'written: the pin matches what the root read',
  };
}
