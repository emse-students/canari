// Regenerates and verifies the per-service schema baselines.
//   bun tools/migration-baseline/cli.mjs generate --cut-tag v1.10.0-alpha.1   first cut, or a re-cut
//   bun tools/migration-baseline/cli.mjs generate                              regenerate from the cut tag the baselines name (frozen: HEAD's entities play no part)
//   bun tools/migration-baseline/cli.mjs check                                 baseline + newer files == HEAD's entities + the whole chain
//   bun tools/migration-baseline/cli.mjs normalise <schema.sql>                 print the comparison form of a pg_dump --schema-only
//   bun tools/migration-baseline/cli.mjs compare <live.sql> [--release <tag>]   a live estate's schema == baseline + newer files of the release it runs
// Design: docs/wiki/infrastructure/migration-baseline.md
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  REPO, SERVICES, baselinePath, buildCutReference, buildFromBaseline, buildHeadReference, cleanBuilds, compileService, cutOf, tagCommit, verifyCutCommit,
  dumpSchema, filesAtTag, generateBaselines, newerFiles, normaliseDump, readAtTag, readBaselines, replacedFiles, ORM_SERVICES
} from './lib.mjs';

const LINE_BREAK = String.fromCharCode(10);
const BLOCK_SEPARATOR = LINE_BREAK + LINE_BREAK;
const log = (m) => console.error(`[migration-baseline] ${m}`);

/**
 * Writes the baselines from the CUT'S OWN reference: the entities and the migration files exactly as the
 * tag held them (never HEAD's), so a baseline is frozen at its cut - an entity changed later does not
 * rewrite it, and deleting the replaced files from the tree does not break regenerating it.
 * `cutTag` is read from the committed baselines when omitted; pass it for the first generation or a re-cut.
 */
export async function generate({ cutTag } = {}) {
  const existing = readBaselines();
  const cut = cutTag ?? cutOf(existing);
  if (!cutTag) verifyCutCommit(existing); // regenerating the SAME cut: the tag must still be where it was
  const cutCommit = tagCommit(cut);
  const replaces = filesAtTag(cut);
  if (replaces.length === 0) throw new Error(`the cut ${cut} holds no migration file`);
  log(`cut ${cut}: ${replaces.length} migration files`);
  ORM_SERVICES.forEach((s) => compileService(s, { rebuild: true, tag: cut }));
  const reference = await buildCutReference({ tag: cut, log });
  try {
    const out = await generateBaselines({ reference, replaces, cut, cutCommit });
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
  verifyCutCommit(baselines);
  if (own) ORM_SERVICES.forEach((s) => compileService(s, { rebuild: true }));
  const ref = reference ?? (await buildHeadReference({ baselines, log }));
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

/**
 * Blocks a live database holds that neither a baseline nor a migration creates, each with its creator.
 * An ALLOWLIST of named blocks, excused only on the live side: a block both sides hold is still compared.
 */
export const LIVE_ONLY = {
  'TABLE|schema_migrations': "the runner's own ledger (infrastructure/lib/migrations.sh)",
  'CONSTRAINT|schema_migrations schema_migrations_pkey': "the runner's own ledger",
  'EXTENSION|pg_trgm': 'created by core-service at boot (users.service.ts)',
  'COMMENT|EXTENSION pg_trgm': 'created by core-service at boot',
  'EXTENSION|unaccent': 'created by core-service at boot (users.service.ts)',
  'COMMENT|EXTENSION unaccent': 'created by core-service at boot'
};

/** The normalised blocks of a dump, by key line. Two objects may share a key, so each key holds a list. */
function blocksByKey(text) {
  const out = new Map();
  for (const block of normaliseDump(text).split(BLOCK_SEPARATOR + '-- ')) {
    const clean = block.replace(/^-- /, '');
    if (!clean) continue;
    const at = clean.indexOf(LINE_BREAK);
    const key = clean.slice(0, at);
    out.set(key, [...(out.get(key) ?? []), clean.slice(at + 1)]);
  }
  return out;
}

/**
 * Proof 2 of the replaced files' deletion: does a live estate's `pg_dump --schema-only` hold the schema
 * the baselines + newer files build? `release` names the tag the estate RUNS, so a migration merged since
 * is not reported as missing (without it, the working tree's files are used). Returns the differing blocks
 * (with their SQL) and the live-only blocks that {@link LIVE_ONLY} excused. Throws on a dump with no
 * schema block: an unreadable input is not "every object is missing".
 */
export async function compare(liveDump, { release, baselines = readBaselines() } = {}) {
  log(`compare: ${liveDump.length} characters of live dump against ${release ?? 'the working tree'}`);
  const live = blocksByKey(liveDump.replaceAll(String.fromCharCode(13), ''));
  if (live.size === 0) throw new Error('the live dump holds no schema block: is it the UTF-8 output of pg_dump --schema-only?');
  verifyCutCommit(baselines);
  const replaced = new Set(Object.values(baselines).flatMap(replacedFiles));
  const newer = release ? filesAtTag(release).filter((f) => !replaced.has(f)) : newerFiles(baselines);
  const read = release ? (p) => readAtTag(release, p) : undefined;
  const fresh = await buildFromBaseline({ baselines, newer, read, log });
  let built;
  try {
    built = blocksByKey(await dumpSchema(fresh));
  } finally {
    await fresh.close();
  }
  const differences = [];
  const expected = [];
  for (const key of [...new Set([...built.keys(), ...live.keys()])].sort()) {
    const want = built.get(key);
    const have = live.get(key);
    if (want && have && want.join(BLOCK_SEPARATOR) === have.join(BLOCK_SEPARATOR)) continue;
    if (!want && key in LIVE_ONLY) {
      expected.push(`${key} - ${LIVE_ONLY[key]}`);
      continue;
    }
    const side = want && have ? 'differs' : want ? 'missing on the live database' : 'only on the live database';
    const show = (label, sql) => (sql ? `${LINE_BREAK}--- ${label}${LINE_BREAK}${sql.join(BLOCK_SEPARATOR)}` : '');
    differences.push(`${key}: ${side}${show('baseline + newer', want)}${show('live', have)}`);
  }
  log(`compare: ${differences.length} difference(s), ${expected.length} expected live-only block(s)`);
  return { differences, expected };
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
    } else if (cmd === 'compare' && rest[0]) {
      const i = rest.indexOf('--release');
      if (i >= 0 && !rest[i + 1]) throw new Error('--release needs a tag');
      const { differences, expected } = await compare(readFileSync(rest[0], 'utf8'), { release: i >= 0 ? rest[i + 1] : undefined });
      for (const line of expected) log(`expected: ${line}`);
      if (differences.length) { console.error(differences.join(BLOCK_SEPARATOR)); process.exitCode = 1; } else log('the live schema == baseline + newer files');
    } else if (cmd === 'normalise') {
      console.log(normaliseDump(readFileSync(rest[0], 'utf8')));
    } else {
      console.error('usage: cli.mjs generate [--cut-tag <tag>] | check | compare <live.sql> [--release <tag>] | normalise <schema.sql>');
      process.exitCode = 2;
    }
  } finally {
    cleanBuilds();
  }
  process.exit(process.exitCode ?? 0);
}
