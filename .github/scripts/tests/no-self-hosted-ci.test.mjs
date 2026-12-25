#!/usr/bin/env bun
/**
 * NO CI JOB NAMES A SELF-HOSTED TEST RUNNER ANY MORE (owner, 2026-12-24: "Si elles ne gagnent pas
 * de temps, on desactive. definitivement."). With the switch on, the two `canari-pve` runners queued
 * CI for over 3 hours; hosted runners drained the same queue within the hour.
 *
 * The estate's own deploy and monitor jobs (serve-dev, serve-prod, scheduled) legitimately run on the
 * bare `self-hosted` label: they are a different machine and purpose, so they are allowlisted BY FILE.
 * Every other workflow and composite action must name no self-hosted label, no `canari-pve`, no
 * `CANARI_SELF_HOSTED` variable and no `runner.environment == 'self-hosted'` condition.
 *
 * Usage: bun .github/scripts/tests/no-self-hosted-ci.test.mjs [root]   (no network)
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..'));
/** Workflows that deploy to or monitor the estate's own machines. */
export const ESTATE_WORKFLOWS = new Set(['serve-dev.yml', 'serve-prod.yml', 'scheduled.yml']);
/** What no other file may contain, with the reason it is refused. */
export const FORBIDDEN = [
  [/canari-pve/, 'names the removed canari-pve test runner'],
  [/CANARI_SELF_HOSTED/, 'reads the removed CANARI_SELF_HOSTED switch'],
  [/runs-on:[^\n]*self-hosted/, 'runs on a self-hosted label'],
  [/runner\.environment\s*==\s*'self-hosted'/, 'branches on a self-hosted runner'],
];

/** Offences of one file's text, as human lines (logged by the caller). */
export function offences(name, text) {
  if (ESTATE_WORKFLOWS.has(name)) return [];
  const out = [];
  for (const [re, why] of FORBIDDEN) if (re.test(text)) out.push(`${name} ${why}`);
  return out;
}

/** Every workflow and composite action file under .github, as [name, text]. */
function files(root) {
  const res = [];
  const wf = join(root, '.github', 'workflows');
  for (const f of readdirSync(wf)) if (/\.ya?ml$/.test(f)) res.push([f, readFileSync(join(wf, f), 'utf8')]);
  const ac = join(root, '.github', 'actions');
  for (const d of readdirSync(ac, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    for (const f of ['action.yml', 'action.yaml']) {
      try {
        res.push([`actions/${d.name}/${f}`, readFileSync(join(ac, d.name, f), 'utf8')]);
      } catch {
        // No such file for this spelling: the other one is tried.
      }
    }
  }
  return res;
}

let failures = 0;
const check = (m, cond) => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${m}`);
  if (!cond) failures += 1;
};

// Self-check of the rule itself, so a loosened pattern cannot pass silently.
check('a canari-pve label is refused', offences('x.yml', 'runs-on: ["canari-pve"]').length >= 1);
check('the switch variable is refused', offences('x.yml', 'if: vars.CANARI_SELF_HOSTED == \'on\'').length === 1);
check('a bare self-hosted runs-on is refused', offences('x.yml', 'runs-on: self-hosted').length === 1);
check('a hosted label is accepted', offences('x.yml', 'runs-on: ubuntu-24.04').length === 0);
check('the estate deploy workflows are allowlisted', offences('serve-prod.yml', 'runs-on: self-hosted').length === 0);

const all = files(ROOT);
check(`found workflows to scan (${all.length})`, all.length > 5);
for (const [name, text] of all) {
  const bad = offences(name, text);
  check(`${name} names no self-hosted test runner`, bad.length === 0);
  for (const b of bad) console.log(`       ${b}`);
}
if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall ok');
