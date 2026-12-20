#!/usr/bin/env bun
/**
 * Compares two directories of shots pixel for pixel - NO tolerance: a flaky pixel is fixed where it
 * comes from (`session.mjs`), not forgiven here. Writes `<out>/report.json`:
 * `{ differing: [name...], identical: n, missing: [name...] }` and copies the differing before/after
 * pictures to `<out>/before/` and `<out>/after/`.
 *
 * `bun tools/demo-screenshots/compare.mjs --before shots/before --after shots/after --out visual`
 */
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
// sharp is the frontend's own dependency (pinned by its lockfile): no new package for the tool.
const { default: sharp } = await import(resolve(import.meta.dir, '../../frontend/node_modules/sharp'));

/** Raw RGBA pixels and size of a PNG. */
async function pixels(file) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Whether two PNG files show exactly the same pixels. */
export async function samePixels(a, b) {
  const [x, y] = await Promise.all([pixels(a), pixels(b)]);
  return x.width === y.width && x.height === y.height && x.data.equals(y.data);
}

/** Compares every PNG of `before` with its namesake in `after`. */
export async function compareDirs(before, after) {
  const names = (d) => new Set(readdirSync(d).filter((n) => n.endsWith('.png')));
  const b = names(before);
  const a = names(after);
  const differing = [];
  const missing = [];
  let identical = 0;
  for (const n of [...new Set([...b, ...a])].sort()) {
    if (!b.has(n) || !a.has(n)) {
      missing.push(n);
      console.log(`demo-shots: ${n} exists on one side only`);
    } else if (await samePixels(join(before, n), join(after, n))) identical += 1;
    else {
      differing.push(n);
      console.log(`demo-shots: ${n} differs`);
    }
  }
  return { differing, identical, missing };
}

if (import.meta.main) {
  const arg = (name) => resolve(process.argv[process.argv.indexOf(`--${name}`) + 1]);
  const before = arg('before');
  const after = arg('after');
  const out = arg('out');
  const report = await compareDirs(before, after);
  for (const side of ['before', 'after']) mkdirSync(join(out, side), { recursive: true });
  for (const n of [...report.differing, ...report.missing]) {
    for (const [side, dir] of [['before', before], ['after', after]]) {
      try {
        copyFileSync(join(dir, n), join(out, side, n));
      } catch {
        // The picture of the side that has none is simply absent: the comment says so.
      }
    }
  }
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`demo-shots: ${report.differing.length} differing, ${report.identical} identical, ${report.missing.length} one-sided`);
}
