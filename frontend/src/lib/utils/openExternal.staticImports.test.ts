/**
 * `openExternal` is imported statically by most of the app, so a DYNAMIC import of it elsewhere
 * cannot split it into its own chunk: Rollup prints INEFFECTIVE_DYNAMIC_IMPORT at every build, a
 * line nobody learns to read. Every importer is static; a module that only needs
 * `isTauriRuntime` takes it from `tauriRuntime` (a leaf), never through `openExternal`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'paraglide' ? [] : sources(p);
    return /\.(ts|svelte)$/.test(name) && !name.endsWith('.test.ts') ? [p] : [];
  });
}

describe('openExternal importers', () => {
  it('never load it with a dynamic import()', () => {
    const offenders = sources(src).filter((f) =>
      /\bimport\(\s*['"](?:\$lib\/utils\/openExternal|\.\/openExternal)['"]\s*\)/.test(
        readFileSync(f, 'utf8')
      )
    );
    expect(offenders).toEqual([]);
  });
});
