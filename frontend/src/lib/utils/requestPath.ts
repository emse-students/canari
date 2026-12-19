/**
 * THE PATH A LOG LINE MAY NAME for a request: no origin, no query, and NO ID on the routes that would
 * tie a reporting-scheme dossier to an account (docs/wiki/vss-referents-space.md, "The screens").
 *
 * The in-app log ring keeps `console.log` and above outside the key store, in the log a member
 * exports, and `truncateLogIds` keeps 8-character prefixes: enough to link a dossier to the signer
 * its page looked up. So on `/api/vss/` every segment that is not one of the route's own words is
 * `:id`, and the device key lookup (asked for a report's signer) names neither user nor device.
 * One function, read by `apiFetch` and by the 401 renewal (`describeRequest`), so no request line
 * of either path can name them.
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

/** True for a path whose request lines say nothing below debug (`apiFetch`). */
export function isQuietRequestPath(path: string): boolean {
  return path.startsWith('/api/vss/') || /^\/api\/mls\/devices\/.+\/signature-keys$/.test(path);
}

/** The path of `url` as a log line names it: see the module comment. */
export function loggedRequestPath(url: string): string {
  const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
  if (/^\/api\/mls\/devices\/.+\/signature-keys$/.test(path)) {
    return '/api/mls/devices/:user/:device/signature-keys';
  }
  if (!path.startsWith('/api/vss/')) return path;
  return path
    .split('/')
    .map((segment) => (segment === '' || VSS_WORDS.has(segment) ? segment : ':id'))
    .join('/');
}
