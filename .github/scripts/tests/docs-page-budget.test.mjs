#!/usr/bin/env bun
/**
 * A WIKI PAGE FITS ITS WORD BUDGET; A PAGE ALREADY TOO LONG MAY NOT GROW BEYOND A 10 % MARGIN.
 *
 * WHY (owner, 2026-12-16). `docs/wiki` reached 2.7 million words, with pages of up to 190,000 words:
 * nobody could read it, and a yearly handover to two or three new maintainers was impossible. The
 * standard is `docs/wiki/documentation-standard.md`; this is its enforcement.
 *
 * THE RULE (lead, 2026-12-17: a strict ratchet failed every pull request that added a sentence to a
 * long page, and cost five re-measures in one week). Today's oversized pages are listed in
 * `docs-page-budget.exceptions.json` with a ceiling equal to their size when listed.
 *   (a) A page NOT listed fails when it exceeds the budget.
 *   (b) A listed page fails only when it exceeds its ceiling by MORE than 10 %.
 * Both failures name the page, its count, the limit, and the fix: split the page.
 * Nothing else fails: a listed page that shrank or now fits, or that was deleted, is not an error.
 *
 * `--update` may only LOWER a ceiling or DROP a page that now fits or is gone. It never raises a
 * ceiling and never lists a new page: a page that grew too long is split, not excused.
 *
 * Scope: tracked `docs/wiki/**.md`, except `backlog.d/` (entries), `decisions/` (records) and the
 * generated `plan.md`. A word is a whitespace-separated token, as `wc -w` counts.
 *
 * Usage: bun .github/scripts/tests/docs-page-budget.test.mjs [--update]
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
/** A listed page may exceed its recorded ceiling by this fraction before the test fails. */
const MARGIN = 0.1;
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
  for (const [f, ceiling] of Object.entries(listed)) {
    const words = sizes[f];
    if (words === undefined || words <= BUDGET) continue; // gone, or fits: drop it
    next[f] = Math.min(ceiling, words); // only ever lowered
  }
  const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(EXCEPTIONS, `${JSON.stringify(sorted, null, 2)}\n`);
  out(`docs-page-budget: ${Object.keys(sorted).length} listed pages above ${BUDGET} words`);
  for (const [f, words] of Object.entries(sizes))
    if (words > BUDGET && !(f in sorted)) out(`  not listed, split it: ${f} (${words} words)`);
  process.exit(0);
}

out(`every wiki page fits ${BUDGET} words; a listed page may exceed its ceiling by ${MARGIN * 100} % at most`);
const problems = [];
for (const [f, words] of Object.entries(sizes)) {
  const ceiling = listed[f];
  if (ceiling === undefined) {
    if (words > BUDGET)
      problems.push(`${f}: ${words} words, limit ${BUDGET}. Fix: split the page (see docs/wiki/documentation-standard.md).`);
  } else {
    const limit = Math.floor(ceiling * (1 + MARGIN));
    if (words > limit)
      problems.push(`${f}: ${words} words, limit ${limit} (ceiling ${ceiling} plus ${MARGIN * 100} %). Fix: split the page.`);
  }
}
if (problems.length) no('a wiki page is too long', problems);
if (!failures) out(`  ok    ${Object.keys(sizes).length} pages, ${Object.keys(listed).length} listed above the budget`);
process.exit(failures ? 1 : 0);
