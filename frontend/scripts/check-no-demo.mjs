#!/usr/bin/env bun
/**
 * Asserts what a build's OUTPUT says about the demo: a production build carries NONE of it, and a
 * demo build (`--expect-demo`) carries ALL of it, so the check cannot pass by looking at nothing.
 *
 * The demo (`bun run demo`) is selected when a bundle is BUILT (`demo/vitePlugin.js`): no runtime flag,
 * URL, storage key or environment variable exists to turn it on. This is the proof on the emitted
 * files, read the way `check-platform-service.mjs` reads the MLS platform token: every demo module
 * carries the marker from `src/lib/demo/marker.ts`, and the fictional student's name is the one
 * piece of data a leak would show. Source-level guarantees are in `src/lib/demo/demoBuild.test.ts`.
 *
 * Usage: `bun scripts/check-no-demo.mjs [dir] [--expect-demo]`. Exits non-zero with what it found.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TELLS = ['canari-demo-build:', 'canari-mls-platform:demo', 'Camille Fictif'];

/**
 * Every emitted text file under `dir` that can hold code or data.
 *
 * @param {string} dir Directory to walk.
 * @returns {string[]} Absolute paths.
 */
export function outputFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...outputFiles(full));
    else if (/\.(js|mjs|html|json|css|map)$/.test(entry.name) && statSync(full).size < 20e6)
      out.push(full);
  }
  return out;
}

/**
 * Which tells appear in which files of a build output.
 *
 * @param {string} dir The build directory.
 * @returns {Map<string, string[]>} Tell to the files carrying it (relative to `dir`).
 */
export function findTells(dir) {
  /** @type {Map<string, string[]>} */
  const found = new Map(TELLS.map((t) => [t, []]));
  for (const file of outputFiles(dir)) {
    const text = readFileSync(file, 'utf8');
    for (const tell of TELLS) if (text.includes(tell)) found.get(tell)?.push(relative(dir, file));
  }
  return found;
}

/**
 * @param {string} dir The build directory.
 * @param {boolean} expectDemo Whether this must be a demo build.
 * @returns {string[]} Problems, empty when the output is what was expected.
 */
export function problemsOf(dir, expectDemo) {
  const problems = [];
  for (const [tell, files] of findTells(dir)) {
    if (expectDemo && files.length === 0)
      problems.push(`a demo build carries no "${tell}": the check would pass on anything`);
    if (!expectDemo && files.length > 0)
      problems.push(
        `a production build carries the demo ("${tell}" in ${files.slice(0, 3).join(', ')})`
      );
  }
  return problems;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const expectDemo = args.includes('--expect-demo');
  const dir = args.find((a) => !a.startsWith('--')) ?? join(ROOT, 'build');
  if (!existsSync(dir)) {
    console.error(`[no-demo] no build output at ${dir}: build first`);
    process.exit(1);
  }
  const problems = problemsOf(dir, expectDemo);
  if (problems.length > 0) {
    for (const p of problems) console.error(`[no-demo] ${p}`);
    process.exit(1);
  }
  console.log(
    expectDemo
      ? '[no-demo] ok: the demo build carries the demo, as expected'
      : '[no-demo] ok: the production build carries nothing of the demo'
  );
}
