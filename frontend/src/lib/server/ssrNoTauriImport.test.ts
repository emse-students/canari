import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The SSR image runs the built server with NO node_modules (`Dockerfile.frontend-ssr`), so any
 * module the server entry reaches through STATIC imports must not import `@tauri-apps/*` itself:
 * the bundler may place it in a shared chunk the server evaluates at start, and the server then dies
 * with ERR_MODULE_NOT_FOUND (main CI, 2026-12-27: `hex.ts`). This walks the static import graph of
 * `hooks.server.ts` at PULL REQUEST time; the built-server check in `assert-frontend-build.mjs`
 * only runs on main (and on build-config pull requests). Dynamic `import()` is the allowed door.
 */
const SRC = resolve(__dirname, '../..');
const LIB = join(SRC, 'lib');
const STATIC_IMPORT =
  /(?:^|\n)\s*(?:import|export)\s+(?!type\s)[^'"]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;

/** Resolves a specifier to a source file under src, or null for a package or an asset. */
function resolveSource(spec: string, from: string): string | null {
  let base: string;
  if (spec.startsWith('$lib/')) base = join(LIB, spec.slice(5));
  else if (spec.startsWith('.')) base = resolve(dirname(from), spec);
  else return null;
  for (const c of [base, `${base}.ts`, `${base}.svelte.ts`, join(base, 'index.ts')]) {
    if (/\.(ts)$/.test(c) && existsSync(c) && !c.endsWith('.d.ts')) return c;
  }
  return null;
}

/** Every file reached from `entry` by static imports, with the chain that reached it. */
export function staticGraph(entry: string): Map<string, string | null> {
  const seen = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift()!;
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(STATIC_IMPORT)) {
      const next = resolveSource(m[1] ?? m[2], file);
      if (next && !seen.has(next)) {
        seen.set(next, file);
        queue.push(next);
      }
    }
  }
  return seen;
}

const STATIC_TAURI = /(?:^|\n)\s*(?:import|export)\s+(?!type\s)[^'"]*?from\s*['"]@tauri-apps\//;

/** The files of the graph whose own text imports a Tauri package statically. */
export function tauriImporters(graph: Map<string, string | null>): string[] {
  return [...graph.keys()].filter((f) => STATIC_TAURI.test(readFileSync(f, 'utf8')));
}

function chainOf(graph: Map<string, string | null>, file: string): string {
  const chain: string[] = [];
  for (let f: string | null | undefined = file; f; f = graph.get(f))
    chain.unshift(f.replace(SRC, ''));
  return chain.join(' -> ');
}

describe('the server entry has no static Tauri import in its graph', () => {
  it('hooks.server.ts reaches no module that imports @tauri-apps statically', () => {
    const graph = staticGraph(join(SRC, 'hooks.server.ts'));
    expect(graph.size).toBeGreaterThan(5);
    expect(tauriImporters(graph).map((f) => chainOf(graph, f))).toEqual([]);
  });

  it('tells a static Tauri import from a dynamic one and a type import', () => {
    expect(STATIC_TAURI.test("import { invoke } from '@tauri-apps/api/core';")).toBe(true);
    expect(STATIC_TAURI.test("import type { X } from '@tauri-apps/api/core';")).toBe(false);
    expect(STATIC_TAURI.test("const { invoke } = await import('@tauri-apps/api/core');")).toBe(
      false
    );
  });
});

describe('the server entry stays off the client storage code', () => {
  it('hooks.server.ts reaches neither browserStorage, wasmPrefetch nor hex', () => {
    const reached = [...staticGraph(join(SRC, 'hooks.server.ts')).keys()].map((f) =>
      f.replace(SRC, '').replaceAll('\\', '/')
    );
    for (const banned of [
      '/lib/utils/browserStorage.ts',
      '/lib/mls-client/wasmPrefetch.ts',
      '/lib/utils/hex.ts',
    ]) {
      expect(reached).not.toContain(banned);
    }
  });
});
