#!/usr/bin/env bun
/**
 * A NEW OWNER DECISION IS ITS OWN FILE IN `docs/wiki/decisions/<date>/`, NEVER A NUMBERED ITEM.
 *
 * WHY (owner, 2026-12-09: "Numerote les decisions autrement pour eviter les conflits"). Every pull
 * request recording a decision appended item N+1 to the same `owner-decisions-of-<date>.md`; two
 * open at once both wrote the same number, and every merge sent the others back to renumber their
 * item and every link citing it ("item 9" named two decisions once merged). On 2026-12-09 alone,
 * five pull requests went round that loop. It is the `changelog.d/` problem again, with the same
 * answer: a file per decision leaves no shared line and no shared number to conflict on.
 *
 * WHAT IS ASSERTED.
 *   1. No day file `owner-decisions-of-<date>*.md` dated after 2026-12-09 exists: a new day is a
 *      directory `docs/wiki/decisions/<YYYY-MM-DD>/`.
 *   2. The 2026-12-09 day file stays frozen at its last numbered item, 11: a twelfth is a file.
 *   3. Every file in a dated directory is one decision: a kebab-case `.md` name and a first line
 *      that is a `# ` heading.
 *
 * Usage: bun .github/scripts/tests/decisions-one-file-each.test.mjs [repo root]
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(process.argv[2] ?? join(import.meta.dirname, '..', '..', '..'));
const DIR = join(ROOT, 'docs', 'wiki', 'decisions');
/** The last day recorded as one numbered file; every later day is a directory. */
const LAST_DAY_FILE = '2026-12-09';
/** The last item number the frozen day file may carry. */
const LAST_DAY_FILE_ITEMS = 11;

let failures = 0;
const ok = (msg) => console.log(`  ok    ${msg}`);
const no = (msg, details = []) => {
  failures++;
  console.log(`  FAIL  ${msg}`);
  for (const d of details) console.log(`        ${d}`);
};

console.log('a decision after 2026-12-09 is its own file, never a numbered item');
const entries = readdirSync(DIR);

const lateDayFiles = entries.filter((f) => {
  const m = /^owner-decisions-of-(\d{4}-\d{2}-\d{2})/.exec(f);
  return m && m[1] > LAST_DAY_FILE;
});
if (lateDayFiles.length) {
  no('a day file dated after 2026-12-09', [
    ...lateDayFiles,
    'Write each decision as docs/wiki/decisions/<YYYY-MM-DD>/<what-was-decided>.md (see the README).',
  ]);
} else ok('no day file after 2026-12-09');

const frozen = join(DIR, `owner-decisions-of-${LAST_DAY_FILE}.md`);
if (existsSync(frozen)) {
  const items = readFileSync(frozen, 'utf8')
    .split('\n')
    .map((l, i) => ({ n: i + 1, m: /^(\d+)\.\s/.exec(l) }))
    .filter(({ m }) => m && Number(m[1]) > LAST_DAY_FILE_ITEMS);
  if (items.length) {
    no(`the ${LAST_DAY_FILE} day file gained item(s) past ${LAST_DAY_FILE_ITEMS}`, [
      ...items.map(({ n, m }) => `owner-decisions-of-${LAST_DAY_FILE}.md:${n}: item ${m[1]}`),
      `Move it to docs/wiki/decisions/${LAST_DAY_FILE}/<what-was-decided>.md.`,
    ]);
  } else ok(`the ${LAST_DAY_FILE} day file stops at item ${LAST_DAY_FILE_ITEMS}`);
}

const bad = [];
let count = 0;
for (const d of entries.filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(e))) {
  const dir = join(DIR, d);
  if (!statSync(dir).isDirectory()) continue;
  for (const f of readdirSync(dir)) {
    if (statSync(join(dir, f)).isDirectory()) {
      bad.push(`${d}/${f}: a directory - one decision is one file`);
      continue;
    }
    count++;
    if (!/^[a-z0-9]+(-[a-z0-9]+)*\.md$/.test(f)) bad.push(`${d}/${f}: not a kebab-case .md name`);
    else if (!readFileSync(join(dir, f), 'utf8').startsWith('# '))
      bad.push(`${d}/${f}: the first line is not a '# ' heading`);
  }
}
if (bad.length) no('a decision file is malformed', bad);
else ok(`${count} decision file(s), each one '# ' heading with a kebab-case name`);

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
