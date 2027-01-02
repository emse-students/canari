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
import { withoutAnyComments } from '$lib/styles/markupSources';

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
  'lib/stores/auth.ts',
  'lib/utils/chat/prepareQueuedChatReel.ts',
  '@tauri-apps/api/core',
];

/**
 * Modules no first screen may pay for (WP-W5). One static import puts the module back in its
 * importer's chunk, and the bundle budget only sees it when a build runs, which a change to
 * `frontend/src` alone does not trigger in CI (`ci-scopes.sh`, `frontend_build`): this is the gate.
 */
const MUST_STAY_LAZY: readonly string[] = [
  'lib/components/reels/ReelViewer.svelte',
  'lib/components/reels/CameraOverlay.svelte',
  'lib/components/shared/PdfViewerModal.svelte',
  'lib/utils/posts/codeHighlight.ts',
];

/** `import x from`, `export ... from` and `import 'x'`; a type-only statement loads nothing. */
const STATIC_IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\bfrom\s*)?(['"])([^'"]+)\1/gm;

/** The lazy modules `text` (a source at `file`) imports statically. */
function staticImportsOfLazy(text: string, file: string): string[] {
  return [...withoutAnyComments(text).matchAll(STATIC_IMPORT)].flatMap((m) => {
    const t = target(m[2], file);
    const rel = t?.startsWith(src)
      ? t
          .slice(src.length + 1)
          .split(sep)
          .join('/')
      : t;
    return rel && MUST_STAY_LAZY.includes(rel) ? [rel] : [];
  });
}

describe('modules loaded on open', () => {
  it('have no static importer', () => {
    const offenders = sources(src).flatMap((file) =>
      staticImportsOfLazy(readFileSync(file, 'utf8'), file).map((rel) => `${file} -> ${rel}`)
    );
    expect(offenders).toEqual([]);
  });

  it('is caught in every static spelling, and a type import is not one', () => {
    const from = join(lib, 'x.ts');
    const path = '$lib/components/reels/ReelViewer.svelte';
    expect(staticImportsOfLazy(`import ReelViewer from '${path}';`, from)).toHaveLength(1);
    expect(staticImportsOfLazy(`import {\n  a,\n} from '${path}';`, from)).toHaveLength(1);
    expect(staticImportsOfLazy(`export { default } from '${path}';`, from)).toHaveLength(1);
    expect(staticImportsOfLazy(`import '${path}';`, from)).toHaveLength(1);
    expect(staticImportsOfLazy(`import type V from '${path}';`, from)).toHaveLength(0);
    expect(staticImportsOfLazy(`const load = () => import('${path}');`, from)).toHaveLength(0);
  });
});

/** The `<LazyOverlay>` blocks of a markup that spread an object onto something they draw. */
function spreadOverlays(text: string): string[] {
  const blocks = withoutAnyComments(text).match(/<LazyOverlay\b[\s\S]*?<\/LazyOverlay>/g) ?? [];
  return blocks.filter((block) => /\{\s*\.\.\./.test(block));
}

describe('the children of an overlay loaded on open', () => {
  it('have their props written out, never spread from an object', () => {
    const files = sources(src).filter((file) => file.endsWith('.svelte'));
    const callers = files.filter((file) => readFileSync(file, 'utf8').includes('</LazyOverlay>'));
    expect(callers.length).toBeGreaterThan(0);
    expect(callers.filter((file) => spreadOverlays(readFileSync(file, 'utf8')).length)).toEqual([]);
  });

  it('is caught when spread', () => {
    const spread = '<LazyOverlay>{#snippet children(C)}<C {...all} />{/snippet}</LazyOverlay>';
    expect(spreadOverlays(spread)).toHaveLength(1);
    expect(spreadOverlays(spread.replace('{...all}', '{all}'))).toHaveLength(0);
  });
});

describe('dynamic imports', () => {
  it('never name a module that was made static to silence INEFFECTIVE_DYNAMIC_IMPORT', () => {
    const offenders: string[] = [];
    for (const file of sources(src)) {
      const text = withoutAnyComments(readFileSync(file, 'utf8'));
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
