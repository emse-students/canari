#!/usr/bin/env bun
/**
 * DOES THE RUNNER ROUTING REFUSE A FORK, AND IS IT DECIDED IN ONE PLACE?
 *
 * The short Linux jobs of `ci.yml` run on the self-hosted runner only when `ci-runner.sh` says so:
 * the run is not a pull request from a fork AND the repository variable CANARI_SELF_HOSTED is `on`.
 * This repository is PUBLIC, so the first half is a security boundary: a fork's code on that box
 * would be a stranger's code on a machine inside the estate. Asserted here:
 *
 * - the decision, on every event shape (fork, same-repository pull request, push, unset or off
 *   switch, empty inputs), is made by running the real script;
 * - `ci.yml` has no literal `self-hosted` label, and every routed job reads the ONE `runner` output
 *   of `changes` (so the rule exists once, not once per job);
 * - the label is `canari-pve` alone: the bare `self-hosted` label belongs to the runner that reaches
 *   production, and neither kind of job may ever land on the other's machine.
 *
 * Usage: bun .github/scripts/tests/ci-runner.test.mjs   (no arguments, no network)
 */
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const ci = readFileSync(resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8');

let failures = 0;
const ok = (m) => console.log(`  ok   ${m}`);
const bad = (m) => {
  console.log(`  FAIL ${m}`);
  failures += 1;
};
const check = (cond, good, evil) => (cond ? ok(good) : bad(evil));

const HOSTED = '"ubuntu-24.04"';
const SELF = '["canari-pve"]';
const REPO = 'emse-students/canari';

function decide(env) {
  const r = spawnSync('bash', ['.github/scripts/ci-runner.sh'], {
    cwd: repoRoot,
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8',
  });
  if (r.status !== 0) return `exit ${r.status}`;
  return r.stdout.trim().replace(/^runner=/, '');
}

console.log('the decision, by running ci-runner.sh:');
const cases = [
  ['fork pull request, switch on', { EVENT_NAME: 'pull_request', HEAD_REPO: 'someone/canari', REPO, SWITCH: 'on' }, HOSTED],
  ['fork pull request with an unknown head, switch on', { EVENT_NAME: 'pull_request', HEAD_REPO: '', REPO, SWITCH: 'on' }, HOSTED],
  ['a fork whose name only starts like ours', { EVENT_NAME: 'pull_request', HEAD_REPO: `${REPO}-fork`, REPO, SWITCH: 'on' }, HOSTED],
  ['same-repository pull request, switch on', { EVENT_NAME: 'pull_request', HEAD_REPO: REPO, REPO, SWITCH: 'on' }, SELF],
  ['same-repository pull request, switch off', { EVENT_NAME: 'pull_request', HEAD_REPO: REPO, REPO, SWITCH: 'off' }, HOSTED],
  ['same-repository pull request, switch unset', { EVENT_NAME: 'pull_request', HEAD_REPO: REPO, REPO }, HOSTED],
  ['same-repository pull request, switch "ON" (exact match only)', { EVENT_NAME: 'pull_request', HEAD_REPO: REPO, REPO, SWITCH: 'ON' }, HOSTED],
  ['push on main, switch on', { EVENT_NAME: 'push', REPO, SWITCH: 'on' }, SELF],
  ['push on main, switch off', { EVENT_NAME: 'push', REPO, SWITCH: 'off' }, HOSTED],
  ['workflow_dispatch, switch on', { EVENT_NAME: 'workflow_dispatch', REPO, SWITCH: 'on' }, SELF],
  ['no event at all', { REPO, SWITCH: 'on' }, HOSTED],
  ['pull_request_target, switch on (an event outside the allowlist)', { EVENT_NAME: 'pull_request_target', HEAD_REPO: 'someone/canari', REPO, SWITCH: 'on' }, HOSTED],
  ['pull_request_target with the head left empty, switch on', { EVENT_NAME: 'pull_request_target', REPO, SWITCH: 'on' }, HOSTED],
  ['workflow_run, switch on', { EVENT_NAME: 'workflow_run', REPO, SWITCH: 'on' }, HOSTED],
  ['issue_comment, switch on', { EVENT_NAME: 'issue_comment', REPO, SWITCH: 'on' }, HOSTED],
  ['schedule, switch on', { EVENT_NAME: 'schedule', REPO, SWITCH: 'on' }, HOSTED],
  ['a fork whose owner differs only by case', { EVENT_NAME: 'pull_request', HEAD_REPO: 'Emse-Students/canari', REPO, SWITCH: 'on' }, HOSTED],
];
for (const [name, env, want] of cases) {
  const got = decide(env);
  check(got === want, `${name} -> ${want}`, `${name}: wanted ${want}, got ${got}`);
}

console.log('the workflow reads the one decision:');
const jobs = ci.slice(ci.indexOf('\njobs:\n'));
check(!/runs-on:\s*\[?\s*self-hosted/.test(ci), 'ci.yml names no literal self-hosted runner', 'ci.yml has a literal `runs-on: self-hosted`: the switch and the fork rule would be bypassed');
const self = JSON.parse(decide({ EVENT_NAME: 'push', REPO, SWITCH: 'on' }));
check(self.length === 1 && self[0] === 'canari-pve', 'the routed label is canari-pve alone', `the routed labels are ${JSON.stringify(self)}: the bare self-hosted label reaches the production runner`);

check(!/runs-on:.*canari-pve/.test(ci), 'ci.yml never names canari-pve in a runs-on', 'a job names canari-pve directly: the switch and the fork rule would be bypassed');

// A hosted image and the box have different C libraries: a binary cached on one must never be
// restored on the other, so every cache holding compiled output names the runner's environment.
const nativeKeys = [...ci.matchAll(/^\s*(?:key:\s*)?(\S*.*(?:cargo-(?:registry|index|build-target)|oxvelte-\w+-records)-.*)$/gm)].map((m) => m[1]);
check(
  nativeKeys.length >= 7 && nativeKeys.every((k) => k.includes('runner.environment')),
  `the ${nativeKeys.length} compiled-output cache keys name the runner environment`,
  `a compiled-output cache key is shared between hosted and self-hosted runners: ${nativeKeys.filter((k) => !k.includes('runner.environment')).join(' | ') || 'too few keys found'}`,
);

// ONLY THE SHORT JOBS ARE ROUTED: a long job runs 1.1-1.5x slower on the box than hosted, so routing
// it lengthens the run (docs/wiki/cicd.md). The split is asserted both ways.
const routed = ['boot-nest-apps', 'test-chat-delivery-integration', 'test-typescript-backend'];
const staysHosted = [
  'test-rust', 'test-social-integration', 'test-frontend', 'test-frontend-shards', 'test-ci-scripts',
];
function runsOn(job) {
  const start = jobs.indexOf(`\n  ${job}:\n`);
  if (start === -1) return null;
  const rest = jobs.slice(start + 1);
  const end = rest.slice(1).search(/\n  [a-z0-9-]+:\n/);
  const block = end === -1 ? rest : rest.slice(0, end + 1);
  return (block.match(/^ {4}runs-on: (.+)$/m) || [])[1] ?? null;
}
for (const job of routed) {
  const r = runsOn(job);
  if (r === null) bad(`${job}: not found or without runs-on`);
  else check(r.includes('needs.changes.outputs.runner'), `${job} reads needs.changes.outputs.runner`, `${job} does not read the shared runner output (runs-on: ${r})`);
}
for (const job of staysHosted) {
  const r = runsOn(job);
  if (r === null) bad(`${job}: not found or without runs-on`);
  else check(r === 'ubuntu-24.04', `${job} is a literal ubuntu-24.04 (long: it stays hosted)`, `${job} reads something other than ubuntu-24.04 (runs-on: ${r}): a long job on the box lengthens the run`);
}
const tsBackend = runsOn('test-typescript-backend') ?? '';
check(/matrix\.service == 'apps\/social-service' && 'ubuntu-24\.04' \|\|/.test(tsBackend), 'the social-service entry of Test TS Backend (159 s, long) stays hosted', 'the social-service entry of Test TS Backend is routed to the box');
check(/id: runner[\s\S]{0,400}ci-runner\.sh/.test(ci), '`changes` computes the output with ci-runner.sh', '`changes` has no step running ci-runner.sh');
check(/SWITCH: \$\{\{ vars\.CANARI_SELF_HOSTED \}\}/.test(ci), 'the switch is the repository variable CANARI_SELF_HOSTED', 'the switch is not read from vars.CANARI_SELF_HOSTED');

for (const job of ['changes', 'compile-ios-app', 'compile-android-app', 'security', 'ci-passed']) {
  const r = runsOn(job);
  if (r !== null) check(!r.includes('outputs.runner'), `${job} stays off the routed runner`, `${job} was routed: it must stay on GitHub`);
}

console.log('');
if (failures > 0) {
  console.error(`FAIL: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log('PASS');
