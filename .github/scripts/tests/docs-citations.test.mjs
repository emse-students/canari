#!/usr/bin/env bun
/**
 * A SOURCE COMMENT THAT NAMES A WIKI PAGE, AN ANCHOR OR A QUOTED HEADING NAMES SOMETHING THAT EXISTS.
 *
 * WHY (2026-12-16). Source files cite the wiki ("docs/wiki/services/lives.md, "The viewer cap""), and
 * `wiki-links.test.mjs` reads markdown only, so condensing a page orphaned 140 such comments without a
 * word from any test. This reads every tracked non-markdown file and checks, for each citation of
 * `docs/wiki/<page>.md`: the page exists; a `#anchor` is a heading of it; a quoted heading right after
 * it (same line or wrapped on the next comment lines) is a heading of it (prefix match, the way the
 * comments abbreviate).
 *
 * EXEMPT: `.sql` migrations (the ledger checksums the whole file, so a comment edit is a migration
 * change: the moved section is listed on the cited page instead) and fixtures that invent pages.
 * Pre-existing breaks are listed in `docs-citations.known.json`, each keyed by FILE + CITED TARGET
 * (never a line number, so an edit above a comment cannot fail it), a ratchet: an entry may only be
 * removed, and a new break fails. `--update` only removes entries (never adds one).
 *
 * Usage: bun .github/scripts/tests/docs-citations.test.mjs [--update]
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '..', '..', '..');
const KNOWN = join(here, 'docs-citations.known.json');
const update = process.argv.includes('--update');
const BINARY = /\.(png|jpe?g|gif|webp|woff2?|ico|lock|svg|mp3|mp4|ogg|wav|zip|jar|sql|pdf|ttf|otf|apk|aab|ipa|bin)$/i;
const FIXTURES = new Set([
  '.github/scripts/tests/local-ci.test.sh',
  '.github/scripts/tests/release-preflight.test.sh',
  '.github/scripts/tests/docs-citations.test.mjs',
  '.github/scripts/tests/docs-citations.known.json',
  'tools/cross-client-harness/archive/a1plan-selftest.mjs',
  'tools/test-inventory/lib.test.mjs',
]);

/** GitHub's heading slug, as the wiki-links test computes it. */
const slug = (h) =>
  h
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 _-]/g, '')
    .replace(/ /g, '-');

/** The heading lines of a markdown text: a `#` line inside a code fence is a comment, not a heading. */
function headingLines(text) {
  let fenced = false;
  const out = [];
  for (const l of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(l)) fenced = !fenced;
    else if (!fenced && /^#{1,6} /.test(l)) out.push(l);
  }
  return out;
}

const pageHeads = new Map();
/** The slugs of a page's headings, or null when the page does not exist. */
function headingsOf(page) {
  if (!pageHeads.has(page)) {
    let text = null;
    try {
      text = readFileSync(join(ROOT, page), 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    pageHeads.set(
      page,
      text === null
        ? null
        : headingLines(text).map((l) => slug(l.replace(/^#+ /, ''))),
    );
  }
  return pageHeads.get(page);
}

const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })
  .split('\0')
  .filter((f) => f && !f.endsWith('.md') && !BINARY.test(f) && !FIXTURES.has(f));

const wrap = '(?:[^"\\n]|\\n[ \\t]*[*#/\\\\]*[ \\t]*)';
const CITE = new RegExp(
  `(docs/wiki/[A-Za-z0-9_/.-]+?\\.md)(?:#([A-Za-z0-9_-]+))?(?:[ \\t]*[,(:-]?[ \\t]*\\(?[ \\t]*\\n?[ \\t]*[*#/\\\\]*[ \\t]*"(${wrap}{3,100}?)")?`,
  'g',
);

const found = [];
for (const f of files) {
  let text;
  try {
    text = readFileSync(join(ROOT, f), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') continue;
    throw e;
  }
  if (!text.includes('docs/wiki/')) continue;
  for (const m of text.matchAll(CITE)) {
    const [, page, anchor, rawHead] = m;
    if (page === 'docs/wiki/plan.md') continue; // generated where it is read, never committed
    const heads = headingsOf(page);
    if (heads === null) {
      found.push(`${f} -> ${page} (no such page)`);
      continue;
    }
    if (anchor && !heads.includes(anchor)) found.push(`${f} -> ${page}#${anchor} (no such anchor)`);
    if (!anchor && rawHead) {
      const head = rawHead.replace(/\n[ \t]*[*#/\\]*[ \t]*/g, ' ').trim();
      const s = slug(head);
      // Only a heading-shaped quote: starts with a capital or @, no punctuation-heavy prose.
      if (/^[A-Z@a-z]/.test(head) && s.length >= 4 && !heads.some((h) => h === s || h.startsWith(s)))
        found.push(`${f} -> ${page} "${head}" (no such heading)`);
    }
  }
}
const unique = [...new Set(found)].sort();

if (update) {
  // Only ever SHRINKS: a break that still exists stays listed, a fixed one leaves, a new one is not added.
  let current = [];
  try {
    current = JSON.parse(readFileSync(KNOWN, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const kept = current.filter((k) => unique.includes(k));
  writeFileSync(KNOWN, `${JSON.stringify(kept, null, 2)}\n`);
  console.log(`docs-citations: ${kept.length} known breaks kept, ${current.length - kept.length} removed`);
  for (const u of unique.filter((x) => !current.includes(x))) console.log(`  not listed, repoint it: ${u}`);
  process.exit(0);
}

let known = [];
try {
  known = JSON.parse(readFileSync(KNOWN, 'utf8'));
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}
const fresh = unique.filter((u) => !known.includes(u));
const healed = known.filter((k) => !unique.includes(k));
console.log('a source comment cites a wiki page, anchor and heading that exist');
let failed = 0;
if (fresh.length) {
  failed++;
  console.log('  FAIL  a citation of a missing wiki page, anchor or heading (repoint it)');
  for (const u of fresh) console.log(`        ${u}`);
}
if (healed.length) {
  // A listed break that is gone is good news, never a failure: only a NEW break fails.
  console.log('  notice  these known breaks no longer exist (fixed or the comment is gone); drop their entries from');
  console.log('        .github/scripts/tests/docs-citations.known.json, or run this test with --update');
  for (const u of healed) console.log(`        ${u}`);
}
if (!failed) console.log(`  ok    ${files.length} files scanned, ${known.length} known breaks`);
process.exit(failed ? 1 : 0);
