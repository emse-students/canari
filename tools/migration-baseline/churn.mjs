// What the baseline collapses, and what the final schema still carries that nothing reads.
//   bun tools/migration-baseline/churn.mjs [--json]
// Replays every migration on the ORM-built base, takes the catalog (tables, columns, indexes, constraints,
// triggers, functions, types) after each file, and compares each file's effect with the FINAL schema:
//   - created then dropped : an object some file (or the entities) made and a later file removed
//   - net-nil migrations   : a file whose every addition is gone at the end and whose every removal was undone
//   - no schema effect     : a file that changes no catalog object (a data fix, or an idempotent re-statement)
//   - dead candidates      : tables and columns of the final schema that NO service source (specs excluded) names. Indexes are not scanned: the planner reads them, so no text search can call one dead
// Output is evidence for a human and for docs/wiki/infrastructure/migration-baseline.md, never a verdict:
// a rename shows as a drop plus a create, and a textual search cannot see a name built at runtime.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ORM_SERVICES, REPO, SERVICES, cleanBuilds, catalogObjects, listMigrations, newDb, runMigrationFile, serviceOf, synchronizeService } from './lib.mjs';

/** The kind of statements a file runs, for telling a data migration from DDL. */
export function statementKinds(sql) {
  const body = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  return {
    ddl: /\b(CREATE|ALTER|DROP)\s+(TABLE|INDEX|UNIQUE|TYPE|FUNCTION|TRIGGER|EXTENSION|VIEW|SEQUENCE|CONSTRAINT)\b|\bALTER\s+TABLE\b/i.test(body),
    data: /\b(UPDATE\s+\S+\s+SET|INSERT\s+INTO|DELETE\s+FROM|TRUNCATE)\b/i.test(body)
  };
}

const diff = (before, after) => ({
  added: [...after].filter((x) => !before.has(x)),
  removed: [...before].filter((x) => !after.has(x))
});

export async function analyse({ log = () => {} } = {}) {
  const db = await newDb();
  for (const s of ORM_SERVICES) await synchronizeService(db, s);
  const base = await catalogObjects(db);
  let prev = base;
  const steps = [];
  for (const path of listMigrations()) {
    const sql = readFileSync(join(REPO, path), 'utf8');
    await runMigrationFile(db, path, sql);
    const now = await catalogObjects(db);
    steps.push({ path, ...diff(prev, now), kinds: statementKinds(sql) });
    prev = now;
  }
  const final = prev;
  const createdBy = new Map([...base].map((o) => [o, 'ORM entities']));
  const droppedBy = new Map();
  const lastRemoval = new Map();
  for (const s of steps) {
    for (const o of s.added) createdBy.set(o, s.path);
    for (const o of s.removed) lastRemoval.set(o, s.path);
  }
  for (const [o, p] of lastRemoval) if (!final.has(o)) droppedBy.set(o, p);
  const createdThenDropped = [...droppedBy].map(([o, p]) => ({ object: o, createdBy: createdBy.get(o) ?? '?', droppedBy: p }));
  const netNil = steps.filter(
    (s) => s.added.length + s.removed.length > 0 && s.added.every((o) => !final.has(o)) && s.removed.every((o) => final.has(o))
  );
  const noEffect = steps.filter((s) => s.added.length + s.removed.length === 0);
  log(`${steps.length} files; ${createdThenDropped.length} created-then-dropped objects; ${netNil.length} net-nil; ${noEffect.length} with no schema effect`);
  return { db, base, final, steps, createdThenDropped, netNil, noEffect };
}

/** Source text of every service, minus migrations, baselines, specs and build output: what "the code" means below. */
export function serviceSourceCorpus() {
  const parts = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (['node_modules', 'dist', 'migrations', 'baseline', '.baseline-build', 'testing'].includes(name)) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|mjs|js)$/.test(name) && !/\.(spec|test|it-spec)\.[tj]s$/.test(name)) parts.push(readFileSync(p, 'utf8'));
    }
  };
  for (const s of SERVICES) walk(join(REPO, 'apps', s, 'src'));
  return parts.join('\n');
}

/** Objects of the final schema that no service source names, with the evidence an `-w` search gives. */
export function deadCandidates({ base, final }, corpus) {
  // Identifiers are [A-Za-z0-9_] only, so no regex metacharacter can occur in `name`.
  const named = (name) => new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(corpus);
  const out = { tables: [], columns: [] };
  for (const o of final) {
    const [kind, name] = [o.slice(0, o.indexOf(':')), o.slice(o.indexOf(':') + 1)];
    if (kind === 'table' && !base.has(o) && name !== 'schema_migrations' && !named(name)) out.tables.push(name);
    if (kind === 'column' && !base.has(o)) {
      const [t, c] = name.split('.');
      if (!final.has(`table:${t}`)) continue;
      if (!named(c)) out.columns.push(name);
    }
  }
  return out;
}

export function perService(items, pathOf) {
  const out = Object.fromEntries(SERVICES.map((s) => [s, []]));
  for (const i of items) out[serviceOf(pathOf(i)) ?? 'unknown']?.push(i);
  return out;
}

if (import.meta.main) {
  try {
    const r = await analyse({ log: (m) => console.error(`[churn] ${m}`) });
    const dead = deadCandidates(r, serviceSourceCorpus());
    const report = {
      createdThenDropped: r.createdThenDropped,
      netNil: r.netNil.map((s) => ({ path: s.path, added: s.added, removed: s.removed })),
      noEffect: r.noEffect.map((s) => ({ path: s.path, kinds: s.kinds })),
      dead
    };
    console.log(JSON.stringify(report, null, 1));
    await r.db.close();
  } finally {
    cleanBuilds();
  }
  process.exit(0);
}
