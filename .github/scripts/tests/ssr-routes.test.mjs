#!/usr/bin/env bun
/**
 * DOES THE ROUTE JUDGE FAIL WHEN THE SERVER'S PAGES DO?
 *
 * `.github/scripts/ssr-routes.mjs` judges the answers of the built server to the route table; the
 * server itself is started by `assert-frontend-build.mjs` (`ssrStartProblems`, tested in
 * `assert-frontend-build.test.mjs`) and the real build needs the generated WASM, so CI alone runs
 * them together (`checks.sh frontend-build`). What can be driven here is the judgement, against a
 * stub server in this process: one answering the whole table passes; a page answering 500, an
 * unsubstituted `/login` head and a `/login` head with no SEO block each fail; and the whole path
 * runs through `ssrStartProblems` on a stub `build/` (routes asked of the one server it started, its
 * output printed in a collapsed group).
 *
 * Usage: bun .github/scripts/tests/ssr-routes.test.mjs   (no network beyond loopback)
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ssrStartProblems } from '../assert-frontend-build.mjs';
import { ROUTE_TABLE, SEO_PLACEHOLDER, SEO_SUBSTITUTED, routeProblems } from '../ssr-routes.mjs';

let failures = 0;
const ok = (m) => console.log(`  ok   ${m}`);
const bad = (m) => {
  console.log(`  FAIL ${m}`);
  failures += 1;
};
const check = (cond, m) => (cond ? ok(m) : bad(m));

/** A stub server answering the route table, `override` changing one path's status or `/login`'s body. */
async function withStub(override, fn) {
  const table = Object.fromEntries(ROUTE_TABLE);
  const login = override.login ?? `<head><meta ${SEO_SUBSTITUTED} /></head>`;
  const server = createServer((req, res) => {
    res.statusCode = req.url === override.path ? override.status : (table[req.url] ?? 404);
    res.end(req.url === '/login' ? login : 'ok');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}

check(
  (await withStub({}, (base) => routeProblems(base))).length === 0,
  'a server answering the whole table passes'
);

const p500 = await withStub({ path: '/post/x', status: 500 }, (base) => routeProblems(base));
check(
  p500.some((p) => p.startsWith('/post/x answered 500')),
  `a page answering 500 fails, named (${p500[0] ?? 'no problem reported'})`
);

const unsub = await withStub(
  { login: `<meta name="${SEO_PLACEHOLDER}" data-canari-seo />` },
  (base) => routeProblems(base)
);
check(
  unsub.some((p) => p.includes('still carries the SEO marker')),
  'a /login head with its marker left in place fails'
);

const empty = await withStub({ login: '<head></head>' }, (base) => routeProblems(base));
check(
  empty.some((p) => p.includes(`no ${SEO_SUBSTITUTED} block`)),
  'a /login head with no SEO block at all fails'
);

// The whole path: a stub `build/` started as the image does, asked the table by `ssrStartProblems`
// itself. The stub needs only `node:http`, so it runs under the test's own runtime (bun): no node
// on the machine is assumed (the real build is asserted under node by `checks.sh frontend-build`).
const dir = mkdtempSync(join(tmpdir(), 'ssr-routes-test-'));
try {
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  const build = (broken) => `import { createServer } from 'node:http';
const table = ${JSON.stringify(Object.fromEntries(ROUTE_TABLE))};
const s = createServer((req, res) => {
  res.statusCode = ${JSON.stringify(broken)} === req.url ? 500 : (table[req.url] ?? 404);
  res.end(req.url === '/login' ? '<head><meta ${SEO_SUBSTITUTED} /></head>' : 'ok');
});
s.listen({ host: process.env.HOST, port: Number(process.env.PORT) }, () => {
  console.log('Listening on http://' + process.env.HOST + ':' + s.address().port);
});
`;
  writeFileSync(join(dir, 'index.js'), build(null));
  check(
    (await ssrStartProblems(dir, process.execPath, ROUTE_TABLE)).length === 0,
    'the started server is asked the table and passes'
  );
  writeFileSync(join(dir, 'index.js'), build('/profile/x'));
  const broken = await ssrStartProblems(dir, process.execPath, ROUTE_TABLE);
  check(
    broken.some((p) => p.startsWith('/profile/x answered 500')),
    'the started server is asked the table and a 500 fails'
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nssr-routes: every decision holds');
