#!/usr/bin/env bun
/**
 * `bun run demo` - the interface with FICTIONAL data, on a machine with only bun and git.
 *
 * No Docker, no Rust, no wasm-pack, no server: the demo build (`demo/vitePlugin.js`) replaces the MLS
 * service and the WASM bindings with stand-ins and answers the app's network calls itself
 * (`src/lib/demo/fakeApi.ts`). Real messaging still needs the full install (docs/wiki/development.md).
 *
 *   bun run demo         builds the demo into `build/` and serves it (about a minute; no dev server)
 *   bun run demo:build   the same build, without serving (the screenshot job uses it)
 *   bun run demo:dev     the vite dev server, with hot reload (the first start is MUCH slower)
 *
 * WHY THE DEFAULT IS A BUILD AND NOT THE DEV SERVER: the dev server hands the browser every module
 * one by one (the 4,500 translation files included) and the first start measured 12 minutes on a
 * Windows machine; the build is one minute and the result is a handful of files.
 * Every build ends by checking it DOES carry the demo markers (`check-no-demo.mjs --expect-demo`),
 * so the guard that production carries none of them can never go blind.
 *
 * Usage: `bun run demo [-- --port 4173]`, `bun run demo:build`, `bun run demo:dev`.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveSpa } from './serve-spa.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const mode = ['build', 'dev'].includes(process.argv[2]) ? process.argv[2] : 'serve';
const rest = process.argv
  .slice(['build', 'dev'].includes(process.argv[2]) ? 3 : 2)
  .filter((a) => a !== '--');

/**
 * Runs `bun <args>` in the frontend, inheriting the console, and exits the process on failure.
 *
 * @param {string[]} args Arguments of bun.
 * @param {Record<string, string>} [env] Extra environment, for this child only.
 */
async function bun(args, env = {}) {
  console.log(`[demo] bun ${args.join(' ')}`);
  const child = Bun.spawn([process.execPath, ...args], {
    cwd: root,
    stdio: ['inherit', 'inherit', 'inherit'],
    env: { ...process.env, ...env },
  });
  const code = await child.exited;
  if (code !== 0) {
    console.error(`[demo] bun ${args.join(' ')} failed with exit code ${code}`);
    process.exit(code);
  }
}

if (!existsSync(join(root, 'node_modules'))) {
  console.error('[demo] no node_modules: run `bun install` in frontend/ first');
  process.exit(1);
}
if (!existsSync(join(root, 'src/lib/proto/canari.js'))) {
  console.log('[demo] generating the protobuf module (no Rust needed)');
  await bun(['run', 'proto:gen']);
}
// The vite plugin compiles the translations itself (and skips the work when nothing changed): a
// second compile here would only invalidate its cache.

const demoEnv = { CANARI_DEMO: '1' };
if (mode === 'dev') {
  console.log('[demo] fictional data, no network: open the address below');
  await bun(['run', 'vite', 'dev', ...rest], demoEnv);
} else {
  await bun(['run', 'vite', 'build'], demoEnv);
  await bun(['scripts/check-no-demo.mjs', 'build', '--expect-demo']);
  if (mode === 'serve') {
    const at = rest.indexOf('--port');
    const server = serveSpa(join(root, 'build'), at > -1 ? Number(rest[at + 1]) : 4173);
    console.log(`[demo] fictional data, no network: open http://127.0.0.1:${server.port}`);
  }
}
