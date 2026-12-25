#!/usr/bin/env bun
/**
 * DOES THE macOS SWEEP RERUN EXACTLY THE JOBS GITHUB NEVER STARTED, AND NOTHING ELSE?
 *
 * Fixtures are the jobs-API shapes of run 51616154274 (the never-acquired release job) and of the
 * ways a job can look similar without being it. No network.
 *
 * Usage: bun .github/scripts/tests/macos-never-started-rerun.test.mjs
 */
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, releaseCurrency, MAX_ATTEMPTS } from '../macos-never-started-rerun.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
let failures = 0;
const check = (cond, msg) => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failures += 1;
};

const run = (o = {}) => ({ id: 1, status: 'completed', conclusion: 'failure', run_attempt: 1, ...o });
const job = (o = {}) => ({
  id: 10,
  name: 'App Store / Build iOS IPA',
  conclusion: 'cancelled',
  runner_name: '',
  runner_id: 0,
  steps: [],
  ...o,
});
const n = (r, jobs, ctx = {}) => decide(r, jobs, ctx).rerun.length;
const rel = { workflow: 'release.yml', currency: 'current' };

console.log('the signature is rerun:');
check(n(run(), [job()], rel) === 1, 'a never-acquired release iOS job is rerun');
check(n(run(), [job({ name: 'Compile iOS app', runner_name: null, runner_id: null })]) === 1, 'a never-acquired PR compile (null runner) is rerun');
check(n(run({ run_attempt: MAX_ATTEMPTS - 1 }), [job()], rel) === 1, 'the last allowed attempt still reruns');

console.log('everything else stays a real failure:');
check(n(run(), [job({ steps: [{ name: 'Set up job' }] })]) === 0, 'a job that started (steps > 0) is not rerun');
check(n(run(), [job({ runner_name: 'GitHub Actions 7', runner_id: 7 })]) === 0, 'a job cancelled WITH a runner is not rerun');
check(n(run(), [job({ conclusion: 'failure' })]) === 0, 'a failed job is not rerun');
check(n(run({ conclusion: 'cancelled' }), [job()]) === 0, 'a run cancelled by a human or a concurrency group is not rerun');
check(n(run({ status: 'in_progress', conclusion: null }), [job()]) === 0, 'a run still in progress is not rerun');
check(n(run(), [job({ name: 'Test Rust' })]) === 0, 'a non-iOS job with the same signature is not rerun');

console.log('a release is rerun only while it is the newest of its kind (a job rerun skips preflight):');
const tags = ['v1.12.2', 'v1.12.3-alpha.4', 'v1.12.3-alpha.5', 'v1.12.3', 'v1.12.4-alpha.1'];
const cur = (t) => releaseCurrency(t, tags).split(' ')[0];
check(cur('v1.12.3-alpha.4') !== 'current', `a superseded pre-release is not current (${releaseCurrency('v1.12.3-alpha.4', tags)})`);
check(cur('v1.12.3') !== 'current', `a superseded stable is not current (${releaseCurrency('v1.12.3', tags)})`);
check(cur('v1.12.4-alpha.1') === 'current', 'the newest release is current');
check(n(run(), [job()], { workflow: 'release.yml', currency: releaseCurrency('v1.12.3', tags) }) === 0, 'a superseded stable is not rerun (no production redeploy at an old version)');
check(n(run(), [job()], { workflow: 'release.yml', currency: releaseCurrency('v1.12.3-alpha.4', tags) }) === 0, 'a superseded pre-release is not rerun');
check(n(run(), [job()], { workflow: 'release.yml', currency: releaseCurrency('v1.12.4-alpha.1', tags) }) === 1, 'the newest release is rerun');
check(n(run(), [job()], { workflow: 'release.yml' }) === 0, 'an unknown currency is not permission');

console.log('a pull-request run is rerun only while it is worth a Mac, and only for the iOS job:');
check(n(run(), [job({ name: 'Compile iOS app' })], { stale: 'pull request #1 is closed' }) === 0, 'a closed or moved-on pull request is not rerun');
check(n(run(), [job({ name: 'Compile iOS app' })], { ageHours: 49 }) === 0, 'a run older than the age bound is not rerun');
check(n(run(), [job({ name: 'Compile iOS app' })], { ageHours: 47 }) === 1, 'a run inside the age bound is');
check(n(run(), [job({ name: 'Compile iOS app' }), job({ id: 2, name: 'Test Rust', conclusion: 'failure' })]) === 0, 'another real failure: not rerun (CI passed fails anyway)');
check(n(run(), [job({ name: 'Compile iOS app' }), job({ id: 3, name: 'CI passed', conclusion: 'failure', runner_name: 'r', steps: [{}] })]) === 1, 'the CI passed aggregate failing is the consequence, not a second failure');
check(n(run({ conclusion: 'failure' }), [job()], { workflow: 'release.yml', currency: 'current', ageHours: 60 }) === 0, 'age bound applies to releases too');

console.log('the cap is the run attempt:');
check(n(run({ run_attempt: MAX_ATTEMPTS }), [job()], rel) === 0, `attempt ${MAX_ATTEMPTS} is final: no rerun`);
check(n(run({ run_attempt: 7 }), [job()], rel) === 0, 'beyond the cap: no rerun');
check(n(run(), [job(), job({ id: 11, name: 'Compile iOS app' }), job({ id: 12, name: 'Test Rust' })]) === 2, 'only the iOS jobs of a mixed run');

console.log('the sweep is wired in scheduled.yml, with write on actions only:');
const sched = readFileSync(resolve(root, '.github/workflows/scheduled.yml'), 'utf8');
const start = sched.indexOf('\n  macos-rerun:\n');
const rest = start === -1 ? '' : sched.slice(start + 1);
const nxt = rest.slice(1).search(/\n  [a-z0-9-]+:\n/);
const block = nxt === -1 ? rest : rest.slice(0, nxt + 1);
check(start !== -1, 'scheduled.yml has the `macos-rerun` job');
check(/actions: write/.test(block) && /contents: read/.test(block), 'it holds actions: write and contents: read');
check(/macos-never-started-rerun\.mjs/.test(block), 'it runs the script this test covers');
check(/options: \[[^\]]*macos-rerun/.test(sched), 'it is a dispatch option');

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
