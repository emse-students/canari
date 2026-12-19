/**
 * THE PATH A LOG LINE OR AN ERROR MESSAGE MAY NAME for a request: no origin, no query, and NO ID on
 * the routes that would tie a reporting-scheme dossier to an account
 * (docs/wiki/vss-referents-space.md, "The screens").
 *
 * The in-app log ring keeps `console.log` and above outside the key store, in the log a member
 * exports, and `truncateLogIds` keeps 8-character prefixes: enough to link a dossier to the signer
 * its page looked up. So on `/api/vss/` every segment that is not one of the route's own words is
 * `:id`, and the device key lookup (asked for a report's signer) names neither user nor device.
 *
 * ONE FACT: every place that turns a request URL into text goes through here - `apiFetch`, the 401
 * renewal (`describeRequest`), the deadline (`RequestDeadlineError`), `trackRequestOutcome`,
 * `NotFromApiError`, the relative-URL refusal, the MLS key lookup's failure detail. The match is made
 * on the path as nginx routes it (duplicate slashes merged, an encoded slash decoded), so a spelling
 * the server still routes there is redacted too.
 */
const VSS_WORDS = new Set([
  'api',
  'vss',
  'dispositifs',
  'dossiers',
  'entries',
  'notes',
  'restore',
  'chain',
  'blobs',
  'names',
]);

const KEY_LOOKUP = /^\/api\/mls\/devices\/.+\/signature-keys\/?$/;

/**
 * The path of `url` as every log line has always named it: an http(s) origin and the query dropped,
 * nothing else touched - so a path off the two routes comes out byte for byte as before.
 */
function bareOf(url: string): string {
  return url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
}

/** The path as matched: also no other scheme's origin and no fragment, which nothing routes on. */
function matchedOf(url: string): string {
  return routedOf(url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').split(/[?#]/)[0]);
}

/** The path as nginx routes it: an encoded slash decoded, duplicate slashes merged. */
function routedOf(path: string): string {
  return path.replace(/%2f/gi, '/').replace(/\/{2,}/g, '/');
}

/** True for a path whose request lines say nothing below debug: the two routes above. */
export function isQuietRequestPath(path: string): boolean {
  const routed = matchedOf(path);
  return routed.startsWith('/api/vss/') || KEY_LOOKUP.test(routed);
}

/**
 * The path of `url` as a log line names it: see the module comment. Any other path is named as it
 * always was (`bareOf`).
 */
export function loggedRequestPath(url: string): string {
  const routed = matchedOf(url);
  if (KEY_LOOKUP.test(routed)) return '/api/mls/devices/:user/:device/signature-keys';
  if (!routed.startsWith('/api/vss/')) return bareOf(url);
  return routed
    .split('/')
    .map((segment) => (segment === '' || VSS_WORDS.has(segment) ? segment : ':id'))
    .join('/');
}

/**
 * `text` with every URL or path of the two routes in it redacted as {@link loggedRequestPath} names
 * it, and every other byte kept: for a message built elsewhere (`String(e)` of a failed fetch, a
 * `where` handed in by a caller).
 */
export function redactRequestText(text: string): string {
  return text.replace(/(?:[a-z][a-z0-9+.-]*:\/\/[^\s/"'`]*)?\/[^\s"'`]*/gi, (found) => {
    // The punctuation a sentence puts after a url (`(... )`, `...: boom`, `... .`) is not part of
    // it: matched without it, put back after.
    // Closers too: `>`, `}`, and the curly quotes and guillemet (escaped: this file stays ASCII).
    const [, token, tail] = /^(.*?)([)\]}>,.:;!'"\u2019\u201d\u00bb]*)$/.exec(
      found
    ) as RegExpExecArray;
    return isQuietRequestPath(token) ? loggedRequestPath(token) + tail : found;
  });
}
