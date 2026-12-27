#!/usr/bin/env bun
/**
 * EVERY WORKFLOW AND COMPOSITE ACTION IS VALID YAML (2026-12-27). A job named
 * `Production estate (server-only: pinned images)` (an unquoted `: ` inside a plain scalar) made
 * `release.yml` unparseable: GitHub rejected the file, no release event could start a run, and the
 * pre-release `v1.12.4-alpha.2` produced nothing at all. Every other gate here reads workflow files as
 * TEXT, so none of them noticed. This one parses each file and refuses the first that does not load,
 * or that does not load to a mapping.
 *
 * Usage: bun .github/scripts/tests/workflow-yaml-parses.test.mjs [root]   (no network)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..'));

/**
 * The verdict for one file's text: null when it loads to a mapping, else the reason it is refused.
 * @param {string} text
 * @returns {string | null}
 */
export function yamlProblem(text) {
  let doc;
  try {
    doc = Bun.YAML.parse(text);
  } catch (e) {
    return `does not parse as YAML: ${String(e?.message ?? e).split('\n')[0]}`;
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return 'does not load to a mapping';
  return null;
}

/** Every workflow file and every composite action under .github, as repo-relative paths. */
function files() {
  const out = [];
  const wf = join(ROOT, '.github', 'workflows');
  for (const n of readdirSync(wf)) if (/\.ya?ml$/.test(n)) out.push(join('.github', 'workflows', n));
  const actions = join(ROOT, '.github', 'actions');
  for (const d of readdirSync(actions)) {
    if (!statSync(join(actions, d)).isDirectory()) continue;
    for (const n of ['action.yml', 'action.yaml']) {
      try {
        statSync(join(actions, d, n));
        out.push(join('.github', 'actions', d, n));
      } catch {
        // This action directory carries the other spelling (or none): nothing to read under this name.
      }
    }
  }
  return out;
}

let failed = 0;
const check = (ok, label, detail) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}`);
  if (!ok) {
    failed++;
    if (detail) console.log(`       ${detail}`);
  }
};

console.log('the detector itself');
check(yamlProblem('name: a\njobs: {}\n') === null, 'a plain mapping loads');
check(yamlProblem('jobs:\n  x:\n    name: Estate (server-only: pins)\n') !== null, 'an unquoted ": " in a plain scalar is refused');
check(yamlProblem('jobs:\n  x:\n    name: "Estate (server-only: pins)"\n') === null, 'the same name quoted loads');
check(yamlProblem('- a\n- b\n') !== null, 'a list at the top is refused');

console.log('every workflow and composite action');
const found = files();
check(found.length > 5, `found files to parse (${found.length})`);
for (const f of found) {
  const problem = yamlProblem(readFileSync(join(ROOT, f), 'utf8'));
  check(problem === null, `${f} is valid YAML`, problem);
}

console.log(failed ? `\n${failed} failure(s)` : '\nall workflow files parse');
process.exit(failed ? 1 : 0);
