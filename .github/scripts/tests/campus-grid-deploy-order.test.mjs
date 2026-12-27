#!/usr/bin/env bun
/**
 * THE CAMPUS GRID REACHES MICONNECT IN THE ORDER THAT MAKES SIGN-UP WORK (WP-D1b, owner 2026-12-24).
 *
 * On the first production deploy that carries the grid, social-service starts BEFORE the blueprints are
 * applied: its single start-up push 404s (the flow `miconnect-grid-write` is created by the blueprints) and
 * the blueprints then create the group `canari-campus-grid` EMPTY, so sign-up says "indisponibles" with
 * nothing to retry. The fix is an ORDER, asserted here rather than described:
 *   1. "Apply MiConnect's blueprints", THEN
 *   2. a step that asks social-service to push now (publish-campus-grid.sh) AND runs campus-grid-drift.sh
 *      against the public grid, THEN
 *   3. the health check and `prod-released` (which only moves if the step above passed);
 *   and the daily drift step compares only once the RELEASED tree carries 85-campus-grid.yaml (before that
 *   production has neither route nor group and the check would be red every morning).
 * The dev estate applies no blueprint (it dry-runs against production MiConnect and never writes), so it has
 * no such order to keep: asserted too, so that day it applies one this test says to add the same step.
 *
 * Usage: bun .github/scripts/tests/campus-grid-deploy-order.test.mjs [repo-root]
 */
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(process.argv[2] ?? join(import.meta.dir, '..', '..', '..'));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const failures = [];
const fail = (m) => failures.push(m);

/** The text of the step named `name` (up to the next `      - name:`), or null. */
export function stepOf(workflow, name) {
  const marker = `      - name: ${name}\n`;
  const at = workflow.indexOf(marker);
  if (at < 0) return null;
  const next = workflow.indexOf('\n      - name:', at + marker.length);
  return workflow.slice(at, next < 0 ? undefined : next);
}

/** The text of the job `name` (up to the next job at the same indentation), or null. */
export function jobOf(workflow, name) {
  const marker = `\n  ${name}:\n`;
  const at = workflow.indexOf(marker);
  if (at < 0) return null;
  const rest = workflow.slice(at + marker.length);
  const next = rest.search(/\n  [a-z][a-z0-9-]*:\n/);
  return workflow.slice(at, next < 0 ? undefined : at + marker.length + next);
}

// THE ORDER IS A PROPERTY OF THE STABLE'S JOB, `deploy-to-server`, and of it alone: the file also holds
// `deploy-server-pins` (a server-only release, which applies no blueprint and has its own "Record the released
// commit" step), and a search over the whole file would find that step first.
const prod = jobOf(read('.github/workflows/serve-prod.yml'), 'deploy-to-server');
if (prod === null) fail('serve-prod.yml has no job deploy-to-server');
const APPLY = "Apply MiConnect's blueprints";
const PUSH = 'Push the campus grid into MiConnect and check it landed';
const HEALTH = 'Check MiConnect after its version and its blueprints';
const RECORD = 'Record the released commit';
const at = (name) => prod.indexOf(`      - name: ${name}\n`);

for (const name of [APPLY, PUSH, HEALTH, RECORD]) if (prod === null || at(name) < 0) fail(`serve-prod.yml has no step "${name}"`);
if (failures.length === 0) {
  if (!(at(APPLY) < at(PUSH) && at(PUSH) < at(HEALTH) && at(HEALTH) < at(RECORD))) {
    fail('serve-prod.yml: the order must be blueprints, then the grid push + drift check, then the health check, then the released tag');
  }
  const push = stepOf(prod, PUSH);
  const publishAt = push.indexOf('infrastructure/deploy/publish-campus-grid.sh');
  const driftAt = push.indexOf('infrastructure/authentik/campus-grid-drift.sh');
  if (publishAt < 0 || driftAt < 0 || publishAt > driftAt) fail('the push step must run publish-campus-grid.sh and THEN campus-grid-drift.sh');
  if (!/set -euo pipefail/.test(push)) fail('the push step must run under set -euo pipefail, so a failed push or a drift fails the job');
  if (!/campus-grid-drift\.sh https:\/\/[^\s]+\/api\/public\/campus-grid/.test(push)) fail('the drift check must read the PUBLIC grid (/api/public/campus-grid)');
  if (/continue-on-error|\|\| true/.test(push)) fail('the push step must not swallow a failure');
  const guard = (s) => /^\s*if:\s*(.+)$/m.exec(s)?.[1];
  if (guard(push) !== guard(stepOf(prod, APPLY))) fail('the push step must carry the same `if:` as the blueprint step (a kept newer MiConnect gets neither)');
  if (/sleep |until |while |for attempt/.test(push)) fail('the push step must be deterministic: no sleep, no retry loop');
}

// The script and the route it calls.
const script = 'infrastructure/deploy/publish-campus-grid.sh';
if ((statSync(join(ROOT, script)).mode & 0o111) === 0 && process.platform !== 'win32') fail(`${script} is not executable`);
const publish = read(script);
const controller = read('apps/social-service/src/grid/internal-grid.controller.ts');
if (!/@Controller\('internal\/grid'\)/.test(controller) || !/@Post\('publish'\)/.test(controller) || !/assertInternalSecret/.test(controller)) {
  fail('internal-grid.controller.ts must serve POST internal/grid/publish behind INTERNAL_SECRET');
}
if (!publish.includes('/api/internal/grid/publish') || !publish.includes('x-internal-secret')) fail(`${script} must call /api/internal/grid/publish with the internal secret`);

// The morning drift report compares only once the released tree carries the grid blueprint.
const scheduled = read('.github/workflows/scheduled.yml');
const drift = stepOf(scheduled, 'Compare the campus grid MiConnect holds with the one Canari publishes');
if (!drift) fail('scheduled.yml lost the campus grid drift step');
else {
  const gate = drift.indexOf('released-prod/infrastructure/authentik/blueprints/85-campus-grid.yaml');
  const run = drift.indexOf('campus-grid-drift.sh');
  if (gate < 0 || run < 0 || gate > run) fail('the daily drift step must be gated on the released tree carrying 85-campus-grid.yaml');
  if (!/else[\s\S]*::warning/.test(drift)) fail('the gated-out branch must say so (a warning), not stay silent');
}

// Dev writes no blueprint: if it ever does, it owes the same order.
const dev = read('.github/workflows/serve-dev.yml');
if (/apply-blueprints\.sh apply/.test(dev) && !/publish-campus-grid\.sh/.test(dev)) {
  fail('serve-dev.yml now applies blueprints: it must run publish-campus-grid.sh and campus-grid-drift.sh after them, as serve-prod.yml does');
}

if (failures.length > 0) {
  console.error(`campus-grid-deploy-order: ${failures.length} problem(s)\n`);
  for (const f of failures) console.error(`  FAIL  ${f}`);
  process.exit(1);
}
console.log('campus-grid-deploy-order: the grid is pushed and checked after the blueprints, before the release is recorded');
