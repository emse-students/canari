#!/usr/bin/env bun
/**
 * THE WHAT'S-NEW GATE OF A RELEASE: refuses, BEFORE the version moves, a new base version that no
 * what's-new names. The first pre-release of X.Y.Z writes X.Y.Z into frontend/package.json, and
 * `guideNews.test.ts` then fails on main and on every open pull request until the news is written
 * (three times: #5044, #5066, 1.12.2). The fix is WHEN, not the test: the news is written in a pull
 * request first, and this refuses the cut until it is.
 *
 * Judged with the SAME functions as the test (`frontend/src/lib/guidance/newsDeclaration.ts`).
 * A release of the base version the tree already carries (a later alpha, the stable) is not judged
 * here: main already is, by the test.
 *
 * Usage: bun .github/scripts/news-gate.mjs <version> [repo-root]   exit 0 go, 1 refused, 2 usage
 * Called by release.yml right after the preflight and by scripts/bump-app-version.sh before it writes.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  baseVersion,
  declaredNewsFromSource,
  newsGateProblems,
} from '../../frontend/src/lib/guidance/newsDeclaration.ts';

/**
 * The problems that refuse `version` in the tree at `root`: [] when it may be cut. Logs each branch.
 */
export function gateProblems(version, root) {
  const base = baseVersion(version.replace(/^v/, ''));
  const pkgPath = join(root, 'frontend/package.json');
  const guidesDir = join(root, 'frontend/src/lib/guidance/guides');
  console.log(`news-gate: judging ${version} (base ${base}) in ${root}`);
  if (!existsSync(pkgPath) || !existsSync(join(guidesDir, 'index.ts'))) {
    return [`news-gate: ${root} has no frontend/package.json or guides/index.ts to read`];
  }
  const current = baseVersion(JSON.parse(readFileSync(pkgPath, 'utf8')).version);
  if (current === base) {
    console.log(`news-gate: ${base} is already the tree's base version, main's test judges it`);
    return [];
  }
  const sources = readdirSync(guidesDir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => readFileSync(join(guidesDir, f), 'utf8'));
  const { ids, noNewsFor } = declaredNewsFromSource(
    sources,
    readFileSync(join(guidesDir, 'index.ts'), 'utf8')
  );
  const notesPath = join(root, 'store/whats-new.txt');
  const storeNotes = existsSync(notesPath) ? readFileSync(notesPath, 'utf8') : '';
  console.log(`news-gate: new base ${base} (tree is ${current}); ids [${ids}], NO_NEWS_FOR ${noNewsFor}`);
  return newsGateProblems({ version: base, ids, noNewsFor, storeNotes });
}

if (import.meta.main) {
  const version = process.argv[2];
  if (!version) {
    console.error('Usage: bun news-gate.mjs <version> [repo-root]');
    process.exit(2);
  }
  const root = resolve(process.argv[3] ?? join(dirname(fileURLToPath(import.meta.url)), '../..'));
  const problems = gateProblems(version, root);
  for (const p of problems) console.error(`::error::news-gate refused ${version}: ${p}`);
  if (problems.length > 0) {
    console.error(
      `news-gate: write the news in a pull request BEFORE cutting ${version}; the bump would turn main red.`
    );
    process.exit(1);
  }
  console.log(`news-gate: ${version} may be cut`);
}
