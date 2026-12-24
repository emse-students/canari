// PARITY OF THE GRID (WP-D1b, owner 2026-12-24): "il faut faire en sorte que ce choix soit impossible
// a l'inscription, et qu'un test verifie la parite". MiConnect's enrolment (authentik blueprint
// 20-enrollment.yaml) reads Canari's grid AT RUN TIME from `GET /api/public/campus-grid`: the campus
// choices, the formation choices of the chosen campus, and the refusal of a couple that is not attached.
// There is no copy of the list in the blueprint to drift. This test runs the three expressions the
// blueprint carries under python, with `requests` answering a grid, and fails when:
//   - the blueprint offers a campus or a formation the grid does not attach, or misses one it does;
//   - it accepts a couple the grid does not hold, or refuses one it does;
//   - the path the expressions fetch is not the route Canari serves;
//   - an expression carries a literal list of its own (the way a drift would come back).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BLUEPRINT = 'infrastructure/authentik/blueprints/20-enrollment.yaml';
const CONTROLLER = 'apps/social-service/src/public/public.controller.ts';

/** The block scalar `key: |-` that follows the entry named `name`, dedented. */
export function blockOf(text, name, key) {
  const start = text.indexOf(`name: "${name}"`);
  if (start < 0) throw new Error(`${name} is not in the blueprint`);
  const lines = text.slice(start).split('\n');
  const at = lines.findIndex((l) => l.trim() === `${key}: |-`);
  if (at < 0) throw new Error(`${name} has no ${key} block`);
  const keyIndent = lines[at].length - lines[at].trimStart().length;
  const body = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() !== '' && line.length - line.trimStart().length <= keyIndent) break;
    body.push(line);
  }
  const indent = Math.min(...body.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length));
  return body.map((l) => l.slice(indent)).join('\n').trimEnd();
}

/** The three expressions that touch the grid, by what they do. */
export function expressionsOf(text) {
  return {
    campuses: blockOf(text, 'miconnect-enrollment-prompt-campus', 'placeholder'),
    formations: blockOf(text, 'miconnect-enrollment-prompt-formation', 'placeholder'),
    couple: blockOf(text, 'miconnect-enrollment-validate-couple', 'expression'),
  };
}

const RUNNER = `
import json, sys, types
spec = json.loads(sys.argv[1])
seen = []
class Answer:
    def raise_for_status(self):
        if spec["grid"] is None:
            raise RuntimeError("canari unreachable")
    def json(self):
        return spec["grid"]
stub = types.ModuleType("requests")
def get(url, timeout=None):
    seen.append(url)
    return Answer()
stub.get = get
sys.modules["requests"] = stub
messages = []
answers = {"campus": spec["data"].get("campus")} if spec.get("flat") else {"prompt_data": spec["data"]}
env = {"ak_message": messages.append, "prompt_context": answers, "context": {"prompt_data": spec["data"]}}
source = "def handler():\\n" + "\\n".join("    " + l for l in spec["code"].split("\\n"))
exec(source, env)
print(json.dumps({"result": env["handler"](), "urls": seen, "messages": messages}))
`;

/** Runs one expression under python with the grid `grid` (null = Canari unreachable). */
export function run(code, grid, data = {}, flat = false) {
  const spec = JSON.stringify({ code, grid, data, flat });
  for (const py of ['python3', 'python']) {
    const out = spawnSync(py, ['-I', '-c', RUNNER, spec], { encoding: 'utf8' });
    // A missing interpreter (or the Windows store shortcut that stands for one) is tried past.
    if (out.error || /was not found/.test(out.stderr)) continue;
    if (out.status !== 0) throw new Error(`${py} failed: ${out.stderr}`);
    return JSON.parse(out.stdout);
  }
  throw new Error('no python on this machine');
}

/** Every disagreement between the blueprint's expressions and `grid`; empty = parity. */
export function parityFailures(expressions, grid) {
  const failures = [];
  const campuses = run(expressions.campuses, grid);
  const offered = campuses.result.map((c) => c.value).sort();
  const wanted = grid.campuses.map((c) => c.slug).sort();
  if (JSON.stringify(offered) !== JSON.stringify(wanted)) {
    failures.push(`campuses offered ${offered} != grid ${wanted}`);
  }
  for (const campus of [...grid.campuses.map((c) => c.slug), 'mars']) {
    const formations = run(expressions.formations, grid, { campus }, true).result.map((f) => f.value).sort();
    const attached = grid.formations.filter((f) => f.campuses.includes(campus)).map((f) => f.slug).sort();
    if (JSON.stringify(formations) !== JSON.stringify(attached)) {
      failures.push(`formations offered on ${campus}: ${formations} != grid ${attached}`);
    }
    for (const formation of [...grid.formations.map((f) => f.slug), 'CMP']) {
      const verdict = run(expressions.couple, grid, { campus, attributes: { formation } }).result;
      const held = attached.includes(formation);
      if (verdict !== held) failures.push(`${formation} on ${campus}: blueprint says ${verdict}, grid says ${held}`);
    }
  }
  return failures;
}

const GRID_SIX = {
  campuses: [
    { slug: 'saint-etienne', label: 'Saint-Etienne' },
    { slug: 'gardanne', label: 'Gardanne' },
  ],
  formations: [
    { slug: 'ICM', label: 'ICM', campuses: ['saint-etienne'] },
    { slug: 'ISMIN', label: 'ISMIN', campuses: ['gardanne'] },
    { slug: 'FISA', label: 'FISA', campuses: ['saint-etienne'] },
    { slug: 'PDIS', label: 'PDIS', campuses: ['saint-etienne'] },
    { slug: 'Autre', label: 'Autre', campuses: ['saint-etienne', 'gardanne'] },
  ],
};
// The admin edits the grid: a third campus, ICM on two campuses, a new formation.
const GRID_EDITED = {
  campuses: [...GRID_SIX.campuses, { slug: 'lyon', label: 'Lyon' }],
  formations: [
    { slug: 'ICM', label: 'ICM', campuses: ['saint-etienne', 'gardanne'] },
    { slug: 'ISMIN', label: 'ISMIN', campuses: ['gardanne'] },
    { slug: 'Autre', label: 'Autre', campuses: ['saint-etienne', 'gardanne', 'lyon'] },
    { slug: 'NEW', label: 'New', campuses: ['lyon'] },
  ],
};

let failed = 0;
const check = (cond, msg) => {
  if (!cond) failed++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
};

const blueprint = readFileSync(join(ROOT, BLUEPRINT), 'utf8');
const expressions = expressionsOf(blueprint);

check(parityFailures(expressions, GRID_SIX).length === 0, `the blueprint matches the six kept couples ${parityFailures(expressions, GRID_SIX)}`);
check(parityFailures(expressions, GRID_EDITED).length === 0, `the blueprint follows an edited grid with no change to it ${parityFailures(expressions, GRID_EDITED)}`);

// ICM on two campuses is ONE formation offered on both.
const icmOn = ['saint-etienne', 'gardanne'].map((campus) =>
  run(expressions.formations, GRID_EDITED, { campus }).result.some((f) => f.value === 'ICM')
);
check(icmOn.every(Boolean), 'a formation attached to two campuses is offered on both');

// The answers so far reach the formation prompt flat on authentik 2026.11 and nested elsewhere: both read.
check(
  run(expressions.formations, GRID_SIX, { campus: 'gardanne' }, true).result.length === 2 &&
    run(expressions.formations, GRID_SIX, { campus: 'gardanne' }, false).result.length === 2,
  'the chosen campus is read from the flat answers and from the nested ones'
);

// The path fetched is the route Canari serves.
const controller = readFileSync(join(ROOT, CONTROLLER), 'utf8');
const route = `/api/${/@Controller\('([^']+)'\)/.exec(controller)[1]}/${/@Get\('(campus-grid)'\)/.exec(controller)?.[1]}`;
for (const [name, code] of Object.entries(expressions)) {
  const urls = run(code, GRID_SIX, { campus: "gardanne", attributes: { formation: 'ISMIN' } }).urls;
  check(urls.length === 1 && urls[0].endsWith(route), `${name}: fetches ${route} (${urls})`);
}
const fetchBlocks = Object.values(expressions).map((code) => /# canari-grid-fetch:[\s\S]*?# canari-grid-fetch-end/.exec(code)?.[0]);
check(fetchBlocks.every((b) => b && b === fetchBlocks[0]), 'the three expressions carry one and the same fetch');

// Fails closed: Canari unreachable offers nothing and accepts nothing.
check(run(expressions.campuses, null).result.length === 0, 'unreachable: no campus is offered');
check(run(expressions.formations, null, { campus: 'gardanne' }).result.length === 0, 'unreachable: no formation is offered');
check(run(expressions.couple, null, { campus: "gardanne", attributes: { formation: 'ISMIN' } }).result === false, 'unreachable: no couple is accepted');

// THE DIVERGENCE THE TEST EXISTS FOR: a blueprint that keeps a list of its own is caught.
const stale = { ...expressions, campuses: 'return [{"label": "Saint-Etienne", "value": "saint-etienne"}]' };
check(parityFailures(stale, GRID_EDITED).length > 0, 'a hard-coded campus list is caught when the grid changes');
const staleFormations = { ...expressions, formations: 'return [{"label": "ICM", "value": "ICM"}]' };
check(parityFailures(staleFormations, GRID_SIX).length > 0, 'a hard-coded formation list is caught');
const lax = { ...expressions, couple: 'return True' };
check(parityFailures(lax, GRID_SIX).length > 0, 'a policy that accepts an unattached couple is caught');

process.exit(failed ? 1 : 0);
