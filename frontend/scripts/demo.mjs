#!/usr/bin/env bun
/**
 * `bun run demo` - the interface with FICTIONAL data, on a machine with only bun and git.
 *
 * No Docker, no Rust, no wasm-pack, no server: the demo build (`demo/vitePlugin.js`) replaces the MLS
 * service and the WASM bindings with stand-ins and answers the app's network calls itself
 * (`src/lib/demo/fakeApi.ts`). Real messaging still needs the full install (docs/wiki/development.md).
 *
 * What it does, in order: generates the protobuf module when absent (plain JavaScript, a second),
 * then starts the dev server with `CANARI_DEMO=1` in ITS environment only. `bun run demo:build`
 * writes the same build as static files (`build/`, used by the screenshot job).
 *
 * Usage: `bun run demo [-- --port 1420]`, `bun run demo build`.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const mode = process.argv[2] === 'build' ? 'build' : 'dev';
const rest = process.argv.slice(process.argv[2] === 'build' ? 3 : 2).filter((a) => a !== '--');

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
if (!existsSync(join(root, 'src/lib/paraglide/runtime.js'))) {
  console.log('[demo] compiling the translations');
  await bun(['run', 'paraglide:compile']);
}

const demoEnv = { CANARI_DEMO: '1' };
if (mode === 'build') {
  await bun(['run', 'vite', 'build', ...rest], demoEnv);
} else {
  console.log('[demo] fictional data, no network: open the address below');
  await bun(['run', 'vite', 'dev', ...rest], demoEnv);
}
