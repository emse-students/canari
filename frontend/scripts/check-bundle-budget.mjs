#!/usr/bin/env bun
/**
 * THE BUNDLE BUDGET (WP-W5): what a browser fetches before a first screen can draw must not grow
 * unseen. Between two readings in 2026 the boot JavaScript grew 60 % and nothing watched
 * (docs/wiki/frontend/offline-and-weak-network.md, "The bundle budget and the overlays loaded on open").
 *
 * For each budgeted route: the static import closure of the app entry, the client runtime, the root
 * and nested layouts and the route's own node, read from Vite's client manifest. It counts the files
 * and their gzip bytes. Dynamic imports are not counted: they are what this asks a heavy screen to
 * use. Deterministic (no clock, no network); web build only, a native shell loads from its own disk.
 *
 * OVER BUDGET: first look for a static import that should be loaded on open (`lazyOverlays.ts`).
 * Raising a number is a decision, written in the wiki section above with its reason.
 *
 * Usage: `BUILD_WEB=1 bun scripts/check-bundle-budget.mjs`, after `vite build` (chained by `build`).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * Per route: gzip kB (1000 B) and JS file count. About 10 % over the build of 2027-01-01, on both:
 * room for ordinary features between two readings, while the 60 % that went unseen cannot.
 *
 * @type {Record<string, {kB: number, files: number}>}
 */
export const BUDGETS = {
  '/login': { kB: 1355, files: 355 },
  '/posts': { kB: 1820, files: 520 },
  '/chat': { kB: 1805, files: 485 },
};

/**
 * The node indices a route renders, from the generated client `app.js` dictionary: the root layout
 * (node 0), the route's nested layouts, then its leaf.
 *
 * @param {string} appJs Text of the generated `client-optimized/app.js`.
 * @param {string} route Route id, e.g. `/chat`.
 * @returns {number[]}
 */
export function nodesOf(appJs, route) {
  const escaped = route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`"${escaped}":\\s*\\[(-?~?\\d+)(?:,\\s*\\[([\\d,]*)\\])?`).exec(appJs);
  if (!match) throw new Error(`route ${route} is not in the client dictionary`);
  const leaf = Number(match[1].replace(/[~-]/g, ''));
  const layouts = match[2] ? match[2].split(',').filter(Boolean).map(Number) : [];
  return [0, ...layouts, leaf];
}

/**
 * The manifest keys statically reachable from `roots`, roots included.
 *
 * @param {Record<string, {imports?: string[]}>} manifest Vite's client manifest.
 * @param {string[]} roots
 * @returns {Set<string>}
 */
export function staticClosure(manifest, roots) {
  const seen = new Set();
  const stack = [...roots];
  while (stack.length > 0) {
    const key = /** @type {string} */ (stack.pop());
    if (seen.has(key)) continue;
    if (!manifest[key]) throw new Error(`the manifest has no entry ${key}`);
    seen.add(key);
    stack.push(...(manifest[key].imports ?? []));
  }
  return seen;
}

/**
 * @param {Record<string, unknown>} manifest
 * @param {RegExp} pattern
 * @returns {string} The one manifest key matching `pattern`.
 */
function onlyKey(manifest, pattern) {
  const keys = Object.keys(manifest).filter((k) => pattern.test(k));
  if (keys.length !== 1) throw new Error(`${pattern} matches ${keys.length} manifest entries`);
  return keys[0];
}

/**
 * Measures each budgeted route.
 *
 * @param {object} input
 * @param {Record<string, {file: string, imports?: string[]}>} input.manifest
 * @param {string} input.appJs
 * @param {(file: string) => number} input.sizeOf Gzip bytes of a built file.
 * @param {Record<string, {kB: number, files: number}>} [input.budgets]
 * @returns {{route: string, kB: number, files: number, over: boolean}[]}
 */
export function measure({ manifest, appJs, sizeOf, budgets = BUDGETS }) {
  const app = onlyKey(manifest, /client-optimized\/app\.js$/);
  const runtime = onlyKey(manifest, /runtime\/client\/entry\.js$/);
  return Object.entries(budgets).map(([route, budget]) => {
    const roots = [
      runtime,
      app,
      ...nodesOf(appJs, route).map((n) =>
        onlyKey(manifest, new RegExp(`client-optimized/nodes/${n}\\.js$`))
      ),
    ];
    const keys = [...staticClosure(manifest, roots)];
    const bytes = keys.reduce((sum, k) => sum + sizeOf(manifest[k].file), 0);
    const kB = Math.round(bytes / 1000);
    return { route, kB, files: keys.length, over: kB > budget.kB || keys.length > budget.files };
  });
}

if (import.meta.main) {
  if (!process.env.BUILD_WEB) {
    console.log('check-bundle-budget: a native build loads from its own disk, not budgeted');
    process.exit(0);
  }
  const output = join(ROOT, '.svelte-kit/output/client');
  const manifestPath = join(output, '.vite/manifest.json');
  const appPath = join(ROOT, '.svelte-kit/generated/build/client-optimized/app.js');
  if (!existsSync(manifestPath) || !existsSync(appPath)) {
    console.error(`check-bundle-budget: no client manifest at ${manifestPath}: build first`);
    process.exit(2);
  }
  const results = measure({
    manifest: JSON.parse(readFileSync(manifestPath, 'utf8')),
    appJs: readFileSync(appPath, 'utf8'),
    sizeOf: (file) => gzipSync(readFileSync(join(output, file))).length,
  });
  for (const r of results) {
    const b = BUDGETS[r.route];
    console.log(
      `check-bundle-budget: ${r.route} ${r.kB}/${b.kB} kB gzip, ${r.files}/${b.files} files${r.over ? '  OVER BUDGET' : ''}`
    );
  }
  if (results.some((r) => r.over)) process.exit(1);
}
