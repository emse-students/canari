/**
 * THE BUILD NAME REACHES A SHARED WORKER'S CHUNK, AND TWO BUILDS ARE TWO WORKERS - proved by
 * bundling, not by reading the config (docs/wiki/frontend/mls-shared-worker.md, the gate of slice 3).
 *
 * The browser-wide MLS worker learns its own build from `import.meta.env.VITE_WEB_BUILD`, a `define`
 * in `vite.config.js`, and a `SharedWorker`'s identity is its URL: if Vite stopped applying `define`
 * to `?sharedworker` bundles, every worker would refuse `not-hostable`, and two builds would share
 * one worker script - loud only after shipping. So a fixture page importing a `?sharedworker` is
 * built with Vite itself, twice, under two build names, and the emitted worker chunks are read.
 * `scripts/check-shared-worker-build.mjs` checks the same on the app's real build.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { build } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';

const root = mkdtempSync(join(tmpdir(), 'canari-worker-define-'));
writeFileSync(
  join(root, 'page.js'),
  "import Worker from './host.js?sharedworker';\nexport const start = () => new Worker({ name: 'x' });\n"
);
writeFileSync(join(root, 'host.js'), 'globalThis.hostBuild = import.meta.env.VITE_WEB_BUILD;\n');

/** Builds the fixture under `name`; returns the worker chunk's file name and text. */
async function buildWith(name: string): Promise<{ file: string; text: string }> {
  const outDir = join(root, `out-${name}`);
  await build({
    configFile: false,
    root,
    logLevel: 'silent',
    define: { 'import.meta.env.VITE_WEB_BUILD': JSON.stringify(name) },
    build: {
      outDir,
      emptyOutDir: true,
      minify: false,
      rollupOptions: { input: join(root, 'page.js'), preserveEntrySignatures: 'strict' },
    },
  });
  const files = readdirSync(join(outDir, 'assets')).filter((f) => f.startsWith('host'));
  expect(files, `the worker chunk of build ${name}`).toHaveLength(1);
  return { file: files[0], text: readFileSync(join(outDir, 'assets', files[0]), 'utf8') };
}

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('the web build name in a shared worker bundle', () => {
  it('is compiled into the ?sharedworker chunk, and two names emit two worker files', async () => {
    const first = await buildWith('1796570000000-aaaaaaaaa');
    const second = await buildWith('1796570000001-bbbbbbbbb');
    expect(first.text).toContain('1796570000000-aaaaaaaaa');
    expect(first.text).not.toContain('VITE_WEB_BUILD');
    expect(second.text).toContain('1796570000001-bbbbbbbbb');
    expect(first.file).not.toBe(second.file);
  }, 120_000);
});
