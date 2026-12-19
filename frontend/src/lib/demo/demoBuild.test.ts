import { describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { DEMO_ENV, DEMO_SWAPS, DEMO_URL_ENV, isDemoBuild } from '../../../demo/vitePlugin.js';
import { problemsOf } from '../../../scripts/check-no-demo.mjs';
import { DEMO_MARKER } from './marker';

const FRONTEND = join(import.meta.dirname, '..', '..', '..');
const SRC = join(FRONTEND, 'src');
const DEMO_DIR = join(SRC, 'lib', 'demo');

/** Every source file under `dir` that could name the demo, skipping the generated trees. */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['paraglide', 'wasm', 'proto'].includes(entry.name) && dir.endsWith('lib')) continue;
      if (full === DEMO_DIR) continue;
      out.push(...sources(full));
    } else if (/\.(ts|js|svelte)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(full);
  }
  return out;
}

describe('the demo is chosen when the bundle is built, never at runtime', () => {
  it('is on only for the exact build-time value 1', () => {
    expect(isDemoBuild({ [DEMO_ENV]: '1' })).toBe(true);
    for (const v of [undefined, '', '0', 'true', 'yes', '1 ']) {
      expect(isDemoBuild(v === undefined ? {} : { [DEMO_ENV]: v })).toBe(false);
    }
  });

  it('is named by no source file outside the demo folder: no import, no flag, no switch', () => {
    const tells = [/lib\/demo/, /\bCANARI_DEMO\b/, /demoBuild/, /DEMO_MARKER/, /[?&]demo\b/];
    const leaks = sources(SRC).flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      return tells.filter((t) => t.test(text)).map((t) => `${relative(FRONTEND, file)} ${t}`);
    });
    expect(leaks).toEqual([]);
  }, 120_000);

  it('swaps only files that exist in the demo folder', () => {
    for (const [, file] of DEMO_SWAPS) expect(existsSync(join(DEMO_DIR, file))).toBe(true);
  });

  it('is wired into vite.config.js behind isDemoBuild() and nowhere else', () => {
    const config = readFileSync(join(FRONTEND, 'vite.config.js'), 'utf8');
    expect(config).toContain('...(isDemoBuild() ? [demoBuild()] : [])');
    // The plugin list and the worker passes: every use is behind the same guard.
    expect(config.match(/demoBuild\(\)/g)).toHaveLength(2);
    expect(config.match(/isDemoBuild\(\) \? \[demoBuild\(\)\]/g)).toHaveLength(2);
  });
});

describe('check-no-demo reads the emitted output', () => {
  function output(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'no-demo-'));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return dir;
  }

  it('passes a production output with no demo in it', () => {
    expect(problemsOf(output({ '_app/a.js': 'console.log("canari")' }), false)).toEqual([]);
  });

  it('fails a production output that carries the marker', () => {
    const dir = output({ '_app/a.js': `x("${DEMO_MARKER}")` });
    expect(problemsOf(dir, false).join('\n')).toContain('carries the demo');
  });

  it('fails a production output that carries the demo data', () => {
    const dir = output({ '_app/b.js': '{name:"Camille Fictif"}' });
    expect(problemsOf(dir, false)).not.toEqual([]);
  });

  it('fails a demo output that shows none of the tells, so it cannot pass by looking at nothing', () => {
    expect(problemsOf(output({ '_app/a.js': '1' }), true)).not.toEqual([]);
  });

  it('passes a demo output that carries all of them', () => {
    const dir = output({
      '_app/a.js': `"${DEMO_MARKER}" "canari-mls-platform:demo" "Camille Fictif"`,
    });
    expect(problemsOf(dir, true)).toEqual([]);
  });
});

describe('the demo API origin', () => {
  it('is the same string in the build plugin and in the runtime', async () => {
    const plugin = await import('../../../demo/vitePlugin.js');
    const runtime = await import('./origin');
    expect(plugin.DEMO_API_ORIGIN).toBe(runtime.DEMO_API_ORIGIN);
  });

  it('serves a version the app accepts', async () => {
    const { parseServerVersionInfo } = await import('$lib/utils/appVersion');
    const { DEMO_VERSION } = await import('./routes/session');
    expect(parseServerVersionInfo(DEMO_VERSION)?.version).toBe(DEMO_VERSION.version);
  });
});

describe('no real host can be reached from a demo build', () => {
  it('replaces every VITE_*_URL, _ORIGIN and _URI the app reads', () => {
    const named = new Set<string>();
    for (const file of sources(SRC)) {
      if (relative(SRC, file).startsWith('lib/demo')) continue;
      for (const m of readFileSync(file, 'utf8').matchAll(
        /import\.meta\.env\.(VITE_[A-Z_]*(?:URL|ORIGIN|URI))\b/g
      ))
        named.add(m[1]);
    }
    expect([...named].filter((n) => !DEMO_URL_ENV.includes(n))).toEqual([]);
  }, 120_000);
});

describe('the demo dev server', () => {
  it('has no proxy to a local backend: the fixtures answer, a real service must never be reached', () => {
    const config = readFileSync(join(FRONTEND, 'vite.config.js'), 'utf8');
    expect(config).toMatch(/proxy:\s*isDemoBuild\(\)\s*\?\s*undefined/);
  });

  it('swaps the WASM modules in the worker passes too, or a checkout without Rust cannot build', () => {
    const config = readFileSync(join(FRONTEND, 'vite.config.js'), 'utf8');
    expect(config).toMatch(
      /worker:\s*\{\s*plugins:[\s\S]*?isDemoBuild\(\)\s*\?\s*\[demoBuild\(\)\]/
    );
  });
});
