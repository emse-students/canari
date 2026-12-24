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
import { decide, MAX_ATTEMPTS } from '../macos-never-started-rerun.mjs';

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
const n = (r, jobs) => decide(r, jobs).rerun.length;

console.log('the signature is rerun:');
check(n(run(), [job()]) === 1, 'a never-acquired release iOS job is rerun');
check(n(run(), [job({ name: 'Compile iOS app', runner_name: null, runner_id: null })]) === 1, 'a never-acquired PR compile (null runner) is rerun');
check(n(run({ run_attempt: MAX_ATTEMPTS - 1 }), [job()]) === 1, 'the last allowed attempt still reruns');

console.log('everything else stays a real failure:');
check(n(run(), [job({ steps: [{ name: 'Set up job' }] })]) === 0, 'a job that started (steps > 0) is not rerun');
check(n(run(), [job({ runner_name: 'GitHub Actions 7', runner_id: 7 })]) === 0, 'a job cancelled WITH a runner is not rerun');
check(n(run(), [job({ conclusion: 'failure' })]) === 0, 'a failed job is not rerun');
check(n(run({ conclusion: 'cancelled' }), [job()]) === 0, 'a run cancelled by a human or a concurrency group is not rerun');
check(n(run({ status: 'in_progress', conclusion: null }), [job()]) === 0, 'a run still in progress is not rerun');
check(n(run(), [job({ name: 'Test Rust' })]) === 0, 'a non-iOS job with the same signature is not rerun');

console.log('the cap is the run attempt:');
check(n(run({ run_attempt: MAX_ATTEMPTS }), [job()]) === 0, `attempt ${MAX_ATTEMPTS} is final: no rerun`);
check(n(run({ run_attempt: 7 }), [job()]) === 0, 'beyond the cap: no rerun');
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
