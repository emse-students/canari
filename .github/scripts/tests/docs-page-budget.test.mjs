#!/usr/bin/env bun
/**
 * A WIKI PAGE FITS ITS WORD BUDGET, AND THE PAGES THAT STILL DO NOT MAY ONLY SHRINK.
 *
 * WHY (owner, 2026-12-16). `docs/wiki` reached 2.7 million words, with pages of up to 190,000 words:
 * nobody could read it, and a yearly handover to two or three new maintainers was impossible. The
 * standard is `docs/wiki/documentation-standard.md`; this is its enforcement, a RATCHET: today's
 * oversized pages are listed in `docs-page-budget.exceptions.json` with a ceiling equal to their size
 * when listed. A listed page may shrink and may never grow; a page that fits the budget must leave
 * the list; a page not listed must fit.
 *
 * Scope: tracked `docs/wiki/**.md`, except `backlog.d/` (entries), `decisions/` (records) and the
 * generated `plan.md`. A word is a whitespace-separated token, as `wc -w` counts.
 *
 * Usage: bun .github/scripts/tests/docs-page-budget.test.mjs [--update]
 *   --update lowers every ceiling to the current size and drops pages now within the budget.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '..', '..', '..');
const EXCEPTIONS = join(here, 'docs-page-budget.exceptions.json');
/** Words per page. Documented in docs/wiki/documentation-standard.md: change both together. */
export const BUDGET = 3000;
const update = process.argv.includes('--update');

const out = (m) => console.log(m);
let failures = 0;
const no = (m, details = []) => {
  failures++;
  out(`  FAIL  ${m}`);
  for (const d of details) out(`        ${d}`);
};

/** Tracked pages in scope, as repository-relative paths with their word count. */
function measure() {
  const files = execFileSync('git', ['-c', 'core.quotePath=false', 'ls-files', '--', 'docs/wiki/*.md'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split(/\r?\n/)
    .filter((f) => f && !f.startsWith('docs/wiki/backlog.d/') && !f.startsWith('docs/wiki/decisions/'))
    .filter((f) => f !== 'docs/wiki/plan.md');
  const sizes = {};
  for (const f of files) {
    let text;
    try {
      text = readFileSync(join(ROOT, f), 'utf8').trim();
    } catch (e) {
      if (e.code === 'ENOENT') continue; // staged for deletion
      throw e;
    }
    sizes[f] = text ? text.split(/\s+/).length : 0;
  }
  return sizes;
}

const sizes = measure();
let listed = {};
try {
  listed = JSON.parse(readFileSync(EXCEPTIONS, 'utf8'));
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}

if (update) {
  const next = {};
  for (const [f, words] of Object.entries(sizes)) if (words > BUDGET) next[f] = words;
  const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(EXCEPTIONS, `${JSON.stringify(sorted, null, 2)}\n`);
  out(`docs-page-budget: ${Object.keys(sorted).length} pages above ${BUDGET} words listed`);
  process.exit(0);
}

out(`every wiki page fits ${BUDGET} words, or is a listed exception that may only shrink`);
const grew = [];
const stale = [];
const unlisted = [];
const gone = [];
for (const [f, words] of Object.entries(sizes)) {
  const ceiling = listed[f];
  if (ceiling === undefined) {
    if (words > BUDGET) unlisted.push(`${f}: ${words} words`);
  } else if (words > ceiling) grew.push(`${f}: ${words} words, ceiling ${ceiling}`);
  else if (words <= BUDGET) stale.push(`${f}: ${words} words now fits`);
}
for (const f of Object.keys(listed)) if (!(f in sizes)) gone.push(f);

if (unlisted.length)
  no(`a page above ${BUDGET} words that is not a listed exception (split it, or condense it)`, unlisted);
if (grew.length) no('a listed exception grew (exceptions only shrink)', grew);
if (stale.length)
  no('a listed exception now fits the budget (delete its line, or run with --update)', stale);
if (gone.length) no('a listed exception no longer exists (run with --update)', gone);
if (!failures) out(`  ok    ${Object.keys(sizes).length} pages, ${Object.keys(listed).length} exceptions`);
process.exit(failures ? 1 : 0);
