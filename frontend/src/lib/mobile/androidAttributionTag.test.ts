import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * `E AppOps: attributionTag  not declared in manifest of fr.emse.canari` IS THE SYSTEM'S, NOT OURS.
 *
 * The tag is the EMPTY string and the writer is `system_server` around an audio stream start/stop
 * (docs/wiki/frontend/mobile.md, "`AppOps: attributionTag  not declared in manifest` is the system's audio service"; re-read on the 2026-12-25 logcat: each
 * line sits beside an `AAudioStream_requestStart/Stop`). Nothing here can opt out of it. What this
 * pins is the premise of that finding: no Canari Android code and no manifest passes or declares an
 * attribution tag. A day one does, the wiki entry is stale and the manifest must declare it.
 */
const here = dirname(fileURLToPath(import.meta.url));
const ANDROID = resolve(here, '../../../src-tauri');

/** Every Kotlin, Java, manifest and Rust (JNI) file we own under `dir`, build output and vendored code skipped. */
function ownedSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'target' || name === 'build' || name === 'node_modules' || name === '.gradle')
      continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) ownedSources(full, out);
    else if (
      /\.(kt|java|xml|rs)$/.test(name) &&
      /(^|[\\/])android([\\/]|$)|\.rs$/.test(relative(ANDROID, full))
    )
      out.push(full);
  }
  return out;
}

describe('no Android code of ours passes an attribution tag', () => {
  const files = ownedSources(ANDROID);

  it('finds the Android sources it audits', () => {
    expect(files.length).toBeGreaterThan(3);
  });

  it('never creates an attribution context, and declares no <attribution> in a manifest', () => {
    const offenders = files.filter((f) => {
      const src = readFileSync(f, 'utf8');
      return /createAttributionContext|setAttributionTag|withAttributionTag|AttributionSource|<attribution\b/.test(
        src
      );
    });
    expect(offenders).toEqual([]);
  });
});
