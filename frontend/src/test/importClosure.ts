import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

function resolveSpec(spec: string, from: string, lib: string): string | null {
  const base = spec.startsWith('$lib/')
    ? join(lib, spec.slice(5))
    : spec.startsWith('.')
      ? resolve(dirname(from), spec)
      : null;
  if (!base) return null;
  for (const ext of ['', '.ts', '.svelte.ts', '.js', '/index.ts']) {
    if (existsSync(base + ext) && /\.(ts|js)$/.test(base + ext)) return base + ext;
  }
  return null;
}

/**
 * Every file reachable from `entry` through STATIC value imports and re-exports (not
 * `import type`), read as TEXT, as paths relative to `lib` with `/` separators. Vitest's module
 * runner resolves cycles and lazy chunks in a friendlier order than the bundle, so the guard of an
 * import-order or import-weight rule is the shape of the closure, not a runtime probe.
 */
export function staticClosure(entry: string, lib: string): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+'([^']+)'/gms)) {
      const dep = resolveSpec(m[1], file, lib);
      if (dep) queue.push(dep);
    }
  }
  return [...seen].map((f) =>
    f
      .slice(lib.length + 1)
      .split(sep)
      .join('/')
  );
}
