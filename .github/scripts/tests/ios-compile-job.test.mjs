#!/usr/bin/env bun
/**
 * IS THE iOS COMPILE REALLY A GATE, AND DOES IT SKIP FOR THE RIGHT PATHS?
 *
 * `compile-ios-app` exists so a Swift error fails a pull request instead of a release cut. Four ways
 * it stops being that, none of which any run would show:
 *
 * - it is missing from `ci-passed.needs` (`ci-passed-gate.test.mjs` derives that list too; this
 *   names the job so the failure says WHICH gate vanished);
 * - it loses its `run-ios-app` condition and burns a macOS runner on every pull request - or is
 *   gated on an output `changes` never writes and never runs at all;
 * - it grows a secret or a write permission, which a Dependabot or fork pull request does not get;
 * - the path filter drifts: a Swift file stops triggering it, or a Rust-only change starts to.
 *
 * The filter is LIFTED out of `ci.yml` and applied to sample paths, never copied here.
 *
 * Usage: bun .github/scripts/tests/ios-compile-job.test.mjs   (no arguments, no network)
 */
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const ci = readFileSync(resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8');
const iosYml = readFileSync(resolve(repoRoot, '.github/workflows/ios.yml'), 'utf8');

let failures = 0;
const ok = (m) => console.log(`  ok   ${m}`);
const bad = (m) => {
  console.log(`  FAIL ${m}`);
  failures += 1;
};
const check = (cond, good, evil) => (cond ? ok(good) : bad(evil));

const jobs = ci.slice(ci.indexOf('\njobs:\n'));
const start = jobs.indexOf('\n  compile-ios-app:\n');
if (start === -1) {
  bad('ci.yml has no `compile-ios-app` job');
  process.exit(1);
}
const rest = jobs.slice(start + 1);
const next = rest.slice(1).search(/\n  [a-z0-9-]+:\n/);
const job = next === -1 ? rest : rest.slice(0, next + 1);
// Comments may mention secrets; the claim is about what the job READS.
const code = job
  .split('\n')
  .filter((l) => !/^\s*#/.test(l))
  .join('\n');

console.log('the job is a gate, behind the right switch, with nothing a pull request lacks:');
// THE SAME TOOLCHAIN AS THE RELEASE: a pull request that compiles on another Xcode than `ios.yml`
// archives with proves nothing about the build that ships (the iOS 27 SDK pin, ITMS-90725).
const runner = (y) => (y.match(/^\s+runs-on: (\S+)/m) || [])[1];
const xcodePin = (y) => (y.match(/xcode-version: '([^']+)'/) || [])[1];
check(
  runner(code) !== undefined && runner(code) === runner(iosYml),
  `runs on ${runner(code)}, the runner ios.yml archives on`,
  `runs on ${runner(code)} while ios.yml archives on ${runner(iosYml)}`,
);
check(
  xcodePin(code) !== undefined && xcodePin(code) === xcodePin(iosYml),
  `pins Xcode ${xcodePin(code)}, as ios.yml does`,
  `pins Xcode ${xcodePin(code)} while ios.yml pins ${xcodePin(iosYml)}`,
);
// THE RUST CACHE NAMES THE XCODE MAJOR: a tree built under another toolchain carries its link
// search paths and its host dylibs, and a restore from `macos-15` hid the first Xcode 27 failure.
const pinMajor = (xcodePin(code) || '').replace(/^\D*/, '').split('.')[0];
const rustCacheKey = (code.match(/Swatinem\/rust-cache@[\s\S]*?\n\s+key: (\S+)/) || [])[1];
// A BOUNDARY, so `xcode-270` cannot pass for 27.
check(
  pinMajor !== '' &&
    rustCacheKey !== undefined &&
    new RegExp(`(^|[^0-9a-z])xcode-${pinMajor}(?![0-9])`).test(rustCacheKey),
  `the rust-cache key ${rustCacheKey} names Xcode ${pinMajor}`,
  `the rust-cache key ${rustCacheKey} does not name the pinned Xcode major (${pinMajor})`,
);

// THE MLS WASM BUILD RUNS ON THE SAME RUNNER, AND BOTH OF ITS CACHES NAME THE XCODE MAJOR: the
// built-artefact key, and the Rust target cache `setup-rust-toolchain` restores on a miss (run
// 44278923984 restored `frontend/mls-wasm/target` under a key that named no Xcode). The tag is
// DERIVED from `xcodebuild -version`, never typed, so it follows the pin.
const wasmAction = readFileSync(resolve(repoRoot, '.github/actions/build-mls-wasm/action.yml'), 'utf8');
const wasmCode = wasmAction
  .split('\n')
  .filter((l) => !/^\s*#/.test(l))
  .join('\n');
check(
  /id: host[\s\S]*?xcodebuild -version/.test(wasmCode),
  'build-mls-wasm derives its host tag from xcodebuild -version',
  'build-mls-wasm does not derive its host tag from the selected Xcode',
);
check(
  /key: mls-wasm-[^\n]*\$\{\{ steps\.host\.outputs\.tag \}\}/.test(wasmCode),
  'the WASM artefact cache key carries the host tag',
  'the WASM artefact cache key names no Xcode - another image restores it',
);
const setupRust = (wasmCode.match(/uses: actions-rust-lang\/setup-rust-toolchain@[\s\S]*?(?=\n    - |\n*$)/) || [''])[0];
check(
  /\n\s+cache: false\b/.test(setupRust) || /\n\s+cache-key: \$\{\{ steps\.host\.outputs\.xcode \}\}/.test(setupRust),
  'the Rust target cache of the WASM build carries the host tag',
  'the Rust target cache of the WASM build names no Xcode - its host dylibs cross images',
);
check(
  /if: \$\{\{ needs\.changes\.outputs\.run-ios-app == 'true' \}\}/.test(code),
  'gated on `run-ios-app`',
  'is not gated on `run-ios-app` - a macOS runner on every pull request',
);
check(
  /run-ios-app: \$\{\{ steps\.matrix\.outputs\.ios_app \}\}/.test(ci),
  '`changes` forwards `ios_app` as `run-ios-app`',
  '`changes` never declares `run-ios-app`, so the job can never run',
);
check(!/secrets\./.test(code), 'reads no secret', 'reads a secret - a Dependabot run has none');
check(
  /permissions:\s*\n\s+contents: read/.test(code) && !/contents: write/.test(code),
  'holds contents: read only',
  'holds more than contents: read',
);
check(
  /CI passed[\s\S]*needs:\s*\[[^\]]*\bcompile-ios-app\b/.test(ci.slice(ci.indexOf('\n  ci-passed:\n'))),
  '`CI passed` needs it',
  '`CI passed` does not need `compile-ios-app` - a Swift error would merge',
);
check(
  /bash \.github\/scripts\/ios-app-compile\.sh/.test(code),
  'runs ios-app-compile.sh',
  'does not run ios-app-compile.sh',
);
check(
  /bash \.github\/scripts\/ios-libapp\.sh/.test(iosYml),
  'ios.yml shares the static-library script',
  'ios.yml no longer calls ios-libapp.sh - the two builds can drift',
);
check(
  !/xcodebuild archive/.test(readFileSync(resolve(repoRoot, '.github/scripts/ios-app-compile.sh'), 'utf8').replace(/^\s*#.*$/gm, '')),
  'compile script never archives',
  'compile script archives - it is meant to be compile-only',
);

console.log('the path filter:');
// The filter lives in ci-scopes.sh since 2026-11-15, shared with the local pre-push run.
const scopes = readFileSync(resolve(repoRoot, '.github/scripts/ci-scopes.sh'), 'utf8');
const m = scopes.match(/# -- iOS app compile --[\s\S]*?if ([\s\S]*?); then\n\s+echo "ios_app=true"/);
if (!m) {
  bad('cannot find the ios_app filter in ci-scopes.sh');
  process.exit(1);
}
const patterns = [...m[1].matchAll(/has '([^']+)'/g)].map((x) => new RegExp(x[1]));
const hit = (p) => patterns.some((r) => r.test(p));
for (const p of [
  'frontend/src-tauri/gen/apple/canari_Share/ShareRules.swift',
  'frontend/src-tauri/gen/apple/canari.xcodeproj/project.pbxproj',
  'frontend/src-tauri/patches/tauri-plugin-keystore/ios/Sources/KeystorePlugin.swift',
  'frontend/src-tauri/plugins/some-plugin/ios/Package.swift',
  'frontend/src-tauri/src/bridge/thing.mm',
  '.github/scripts/ios-app-compile.sh',
  'frontend/src-tauri/Cargo.toml',
  'frontend/src-tauri/build.rs',
  'frontend/src-tauri/tauri.conf.json',
  'frontend/src-tauri/tauri.ios.conf.json',
]) {
  check(hit(p), `triggers on ${p}`, `does NOT trigger on ${p}`);
}
for (const p of [
  'frontend/src-tauri/Cargo.lock',
  'frontend/src-tauri/tauri.local.conf.json',
  'frontend/src-tauri/gen/android/app/build.gradle.kts',
  'frontend/src/lib/mobile/ios.ts',
  'apps/core-service/src/main.ts',
  'docs/wiki/cicd.md',
]) {
  check(!hit(p), `skips on ${p}`, `triggers on ${p} - a macOS runner for nothing Apple`);
}

console.log('the iOS-only Rust rule (owner, 2026-12-20), run against a scratch repository:');
{
  const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { spawnSync } = await import('node:child_process');
  const repo = mkdtempSync(resolve(tmpdir(), 'ios-scope-'));
  const git = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@example.org');
  git('config', 'user.name', 't');
  git('config', 'commit.gpgsign', 'false');
  const src = resolve(repo, 'frontend/src-tauri/src');
  mkdirSync(src, { recursive: true });
  mkdirSync(resolve(repo, '.github/workflows'), { recursive: true });
  writeFileSync(resolve(repo, '.github/workflows/ci.yml'), 'name: ci\n');
  writeFileSync(resolve(src, 'gone.rs'), '#[cfg(target_os = "ios")]\nfn a() {}\n');
  writeFileSync(resolve(src, 'plain.rs'), 'fn a() {}\n');
  writeFileSync(resolve(src, 'ios.rs'), 'fn a() {}\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD').stdout.trim();
  const scope = (name) => {
    const r = spawnSync('bash', [resolve(repoRoot, '.github/scripts/ci-scopes.sh'), base, 'HEAD'], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, CI_WORKFLOW: '.github/workflows/ci.yml' },
    });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  // 1. an .rs file with a target_os = "ios" block triggers the job
  writeFileSync(resolve(src, 'ios.rs'), 'fn a() {}\n#[cfg(target_os = "ios")]\nfn b() {}\n');
  git('commit', '-qam', 'ios block');
  let r = scope();
  check(r.status === 0 && /ios_app=true/.test(r.out), 'an .rs file with a target_os = "ios" block triggers', `does not trigger on an iOS-only Rust file: ${r.err}`);
  // 1b. the same without spaces around the equals sign
  writeFileSync(resolve(src, 'ios.rs'), '#[cfg(target_os="ios")]\nfn b() {}\n');
  git('commit', '-qam', 'ios block, tight');
  r = scope();
  check(r.status === 0 && /ios_app=true/.test(r.out), 'target_os="ios" without spaces triggers', `does not trigger on the tight spelling: ${r.err}`);
  // 2. an .rs file without one does not
  git('reset', '-q', '--hard', base);
  writeFileSync(resolve(src, 'plain.rs'), 'fn a() {}\nfn c() {}\n');
  git('commit', '-qam', 'plain');
  r = scope();
  check(r.status === 0 && /ios_app=false/.test(r.out), 'an .rs file without one does not trigger', `triggers on ordinary Rust: ${r.out}`);
  // 3. a deleted .rs file does not crash the scope (and decides nothing)
  git('reset', '-q', '--hard', base);
  git('rm', '-q', 'frontend/src-tauri/src/gone.rs');
  git('commit', '-qm', 'delete');
  r = scope();
  check(r.status === 0 && /ios_app=false/.test(r.out), 'a deleted .rs file does not crash the scope', `the scope failed on a deleted file: status ${r.status} ${r.err}`);
  rmSync(repo, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall ok');
