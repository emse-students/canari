import { MOBILE_APP_PROTOCOL } from '$lib/mobile/appSiteAssociation';

/**
 * A link of OUR scheme, split into the parts every consumer reads: `fr.emse.canari://<name>/<path>?<query>#<hash>`.
 * `name` is what a URL parser would call the host; `pathname` keeps its leading slash (or is empty).
 */
export interface OwnLink {
  name: string;
  pathname: string;
  search: string;
  hash: string;
  searchParams: URLSearchParams;
}

/**
 * THE ONE PARSE OF OUR OWN SCHEME'S LINKS, from the string - never from `new URL`. The scheme is
 * ours and its grammar is fixed, but the engine's URL parser is not: a WebView older than Chromium
 * ~125 (measured: 124 on the Android 15 emulator image) does not parse the host of a NON-special
 * scheme, so `new URL('fr.emse.canari://callback/x')` gives host "" and pathname `//callback/x`, and
 * every host table read "" (the sign-in code was never exchanged). Newer engines parse an opaque
 * host, so the same code worked on the bench phone. Android 15's stock Chrome also hands the
 * callback over as `scheme:///callback`, three slashes. Every spelling - any run of slashes after
 * the colon - reads the same here, so no consumer depends on the engine.
 *
 * Returns null for a string of any other scheme (web links stay with `new URL`).
 */
export function parseOwnLink(raw: string): OwnLink | null {
  // What the URL parser does to every input before reading it: outer whitespace trimmed, tabs and
  // newlines removed - so a link the engine routed is a link this routes.
  const link = raw.trim().replace(/[\t\n\r]/g, '');
  if (!link.toLowerCase().startsWith(MOBILE_APP_PROTOCOL)) return null;
  let rest = link.slice(MOBILE_APP_PROTOCOL.length).replace(/^\/*/, '');
  let hash = '';
  const hashAt = rest.indexOf('#');
  if (hashAt >= 0) {
    hash = rest.slice(hashAt);
    rest = rest.slice(0, hashAt);
  }
  let search = '';
  const queryAt = rest.indexOf('?');
  if (queryAt >= 0) {
    search = rest.slice(queryAt);
    rest = rest.slice(0, queryAt);
  }
  const slashAt = rest.indexOf('/');
  const name = slashAt >= 0 ? rest.slice(0, slashAt) : rest;
  const pathname = slashAt >= 0 ? rest.slice(slashAt) : '';
  return { name, pathname, search, hash, searchParams: new URLSearchParams(search) };
}
