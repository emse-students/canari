// PARITY OF THE GRID (WP-D1b, owner 2026-12-24): "il faut faire en sorte que ce choix soit impossible
// a l'inscription, et qu'un test verifie la parite". CANARI PUSHES its grid into MiConnect (the group
// `canari-campus-grid`, 85-campus-grid.yaml) and the enrolment's three expressions (20-enrollment.yaml: the
// campus choices, the formation choices of the chosen campus, the refusal of a couple that is not attached)
// READ it from authentik's own database - no call to Canari, so Canari down never blocks a sign-up on
// Canari, Sky, MiGallery, Le Cercle or the wiki. This test runs the real expressions under python, with
// authentik's models stubbed, and fails when:
//   - the blueprint offers a campus or a formation the grid does not attach, or misses one it does;
//   - it accepts a couple the grid does not hold, or refuses one it does;
//   - the REAL output of `publicGridPayload` (apps/social-service/src/grid/grid-payload.ts, loaded here, not
//     copied) is refused by MiConnect's write policy - a payload that grows or loses a field fails HERE;
//   - the SEED (migrations 247 then 248) is no longer the six couples the owner kept, or no longer survives
//     the write policy and the three expressions;
//   - an expression carries a literal list of its own, or makes any network call (the way a drift, or an
//     outage, would come back);
//   - MiConnect holds no grid and the page offers an empty required radio instead of saying so.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ENROLLMENT = 'infrastructure/authentik/blueprints/20-enrollment.yaml';
const GRID_BLUEPRINT = 'infrastructure/authentik/blueprints/85-campus-grid.yaml';
const PAYLOAD = 'apps/social-service/src/grid/grid-payload.ts';
const SEED = 'apps/social-service/src/migrations/247_campus_formation_grid.sql';
const REMOVAL = 'apps/social-service/src/migrations/248_remove_nonexistent_couples.sql';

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

/** The three expressions that read the grid, by what they do. */
export function expressionsOf(text) {
  return {
    campuses: blockOf(text, 'miconnect-enrollment-prompt-campus', 'placeholder'),
    formations: blockOf(text, 'miconnect-enrollment-prompt-formation', 'placeholder'),
    couple: blockOf(text, 'miconnect-enrollment-validate-couple', 'expression'),
  };
}

const RUNNER = `
import contextlib, json, sys, types
spec = json.loads(sys.stdin.read())

class FakeGroup:
    def __init__(self, attributes):
        self.attributes = attributes
        self.saved = []
    def save(self, update_fields=None):
        self.saved.append(update_fields)

group = None if spec.get("missing") else FakeGroup(spec.get("attributes", {}))

class Query:
    def filter(self, **kwargs):
        return self
    def select_for_update(self):
        return self
    def first(self):
        return group
    def __iter__(self):
        return iter([group] if group else [])

class GroupModel:
    objects = Query()

for name in ("authentik", "authentik.core", "django"):
    sys.modules[name] = types.ModuleType(name)
models = types.ModuleType("authentik.core.models")
models.Group = GroupModel
sys.modules["authentik.core.models"] = models
db = types.ModuleType("django.db")
db.transaction = types.SimpleNamespace(atomic=contextlib.nullcontext)
sys.modules["django.db"] = db

class Log:
    def __getattr__(self, level):
        return lambda *args, **kwargs: None

messages = []
data = spec.get("data", {})
answers = {"campus": data.get("campus")} if spec.get("flat") else {"prompt_data": data}
user = types.SimpleNamespace(**spec["user"]) if spec.get("user") else None
request = types.SimpleNamespace(user=user, context={"prompt_data": data})
env = {"ak_message": messages.append, "ak_logger": Log(), "prompt_context": answers, "context": {"prompt_data": data}, "request": request}
source = "def handler():\\n" + "\\n".join("    " + l for l in spec["code"].split("\\n"))
exec(source, env)
print(json.dumps({"result": env["handler"](), "messages": messages, "attributes": group.attributes if group else None, "saved": group.saved if group else None}))
`;

/** Runs one expression under python: `attributes` is the group's, `missing` = no group at all. */
export function run(code, { attributes = {}, missing = false, data = {}, flat = false, user = null } = {}) {
  // ASCII-escaped: a Windows python reads stdin and writes stdout in its ANSI code page, which would mangle "Saint-Étienne".
  const spec = JSON.stringify({ code, attributes, missing, data, flat, user }).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  for (const py of ['python3', 'python']) {
    const out = spawnSync(py, ['-I', '-c', RUNNER], { encoding: 'utf8', input: spec });
    // A missing interpreter (or the Windows store shortcut that stands for one) is tried past.
    if (out.error || /was not found/.test(out.stderr)) continue;
    if (out.status !== 0) throw new Error(`${py} failed: ${out.stderr}`);
    return JSON.parse(out.stdout);
  }
  throw new Error('no python on this machine');
}

const held = (grid) => ({ attributes: { grid } });

/** Every disagreement between the blueprint's expressions and `grid`; empty = parity. */
export function parityFailures(expressions, grid) {
  const failures = [];
  const campuses = run(expressions.campuses, held(grid));
  const offered = campuses.result.map((c) => c.value).sort();
  const wanted = grid.campuses.map((c) => c.slug).sort();
  if (JSON.stringify(offered) !== JSON.stringify(wanted)) {
    failures.push(`campuses offered ${offered} != grid ${wanted}`);
  }
  for (const campus of [...grid.campuses.map((c) => c.slug), 'mars']) {
    const formations = run(expressions.formations, { ...held(grid), data: { campus }, flat: true }).result.map((f) => f.value).sort();
    const attached = grid.formations.filter((f) => f.campuses.includes(campus)).map((f) => f.slug).sort();
    // A campus the grid does not know (or one with no formation) offers the one-line "unavailable" choice.
    const shown = formations.filter((v) => v !== '');
    if (JSON.stringify(shown) !== JSON.stringify(attached)) {
      failures.push(`formations offered on ${campus}: ${shown} != grid ${attached}`);
    }
    for (const formation of [...grid.formations.map((f) => f.slug), 'CMP']) {
      const verdict = run(expressions.couple, { ...held(grid), data: { campus, attributes: { formation } } }).result;
      const heldCouple = attached.includes(formation);
      if (verdict !== heldCouple) failures.push(`${formation} on ${campus}: blueprint says ${verdict}, grid says ${heldCouple}`);
    }
  }
  return failures;
}

const EDITOR = { username: 'miconnect-canari-editor', type: 'service_account' };

/** MiConnect's write policy given `document` (an object, or raw text): its verdict and what it stored. */
export function write(policy, document, user = EDITOR) {
  const raw = typeof document === 'string' ? document : JSON.stringify(document);
  return run(policy, { attributes: { keep: 'me' }, data: { grid: raw }, user });
}

const KEPT = {
  campuses: [
    { slug: 'saint-etienne', label: 'Saint-Étienne' },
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
const EDITED = {
  campuses: [...KEPT.campuses, { slug: 'lyon', label: 'Lyon' }],
  formations: [
    { slug: 'ICM', label: 'ICM', campuses: ['saint-etienne', 'gardanne'] },
    { slug: 'ISMIN', label: 'ISMIN', campuses: ['gardanne'] },
    { slug: 'Autre', label: 'Autre', campuses: ['saint-etienne', 'gardanne', 'lyon'] },
    { slug: 'NEW', label: 'New', campuses: ['lyon'] },
  ],
};

/** The grid the migrations seed: 247's inserts, then 248's removals, read from the SQL itself. */
export function seededGrid(seedSql, removalSql) {
  const tuples = (block) => [...block.matchAll(/\('([^']+)',\s*'([^']+)',\s*(\d+)\)/g)].map((m) => ({ slug: m[1], label: m[2], position: Number(m[3]) }));
  const campusBlock = /INSERT INTO campuses \(slug, label, position\) VALUES([\s\S]*?)ON CONFLICT/.exec(seedSql)?.[1];
  const formationBlock = /INSERT INTO formations \(slug, label, position\) VALUES([\s\S]*?)ON CONFLICT/.exec(seedSql)?.[1];
  if (!campusBlock || !formationBlock) throw new Error('migration 247 no longer seeds campuses and formations as this test reads them: update it');
  // The couples are every formation on every campus - the TEN pairs of the old closed lists.
  if (!/INSERT INTO formation_campuses \(formation, campus\)\s+SELECT f\.slug, c\.slug FROM formations f CROSS JOIN campuses c/.test(seedSql)) {
    throw new Error('migration 247 no longer seeds the couples as the full cross product: update this test');
  }
  const removedBlock = /FROM \(VALUES\s*([\s\S]*?)\) AS t \(formation, campus\)/.exec(removalSql)?.[1];
  if (!removedBlock) throw new Error('migration 248 no longer lists the removed couples as this test reads them: update it');
  const removed = [...removedBlock.matchAll(/\('([^']+)',\s*'([^']+)'\)/g)].map((m) => `${m[1]}|${m[2]}`);
  const campuses = tuples(campusBlock).sort((a, b) => a.position - b.position);
  const formations = tuples(formationBlock).sort((a, b) => a.position - b.position);
  return {
    campuses: campuses.map((c) => ({ slug: c.slug, label: c.label })),
    formations: formations.map((f) => ({
      slug: f.slug,
      label: f.label,
      campuses: campuses.map((c) => c.slug).filter((c) => !removed.includes(`${f.slug}|${c}`)),
    })),
  };
}

let failed = 0;
const check = (cond, msg) => {
  if (!cond) failed++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
};

const enrollment = readFileSync(join(ROOT, ENROLLMENT), 'utf8');
const expressions = expressionsOf(enrollment);
const policy = blockOf(readFileSync(join(ROOT, GRID_BLUEPRINT), 'utf8'), 'miconnect-grid-write', 'expression');

check(parityFailures(expressions, KEPT).length === 0, `the blueprint matches the six kept couples ${parityFailures(expressions, KEPT)}`);
check(parityFailures(expressions, EDITED).length === 0, `the blueprint follows an edited grid with no change to it ${parityFailures(expressions, EDITED)}`);

// ICM on two campuses is ONE formation offered on both.
const icmOn = ['saint-etienne', 'gardanne'].map((campus) =>
  run(expressions.formations, { ...held(EDITED), data: { campus }, flat: true }).result.some((f) => f.value === 'ICM')
);
check(icmOn.every(Boolean), 'a formation attached to two campuses is offered on both');

// The answers so far reach the formation prompt flat on authentik 2026.11 and nested elsewhere: both read.
check(
  run(expressions.formations, { ...held(KEPT), data: { campus: 'gardanne' }, flat: true }).result.length === 2 &&
    run(expressions.formations, { ...held(KEPT), data: { campus: 'gardanne' }, flat: false }).result.length === 2,
  'the chosen campus is read from the flat answers and from the nested ones'
);

// NO NETWORK: the expressions read authentik's database and nothing else (owner, 2026-12-24).
for (const [name, code] of Object.entries(expressions)) {
  check(!/requests|urllib|http|socket|environ/.test(code), `${name}: makes no call outside authentik (no requests, urllib, http, socket, environ)`);
}
const readBlocks = Object.values(expressions).map((code) => /# canari-grid-read:[\s\S]*?# canari-grid-read-end/.exec(code)?.[0]);
check(readBlocks.every((b) => b && b === readBlocks[0]), 'the three expressions carry one and the same read of the grid');

// MiConnect holds NO grid (never published, or a MiConnect rebuilt from its blueprints): the page SAYS so,
// it never offers an empty required radio, and nothing is accepted.
for (const state of [{ missing: true }, { attributes: {} }, { attributes: { grid: { campuses: [], formations: [] } } }]) {
  const label = state.missing ? 'no group' : JSON.stringify(state.attributes);
  const campuses = run(expressions.campuses, state).result;
  check(campuses.length === 1 && campuses[0].value === '' && /indisponibles/.test(campuses[0].label), `${label}: the campus page says the campuses are unavailable`);
  const formations = run(expressions.formations, { ...state, data: { campus: 'gardanne' }, flat: true }).result;
  check(formations.length === 1 && formations[0].value === '' && /indisponibles/.test(formations[0].label), `${label}: the formation page says so too`);
  const couple = run(expressions.couple, { ...state, data: { campus: 'gardanne', attributes: { formation: 'ISMIN' } } });
  check(couple.result === false && couple.messages.some((m) => /indisponibles/.test(m)), `${label}: no couple is accepted, with a message that says why`);
}

// THE REAL PAYLOAD, through the real write policy, into the real expressions.
const { publicGridPayload } = await import(pathToFileURL(join(ROOT, PAYLOAD)).href);
const seeded = seededGrid(readFileSync(join(ROOT, SEED), 'utf8'), readFileSync(join(ROOT, REMOVAL), 'utf8'));
const key = (grid) => JSON.stringify({
  campuses: grid.campuses.map((c) => c.slug).sort(),
  couples: grid.formations.flatMap((f) => f.campuses.map((c) => `${f.slug}|${c}`)).sort(),
});
check(key(seeded) === key(KEPT), `the seed after 247 and 248 is the six couples the owner kept (${key(seeded)})`);
for (const [name, grid] of [['the seed after 247 and 248', seeded], ['an edited grid', EDITED], ['the six kept couples', KEPT]]) {
  const payload = publicGridPayload(grid);
  const written = write(policy, payload);
  check(written.result === true, `publicGridPayload(${name}) is accepted by MiConnect's write policy ${written.messages}`);
  check(JSON.stringify(written.attributes?.grid) === JSON.stringify(payload) && written.attributes?.keep === 'me', `${name}: stored whole, the group's other attributes kept`);
  const failures = parityFailures(expressions, written.attributes.grid);
  check(failures.length === 0, `${name}: what Canari publishes, MiConnect stores and the enrolment offers agree ${failures}`);
}

// THE DIVERGENCES THE TEST EXISTS FOR.
const payload = publicGridPayload(KEPT);
const drifted = (mutate) => {
  const copy = JSON.parse(JSON.stringify(payload));
  mutate(copy);
  return write(policy, copy);
};
check(drifted((p) => { p.campuses[0].position = 0; }).result === false, 'a payload that grows a field on a campus is refused (the payload shape drifted)');
check(drifted((p) => { p.formations[0].id = 1; }).result === false, 'a payload that grows a field on a formation is refused');
check(drifted((p) => { delete p.formations[0].campuses; }).result === false, 'a payload that loses a field is refused');
check(drifted((p) => { p.extra = []; }).result === false, 'a payload with a key beyond {campuses, formations} is refused');
check(drifted((p) => { p.formations[0].campuses = ['mars']; }).result === false, 'a formation attached to a campus that is not in the grid is refused');
check(drifted((p) => { p.campuses = []; p.formations = []; }).result === false, 'an empty grid is refused (it would blank the enrolment)');
check(drifted((p) => { p.campuses[1].slug = p.campuses[0].slug; }).result === false, 'two campuses sharing a slug are refused');
check(write(policy, payload, { username: 'someone-else', type: 'internal' }).result === false, 'a caller other than the editor account is refused');
check(write(policy, 'not json').result === false, 'a document that is not JSON is refused');
const refusal = write(policy, 'not json').messages.join(' ');
check(/^refused:malformed: /.test(refusal), `the refusal carries the stable code core-service types (${refusal})`);
check(run(policy, { missing: true, data: { grid: JSON.stringify(payload) }, user: EDITOR }).result === false, 'a MiConnect without the group refuses, nothing written');

// A blueprint that keeps a list of its own is caught.
const stale = { ...expressions, campuses: 'return [{"label": "Saint-Etienne", "value": "saint-etienne"}]' };
check(parityFailures(stale, EDITED).length > 0, 'a hard-coded campus list is caught when the grid changes');
const staleFormations = { ...expressions, formations: 'return [{"label": "ICM", "value": "ICM"}]' };
check(parityFailures(staleFormations, KEPT).length > 0, 'a hard-coded formation list is caught');
const lax = { ...expressions, couple: 'return True' };
check(parityFailures(lax, KEPT).length > 0, 'a policy that accepts an unattached couple is caught');

process.exit(failed ? 1 : 0);
