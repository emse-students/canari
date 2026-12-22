#!/usr/bin/env bun
/**
 * THE RELEASE'S WHAT'S-NEW GATE REFUSES A NEW BASE VERSION NO NEWS NAMES, BEFORE THE BUMP WRITES.
 *
 * Fixture trees (a package.json, guides/index.ts, one guide, store/whats-new.txt) judged by the real
 * `news-gate.mjs` and its wiring is asserted in release.yml. The MUTATION: the same gate run on a copy whose
 * `newsDeclaration.ts` no longer reports a missing news must let the undeclared version through -
 * so the refusal is proved to come from that function and not from the fixture.
 *
 * Usage: bun .github/scripts/tests/news-gate.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
let failures = 0;
const check = (cond, m) => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${m}`);
  if (!cond) failures += 1;
};

const scratch = mkdtempSync(join(tmpdir(), 'news-gate-'));

/** A minimal tree at package version `current`, declaring news `ids` / `noNewsFor`, notes for `notes`. */
function fixture(name, { current, ids, noNewsFor = null, notes }) {
  const root = join(scratch, name);
  const guides = join(root, 'frontend/src/lib/guidance/guides');
  mkdirSync(guides, { recursive: true });
  mkdirSync(join(root, 'store'), { recursive: true });
  mkdirSync(join(root, '.github/scripts'), { recursive: true });
  mkdirSync(join(root, 'frontend/src/lib/guidance'), { recursive: true });
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'frontend/package.json'), JSON.stringify({ version: current }));
  const q = noNewsFor === null ? 'null' : `'${noNewsFor}'`;
  writeFileSync(join(guides, 'index.ts'), `export const NO_NEWS_FOR: string | null = ${q};\n`);
  ids.forEach((id, i) =>
    writeFileSync(join(guides, `news${i}.ts`), `export const n = {\n  id: '${id}',\n};\n`)
  );
  writeFileSync(join(root, 'store/whats-new.txt'), `version: ${notes}\nNouveau :\n- x\n`);
  cpSync(join(REPO, '.github/scripts/news-gate.mjs'), join(root, '.github/scripts/news-gate.mjs'));
  cpSync(
    join(REPO, 'frontend/src/lib/guidance/newsDeclaration.ts'),
    join(root, 'frontend/src/lib/guidance/newsDeclaration.ts')
  );
  return root;
}

const gate = (root, version) =>
  spawnSync('bun', [join(root, '.github/scripts/news-gate.mjs'), version, root], {
    encoding: 'utf8',
  });

try {
  console.log('\nthe gate');
  const ok = fixture('ok', { current: '1.1.0-alpha.2', ids: ['whats-new-1-2-0'], notes: '1.2.0' });
  let r = gate(ok, '1.2.0-alpha.1');
  check(r.status === 0, 'a new base version with its news and its store notes may be cut');

  const none = fixture('none', { current: '1.1.0-alpha.2', ids: [], notes: '1.2.0' });
  r = gate(none, '1.2.0-alpha.1');
  check(r.status === 1, 'a new base version with no news is refused');
  check(
    r.stderr.includes("'whats-new-1-2-0'") && r.stderr.includes("NO_NEWS_FOR = '1.2.0'"),
    'the refusal names both ways to declare it'
  );

  const stale = fixture('stale', { current: '1.1.0', ids: ['whats-new-1-1-0'], notes: '1.2.0' });
  check(gate(stale, '1.2.0-alpha.1').status === 1, 'the previous version\'s news does not count');

  const declared = fixture('declared', { current: '1.1.0', ids: [], noNewsFor: '1.2.0', notes: '1.2.0' });
  check(gate(declared, '1.2.0-alpha.1').status === 0, 'NO_NEWS_FOR naming the version declares it');

  const notes = fixture('notes', { current: '1.1.0', ids: ['whats-new-1-2-0'], notes: '1.1.0' });
  r = gate(notes, '1.2.0-alpha.1');
  check(r.status === 1 && r.stderr.includes('version: 1.2.0'), 'store notes of another version are refused, naming the line');

  const same = fixture('same', { current: '1.2.0-alpha.1', ids: [], notes: '1.1.0' });
  check(gate(same, '1.2.0-alpha.2').status === 0, 'a later alpha of the tree\'s own base is left to main\'s test');
  check(gate(same, '1.2.0').status === 0, 'so is the stable of it');

  const hotfix = fixture('hotfix', { current: '1.3.0-alpha.1', ids: [], notes: '1.3.0' });
  check(gate(hotfix, '1.2.1-alpha.1').status === 0, 'a hotfix on an older base is not a new base');
  check(gate(hotfix, '1.2.1').status === 0, 'nor is the stable of it');
  check(gate(hotfix, '1.3.1-alpha.1').status === 1, 'a patch above the tree\'s base is a new base');
  check(gate(hotfix, '1.10.0-alpha.1').status === 1, 'versions compare numerically, not as text');

  console.log('\nwhere it runs');
  const wf = readFileSync(join(REPO, '.github/workflows/release.yml'), 'utf8');
  const pre = wf.slice(wf.indexOf('release-preflight.sh\n'), wf.indexOf('  bump:\n'));
  check(pre.includes('news-gate.mjs'), 'release.yml runs the gate in the preflight job, after the preflight');
  const bumpSh = readFileSync(join(REPO, 'scripts/bump-app-version.sh'), 'utf8');
  check(!bumpSh.includes('news-gate'), 'the bump (and so the landing) does not run it: a landing re-applies a judged version, with no bun');

  console.log('\nmutation: the refusal comes from newsMismatch');
  const mut = fixture('mut', { current: '1.1.0', ids: [], notes: '1.2.0' });
  const decl = join(mut, 'frontend/src/lib/guidance/newsDeclaration.ts');
  const src = readFileSync(decl, 'utf8');
  const mutated = src.replace(
    "if (ids.length === 0) return noNewsFor === version ? null :",
    "if (ids.length === 0) return null; //"
  );
  check(mutated !== src, 'the mutation applies');
  writeFileSync(decl, mutated);
  check(gate(mut, '1.2.0-alpha.1').status === 0, 'with the check removed the undeclared version slips through');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nnews-gate: all assertions passed');
