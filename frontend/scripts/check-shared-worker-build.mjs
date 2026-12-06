#!/usr/bin/env bun
/**
 * Asserts, on the BUILD'S OUTPUT, that the browser-wide MLS worker carries the build's own name -
 * and that this check checked something (docs/wiki/frontend/mls-shared-worker.md, the gate of
 * slice 3).
 *
 * The worker (`src/lib/workers/mlsHost.sharedworker.ts`) learns which build it is from
 * `import.meta.env.VITE_WEB_BUILD`, a `define` in `vite.config.js` holding the name
 * `/_app/version.json` serves. It needs it twice: to compare with the served build in a deploy
 * window, and - a `SharedWorker` being its script URL - to make two builds two workers (the name
 * changes the chunk, its hash, its file name). Without it every worker refuses `not-hostable`:
 * loud, but only once shipped. Three facts are read from the output, never from a source constant:
 *
 * 1. THE APP'S DEFINE IS THERE: the boot's capability line (`mlsHostCapability.ts`, compiled into
 *    every web build) carries `build=<name>`, so the name must appear in the bundle that holds it.
 * 2. THE WORKER IS BUNDLED EXACTLY WHEN THE PAGE CAN START IT: `mlsHostStart.ts` says
 *    `canari-mls-host:bundled` in its first log line. A bundle saying it must emit an `mlsHost`
 *    worker chunk, and a bundle not saying it must emit none - so a renamed chunk, or a changed
 *    naming, fails here instead of reading as "the switch is off".
 * 3. EVERY EMITTED WORKER CHUNK CARRIES THE NAME.
 * `workerDefine.test.ts` proves, on a fixture, that Vite applies a `define` to a `?sharedworker`.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
/**
 * Where the CLIENT half lands follows the adapter, which `kit.config.js` picks from `BUILD_WEB`:
 * adapter-node (the web deploy, CI's `frontend-build`) writes it under `build/client`, adapter-static
 * (Tauri, a bare local build) at `build/` itself. Read from the same variable the config reads, never
 * guessed from whichever directory exists: a stale `build/_app` from an earlier static build would
 * otherwise be checked in place of the one just made.
 */
const CLIENT = process.env.BUILD_WEB ? join(ROOT, 'build', 'client') : join(ROOT, 'build');
const VERSION_FILE = join(CLIENT, '_app', 'version.json');
const IMMUTABLE = join(CLIENT, '_app', 'immutable');
const WORKERS = join(IMMUTABLE, 'workers');
/** The worker chunk's file name stem, as Vite names the `?sharedworker` entry. */
const WORKER_STEM = 'mlsHost.sharedworker';
const BUNDLED_MARKER = 'canari-mls-host:bundled';
const CAPABILITY_LINE = '[MLS-HOST] capability=';

function fail(message) {
  console.error(`[shared-worker] ${message}`);
  process.exit(1);
}

/** Every `.js` under `dir`, recursively, except the workers directory. */
function pageScripts(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (path === WORKERS) continue;
    if (statSync(path).isDirectory()) out.push(...pageScripts(path));
    else if (entry.endsWith('.js')) out.push(path);
  }
  return out;
}

if (!existsSync(VERSION_FILE)) fail(`${VERSION_FILE} is missing: run after \`vite build\``);
const name = JSON.parse(readFileSync(VERSION_FILE, 'utf8')).version;
if (typeof name !== 'string' || name === '') fail(`${VERSION_FILE} names no version`);

const pages = pageScripts(IMMUTABLE).map((path) => ({ path, text: readFileSync(path, 'utf8') }));

const capability = pages.filter((page) => page.text.includes(CAPABILITY_LINE));
if (capability.length === 0) {
  fail(`no bundle carries "${CAPABILITY_LINE}": this check can no longer find what it reads`);
}
// `build=<name>` exactly: SvelteKit's own `version` is the same string, and a chunk merged with it
// must not pass for a define that is gone (the line would then read `build=undefined`).
if (!capability.some((page) => page.text.includes(`build=${name}`))) {
  fail(
    `the capability line is not built with the build name ${name}: VITE_WEB_BUILD is not defined`
  );
}

const bundled = pages.some((page) => page.text.includes(BUNDLED_MARKER));
const chunks = existsSync(WORKERS)
  ? readdirSync(WORKERS).filter((file) => file.startsWith(WORKER_STEM) && file.endsWith('.js'))
  : [];
if (bundled && chunks.length === 0) {
  fail(`the page can start the worker (${BUNDLED_MARKER}) but no ${WORKER_STEM} chunk was emitted`);
}
if (!bundled && chunks.length > 0) {
  fail(`${chunks.join(', ')} was emitted, but no page can start it`);
}
const missing = chunks.filter((file) => !readFileSync(join(WORKERS, file), 'utf8').includes(name));
if (missing.length > 0) {
  fail(
    `${missing.join(', ')} does not carry the build name ${name}: VITE_WEB_BUILD did not reach the worker, which would refuse every tab and be shared by two builds`
  );
}
console.log(
  bundled
    ? `[shared-worker] ${chunks.join(', ')} carries the build name ${name}`
    : `[shared-worker] the worker is not bundled (the switch is off); the build name ${name} is defined`
);
