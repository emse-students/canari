#!/usr/bin/env bun
/**
 * THE DESKTOP ARM IS A LIBRARY THAT HOLDS NOTHING BACK (2026-12-27). Nothing here can run off GitHub,
 * so this reads the two files for the shape the owner's decisions need:
 *
 * - `desktop.yml` is `workflow_call` (plus a publish:false dispatch), never a trigger of its own, and
 *   not a fifth way into the chain (no `workflow_run`, no `push`);
 * - `release.yml` calls it from the bump's commit, never `main`, with the one scope it writes with;
 * - NO job waits for it: a red desktop leg must never delay production or a store (`serve-prod`,
 *   `shipped` and `notes` name no `desktop`);
 * - it is skipped for a server-only release (no client changed);
 * - macOS alone is optional, and the Windows installer is NSIS (the MSI refuses a pre-release string);
 * - it runs no store step and reads no signing secret: the apps are UNSIGNED by decision.
 *
 * Usage: bun .github/scripts/tests/desktop-arm.test.mjs   (no arguments, no network)
 */
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');
const strip = (t) =>
  t
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');
const desktop = read('.github/workflows/desktop.yml');
const release = read('.github/workflows/release.yml');

let failures = 0;
const check = (cond, good, evil) => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${cond ? good : evil}`);
  if (!cond) failures += 1;
};

/** The text of one top-level job of a workflow, comments removed. */
export function jobBlock(text, name) {
  const jobs = text.slice(text.indexOf('\njobs:\n'));
  const start = jobs.indexOf(`\n  ${name}:\n`);
  if (start === -1) return '';
  const rest = jobs.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z0-9-]+:\n/);
  return strip(next === -1 ? rest : rest.slice(0, next + 1));
}

const code = strip(desktop);
console.log('desktop.yml is a library with no door of its own:');
check(/^  workflow_call:/m.test(code), 'it is callable', 'it is not workflow_call, so release.yml cannot use it');
check(!/^  (workflow_run|push|pull_request|schedule|release):/m.test(code), 'it has no trigger of its own', 'it grew a trigger: a fifth way into the chain');
check(
  /publish:\n\s+description: [^\n]+\n\s+required: false\n\s+default: false/.test(code),
  'its hand dispatch defaults publish to false',
  'its hand dispatch does not default publish to false: a compile check would attach to a release',
);
check(
  /if: inputs\.publish && github\.event_name == 'release'/.test(code),
  'attaching to the release is gated on publish',
  'the release upload is not gated on publish',
);
check(!/uses: .*(upload-google-play|testflight)|altool|submit\.mjs/.test(code), 'it reaches no store', 'it reaches a store');
check(!/ANDROID_KEY|APPLE_|CERTIFICATE|SIGNING_IDENTITY|TAURI_SIGNING/.test(code), 'it reads no signing secret (unsigned by decision)', 'it reads a signing secret');
check(!/ref: main$/m.test(code), 'it never checks out main by name', 'it checks out main by name');

console.log('the matrix:');
check(/name: Windows[\s\S]*?bundles: nsis/.test(code), 'Windows builds NSIS only (the MSI refuses 1.12.4-alpha.1)', 'Windows no longer pins NSIS');
check(/name: Linux[\s\S]*?optional: false/.test(code) && /name: Windows[\s\S]*?optional: false/.test(code), 'Linux and Windows are required legs', 'a first-scope leg is optional');
check(/name: macOS[\s\S]*?optional: true/.test(code), 'macOS alone is optional', 'macOS is not optional: it would hold a release it never held');
check(/continue-on-error: \$\{\{ matrix\.optional \}\}/.test(code), 'optional is what continue-on-error reads', 'continue-on-error ignores matrix.optional');
check(!/--bundles all|bundles: all/.test(code), 'no leg builds `all`', 'a leg builds `all`');

console.log('release.yml calls it and nothing waits for it:');
const arm = jobBlock(release, 'desktop');
check(arm !== '', 'release.yml has a desktop job', 'release.yml has no desktop job');
check(/uses: \.\/\.github\/workflows\/desktop\.yml/.test(arm), 'it calls desktop.yml', 'it does not call desktop.yml');
check(/needs: \[preflight, bump\]/.test(arm), 'it needs only the preflight and the bump', 'it waits for more than the preflight and the bump');
check(/sha: \$\{\{ needs\.bump\.outputs\.sha \}\}/.test(arm), 'it builds the bump commit', 'it does not build the bump commit');
check(/contents: write/.test(arm), 'it grants the one scope desktop.yml writes with', 'it lacks contents: write, so the run would fail at startup');
check(/kind != 'server'/.test(arm), 'a server-only release skips it', 'a server-only release would build desktop apps');
for (const job of ['serve-prod', 'serve-dev', 'shipped', 'notes', 'web-hashes', 'android', 'ios']) {
  const b = jobBlock(release, job);
  const needs = (b.match(/^\s+needs: .*$/m) || [''])[0];
  check(b !== '' && !/desktop/.test(needs), `${job} does not wait for desktop`, `${job} waits for desktop (or is gone): a red desktop leg would hold it`);
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall desktop-arm checks passed');
