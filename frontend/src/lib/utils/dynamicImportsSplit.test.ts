/**
 * A DYNAMIC import only splits a chunk when nothing imports the same module statically. When
 * something does, Rollup keeps the module in the main chunk and prints INEFFECTIVE_DYNAMIC_IMPORT at
 * every build: a line nobody learns to read, and a lazy load that is not lazy
 * (docs/wiki/build-warnings.md). This test reads the sources as TEXT and fails on the same
 * condition, so the warning cannot return.
 *
 * A module that is genuinely lazy (a route-only screen, a heavy engine) has NO static importer; a
 * module that must be reached both ways is a design error, fixed by making every importer static or
 * every importer dynamic, never by silencing the warning.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const lib = join(src, 'lib');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'paraglide' ? [] : sources(p);
    return /\.(ts|svelte)$/.test(name) && !name.endsWith('.test.ts') ? [p] : [];
  });
}

/** The file (or the bare package) a specifier names, or `null` for an asset or an unresolved path. */
function target(spec: string, from: string): string | null {
  if (!spec.startsWith('.') && !spec.startsWith('$lib/')) return spec.startsWith('$') ? null : spec;
  const base = spec.startsWith('$lib/') ? join(lib, spec.slice(5)) : resolve(dirname(from), spec);
  for (const ext of ['', '.ts', '.svelte.ts', '.js', '/index.ts']) {
    const p = base + ext;
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
  return null;
}

/** Strips comments, so a spec quoted in prose is never read as an import. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/**
 * Modules the build flagged (INEFFECTIVE_DYNAMIC_IMPORT) and that were made static. Adding a module
 * here is the way to keep a fixed warning from returning; removing one needs the build to stay quiet.
 * The list is deliberately explicit: a textual "imported both ways" rule over-approximates, because
 * Rollup only warns when the dynamic importer lands in the same chunk as a static one.
 */
const MUST_STAY_STATIC: readonly string[] = [
  'lib/utils/openExternal.ts',
  'lib/reels/chatReelWriter.ts',
  'lib/stores/confirm.svelte.ts',
  'lib/components/reels/ReelViewer.svelte',
  '@tauri-apps/api/core',
];

describe('dynamic imports', () => {
  it('never name a module that was made static to silence INEFFECTIVE_DYNAMIC_IMPORT', () => {
    const offenders: string[] = [];
    for (const file of sources(src)) {
      const text = code(readFileSync(file, 'utf8'));
      // `typeof import('x')` is a type, not a load.
      for (const m of text.matchAll(/(?<!typeof\s)\bimport\(\s*(['"`])([^'"`]+)\1\s*\)/g)) {
        const t = target(m[2], file);
        const rel =
          t && t.startsWith(src)
            ? t
                .slice(src.length + 1)
                .split(sep)
                .join('/')
            : t;
        if (rel && MUST_STAY_STATIC.includes(rel)) {
          offenders.push(
            `${file
              .slice(src.length + 1)
              .split(sep)
              .join('/')} -> ${rel}`
          );
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
