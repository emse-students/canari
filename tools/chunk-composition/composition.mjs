#!/usr/bin/env bun
/**
 * What is in a built chunk, by source size - the measurement behind the "shared app chunk" entry
 * of docs/wiki/build-warnings.md (#chunk-size), as a command instead of a one-off.
 *
 *   cd frontend && bunx vite build --sourcemap     # any sourcemapped build
 *   bun tools/chunk-composition/composition.mjs frontend/.svelte-kit/output/client --top 12
 *   bun tools/chunk-composition/composition.mjs <dir> --limit 1180   # exit 1 over the limit
 *
 * Deterministic: the sizes come from the maps' `sourcesContent` (the source bytes each module
 * contributes) and the chunk files' own byte size; nothing is timed. `--limit` is in kB (1000 B,
 * the unit Vite prints) and fails when a chunk of the directory exceeds it.
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/** Directory of a source path used as its group: `src/lib/utils/chat/x.ts` -> `utils/chat`. */
export function groupOf(source) {
  const clean = source.replace(/\\/g, '/').replace(/^(\.\.\/)+/, '');
  const m = clean.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
  if (m) return `node_modules/${m[1]}`;
  const lib = clean.match(/src\/lib\/(.+)$/);
  const rel = lib ? lib[1] : clean;
  const parts = rel.split('/');
  if (parts.length === 1) return parts[0];
  return parts.length > 2 && parts[0] === 'utils' ? parts.slice(0, 2).join('/') : parts[0];
}

/**
 * Source bytes per group for one parsed sourcemap, largest first.
 * @param {{sources?: string[], sourcesContent?: (string|null)[]}} map
 * @returns {{group: string, bytes: number}[]}
 */
export function compose(map) {
  const totals = new Map();
  const sources = map.sources ?? [];
  const contents = map.sourcesContent ?? [];
  sources.forEach((src, i) => {
    const bytes = Buffer.byteLength(contents[i] ?? '', 'utf8');
    if (bytes === 0) return;
    const g = groupOf(src);
    totals.set(g, (totals.get(g) ?? 0) + bytes);
  });
  return [...totals].map(([group, bytes]) => ({ group, bytes })).sort((a, b) => b.bytes - a.bytes);
}

/** Every `*.js` chunk of a directory tree with its byte size and its composition, largest first. */
export function measureDir(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.js')) {
        const mapPath = `${p}.map`;
        out.push({
          file: p,
          bytes: statSync(p).size,
          composition: existsSync(mapPath)
            ? compose(JSON.parse(readFileSync(mapPath, 'utf8')))
            : null,
        });
      }
    }
  };
  walk(dir);
  return out.sort((a, b) => b.bytes - a.bytes);
}

/** The chunks over a limit in kB (1000 bytes), the unit Vite prints. */
export function overLimit(chunks, limitKb) {
  return chunks.filter((c) => c.bytes / 1000 > limitKb);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (n, d) => (args.includes(n) ? Number(args[args.indexOf(n) + 1]) : d);
  const dir = args.find((a) => !a.startsWith('--') && !/^\d+$/.test(a));
  if (!dir || !existsSync(dir)) {
    console.error('usage: composition.mjs <built-client-dir> [--top N] [--limit kB]');
    process.exit(2);
  }
  const top = flag('--top', 10);
  const limit = flag('--limit', 0);
  const chunks = measureDir(dir);
  for (const c of chunks.slice(0, 3)) {
    console.log(`${(c.bytes / 1000).toFixed(2)} kB  ${c.file}`);
    if (!c.composition) console.log('  (no sourcemap: build with --sourcemap)');
    for (const g of (c.composition ?? []).slice(0, top)) {
      console.log(`  ${(g.bytes / 1000).toFixed(1).padStart(8)} kB source  ${g.group}`);
    }
  }
  if (limit) {
    const bad = overLimit(chunks, limit);
    for (const c of bad)
      console.error(`OVER ${limit} kB: ${(c.bytes / 1000).toFixed(2)} kB ${c.file}`);
    process.exit(bad.length ? 1 : 0);
  }
}
