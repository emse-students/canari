#!/usr/bin/env bun
/**
 * DOES `CI passed` REALLY GATE EVERY JOB?
 *
 * `CI passed` is the ONE check the branch ruleset requires, so a job matters exactly as much as that
 * aggregation says it does. Three ways it can stop mattering, none of which any job would notice:
 *
 * - the job is missing from `ci-passed.needs` - it can fail forever and the merge still happens;
 * - `ci-passed` loses `if: always()` - a failed need then SKIPS the aggregation, and a skipped
 *   required check reads as satisfied;
 * - the aggregation script accepts a result it should not - `cancelled` above all, which is what a
 *   timeout or a superseded run leaves behind.
 *
 * So this derives the job list from the workflow, and RUNS the aggregation script itself (lifted out
 * of `ci.yml`, never copied) against the results each case would produce. It also holds the
 * integration job to the Postgres production runs: a SQL gate on another major proves nothing about
 * the server that executes the SQL.
 *
 * Written 2026-10-15 with `test-social-integration`, the job that ended the integration specs'
 * silent skip (docs/wiki/cicd.md).
 *
 * Usage: bun .github/scripts/tests/ci-passed-gate.test.mjs   (no network; needs bash and jq)
 */
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const ci = readFileSync(resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8');

let failures = 0;
const ok = (m) => console.log(`  ok   ${m}`);
const bad = (m) => {
  console.log(`  FAIL ${m}`);
  failures += 1;
};

/** The text of one top-level job, from its key to the next job's (or the end of the file). */
function jobBlock(name) {
  const jobs = ci.slice(ci.indexOf('\njobs:\n'));
  const start = jobs.indexOf(`\n  ${name}:\n`);
  if (start === -1) return null;
  const rest = jobs.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z0-9-]+:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

/** Every top-level job key under `jobs:`. */
function jobNames() {
  const jobs = ci.slice(ci.indexOf('\njobs:\n'));
  return [...jobs.matchAll(/\n  ([a-z0-9-]+):\n/g)].map((m) => m[1]);
}

/** The `run: |` script of a job's step, dedented. */
function runScript(block) {
  const lines = block.split('\n');
  const at = lines.findIndex((l) => /^\s+run: \|\s*$/.test(l));
  if (at === -1) return null;
  const body = [];
  let indent = null;
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === '') {
      body.push('');
      continue;
    }
    const lead = line.length - line.trimStart().length;
    indent ??= lead;
    if (lead < indent) break;
    body.push(line.slice(indent));
  }
  return body.join('\n');
}

/**
 * THE ONLY JOBS `CI passed` MUST NOT WAIT FOR (owner, 2026-12-16): the visual diff is information for a
 * reviewer, never a verdict. They are listed, so a job cannot be left out of the gate by forgetting it.
 */
const ADVISORY = ['visual-shoot', 'visual-comment'];

const names = jobNames();
const gate = jobBlock('ci-passed');

console.log('every job is a need of `CI passed`:');
if (!gate || names.length < 2) {
  bad('read no `ci-passed` job, or no jobs at all - the parser is wrong, not the workflow');
} else {
  const needsText = gate.slice(gate.indexOf('needs:'), gate.indexOf('runs-on:'));
  const needs = new Set([...needsText.matchAll(/[a-z0-9-]+/g)].map((m) => m[0]));
  for (const name of names.filter((n) => n !== 'ci-passed' && !ADVISORY.includes(n))) {
    if (needs.has(name)) ok(`ci-passed needs ${name}`);
    else bad(`ci-passed does not need ${name} - that job can fail and the merge still happens`);
  }
  if (/\n    if: always\(\)\n/.test(gate)) ok('ci-passed runs `if: always()`, so a failed need cannot skip it');
  else bad('ci-passed lacks `if: always()` - a failed need SKIPS it, and a skipped required check passes');
}

console.log('the aggregation refuses every result but success and skipped:');
const script = gate ? runScript(gate) : null;
if (!script || !script.includes('RESULTS')) {
  bad('found no aggregation script reading RESULTS in ci-passed');
} else {
  const cases = [
    ['all success', { changes: 'success', a: 'success', 'test-social-integration': 'success' }, 0],
    ['success and skipped', { changes: 'success', a: 'success', 'test-social-integration': 'skipped' }, 0],
    ['the integration job FAILED', { changes: 'success', a: 'success', 'test-social-integration': 'failure' }, 1],
    ['the integration job was CANCELLED', { changes: 'success', a: 'success', 'test-social-integration': 'cancelled' }, 1],
  ];
  for (const [what, results, want] of cases) {
    const needs = Object.fromEntries(
      Object.entries(results).map(([k, result]) => [k, { result, outputs: {} }])
    );
    const run = spawnSync('bash', ['-c', script], {
      env: { ...process.env, RESULTS: JSON.stringify(needs) },
      encoding: 'utf8',
    });
    if (run.error) bad(`${what}: could not run the script (${run.error.message})`);
    else if (run.status === want) ok(`${what}: exit ${run.status}`);
    else bad(`${what}: exit ${run.status}, expected ${want}\n${run.stdout}${run.stderr}`);
  }
}

console.log('the integration job runs on the database production runs:');
const it = jobBlock('test-social-integration');
if (!it) {
  bad('no test-social-integration job - the integration specs run nowhere again');
} else {
  const image = /\n\s+image: (postgres:\S+)/.exec(it)?.[1];
  const prod = /\n\s+image: (postgres:\S+)/.exec(
    readFileSync(resolve(repoRoot, 'infrastructure/docker-compose.prod.yml'), 'utf8')
  )?.[1];
  if (image && prod && image === prod) ok(`same image as production: ${image}`);
  else bad(`integration job runs ${image}, production runs ${prod} - bump them together`);
  if (/SOCIAL_IT_DATABASE_URL: postgres:\/\//.test(it)) ok('it sets SOCIAL_IT_DATABASE_URL');
  else bad('it does not set SOCIAL_IT_DATABASE_URL - every spec would skip, and pass');
  // The live seat scripts (cap atomicity, viewer count, expiry) need a REAL Redis, the production one.
  const redisImage = /\n\s+image: (redis:\S+)/.exec(it)?.[1];
  const prodRedis = /\n\s+image: (redis:\S+)/.exec(
    readFileSync(resolve(repoRoot, 'infrastructure/docker-compose.prod.yml'), 'utf8')
  )?.[1];
  if (redisImage && prodRedis && redisImage === prodRedis) ok(`same Redis as production: ${redisImage}`);
  else bad(`integration job runs ${redisImage}, production runs ${prodRedis} - bump them together`);
  if (/SOCIAL_IT_REDIS_URL: redis:\/\//.test(it)) ok('it sets SOCIAL_IT_REDIS_URL');
  else bad('it does not set SOCIAL_IT_REDIS_URL - the live seat scripts would skip, and pass');
  if (/live-seats\\\.spec\\\.ts/.test(it)) ok('it selects live-seats.spec.ts');
  else bad('its pattern does not select live-seats.spec.ts - the seat scripts run nowhere');
}

console.log('the addressing scripts run against a real Redis:');
{
  const rust = /\n  test-rust:[\s\S]*?(?=\n  [a-z-]+:\n)/.exec(ci)?.[0] ?? '';
  if (/image: redis:/.test(rust)) ok('test-rust runs a Redis service');
  else bad('test-rust runs no Redis - the gateway presence scripts would run nowhere');
  if (/GATEWAY_IT_REDIS_URL: redis:\/\//.test(rust)) ok('test-rust sets GATEWAY_IT_REDIS_URL');
  else bad('test-rust does not set GATEWAY_IT_REDIS_URL - the gateway presence tests fail under CI');
  const boot = /\n  boot-nest-apps:[\s\S]*?(?=\n  [a-z-]+:\n)/.exec(ci)?.[0] ?? '';
  if (/CHAT_DELIVERY_IT_REDIS_URL: redis:\/\//.test(boot) && /addressing\.redis/.test(boot)) {
    ok('boot-nest-apps runs addressing.redis with CHAT_DELIVERY_IT_REDIS_URL');
  } else bad('boot-nest-apps does not run addressing.redis against Redis - the publish script runs nowhere');
}

console.log('the chat-delivery integration job runs on the database production runs:');
const chatIt = jobBlock('test-chat-delivery-integration');
if (!chatIt) {
  bad('no test-chat-delivery-integration job - the chat-delivery integration specs run nowhere');
} else {
  const image = /\n\s+image: (postgres:\S+)/.exec(chatIt)?.[1];
  const prod = /\n\s+image: (postgres:\S+)/.exec(
    readFileSync(resolve(repoRoot, 'infrastructure/docker-compose.prod.yml'), 'utf8')
  )?.[1];
  if (image && prod && image === prod) ok(`same image as production: ${image}`);
  else bad(`chat-delivery integration job runs ${image}, production runs ${prod} - bump them together`);
  if (/CHAT_DELIVERY_IT_DATABASE_URL: postgres:\/\//.test(chatIt)) ok('it sets CHAT_DELIVERY_IT_DATABASE_URL');
  else bad('it does not set CHAT_DELIVERY_IT_DATABASE_URL - every spec would skip, and pass');
  // The seat lock's orderings run here too (`seat-lock.integration.spec.ts`): a spec that skipped
  // must fail the job, never pass it.
  if (/numPendingTests/.test(chatIt)) ok('it refuses a skipped test');
  else bad('it does not read the skipped count - a spec that skipped would pass');
}

console.log('every Redis CI runs is the one production runs:');
{
  const prodRedis = /\n\s+image: (redis:\S+)/.exec(
    readFileSync(resolve(repoRoot, 'infrastructure/docker-compose.prod.yml'), 'utf8')
  )?.[1];
  const ciRedis = [...ci.matchAll(/\n\s+image: (redis:\S+)/g)].map((x) => x[1]);
  if (ciRedis.length === 0) bad('ci.yml runs no Redis at all');
  for (const image of ciRedis) {
    if (image === prodRedis) ok(`ci.yml: ${image}`);
    else bad(`ci.yml runs ${image}, production runs ${prodRedis} - bump them together`);
  }
}

console.log('a newer push replaces a pull request\'s old run, and nothing else is ever cancelled:');
{
  const group = /^concurrency:\n  group: \$\{\{ (.+) \}\}\n  cancel-in-progress: \$\{\{ (.+) \}\}$/m.exec(ci);
  if (!group) bad('ci.yml has no top-level `concurrency` of the expected shape');
  else {
    // Evaluate the two expressions the way Actions does (`&&`/`||` keep their JS meaning here).
    const evaluate = (expr, ctx) =>
      new Function('github', 'format', `return (${expr});`)(ctx, (f, ...a) =>
        f.replace(/\{(\d)\}/g, (_, i) => a[Number(i)])
      );
    const ctx = (event_name, number) => ({
      event_name,
      run_id: 777,
      event: { pull_request: { number } },
    });
    const g = (e, n) => evaluate(group[1], ctx(e, n));
    const c = (e, n) => evaluate(group[2], ctx(e, n));
    if (g('pull_request', 12) === g('pull_request', 12) && g('pull_request', 12) !== g('pull_request', 13))
      ok('two runs of one pull request share a group, two pull requests do not');
    else bad('the group is not one-per-pull-request');
    if (c('pull_request', 12) === true) ok('a pull request run cancels the older run of its group');
    else bad('a pull request run does not cancel the superseded run');
    for (const e of ['push', 'workflow_dispatch']) {
      const other = { ...ctx(e, undefined), run_id: 778 };
      const gA = g(e, undefined);
      const gB = evaluate(group[1], other);
      if (c(e, undefined) === false && gA !== gB && gA !== g('pull_request', 12))
        ok(`${e} is never cancelled and never shares a group (verdict read by release-preflight)`);
      else bad(`${e} could be cancelled or serialised behind another run`);
    }
  }
  const onBlock = ci.slice(ci.indexOf('\non:'), ci.indexOf('\nconcurrency:'));
  const types = /^\s*types: \[([^\]]*)\]/m.exec(onBlock)?.[1] ?? '';
  if (/\bready_for_review\b/.test(types) && /\bsynchronize\b/.test(types) && /\bopened\b/.test(types))
    ok('ready_for_review is a pull_request trigger (with opened, synchronize, reopened)');
  else bad('ci.yml does not list ready_for_review in pull_request types: a draft taken out of draft would start nothing');
  if (/This file does not run on\s+# `ready_for_review`/.test(ci)) bad('the concurrency comment still says ci.yml does not run on ready_for_review');
}

console.log('a draft runs nothing heavy, and its `CI passed` is never a success:');
{
  const changes = jobBlock('changes') ?? '';
  const head = changes.slice(0, changes.indexOf('runs-on:'));
  if (/\n    if: \$\{\{ github\.event\.pull_request\.draft != true \}\}\n/.test(head))
    ok('the changes job skips on a draft (the one predicate)');
  else bad('the changes job does not skip on a draft: every heavy job would run on it');
  // Every job must be behind `changes`, or carry the draft predicate / be push-only itself.
  for (const name of jobNames().filter((n) => !['changes', 'ci-passed'].includes(n))) {
    const block = jobBlock(name);
    const header = block.slice(0, Math.max(block.search(/\n    (runs-on|uses):/), 0) || 400);
    const behind = /\n    needs: \[?changes[,\] \n]/.test(header);
    const own = /pull_request\.draft != true/.test(header) || /if: github\.event_name == 'push'/.test(header);
    if (behind || own) ok(`${name} cannot run on a draft`);
    else bad(`${name} is neither behind \`changes\` nor draft-guarded: a draft would run it`);
  }
  const gateScript = runScript(jobBlock('ci-passed') ?? '') ?? '';
  const aggregate = (results, draft) => {
    const needs = Object.fromEntries(Object.entries(results).map(([k, result]) => [k, { result, outputs: {} }]));
    return spawnSync('bash', ['-c', gateScript], {
      env: { ...process.env, RESULTS: JSON.stringify(needs), DRAFT: draft },
      encoding: 'utf8',
    }).status;
  };
  const allSkipped = { changes: 'skipped', a: 'skipped', 'test-social-integration': 'skipped' };
  if (aggregate(allSkipped, 'true') === 1) ok('a draft (everything skipped) fails CI passed');
  else bad('a draft whose jobs all skipped does NOT fail CI passed: it could be armed on an empty suite');
  if (aggregate({ changes: 'success', a: 'success' }, 'true') === 1) ok('a draft fails CI passed even if every job reads success');
  else bad('the draft flag alone does not fail CI passed');
  if (aggregate(allSkipped, 'false') === 1) ok('a non-draft whose changes job skipped fails CI passed');
  else bad('a non-draft with changes skipped passes CI passed on nothing');
  if (aggregate({ changes: 'success', a: 'skipped' }, '') === 0) ok('a push (no draft flag) with changes ok still passes');
  else bad('a push with changes success no longer passes');
  if (aggregate({ changes: 'success', a: 'success' }, 'false') === 0) ok('a ready pull request still passes when its jobs pass');
  else bad('a ready pull request no longer passes');
}

console.log('');
if (failures > 0) {
  console.error(`FAIL: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log('OK: `CI passed` needs every job, survives a failed need, and refuses failure and cancellation.');
