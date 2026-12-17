/**
 * THE ROUTES THAT ALWAYS ANSWER JSON, so a body that is not JSON is not the API's (a captive portal's
 * page, a WAF's HTML, an edge's error page) and `trackedFetch` may call the server unreachable on it.
 *
 * Most routes cannot be read that way: some answer a binary or an empty body on purpose (media, a live
 * segment, a `204`, a void handler, nginx's HTML `401` from `auth_request`), and the header alone
 * cannot tell those from a portal's page (`trackedFetch`, `responseOrigin`). A route is listed here
 * only when EVERY SUCCESS it gives carries a JSON type. Errors are NOT read: nginx writes some of its own (an HTML 401 or 403 from `auth_request`, a 413) in front of these routes, and a status code is an answer. So only a 2xx without JSON proves a page that no layer of ours writes (a portal, followed through its redirect). `/api/version` has no `auth_request` and answers from core-service alone. The list is short on purpose:
 * the version probe (the reachability ladder's own question) and the two MLS writes a send waits on.
 */

/** Paths (without the query) whose every answer is JSON. */
const JSON_ROUTES: ReadonlySet<string> = new Set([
  '/api/version',
  '/api/mls/send',
  '/api/mls/commit',
]);

/** Whether `url` names a route listed in {@link JSON_ROUTES}. A relative URL is read as such. */
export function speaksJsonOnly(url: string): boolean {
  try {
    return JSON_ROUTES.has(new URL(url, 'http://canari.invalid').pathname);
  } catch (e) {
    console.debug(`[HTTP] the URL of a request could not be read for its route: ${String(e)}`);
    return false;
  }
}
