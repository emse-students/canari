#!/usr/bin/env bun
/**
 * EVERY HTTP ROUTE THE BACKEND SERVES HAS A CALLER, OR IS A DECLARED EXCEPTION (owner, 2026-12-23).
 *
 * "Il faut que les routes serveurs correspondent a ce qui est faisable dans l'app ... sauf exception,
 * [une route jamais appelee] indique ou bien un manque dans l'interface, ou bien une surface
 * d'attaque potentielle a retirer." The enumerators are `lib/route-callers.mjs`, the exceptions and
 * the dated list of orphans still to decide are `lib/route-callers-exceptions.mjs`, and
 * `docs/wiki/route-callers.md` says how each side is read and what the scan cannot see.
 *
 * Fails on: a served route with no caller and no entry; an entry whose route is gone or has gained
 * a caller; an entry without its category's fields; a scan below its floors (a broken enumerator
 * must not pass for a clean codebase). Self-checks first prove the judge itself can fail.
 *
 * Run by `make test-ci-scripts`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ROOT,
  SCAN_FLOORS,
  candidateCovers,
  countNestControllers,
  matchRoutes,
  stripCodeComments,
  checkRouteCallers,
  collectCallers,
  parseAxumRouter,
  parseNestController,
  pathCandidates,
  servedRoutes,
} from '../lib/route-callers.mjs';
import { CATEGORIES, EXCEPTIONS, ORPHANS_TO_DECIDE } from '../lib/route-callers-exceptions.mjs';

const selfFailures = [];
const expect = (what, ok) => {
  if (!ok) selfFailures.push(`SELF-CHECK: ${what}`);
};

// --- The parsers read what they claim to read. ---
const nest = parseNestController(`
  // @Get('commented')
  @Controller('things')
  export class A {
    @Get() list() {}
    @Post(':id/go') go() {}
    @Delete('x') del() {}
  }
  @Controller()
  export class B { @Put('bare') put() {} }
`);
expect(
  'Nest controllers: prefix, empty path, params, comments, a second controller',
  JSON.stringify(nest) ===
    JSON.stringify([
      { method: 'GET', path: '/things' },
      { method: 'POST', path: '/things/:id/go' },
      { method: 'DELETE', path: '/things/x' },
      { method: 'PUT', path: '/bare' },
    ])
);
const axum = parseAxumRouter(`
  let app = Router::new()
      .route("/api/health", get(h))
      .route("/api/presence", get(a).post(b))
      .with_state(s);
  let t = Router::new().route("/api/test", get(x));
`);
expect(
  'Axum: methods of one route, and only the first router',
  JSON.stringify(axum.map((r) => `${r.method} ${r.path}`)) ===
    JSON.stringify(['GET /api/health', 'GET /api/presence', 'POST /api/presence'])
);

// --- The matcher joins a caller to a route, and only that one. ---
const covers = (text, route, opts) =>
  pathCandidates(text, opts).some((c) => candidateCovers(c, route));
expect(
  'a full /api path with a template parameter',
  covers('`${u()}/api/things/${id}/go`', ['things', ':', 'go'])
);
expect('a suffix after an interpolation', covers('`${base}/go`', ['things', ':', 'go']));
expect('a page link is not a caller', !covers("goto('/things/x/go')", ['things', ':', 'go']));
expect(
  'a comment is not a caller',
  !covers('// fetch(`${u()}/api/things/${id}/go`)', ['things', ':', 'go'])
);
expect(
  'a wrong word is not a caller',
  !covers('`${u()}/api/things/${id}/stop`', ['things', ':', 'go'])
);
expect(
  "a caller's wildcard never meets a route LITERAL (the review of #5230: `associations/slug/${slug}` must not cover `:id/push-mute`)",
  !covers('`${u()}/api/associations/slug/${slug}`', ['associations', ':', 'push-mute'])
);
expect(
  'a route parameter still takes a literal word',
  covers('`${u()}/api/associations/abc/push-mute`', ['associations', ':', 'push-mute'])
);
expect(
  'a controller with an argument shape the parser cannot read is counted as unread',
  countNestControllers('@Controller(PREFIX) class A {}') === 0 &&
    (stripCodeComments('@Controller(PREFIX) class A {}').match(/@Controller\(/g) ?? []).length === 1
);
expect('a service in its own tree is not its own caller', !callsItself());
expect(
  'a service helper literal',
  covers("deliveryUrl('internal/push/notify')", ['internal', 'push', 'notify'])
);

function callsItself() {
  const route = { service: 'core-service', method: 'GET', path: '/api/x/y' };
  const own = { segs: ['x', 'y'], api: true, after: false, file: 'apps/core-service/src/a.ts' };
  return matchRoutes([route], [own])[0].callers.length > 0;
}

// --- The judge fails on each thing it is there to fail on. ---
const fakeRoute = { service: 'core-service', method: 'GET', path: '/api/lonely' };
const judge = (over) =>
  checkRouteCallers({
    routes: [fakeRoute],
    candidates: [],
    files: [],
    exceptions: [],
    orphans: [],
    categories: CATEGORIES,
    readFile: () => null,
    ...over,
  });
expect(
  'an EMPTY scan fails its control',
  judge({}).some((f) => f.startsWith('CONTROL'))
);

// A scan that meets the floors, with one route nobody calls.
const filler = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const padded = () => {
  const routes = [];
  for (const [service, floor] of Object.entries(SCAN_FLOORS.perService)) {
    routes.push(
      ...filler(Math.max(floor, Math.ceil(SCAN_FLOORS.routes / 6)), (i) => ({
        service,
        method: 'GET',
        path: `/api/${service}/r${i}`,
      }))
    );
  }
  const candidates = routes.map((r) => ({
    segs: r.path.split('/').filter(Boolean).slice(1),
    api: true,
    after: false,
    file: 'x',
  }));
  return {
    routes,
    candidates: candidates.concat(
      filler(SCAN_FLOORS.candidates, () => ({ segs: ['zz'], api: true, after: false, file: 'x' }))
    ),
    files: filler(SCAN_FLOORS.callerFiles, (i) => `f${i}`),
    exceptions: [],
    orphans: [],
    categories: CATEGORIES,
    readFile: () => null,
  };
};
const base = padded();
expect('a fully called scan passes', checkRouteCallers(base).length === 0);
const lonely = { ...base, routes: [...base.routes, fakeRoute] };
expect(
  'a route with no caller and no entry fails',
  checkRouteCallers(lonely).some((f) => f.startsWith('NO CALLER'))
);
expect(
  'an exception names it: passes',
  checkRouteCallers({
    ...lonely,
    exceptions: [{ route: 'GET /api/lonely', category: 'edge-alias', reason: 'r' }],
  }).length === 0
);
expect(
  'an exception for a route that is gone fails',
  checkRouteCallers({
    ...base,
    exceptions: [{ route: 'GET /api/gone', category: 'edge-alias', reason: 'r' }],
  }).some((f) => f.startsWith('STALE'))
);
expect(
  'an exception for a route that has a caller fails',
  checkRouteCallers({
    ...base,
    exceptions: [{ route: `GET ${base.routes[0].path}`, category: 'edge-alias', reason: 'r' }],
  }).some((f) => f.startsWith('STALE'))
);
expect(
  'a category without its field fails',
  checkRouteCallers({
    ...lonely,
    exceptions: [{ route: 'GET /api/lonely', category: 'legacy-shim', reason: 'r' }],
  }).some((f) => f.includes("needs 'removal'"))
);
expect(
  'evidence that is not in the file fails',
  checkRouteCallers({
    ...lonely,
    exceptions: [
      {
        route: 'GET /api/lonely',
        category: 'built-indirectly',
        reason: 'r',
        evidence: { file: 'a', includes: 'b' },
      },
    ],
  }).some((f) => f.includes('evidence'))
);
expect(
  'a built-ahead entry without its slice fails',
  checkRouteCallers({
    ...lonely,
    exceptions: [{ route: 'GET /api/lonely', category: 'built-ahead', reason: 'r' }],
  }).some((f) => f.includes("needs 'callerSlice'"))
);
// The fixture paths are built from parts: written whole they would read as citations of pages that do not exist.
const WIKI = ['docs', 'wiki'].join('/');
const PLAN = `${WIKI}/backlog.d/p.md`;
const NOT_A_PLAN = `${WIKI}/x.md`;
const README = `${WIKI}/backlog.d/README.md`;
const R = '`GET /api/lonely`';
const ahead = (over = {}) => ({
  route: 'GET /api/lonely',
  category: 'built-ahead',
  callerSlice: 's',
  reason: 'r',
  evidence: { file: PLAN, includes: R },
  ...over,
});
const withPlan = (text, entry = ahead()) => ({
  ...lonely,
  exceptions: [entry],
  readFile: (f) => (f === entry.evidence.file ? text : null),
});
const GOOD = `## P2 - x\n\ntarget: 1.12.4\n\n${R}\n`;
expect(
  'a built-ahead entry backed by a planned backlog entry naming the route passes',
  checkRouteCallers(withPlan(GOOD)).length === 0
);
expect(
  'a built-ahead entry whose backlog entry is gone (shipped, deleted) fails',
  checkRouteCallers(withPlan(null)).some((f) => f.includes("'target: <version>'"))
);
expect(
  'a built-ahead entry whose backlog entry has no target fails',
  checkRouteCallers(withPlan(`## P2 - x\n\n${R}\n`)).some((f) => f.includes("'target: <version>'"))
);
expect(
  'a target that is not the first line under the title does not count',
  checkRouteCallers(withPlan(`## P2 - x\n\nsome prose\n\ntarget: 1.12.4\n${R}\n`)).some((f) =>
    f.includes("'target: <version>'")
  )
);
expect(
  'a built-ahead entry whose evidence is not a backlog entry fails',
  checkRouteCallers(
    withPlan(GOOD, ahead({ evidence: { file: NOT_A_PLAN, includes: R } }))
  ).some((f) => f.includes('backlog.d'))
);
expect(
  'the backlog README is never valid evidence',
  checkRouteCallers(
    withPlan(GOOD, ahead({ evidence: { file: README, includes: R } }))
  ).some((f) => f.includes('not the README'))
);
expect(
  'an evidence string that is not exactly the backticked route fails (a prefix of another route would match)',
  checkRouteCallers(
    withPlan(GOOD + 'GET /api/lonely/more\n', ahead({ evidence: { file: PLAN, includes: 'GET /api/lonely' } }))
  ).some((f) => f.includes('in backticks, exactly'))
);
expect(
  'an orphan with nothing found fails',
  checkRouteCallers({ ...lonely, orphans: [{ route: 'GET /api/lonely' }] }).some((f) =>
    f.includes('recommendation')
  )
);

// --- The real scan. ---
const routes = servedRoutes(ROOT);
const { candidates, files } = collectCallers(ROOT);
const failures = [
  ...selfFailures,
  ...checkRouteCallers({
    routes,
    candidates,
    files,
    exceptions: EXCEPTIONS,
    orphans: ORPHANS_TO_DECIDE,
    categories: CATEGORIES,
    readFile: (file) => {
      try {
        return readFileSync(join(ROOT, file), 'utf8');
      } catch {
        return null;
      }
    },
  }),
];

if (failures.length > 0) {
  for (const failure of failures) console.error(`FAIL  ${failure}`);
  process.exit(1);
}
console.log(
  `OK: ${routes.length} served routes, ${candidates.length} caller paths in ${files.length} files; ` +
    `${EXCEPTIONS.length} declared exceptions, ${ORPHANS_TO_DECIDE.length} orphans to decide (see docs/wiki/route-callers.md).`
);
