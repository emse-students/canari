#!/usr/bin/env bun
/**
 * DOES A NEW MIGRATION DROP A COLUMN THE RELEASED IMAGE STILL MAPS?
 *
 * The rule (durable-rules-release-deploy): unmap a column in one release, drop it in a later one.
 * `deploy-environment.sh` applies migrations BEFORE the rolling replacement, and TypeORM names every
 * mapped column in each INSERT and SELECT, so the image still serving (and any rollback target)
 * fails every statement on a table whose mapped column is gone. Review of #5326 (2026-12-24) found
 * a drop and its unmapping in ONE pull request; nothing but a reviewer stood in the way.
 *
 * THE CHECK. Every `.sql` file of `apps/<svc>/src/migrations` that is absent from the reference
 * tree is NEW; each `ALTER TABLE t DROP COLUMN c` in it is looked up in the `*.entity.ts` files of
 * the same service AT THE REFERENCE. A column still mapped there fails. The reference is the tag
 * `prod-released` (what production runs); when CI cannot read it (a shallow clone without tags) the
 * merge base with `origin/main` stands in (weaker: it sees only what main already unmapped, so it
 * still catches a drop shipped together with its unmapping); with neither, the check reports it
 * skipped, loudly. The release preflight is where the strong form belongs: it can read the tag.
 *
 * Usage: bun .github/scripts/tests/migration-drop-column.test.mjs   (no arguments, no network)
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

let pass = 0;
let fail = 0;
const ok = (m) => {
  pass++;
  console.log(`  ok   ${m}`);
};
const bad = (m) => {
  fail++;
  console.log(`  FAIL ${m}`);
};

/** `[table, column]` pairs of every `ALTER TABLE t DROP COLUMN [IF EXISTS] c` of a migration. */
export function droppedColumns(sql) {
  const text = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const stmt = /ALTER\s+TABLE\s+(?:ONLY\s+)?(?:IF\s+EXISTS\s+)?("?[\w.]+"?)((?:[^;])*)/gi;
  for (const m of text.matchAll(stmt)) {
    const table = m[1].replace(/"/g, '').split('.').pop();
    for (const d of m[2].matchAll(/DROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?("?)(\w+)\1/gi)) {
      out.push([table, d[2]]);
    }
  }
  return out;
}

/** The table an entity file maps (`@Entity('t')` or `@Entity({ name: 't' })`), or null. */
export function entityTable(source) {
  const m = /@Entity\(\s*(?:\{[^}]*?name:\s*)?['"]([\w.]+)['"]/.exec(source);
  return m ? m[1].split('.').pop() : null;
}

/**
 * Whether the decorator arguments make the column INERT: `select`, `insert` and `update` all false.
 * No statement of such an image names the column (TypeORM omits it from every SELECT, INSERT and
 * UPDATE it builds), so it may be dropped while the property is still declared - the "unmapped"
 * stage of the unmap-then-drop rule, kept declared only so the frozen baseline still matches.
 */
export function isInert(args) {
  return ['select', 'insert', 'update'].every((k) => new RegExp(`\\b${k}:\\s*false\\b`).test(args));
}

/**
 * Whether an entity source maps the column `column` (property name or an explicit `name:`) in a way
 * that names it in statements: a declared column that is not {@link isInert}.
 */
export function entityMapsColumn(source, column) {
  const prop = new RegExp(
    `@\\w*Column\\(((?:[^()]|\\([^()]*\\))*)\\)\\s*(?:(?:public|private|protected|readonly)\\s+)?(['"]?)${column}\\2[?!]?\\s*:`,
    'g'
  );
  const named = new RegExp(`@\\w*Column\\(([^)]*name:\\s*['"]${column}['"][^)]*)\\)`, 'g');
  for (const re of [prop, named]) {
    for (const m of source.matchAll(re)) if (!isInert(m[1])) return true;
  }
  return false;
}

const git = (...args) =>
  execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

function resolveReference() {
  for (const candidate of ['prod-released']) {
    try {
      git('rev-parse', '--verify', `${candidate}^{commit}`);
      return candidate;
    } catch {
      console.log(`  note ${candidate} is not readable here`);
    }
  }
  try {
    const base = git('merge-base', 'HEAD', 'origin/main').trim();
    if (base) return base;
  } catch {
    console.log('  note no merge base with origin/main here');
  }
  return null;
}

// --- the checker itself, against fixtures: a mutation of either function fails these ---
{
  const dropped = droppedColumns(
    '-- ALTER TABLE x DROP COLUMN no;\nALTER TABLE q DROP COLUMN IF EXISTS "content", DROP COLUMN b;'
  );
  if (JSON.stringify(dropped) === JSON.stringify([['q', 'content'], ['q', 'b']])) {
    ok('droppedColumns reads both drops of one statement and ignores comments');
  } else bad(`droppedColumns answered ${JSON.stringify(dropped)}`);
  const src = `@Entity('q')\nexport class Q {\n  @Column({ nullable: true })\n  content?: string;\n}`;
  if (entityTable(src) === 'q' && entityMapsColumn(src, 'content') && !entityMapsColumn(src, 'b')) {
    ok('entityTable and entityMapsColumn see a mapped column and not an absent one');
  } else bad('entityTable/entityMapsColumn fixture');
  const inert = `@Entity('q')\nexport class Q {\n  @Column({ type: 'enum', default: 'm', select: false, insert: false, update: false })\n  role?: string;\n  @Column({ select: false })\n  half?: string;\n}`;
  if (!entityMapsColumn(inert, 'role') && entityMapsColumn(inert, 'half')) {
    ok('an inert column (select, insert and update all false) is not mapped; a half-inert one is');
  } else bad('isInert fixture');
}

const ref = resolveReference();
if (!ref) {
  console.log('  SKIP no reference (prod-released or origin/main) readable: the check did NOT run');
} else {
  console.log(`  note reference: ${ref}`);
  const apps = readdirSync(join(repoRoot, 'apps')).filter((n) =>
    existsSync(join(repoRoot, 'apps', n, 'src', 'migrations'))
  );
  let seen = 0;
  for (const svc of apps) {
    const dir = `apps/${svc}/src/migrations`;
    let atRef = new Set();
    try {
      atRef = new Set(git('ls-tree', '--name-only', `${ref}:${dir}`).split('\n').filter(Boolean));
    } catch {
      continue; // the service did not exist at the reference: everything is new, nothing is mapped
    }
    const fresh = readdirSync(join(repoRoot, dir)).filter(
      (f) => f.endsWith('.sql') && !atRef.has(f)
    );
    if (fresh.length === 0) continue;
    const drops = fresh.flatMap((f) =>
      droppedColumns(readFileSync(join(repoRoot, dir, f), 'utf8')).map(([t, c]) => [f, t, c])
    );
    if (drops.length === 0) continue;
    const entityFiles = git('ls-tree', '-r', '--name-only', ref, `apps/${svc}/src`)
      .split('\n')
      .filter((p) => p.endsWith('.entity.ts'));
    const entities = entityFiles.map((p) => [p, git('show', `${ref}:${p}`)]);
    for (const [file, table, column] of drops) {
      seen++;
      const holder = entities.find(([, s]) => entityTable(s) === table && entityMapsColumn(s, column));
      if (holder) {
        bad(`${svc}/${file} drops ${table}.${column}, still mapped at ${ref} by ${holder[0]} - unmap it in one release, drop it in a later one`);
      } else ok(`${svc}/${file} drops ${table}.${column}, unmapped at ${ref}`);
    }
  }
  if (seen === 0) ok(`no new migration drops a column (reference ${ref})`);
}

console.log(`migration-drop-column: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
