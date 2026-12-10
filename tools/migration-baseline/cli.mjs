// Regenerates and verifies the per-service schema baselines.
//   bun tools/migration-baseline/cli.mjs generate --cut-tag v1.10.0-alpha.1   first cut, or a re-cut
//   bun tools/migration-baseline/cli.mjs generate                              regenerate from the cut tag the baselines name (frozen: HEAD's entities play no part)
//   bun tools/migration-baseline/cli.mjs check                                 baseline + newer files == HEAD's entities + the whole chain
//   bun tools/migration-baseline/cli.mjs normalise <schema.sql>                 print the comparison form of a pg_dump --schema-only
// Design: docs/wiki/infrastructure/migration-baseline.md
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  REPO, SERVICES, baselinePath, buildCutReference, buildFromBaseline, buildHeadReference, cleanBuilds, compileService, cutOf, tagCommit, verifyCutCommit,
  dumpSchema, filesAtTag, generateBaselines, newerFiles, normaliseDump, readBaselines, ORM_SERVICES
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
