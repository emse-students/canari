/**
 * THE ROUTE TABLE THE BUILT SERVER IS ASKED, AND THE JUDGE OF ITS ANSWERS (audit of #2613, item 5).
 *
 * CI built the web target and never ASKED it for a page: a build that compiles and a server that
 * answers are two facts. `assert-frontend-build.mjs` (`ssrStartProblems`) already starts the server
 * as the SSR image runs it (node, a temporary copy with no `node_modules`, `NODE_ENV=production`);
 * once it is listening, THIS table is asked of that same process - one server, one spawn, one ready
 * line. It asks each path of {@link ROUTE_TABLE}, asserts each status, and asserts that `/login`'s
 * head had its SEO marker substituted.
 *
 * NO BACKEND IS REACHABLE THERE, AND THAT IS PART OF WHAT IT PROVES. The pages whose head is enriched
 * from social-service (`/post/x`, `/profile/x`, `/associations/x`) find no host. `serverSeo.ts`
 * serves the generic head then, flagged degraded (a `[SEO] DEGRADED` line, which the gate prints), and
 * the page answers 200. A page that answers 500 for that reason is a page that breaks whenever a
 * backend is down, so it is NOT listed as an exception. Every row is expected to pass with no backend.
 *
 * Nothing here is timed: the only bound is the build step's `timeout-minutes` in `ci.yml`.
 */

/** Each path the audit of #2613 booted by hand, with the status it must answer. */
export const ROUTE_TABLE = [
  ['/login', 200],
  ['/posts', 200],
  ['/', 200],
  ['/associations/x', 200],
  ['/post/x', 200],
  ['/profile/x', 200],
  ['/c/join/x', 200],
  ['/sitemap.xml', 200],
  ['/robots.txt', 200],
  ['/app-shell', 200],
  ['/_app/version.json', 200],
  ['/a-path-no-route-matches', 404],
];

/**
 * What `/login`'s head must carry once the server wrote it: the marker `hooks.server.ts`
 * (`SEO_MARKER`) replaces is gone, and the block that replaced it is there.
 */
export const SEO_PLACEHOLDER = 'canari-seo-placeholder';
export const SEO_SUBSTITUTED = 'data-canari-seo';

/**
 * Asks every path of `table` of the server at `base`, and returns one sentence per violation.
 *
 * @param {string} base
 * @param {Array<[string, number]>} [table]
 * @returns {Promise<string[]>}
 */
export async function routeProblems(base, table = ROUTE_TABLE) {
  const problems = [];
  for (const [path, want] of table) {
    let res;
    try {
      res = await fetch(`${base}${path}`, { redirect: 'manual' });
    } catch (e) {
      problems.push(`${path}: no answer (${e instanceof Error ? e.message : String(e)})`);
      continue;
    }
    const body = await res.text();
    console.log(`[SSR_ROUTES] ${path} -> ${res.status} (want ${want})`);
    if (res.status !== want) {
      problems.push(`${path} answered ${res.status}, not ${want}`);
      continue;
    }
    if (path === '/login') {
      if (body.includes(SEO_PLACEHOLDER)) {
        problems.push(
          `/login still carries the SEO marker (${SEO_PLACEHOLDER}): the head was not substituted`
        );
      } else if (!body.includes(SEO_SUBSTITUTED)) {
        problems.push(
          `/login carries no ${SEO_SUBSTITUTED} block: the head substitution wrote nothing`
        );
      }
    }
  }
  return problems;
}
