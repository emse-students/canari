// Prints (one path per line) every `frontend/src/` file a tool, script, e2e page or build config IMPORTS
// DIRECTLY (relative specifiers; the files those import in turn are NOT followed: see cicd.md). Used by
// arm-auto-merge-app.test.sh (B42): a fork may not have such a file armed, because a tool that imports it
// runs it on a trusted machine, so the list in arm-auto-merge.yml (`fork_tool_imports`) must contain every
// one. Run from the repository root: `bun .github/scripts/tests/fork-tool-imports.mjs`.
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';

const roots = ['tools', '.github/scripts', 'scripts', 'infrastructure', 'frontend/scripts', 'apps', 'frontend/*.js', 'frontend/*.ts', 'frontend/*.mjs', 'frontend/bench'];
const tracked = execSync(`git ls-files ${roots.join(' ')}`, { encoding: 'utf8' })
  .split('\n')
  .filter((f) => /\.(m?js|ts|cjs)$/.test(f) && (!f.startsWith('apps/') || f.includes('/e2e/')));
const direct = /(?:from|import\s*\(|require\s*\()\s*['"]([^'"]*src\/[^'"]+)['"]/g;
const exts = ['', '.ts', '.js', '.svelte', '/index.ts'];

/** Resolve a specifier written in `file` to a tracked-looking path, or null. */
function resolve(file, spec) {
  let p;
  if (spec.startsWith('$lib/')) p = `frontend/src/lib/${spec.slice(5)}`;
  else if (spec.startsWith('.')) p = normalize(join(dirname(file), spec)).replaceAll('\\', '/');
  else return null;
  for (const e of exts) if (existsSync(p + e) && statSync(p + e).isFile()) return p + e;
  return null;
}

const seen = new Set();
for (const f of tracked) {
  const text = readFileSync(f, 'utf8');
  for (const m of text.matchAll(direct)) {
    const p = resolve(f, m[1]);
    if (p && p.startsWith('frontend/src/') && !seen.has(p)) seen.add(p);
  }
}
console.log([...seen].sort().join('\n'));
