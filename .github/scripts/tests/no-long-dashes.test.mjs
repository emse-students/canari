#!/usr/bin/env bun
/**
 * NO LONG DASH AND NO BULLET ANYWHERE IN A TRACKED TEXT: `-` AND `·` ONLY (owner, 2026-11-30: "Je
 * n'aime pas les tirets longs ... Pas de cadratin. Que des points medians (la aussi uniformises) et
 * des tirets").
 *
 * It refuses the en dash, the em dash, the figure dash, the horizontal bar, the non-breaking
 * hyphen, and the middle-dot look-alikes (bullet, bullet operator, dot operator, katakana middle
 * dot, hyphenation point) in every tracked text file: source, messages, native strings, store
 * texts and docs. The ONE middle dot is U+00B7, a separator with one ordinary space on each side;
 * a list bullet is a markdown `-`.
 *
 * THIS FILE NEVER WRITES THE REFUSED CHARACTERS: they are built from code points, or the guard
 * would fail on itself. A source that must NAME a long dash (a regex that trims one, a test feeding
 * one) writes `\p{Pd}` or builds it with `String.fromCharCode`, as `seo/text.ts` does.
 *
 * `ALLOWLIST` lists what is not ours to edit (a vendored tree, an external dataset) or must stay
 * byte-identical (a shipped migration is checksum-pinned). It is a list of reasons, not a licence: a
 * new entry needs one, and an entry whose path matches no tracked file fails, so the list cannot rot.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const ROOT = resolve(process.argv[2] ?? join(import.meta.dirname, '..', '..', '..'));
const NUL = String.fromCharCode(0);

/** The refused code points, by name. */
export const REFUSED = {
  hyphen: 0x2010,
  'non-breaking hyphen': 0x2011,
  'figure dash': 0x2012,
  'en dash': 0x2013,
  'em dash': 0x2014,
  'horizontal bar': 0x2015,
  'minus sign': 0x2212,
  bullet: 0x2022,
  'hyphenation point': 0x2027,
  'bullet operator': 0x2219,
  'dot operator': 0x22c5,
  'katakana middle dot': 0x30fb,
  'fullwidth hyphen-minus': 0xff0d,
  'black circle': 0x25cf,
  'black small square': 0x25aa,
  'triangular bullet': 0x2023,
};

/** The entity spellings of a long dash, built in pieces so this file does not carry them. */
export const ENTITIES = [
  ['&', 'mdash;'],
  ['&', 'ndash;'],
  ['&#', '8212;'],
  ['&#', '8211;'],
  ['&#x', '2014;'],
  ['&#x', '2013;'],
].map((p) => p.join(''));

const NAME_OF = new Map(
  Object.entries(REFUSED).map(([name, cp]) => [String.fromCodePoint(cp), name])
);
const REFUSED_RE = new RegExp(`[${[...NAME_OF.keys()].join('')}]|${ENTITIES.join('|')}`, 'gu');

/**
 * `[path, why]`. A trailing `/` or `-` makes it a prefix, anything else is one exact file.
 */
export const ALLOWLIST = [
  [
    'frontend/src-tauri/patches/',
    'vendored third-party plugins and their own changelogs, patched in place',
  ],
  [
    'frontend/src-tauri/plugins/tauri-plugin-speech/vendor/',
    'the TinyASR crate, vendored byte-identical to upstream (some matches are characters its text code trims)',
  ],
  ['frontend/static/emoji-data-', 'the emoji dataset of an external library: not our annotations'],
  [
    'apps/social-service/src/migrations/025_association_products_cotisations.sql',
    'a shipped migration is checksum-pinned: its bytes never change',
  ],
  [
    'tools/cross-client-harness/archive/ios-device-selftest.mjs',
    'reproduces the bullet glyph an iOS secure text field reports back: external data',
  ],
];

const isPrefix = (p) => p.endsWith('/') || p.endsWith('-');

/** Returns the name of every refused character in `text`, one entry per occurrence. */
export function violations(text) {
  return [...text.matchAll(REFUSED_RE)].map((m) => NAME_OF.get(m[0]) ?? `entity ${m[0]}`);
}

let failed = 0;
const fail = (message) => {
  failed++;
  console.error(`no-long-dashes: ${message}`);
};

// The scan is proved on samples first: every refused character must be flagged BY NAME, and the
// allowed neighbours (hyphen-minus, middle dot, ellipsis, arrow, no-break space) must pass.
for (const [name, cp] of Object.entries(REFUSED)) {
  const hit = violations(`a ${String.fromCodePoint(cp)} b`);
  if (hit.length !== 1 || hit[0] !== name) fail(`self-test: ${name} is not flagged (got ${hit})`);
}
for (const e of ENTITIES) {
  const hit = violations(`a ${e} b`);
  if (hit.length !== 1 || hit[0] !== `entity ${e}`)
    fail(`self-test: ${e} is not flagged (got ${hit})`);
}
for (const cp of [0x2d, 0xb7, 0x2026, 0x2192, 0xa0]) {
  if (violations(`a ${String.fromCodePoint(cp)} b`).length !== 0) {
    fail(`self-test: U+${cp.toString(16)} must be allowed`);
  }
}

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 1 << 28 })
  .toString('utf8')
  .split(NUL)
  .filter(Boolean);

for (const [p, why] of ALLOWLIST) {
  if (!why) fail(`allowlist entry ${p} has no reason`);
  if (!tracked.some((f) => (isPrefix(p) ? f.startsWith(p) : f === p))) {
    fail(`allowlist entry ${p} matches no tracked file`);
  }
}

// ONE `git grep -F` over the whole tree (reading 12 000 files one by one takes minutes on a Windows
// workstation): fixed strings, binaries skipped, the allowlist excluded by pathspec.
const grep = spawnSync(
  'git',
  [
    'grep',
    '-I',
    '-n',
    '-F',
    '-z',
    ...[...NAME_OF.keys(), ...ENTITIES].flatMap((c) => ['-e', c]),
    '--',
    '.',
    ...ALLOWLIST.map(([p]) => `:(exclude)${isPrefix(p) ? p + '*' : p}`),
  ],
  { cwd: ROOT, maxBuffer: 1 << 28, encoding: 'utf8' }
);
if (grep.status !== 0 && grep.status !== 1) fail(`git grep failed: ${grep.stderr}`);
// With -z a match is "path NUL line NUL text" and a newline ends it.
for (const row of (grep.stdout ?? '').split('\n').filter(Boolean)) {
  const [path, line, ...text] = row.split(NUL);
  const hit = violations(text.join(NUL));
  fail(`${path}:${line}: ${[...new Set(hit)].join(', ')} - use "-" or the middle dot U+00B7`);
}

if (failed > 0) process.exit(1);
console.log(
  `no-long-dashes: ${tracked.length} tracked files scanned, ${ALLOWLIST.length} allowlisted paths`
);
