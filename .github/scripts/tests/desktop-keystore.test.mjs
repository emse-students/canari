#!/usr/bin/env bun
/**
 * THE KEY STORE PLUGIN IS REGISTERED ON THE DESKTOP TOO (2027-01-02).
 *
 * The desktop PIN unlock keeps its key in the OS keyring through `tauri-plugin-keystore`'s desktop
 * half, reached from Rust as `app.keystore()`. In 1.12.5 the plugin was registered inside the
 * `#[cfg(mobile)]` builder block only: on Windows the first `app.keystore()` found no managed state,
 * Tauri panicked in a frame that cannot unwind, and the app aborted the moment a PIN was validated.
 * Nothing compiled it away and no test started the app, so this reads the builder chain in
 * `frontend/src-tauri/src/lib.rs`: the registration must exist, and the `let builder` statement that
 * carries it must not sit under `#[cfg(mobile)]` (or any cfg excluding the desktop). The capability
 * `keystore:default` must stay in the default capability, which the desktop window uses.
 *
 * Usage: bun .github/scripts/tests/desktop-keystore.test.mjs   (no arguments, no network)
 */
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');

let failures = 0;
const check = (cond, okMsg, badMsg) => {
  if (cond) console.log(`  ok   ${okMsg}`);
  else {
    failures++;
    console.log(`  FAIL ${badMsg}`);
  }
};

/** The cfg attribute (if any) that governs the `let builder` statement holding `needle`. */
export function governingCfg(source, needle) {
  const lines = source.split('\n').map((l) => l.replace(/\/\/.*$/, ''));
  const at = lines.findIndex((l) => l.includes(needle));
  if (at < 0) return { found: false };
  let start = at;
  while (start > 0 && !/\blet\s+builder\b/.test(lines[start])) start--;
  let prev = start - 1;
  while (prev >= 0 && lines[prev].trim() === '') prev--;
  const attr = prev >= 0 ? lines[prev].trim() : '';
  return { found: true, cfg: /^#\[cfg\(/.test(attr) ? attr : null };
}

/** True when a cfg attribute leaves the plugin out of a desktop build. */
export function excludesDesktop(cfg) {
  if (!cfg) return false;
  return /cfg\(\s*mobile\s*\)/.test(cfg) || /target_os\s*=\s*"(android|ios)"/.test(cfg) && !/not\(/.test(cfg);
}

if (import.meta.main) {
  console.log('desktop key store registration');
  const lib = read('frontend/src-tauri/src/lib.rs');
  const reg = governingCfg(lib, 'tauri_plugin_keystore::init()');
  check(reg.found, 'lib.rs registers tauri_plugin_keystore::init()', 'lib.rs no longer registers tauri_plugin_keystore::init()');
  check(reg.found && !excludesDesktop(reg.cfg), `the registration is not mobile-only (${reg.cfg ?? 'no cfg'})`, `the key store is registered under ${reg.cfg}: the desktop app aborts at the PIN`);
  const cap = JSON.parse(read('frontend/src-tauri/capabilities/default.json'));
  check((cap.permissions ?? []).includes('keystore:default'), 'the default capability grants keystore:default', 'the default capability lost keystore:default');

  // The guard must see the defect it was written for.
  const broken = '    #[cfg(mobile)]\n    let builder = builder\n        .plugin(tauri_plugin_biometric::init())\n        .plugin(tauri_plugin_keystore::init());\n';
  check(excludesDesktop(governingCfg(broken, 'tauri_plugin_keystore::init()').cfg), 'a mobile-only registration is caught', 'the guard misses a mobile-only registration');
  const fine = '    let builder = builder.plugin(tauri_plugin_keystore::init());\n';
  check(!excludesDesktop(governingCfg(fine, 'tauri_plugin_keystore::init()').cfg), 'an unconditional registration passes', 'the guard refuses an unconditional registration');

  if (failures) {
    console.log(`${failures} failure(s)`);
    process.exit(1);
  }
  console.log('all checks passed');
}
