#!/usr/bin/env bun
/**
 * NO FLOW PAGE WHEN NOTHING IS OWED, AND A FLOW PAGE THAT READS ITS TITLE AS WRITTEN (owner, 2026-11-29:
 * the MiConnect terms page's title flashed on every sign-in, and read `d&#x27;utilisation`).
 *
 * Three facts of the blueprints and the stack, held here before any container starts; the behaviour
 * they buy is driven on a running MiConnect by infrastructure/authentik/test-consent-flow.py (steps 0,
 * 4, 6 and 9, through test-blueprints.sh). docs/wiki/infrastructure/authentik-terms-of-use.md, "No flow page when
 * nothing is owed".
 *
 * 1. EVERY BINDING OF `miconnect-authorization` IS DECIDED AT PLAN TIME (`evaluate_on_plan: true`).
 *    authentik's authorize view answers with the code itself, no flow page, only when the plan holds
 *    nothing but its fulfilment stage; a binding left to execution is in every plan.
 * 2. compose.yml SERVES NO CACHED PLAN OR POLICY RESULT (`AUTHENTIK_CACHE__TIMEOUT_FLOWS` and
 *    `..._POLICIES` = "0", server and worker): a cached plan that OMITS a stage lets the person past it
 *    (an impersonation's plan replayed for the person, another session's plan without its reminder,
 *    a date boundary crossed). On production the stable writes them and gates on them
 *    (deploy-stack.sh set-caches / caches, asserted by authentik-release.test.sh).
 * 3. NO FLOW TITLE HOLDS A CHARACTER DJANGO'S HTML ESCAPE REWRITES (`<>&'"`): authentik writes the
 *    title into a JS string through that escape (flows/templates/if/flow.html) and its loading card
 *    prints the string as text. A typographic apostrophe (U+2019) is the French one anyway.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const AUTHENTIK = join(import.meta.dirname, '..', '..', '..', 'infrastructure', 'authentik');
const read = (...p) => readFileSync(join(AUTHENTIK, ...p), 'utf8');

const failures = [];
const need = (cond, what) => {
  if (!cond) failures.push(what);
};

// 1 - every stage binding of the authorization flow is evaluated on plan.
const consent = read('blueprints', '45-consent.yaml');
const entries = consent.split('\n  - model: ').slice(1);
const bindings = entries.filter(
  (entry) =>
    entry.startsWith('authentik_flows.flowstagebinding') &&
    entry.includes('[slug, "miconnect-authorization"]')
);
need(
  bindings.length === 4,
  `expected the four stage bindings of miconnect-authorization, found ${bindings.length}`
);
for (const binding of bindings) {
  const stage = binding.match(/\[name, "([^"]+)"\]\]/)?.[1] ?? '?';
  need(
    /\n {6}evaluate_on_plan: true\n/.test(binding),
    `${stage}: not evaluate_on_plan: true - it would be in every plan, and every sign-in would load the flow page`
  );
}

// 2 - no cached plan or policy result, on the server and the worker.
const compose = read('compose.yml');
for (const service of ['server', 'worker']) {
  const start = compose.indexOf(`\n  ${service}:\n`);
  need(start >= 0, `compose.yml has no ${service} service`);
  const rest = compose.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  const block = next < 0 ? rest : rest.slice(0, next + 1);
  for (const key of ['AUTHENTIK_CACHE__TIMEOUT_FLOWS', 'AUTHENTIK_CACHE__TIMEOUT_POLICIES']) {
    need(
      new RegExp(`\\n {6}${key}: "0"\\n`).test(block),
      `compose.yml ${service}: ${key} is not "0"`
    );
  }
}

// 3 - no flow title the HTML escape rewrites.
for (const file of readdirSync(join(AUTHENTIK, 'blueprints')).filter((name) =>
  name.endsWith('.yaml')
)) {
  const text = read('blueprints', file);
  for (const entry of text.split('\n  - model: ').slice(1)) {
    if (!entry.startsWith('authentik_flows.flow\n')) continue;
    const slug = entry.match(/slug: "([^"]+)"/)?.[1] ?? '?';
    // EVERY title line is read, and one this check cannot read is a failure, never a skip: an
    // unquoted or single-quoted title would otherwise pass unseen.
    const lines = entry.match(/\n {6}title:.*/g) ?? [];
    const title = entry.match(/\n {6}title: "((?:[^"\\]|\\.)*)"\n/)?.[1];
    if (lines.length === 0) continue;
    if (lines.length !== 1 || title === undefined) {
      need(
        false,
        `${file} ${slug}: its title is not one double-quoted YAML string (${lines.map((l) => l.trim()).join(' / ')}) - write it "..." so this check can read it`
      );
      continue;
    }
    const unescaped = JSON.parse(`"${title}"`);
    need(
      !/[<>&'"]/.test(unescaped),
      `${file} ${slug}: the title ${JSON.stringify(unescaped)} holds a character Django's escape rewrites - the loading card would print its entity (use U+2019 for an apostrophe)`
    );
  }
}

if (failures.length) {
  for (const failure of failures) console.error(`FAIL ${failure}`);
  process.exit(1);
}
console.log(
  `ok - ${bindings.length} bindings decided at plan time, no cached plan or policy result, every flow title served as written`
);
