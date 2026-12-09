// Regenerates and verifies the per-service schema baselines.
//   bun tools/migration-baseline/cli.mjs generate --cut-tag v1.10.0-alpha.1   first cut, or a re-cut
//   bun tools/migration-baseline/cli.mjs generate                              regenerate from the files each baseline replaces
//   bun tools/migration-baseline/cli.mjs check                                 baseline + newer files == the whole chain
//   bun tools/migration-baseline/cli.mjs normalise <schema.sql>                 print the comparison form of a pg_dump --schema-only
// Design: docs/wiki/infrastructure/migration-baseline.md
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  REPO, SERVICES, baselinePath, buildFromBaseline, buildReference, cleanBuilds, compileService, dumpSchema,
  generateBaselines, listMigrations, newerFiles, normaliseDump, readBaselines, replacedFiles, ORM_SERVICES
} from './lib.mjs';

const LINE_BREAK = String.fromCharCode(10);
const BLOCK_SEPARATOR = LINE_BREAK + LINE_BREAK;
const log = (m) => console.error(`[migration-baseline] ${m}`);

/** The migration files present in a git tag: what a cut replaces. */
function filesAtTag(tag) {
  const r = spawnSync('git', ['ls-tree', '-r', '--name-only', tag, '--', ...SERVICES.map((s) => `apps/${s}/src/migrations`)], {
    cwd: REPO, encoding: 'utf8'
  });
  if (r.status !== 0) throw new Error(`git ls-tree ${tag} failed: ${r.stderr}`);
  return r.stdout.split('\n').filter((f) => f.endsWith('.sql')).sort();
}

export async function generate({ cutTag }) {
  ORM_SERVICES.forEach((s) => compileService(s, { rebuild: true }));
  const existing = readBaselines();
  const replaces = cutTag ? filesAtTag(cutTag) : Object.values(existing).flatMap(replacedFiles);
  if (replaces.length === 0) throw new Error('no cut: pass --cut-tag <tag> for the first generation');
  const cut = cutTag ?? /^-- canari:cut (.+)$/m.exec(Object.values(existing)[0] ?? '')?.[1] ?? 'unknown';
  const onDisk = new Set(listMigrations());
  const missing = replaces.filter((f) => !onDisk.has(f));
  if (missing.length) throw new Error(`the cut names files that no longer exist: ${missing.slice(0, 3).join(', ')}`);
  const reference = await buildReference({ files: replaces, log });
  try {
    const out = await generateBaselines({ reference, replaces, cut });
    for (const service of SERVICES) {
      const p = join(REPO, baselinePath(service));
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, out[service], 'utf8');
      log(`wrote ${baselinePath(service)} (${out[service].length} bytes)`);
    }
  } finally {
    await reference.db.close();
  }
}

/**
 * Returns [] when baseline + newer files equals the whole chain, else the differing blocks' keys.
 * The arguments exist so a test can feed a deliberately broken baseline or file set and watch this fail;
 * a caller that already holds the chain's `reference` database keeps ownership of it.
 */
export async function check({ baselines = readBaselines(), newer, reference } = {}) {
  const own = !reference;
  const ref = reference ?? (await buildReference({ files: listMigrations(), log }));
  const fresh = await buildFromBaseline({ baselines, newer: newer ?? newerFiles(baselines), log });
  try {
    const blocks = async (db) => normaliseDump(await dumpSchema(db)).split(BLOCK_SEPARATOR);
    const a = await blocks(ref.db);
    const b = await blocks(fresh);
    const sa = new Set(a), sb = new Set(b);
    const head = (x) => x.slice(0, x.indexOf(LINE_BREAK));
    return [...a.filter((x) => !sb.has(x)).map((x) => `only in chain: ${head(x)}`), ...b.filter((x) => !sa.has(x)).map((x) => `only in baseline: ${head(x)}`)];
  } finally {
    if (own) await ref.db.close();
    await fresh.close();
  }
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'generate') {
      const i = rest.indexOf('--cut-tag');
      await generate({ cutTag: i >= 0 ? rest[i + 1] : undefined });
    } else if (cmd === 'check') {
      const diffs = await check();
      if (diffs.length) { console.error(diffs.join('\n')); process.exitCode = 1; } else log('baseline + newer files == the whole chain');
    } else if (cmd === 'normalise') {
      console.log(normaliseDump(readFileSync(rest[0], 'utf8')));
    } else {
      console.error('usage: cli.mjs generate [--cut-tag <tag>] | check | normalise <schema.sql>');
      process.exitCode = 2;
    }
  } finally {
    cleanBuilds();
  }
  process.exit(process.exitCode ?? 0);
}
