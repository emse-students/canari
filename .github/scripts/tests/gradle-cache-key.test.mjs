#!/usr/bin/env bun
/**
 * DOES THE ANDROID GRADLE CACHE KEY NAME EVERY FILE THAT DECLARES A DEPENDENCY?
 *
 * `.github/actions/gradle-app-cache` is the one place the key of `~/.gradle` is written (CI saves it
 * from main, the release restores it). A key that leaves a dependency-declaring file out HITS a cache
 * that lacks what that file added, and the build then downloads it from Maven Central and meets a 429:
 * a plugin's `build.gradle.kts` was not in the key, activity-ktx pulled kotlinx-coroutines 1.7.3 into
 * the gallery plugin, and every pull request failed on it. Asserted here, against the tracked files:
 *
 * - every tracked Gradle build file of the Android app and of its plugins matches one hashFiles glob
 *   (`android-tests/` has its own cache and key in `test-android`);
 * - both workflows take the cache from the shared action and write no `gradle-app-` key of their own,
 *   and only the release asks for the read-only mode.
 *
 * Usage: bun .github/scripts/tests/gradle-cache-key.test.mjs   (no network; needs git)
 */
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');
let failures = 0;
const ok = (m) => console.log(`  ok   ${m}`);
const bad = (m) => {
  console.log(`  FAIL ${m}`);
  failures += 1;
};

const action = read('.github/actions/gradle-app-cache/action.yml');
const hash = /hashFiles\(([^)]*)\)/.exec(action)?.[1];
if (!hash) {
  bad('the shared action has no hashFiles(...) key');
  process.exit(1);
}
const globs = [...hash.matchAll(/'([^']+)'/g)].map((m) => m[1]);

/** `**` crosses directories, `*` does not; the Actions glob subset the key uses. */
const toRegExp = (glob) =>
  new RegExp(
    '^' +
      glob
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*\//g, '\u0001')
        .replace(/\*\*/g, '\u0002')
        .replace(/\*/g, '[^/]*')
        .replace(/\u0001/g, '(?:.*/)?')
        .replace(/\u0002/g, '.*') +
      '$'
  );
const regexps = globs.map(toRegExp);

const tracked = spawnSync('git', ['ls-files', 'frontend/src-tauri'], { cwd: root, encoding: 'utf8' })
  .stdout.split('\n')
  .filter(Boolean);
const gradleFiles = tracked.filter(
  (f) => /(^|\/)[^/]*\.gradle(\.kts)?$/.test(f) && !f.startsWith('frontend/src-tauri/android-tests/')
);
if (gradleFiles.length < 8) bad(`only ${gradleFiles.length} Gradle files found: the scan is broken`);
for (const f of gradleFiles) {
  if (regexps.some((r) => r.test(f))) ok(`${f} is in the key`);
  else bad(`${f} declares Gradle inputs and is NOT in the key of gradle-app-cache`);
}

const ci = read('.github/workflows/ci.yml');
const android = read('.github/workflows/android.yml');
for (const [name, text] of [['ci.yml', ci], ['android.yml', android]]) {
  if (/key: gradle-app-/.test(text)) bad(`${name} writes its own gradle-app- key`);
  else if (!text.includes('uses: ./.github/actions/gradle-app-cache')) bad(`${name} does not use the shared cache action`);
  else ok(`${name} takes the Gradle cache from the shared action`);
}
if (/gradle-app-cache\n\s+with:\n\s+save: 'false'/.test(android)) ok('the release restores read-only');
else bad('android.yml does not ask for the read-only mode: a release would save a cache no later release reads');
if (/gradle-app-cache\n\s+with:/.test(ci)) bad('ci.yml passes inputs to the cache action: it must save (the default)');
else ok('CI saves (the default mode)');

console.log('');
if (failures > 0) {
  console.error(`FAIL: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log('OK: the Gradle cache key covers every dependency-declaring file.');
