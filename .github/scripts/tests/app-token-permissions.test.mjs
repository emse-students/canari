#!/usr/bin/env bun
/**
 * EVERY `create-github-app-token` STEP NAMES ITS PERMISSIONS (least privilege, 2026-12-20).
 *
 * `actions/create-github-app-token` mints a token carrying EVERY permission the installation holds
 * unless a `permission-<name>:` input narrows it. A mint without one silently gets everything the
 * `canari-auto-merge` App can do, and a later widening of the installation widens that job too.
 * So a mint must say what it needs, and this test fails on one that does not - a new mint cannot
 * quietly inherit the whole installation.
 *
 * ONE DECLARED EXCEPTION: `arm-auto-merge.yml` is an owner-only file (CODEOWNERS), so its mint is
 * narrowed in a pull request the owner writes (inputs in docs/wiki/cicd.md, "The App token is minted
 * per step"). It is listed in PENDING_OWNER: exactly ONE of its mints (the arming one) may stay bare,
 * every other mint of the file is held to the rule, and the test fails the day that last one is
 * narrowed, so the entry is deleted with the fix instead of lingering.
 *
 * Usage: bun .github/scripts/tests/app-token-permissions.test.mjs
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const WORKFLOWS = join(ROOT, '.github', 'workflows');
const MINT = /^(\s*)(?:-\s+)?uses:\s+actions\/create-github-app-token@/;

/** Workflow files whose mint is narrowed by the owner's own pull request, not by this one. */
const PENDING_OWNER = new Set(['arm-auto-merge.yml']);

/** Never granted to a mint here: it would let a job rewrite workflow files. */
const FORBIDDEN_UNLESS_PROVEN = ['permission-workflows'];

/**
 * Every mint of a workflow text: its line and the `permission-*` inputs of its `with:` block.
 * The block ends at the first line indented no deeper than the `uses:` key.
 */
export function mintsOf(text) {
  const lines = text.split(/\r?\n/);
  const mints = [];
  lines.forEach((line, index) => {
    const match = MINT.exec(line);
    if (!match) return;
    const indent = match[1].length;
    const permissions = [];
    for (let next = index + 1; next < lines.length; next += 1) {
      const current = lines[next];
      if (current.trim() === '') continue;
      const depth = /^\s*/.exec(current)[0].length;
      if (depth < indent || (depth === indent && /^\s*-\s/.test(current))) break;
      const input = /^\s*(permission-[a-z-]+):\s*(\S+)/.exec(current);
      if (input) permissions.push({ name: input[1], level: input[2] });
    }
    mints.push({ line: index + 1, permissions });
  });
  return mints;
}

let failures = 0;
function check(ok, message) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) failures += 1;
}

// The extractor on text with known answers, so a broken regex cannot pass the real files.
const bare = ['      - uses: actions/create-github-app-token@v3', '        with:', '          client-id: x'].join('\n');
const narrowed = [
  '      - name: Mint',
  '        uses: actions/create-github-app-token@v3',
  '        with:',
  '          client-id: x',
  '          permission-contents: write',
  '          # permission-issues: write',
  '      - uses: actions/checkout@v7',
  '        with:',
  '          permission-fake: read',
].join('\n');
check(mintsOf(bare)[0].permissions.length === 0, 'extractor: a bare mint has no permission input');
check(
  JSON.stringify(mintsOf(narrowed)[0].permissions) === '[{"name":"permission-contents","level":"write"}]',
  'extractor: reads the mint\'s own inputs, not a comment or a later step',
);

for (const file of readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name)).sort()) {
  const mints = mintsOf(readFileSync(join(WORKFLOWS, file), 'utf8'));
  const pending = PENDING_OWNER.has(file);
  if (pending) {
    const bare = mints.filter((mint) => mint.permissions.length === 0);
    check(bare.length === 1, `${file} keeps exactly one owner-only mint still to narrow (bare: ${bare.map((m) => m.line).join(', ') || 'none'}); delete ${file} from PENDING_OWNER once none is`);
  }
  for (const mint of mints) {
    const where = `${file}:${mint.line}`;
    const names = mint.permissions.map((p) => `${p.name}: ${p.level}`).join(', ');
    if (pending && mint.permissions.length === 0) continue;
    check(mint.permissions.length > 0, `${where} requests explicit permission-* inputs (${names || 'none'})`);
    for (const permission of mint.permissions.filter((p) => FORBIDDEN_UNLESS_PROVEN.includes(p.name))) {
      check(false, `${where} asks for ${permission.name}: prove it first (docs/wiki/cicd.md) and lift the guard`);
    }
  }
}

// The release path's commits are manifests and the changelog; if a writer of them ever names the
// workflow directory, the `workflows` scope the mints refuse becomes a question again.
for (const script of ['scripts/bump-app-version.sh', '.github/scripts/land-release.sh']) {
  const code = readFileSync(join(ROOT, script), 'utf8')
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
  check(!/\.github\/workflows/.test(code), `${script} never writes under .github/workflows (why the bump and land mints carry no workflows scope)`);
}

if (failures > 0) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log('all passed');
