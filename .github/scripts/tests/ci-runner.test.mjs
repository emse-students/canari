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
import { spawn, spawnSync } from 'node:child_process';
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
    env: { PATH: process.env.PATH, BOX_QUEUED: '0', HOSTED_QUEUED: '0', ...env },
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
  ['same-repository pull request, switch "ON" (case ignored, as GitHub expressions do)', { EVENT_NAME: 'pull_request', HEAD_REPO: REPO, REPO, SWITCH: 'ON' }, SELF],
  ['switch "onn" is not on', { EVENT_NAME: 'push', REPO, SWITCH: 'onn' }, HOSTED],
  ['push on main, switch on', { EVENT_NAME: 'push', REPO, SWITCH: 'on' }, SELF],
  ['push on main, switch off', { EVENT_NAME: 'push', REPO, SWITCH: 'off' }, HOSTED],
  ['workflow_dispatch, switch on', { EVENT_NAME: 'workflow_dispatch', REPO, SWITCH: 'on' }, SELF],
  ['no event at all', { REPO, SWITCH: 'on' }, HOSTED],
  ['pull_request_target, switch on (an event outside the allowlist)', { EVENT_NAME: 'pull_request_target', HEAD_REPO: 'someone/canari', REPO, SWITCH: 'on' }, HOSTED],
  ['pull_request_target with the head left empty, switch on', { EVENT_NAME: 'pull_request_target', REPO, SWITCH: 'on' }, HOSTED],
  ['workflow_run, switch on', { EVENT_NAME: 'workflow_run', REPO, SWITCH: 'on' }, HOSTED],
  ['issue_comment, switch on', { EVENT_NAME: 'issue_comment', REPO, SWITCH: 'on' }, HOSTED],
  ['schedule, switch on', { EVENT_NAME: 'schedule', REPO, SWITCH: 'on' }, HOSTED],
  ['the same repository spelled with other case (GitHub names are case-insensitive)', { EVENT_NAME: 'pull_request', HEAD_REPO: 'Emse-Students/Canari', REPO, SWITCH: 'on' }, SELF],
  // Dependabot opens its branches IN this repository, so it is routed exactly like a writer (the
  // documented trust model); what the script sees is the head repository, never the actor.
  ['a Dependabot branch (same repository), switch on', { EVENT_NAME: 'pull_request', HEAD_REPO: REPO, REPO, SWITCH: 'on' }, SELF],
  // THE LOAD: a fact read at decision time (docs/wiki/cicd.md). The boxes take one job at a time.
  ['boxes at the limit (6 queued), hosted free', { EVENT_NAME: 'pull_request', HEAD_REPO: REPO, REPO, SWITCH: 'on', BOX_QUEUED: '6', HOSTED_QUEUED: '0' }, SELF],
  ['boxes backlogged (7 queued), hosted free', { EVENT_NAME: 'pull_request', HEAD_REPO: REPO, REPO, SWITCH: 'on', BOX_QUEUED: '7', HOSTED_QUEUED: '0' }, HOSTED],
  ['boxes backlogged, hosted nearly busy (19 queued)', { EVENT_NAME: 'push', REPO, SWITCH: 'on', BOX_QUEUED: '40', HOSTED_QUEUED: '19' }, HOSTED],
  ['boxes backlogged, hosted saturated (20 queued): the boxes are the shorter queue', { EVENT_NAME: 'push', REPO, SWITCH: 'on', BOX_QUEUED: '40', HOSTED_QUEUED: '20' }, SELF],
  ['thresholds are inputs', { EVENT_NAME: 'push', REPO, SWITCH: 'on', BOX_QUEUED: '3', HOSTED_QUEUED: '0', BOX_QUEUE_MAX: '2' }, HOSTED],
  ['a load that is not a number', { EVENT_NAME: 'push', REPO, SWITCH: 'on', BOX_QUEUED: 'x', HOSTED_QUEUED: '0' }, HOSTED],
  ['a fork stays hosted whatever the load says', { EVENT_NAME: 'pull_request', HEAD_REPO: 'someone/canari', REPO, SWITCH: 'on', BOX_QUEUED: '0', HOSTED_QUEUED: '99' }, HOSTED],
  ['switch off stays hosted whatever the load says', { EVENT_NAME: 'push', REPO, SWITCH: 'off', BOX_QUEUED: '0', HOSTED_QUEUED: '99' }, HOSTED],
  ['no load given and no token to read it: hosted, never blind', { EVENT_NAME: 'push', REPO, SWITCH: 'on', BOX_QUEUED: '', HOSTED_QUEUED: '', GH_TOKEN: '' }, HOSTED],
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

const namers = ci.split('\n').filter((l) => /runs-on:.*canari-pve/.test(l));
check(namers.length === 1 && namers[0].includes('github.event_name') && namers[0].includes('CANARI_SELF_HOSTED'), 'only `changes` names canari-pve in a runs-on, behind the event rule and the switch', `a job names canari-pve directly: ${namers.length} line(s): the switch and the fork rule would be bypassed`);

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
const routed = ['boot-nest-apps', 'test-chat-delivery-integration', 'test-typescript-backend', 'test-harness'];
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

// `changes` decides the output, so it restates the EVENT half in its own runs-on, from the event
// context alone (no API read). The same allowlist as ci-runner.sh, and the same switch.
const changesRunsOn = runsOn('changes') ?? '';
check(
  changesRunsOn.includes("github.event_name == 'push'") && changesRunsOn.includes("github.event_name == 'workflow_dispatch'") &&
    changesRunsOn.includes("github.event.pull_request.head.repo.full_name == github.repository") && changesRunsOn.includes("vars.CANARI_SELF_HOSTED == 'on'") &&
    changesRunsOn.includes("fromJSON('[\"canari-pve\"]')") && changesRunsOn.endsWith("|| 'ubuntu-24.04' }}") && !changesRunsOn.includes('pull_request_target'),
  'changes picks the box from the event alone: allowlisted event, same-repository head, switch on, else hosted',
  `changes runs-on does not restate the allowlist, the same-repository rule and the switch: ${changesRunsOn}`,
);
// BY EVALUATION, NOT BY TEXT: the expression of `changes` is run over every event shape and must give
// the SAME answer as ci-runner.sh (load at zero), whatever the case of the switch.
function evalRunsOn(expr, c) {
  const inner = expr.replace(/^\$\{\{\s*/, '').replace(/\s*\}\}$/, '');
  // GitHub's == on strings ignores case and reads null as ''.
  const js = inner.replace(/([\w.]+) == ('[^']*'|[\w.]+)/g, 'eq($1, $2)');
  const ctx = {
    github: { event_name: c.event, repository: c.repo, event: { pull_request: { head: { repo: { full_name: c.head ?? '' } } } } },
    vars: { CANARI_SELF_HOSTED: c.sw },
  };
  const eq = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
  const out = new Function('github', 'vars', 'fromJSON', 'eq', `return (${js});`)(ctx.github, ctx.vars, JSON.parse, eq);
  return JSON.stringify(out);
}
const exprCases = [];
for (const event of ['push', 'workflow_dispatch', 'pull_request', 'pull_request_target', 'schedule', 'workflow_run']) {
  for (const head of ['', REPO, `${REPO}-fork`, 'someone/canari', REPO.toUpperCase()]) {
    for (const sw of ['on', 'ON', 'off', '', undefined, 'onn']) exprCases.push({ event, head, sw });
  }
}
let mismatches = [];
for (const c of exprCases) {
  const env = { EVENT_NAME: c.event, HEAD_REPO: c.event.startsWith('pull_request') ? c.head : '', REPO };
  if (c.sw !== undefined) env.SWITCH = c.sw;
  const want = decide(env);
  const got = evalRunsOn(changesRunsOn, { event: c.event, head: env.HEAD_REPO, repo: REPO, sw: c.sw });
  if (want !== got) mismatches.push(`${JSON.stringify(c)}: script ${want}, expression ${got}`);
}
check(mismatches.length === 0, `the runs-on of changes and ci-runner.sh agree on ${exprCases.length} event/head/switch combinations (evaluated)`, `they disagree: ${mismatches.slice(0, 5).join(' | ')}`);

for (const job of ['changes', 'compile-ios-app', 'compile-android-app', 'security', 'ci-passed']) {
  const r = runsOn(job);
  if (r !== null) check(!r.includes('outputs.runner'), `${job} stays off the routed runner`, `${job} was routed: it must stay on GitHub`);
}

// THE SHORT JOBS OF code-analysis.yml: the secret scan, the lockfile guards and the npm audits read
// the `runner` input (default hosted, so the nightly cron is never routed); CodeQL, cargo audit and
// the image scan stay a literal ubuntu-24.04. ci.yml passes the ONE output of `changes`.
const analysis = readFileSync(resolve(repoRoot, '.github/workflows/code-analysis.yml'), 'utf8');
function analysisRunsOn(name) {
  const start = analysis.indexOf(`\n  ${name}:\n`);
  if (start === -1) return null;
  const rest = analysis.slice(start + 1);
  const end = rest.slice(1).search(/\n  [a-z0-9-]+:\n/);
  return ((end === -1 ? rest : rest.slice(0, end + 1)).match(/^ {4}runs-on: (.+)$/m) || [])[1] ?? null;
}
// EVERY ROUTED JOB ENDS BY CLEANING THE BOX (hygiene; the boundary is the box's own hook, cicd.md).
function blockOf(text, name) {
  const start = text.indexOf(`\n  ${name}:\n`);
  const rest = text.slice(start + 1);
  const end = rest.slice(1).search(/\n  [a-z0-9-]+:\n/);
  return end === -1 ? rest : rest.slice(0, end + 1);
}
const cleanedOk = (text, name) => {
  const b = blockOf(text, name);
  const i = b.lastIndexOf('- name:');
  return i >= 0 && b.slice(i).includes('box-cleanup.sh') && b.slice(i).includes("runner.environment == 'self-hosted'");
};
for (const name of ['changes', ...routed]) check(cleanedOk(ci, name), `${name} ends with the box cleanup`, `${name} does not end with box-cleanup.sh: the next job would inherit its tool cache`);
console.log('the called workflow reads the one decision:');
for (const name of ['secret-scan', 'guards', 'npm-audit']) {
  check(cleanedOk(analysis, name), `code-analysis ${name} ends with the box cleanup`, `code-analysis ${name} does not end with box-cleanup.sh`);
  const r = analysisRunsOn(name);
  check(r === '${{ fromJSON(inputs.runner) }}', `code-analysis ${name} reads inputs.runner`, `code-analysis ${name}: runs-on is ${r}`);
}
const jobNames = [...analysis.matchAll(/^ {2}([a-z0-9-]+):$/gm)].map((m) => m[1]).filter((n) => analysisRunsOn(n) !== null);
const longOnes = jobNames.filter((n) => !['secret-scan', 'guards', 'npm-audit'].includes(n)).map((n) => [null, n, analysisRunsOn(n)]);
check(longOnes.length >= 3 && longOnes.every((m) => m[2] === 'ubuntu-24.04'), `the ${longOnes.length} other jobs (CodeQL, cargo audit, image scan) are a literal ubuntu-24.04`, `a long job of code-analysis.yml is routed: ${longOnes.map((m) => `${m[1]}=${m[2]}`).join(', ')}`);
check(/runner:\n\s+description:[^\n]*\n\s+required: false\n\s+default: '"ubuntu-24\.04"'/.test(analysis), 'the runner input defaults to hosted (the nightly is never routed)', 'the runner input of code-analysis.yml has no hosted default');
check(!/runs-on:.*(canari-pve|self-hosted)/.test(analysis), 'code-analysis.yml names no runner label itself', 'code-analysis.yml names a self-hosted label: the switch and the fork rule would be bypassed');
const sched = readFileSync(resolve(repoRoot, '.github/workflows/scheduled.yml'), 'utf8');
check(!/code-analysis\.yml\s*\n\s+with:[\s\S]{0,300}?runner:/.test(sched), 'scheduled.yml never passes a runner to code-analysis.yml', 'scheduled.yml routes the nightly analysis');
for (const name of ['security', 'dependency-audit']) {
  const i = ci.indexOf(`\n  ${name}:\n`);
  const block = ci.slice(i + 1, ci.indexOf('\n\n', i + 1));
  check(/needs: \[changes\]/.test(block) && /runner: \$\{\{ needs\.changes\.outputs\.runner \}\}/.test(block), `ci.yml ${name} passes needs.changes.outputs.runner`, `ci.yml ${name} does not pass the one runner output`);
}
const changesBlock = ci.slice(ci.indexOf('\n  changes:\n'), ci.indexOf('\n  test-rust:\n'));
check(/actions: read/.test(changesBlock) && /GH_TOKEN: \$\{\{ github\.token \}\}/.test(changesBlock), 'changes may read the queues (actions: read, GH_TOKEN) for ci-box-load.sh', '`changes` cannot read the queues: ci-runner.sh would refuse the boxes every time');

// ci-box-load.sh against a local fixture of the Actions API: queued and in-progress runs, the
// asking run excluded, `canari-pve` jobs and hosted `ubuntu-*` jobs counted only while queued.
console.log('the load, by running ci-box-load.sh against a fixture:');
const fj = (status, labels) => ({ status, labels });
const fixture = {
  'runs?status=queued': { workflow_runs: [{ id: 1 }, { id: 9 }] },
  'runs?status=in_progress': { workflow_runs: [{ id: 2 }, { id: 1 }] },
  '1/jobs': { jobs: [fj('queued', ['canari-pve']), fj('queued', ['canari-pve']), fj('in_progress', ['canari-pve']), fj('queued', ['ubuntu-24.04']), fj('queued', ['xcode-27']), fj('queued', ['self-hosted'])] },
  '2/jobs': { jobs: [fj('queued', ['ubuntu-24.04']), fj('completed', ['ubuntu-24.04']), fj('queued', ['canari-pve'])] },
  '9/jobs': { jobs: [fj('queued', ['canari-pve']), fj('queued', ['ubuntu-24.04'])] },
};
const server = Bun.serve({
  port: 0,
  fetch(req) {
    const u = new URL(req.url);
    const m = u.pathname.match(/\/actions\/runs(?:\/(\d+)\/jobs)?$/);
    if (!m) return new Response('no', { status: 404 });
    const base = m[1] ? `${m[1]}/jobs` : `runs?status=${u.searchParams.get('status')}`;
    const key = fixture[`${base}?page=${u.searchParams.get('page')}`] ? `${base}?page=${u.searchParams.get('page')}` : base;
    return fixture[key] ? Response.json(fixture[key]) : new Response('no', { status: 404 });
  },
});
function load(env) {
  return new Promise((done) => {
    const p = spawn('bash', ['.github/scripts/ci-box-load.sh'], { cwd: repoRoot, env: { PATH: process.env.PATH, API: `http://127.0.0.1:${server.port}`, REPO, GH_TOKEN: 't', ...env } });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('close', (code) => done({ code, out: out.trim().replace(/\n/g, ' ') }));
  });
}
const counted = await load({ GITHUB_RUN_ID: '9' });
check(counted.out === 'box_queued=3 hosted_queued=2', 'queued canari-pve and ubuntu-* jobs of the OTHER runs are counted (in-progress, xcode, self-hosted ignored)', `wrong counts: ${counted.out}`);
const noToken = await load({ GH_TOKEN: '' });
check(noToken.code === 1, 'no token: exit 1, which the router reads as unknown', `no token exited ${noToken.code}`);
const badApi = await load({ API: 'http://127.0.0.1:1' });
check(badApi.code === 1, 'an unreachable API: exit 1', `unreachable API exited ${badApi.code}`);
// PAGINATION: 100 a page; a list still full at MAX_PAGES is an unknown (exit 1), never a truncated count.
const many = (n, labels) => Array.from({ length: n }, () => fj('queued', labels));
fixture['runs?status=queued'] = { workflow_runs: [{ id: 7 }] };
fixture['runs?status=in_progress'] = { workflow_runs: [] };
fixture['7/jobs?page=1'] = { jobs: many(100, ['canari-pve']) };
fixture['7/jobs?page=2'] = { jobs: many(5, ['canari-pve']) };
const paged = await load({ GITHUB_RUN_ID: '0' });
check(paged.out === 'box_queued=105 hosted_queued=0', 'a run with 105 jobs is read across two pages', `pagination counted: ${paged.out}`);
const capped = await load({ GITHUB_RUN_ID: '0', MAX_PAGES: '1' });
check(capped.code === 1, 'a list still full at the page cap is unknown: exit 1', `a full last page exited ${capped.code}: the count was truncated`);
server.stop(true);

console.log('');
if (failures > 0) {
  console.error(`FAIL: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log('PASS');
