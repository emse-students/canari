#!/usr/bin/env bun
/**
 * THE NGINX ACCESS LOG NEVER RECORDS A BEARER TOKEN, NOR A GIF SEARCH.
 *
 * Production, 2026-10-06: every `GET /api/ws?...&token=<JWT>` line of the container's access log
 * carried a live access token (1 h). The client sends it in the query on purpose (Tauri and proxies
 * that drop the `canari_ws_token` cookie), so the fix is in what is WRITTEN, not in the request.
 * The shape that keeps it fixed:
 *
 * - the log format never prints `$request` or `$request_uri` raw, only `$logged_request_uri`, the
 *   `map` that redacts every `token=` query value;
 * - the server block declares the `access_log` ITSELF: one declared at http level would ADD to the
 *   base image's `main` and leave the unredacted line beside the redacted one;
 * - no location overrides it with another format (`access_log off;` is allowed: it records nothing);
 * - a `/api/mls/gifs` line drops its whole query: the route exists so a search is never tied to the
 *   reader's address, and this line carries the address. The GIF relay (`/api/mls/gifs/media`) keeps
 *   its own path and drops its query too: it names which GIF the reader loaded.
 * - a guest receipt page (`/f/<id>/receipt?receipt=`) drops its query: the receipt is a paying
 *   guest's only proof of the answer (paid public forms WP-P2).
 * - a legacy presence read (`/api/presence?users=`) drops its query: it names every user a member
 *   watches, and its length tripped a log scanner (2026-10-28). Current clients POST the ids.
 * - a URL carrying a capability (2026-10-28): the link previews and the link check drop their
 *   query, the OIDC callback its query, an invite route keeps its path with the token replaced -
 *   and a join path quoted percent-encoded in a query too. The `token` key spelled twice,
 *   percent-encoded, in another case or as an array drops the whole query (a map rewrites ONE
 *   occurrence). The route map and the token map are chained, so both apply to one line.
 * - a socket's whole query and a form's id (2026-11-23): `/api/ws?...` drops its query (it paired the
 *   client address with the `userId`), and `/api/forms/<id>/submit` and `/api/public/forms/<id>/submit`
 *   keep their route and lose the id (an anonymous answer's address beside the form it answered).
 * - the referer field goes through its own map: one naming any of those keeps its origin only.
 * - THE AUTH SUBREQUEST'S ERROR LOG is at `crit` too (review of #4323): an error in
 *   `/internal/auth/verify` is logged with the client's raw request line, so it would carry every
 *   authenticated route's query.
 * - THE SOCKET LOCATIONS' ERROR LOG (2026-12-31): `/api/ws` keeps `crit` (its query can still carry a
 *   CanaQuiz guest pass); `/api/mail/relay` and `/api/call`, which carry a single-use ticket only, run at
 *   the server default. The calendar feed, polled with a bearer subscription token in its query, keeps
 *   its own `error_log` at `crit` or above.
 *
 * Every rule has a case that must be redacted and a near-miss that must stay readable.
 *
 * STATIC (CI has no Docker daemon); the behaviour was run against nginx:stable-alpine on 2026-10-06
 * with five request lines, one log line each, the token redacted and `xtoken=` left alone; and again
 * on 2026-10-28 with the built image, the capability routes and referers below: no secret in the log.
 *
 * Usage: bun .github/scripts/tests/access-log-redaction.test.mjs [repo-root]
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(process.argv[2] ?? join(import.meta.dirname, '..', '..', '..'));
const nginx = readFileSync(join(ROOT, 'infrastructure', 'local', 'Dockerfile.frontend'), 'utf8');
const failures = [];
const fail = (msg) => failures.push(msg);

// One directive per line, Dockerfile continuation and comments dropped. The config is written by
// `printf`, so a literal percent sign is spelled `%%` in the Dockerfile and read back as one here.
const lines = nginx
  .split('\n')
  .map((l) =>
    l
      .replace(/\\n\\$/, '')
      .replace(/%%/g, '%')
      .trim()
  )
  .filter((l) => !l.startsWith('#'));

const logFormats = lines.filter((l) => /^log_format\s/.test(l));
// `access_log off;` in a location writes nothing, so it cannot leak a token (the health probe uses
// it: a line every 30 s per replica would be noise). Any other access_log, a second format, still
// counts and is refused.
const accessLogs = lines.filter((l) => /^access_log\s/.test(l) && !/^access_log\s+off\s*;$/.test(l));

if (logFormats.length !== 1) fail(`expected exactly one log_format, found ${logFormats.length}`);
const format = logFormats[0] ?? '';
const formatName = format.match(/^log_format\s+(\S+)/)?.[1] ?? '';
if (/\$request(?![_\w])/.test(format) || /\$request_uri/.test(format)) {
  fail('the log format prints $request or $request_uri raw - the token would be logged');
}
if (!/\$logged_request_uri/.test(format)) fail('the log format does not print $logged_request_uri');
// The diagnostic tail (2026-10-18): what lets one line say why a preview was slow, compressed or
// degraded. Asserted PRESENT, and the format asserted free of the two request headers that would
// turn a duration field into a credential leak.
for (const field of [
  'rt=$request_time',
  'urt=$upstream_response_time',
  'ust=$upstream_status',
  'ce=$sent_http_content_encoding',
  'deg=$sent_http_x_canari_degraded',
]) {
  if (!format.includes(field)) fail(`the log format lacks the diagnostic field ${field}`);
}
if (/\$http_(cookie|authorization)|\$cookie_/.test(format)) {
  fail('the log format prints a cookie or an authorization header');
}
if (formatName === 'main') fail('the format is named `main`, a duplicate of the base image');

/**
 * A `map <source> <target>` block, compiled to a function: its regex rules run in ITS order (first
 * match wins, as in nginx; nginx's PCRE and JS agree on these), `~*` is case-insensitive, a value
 * naming captures is expanded from them, and a default naming the source variable is the input
 * unchanged. Returns null when the block is missing or has no regex rule.
 */
const compileMap = (source, target) => {
  const body = lines
    .join('\n')
    .match(new RegExp(`map \\$${source} \\$${target} \\{([\\s\\S]*?)\\n\\}`))?.[1];
  if (!body) return null;
  const rules = [...body.matchAll(/"(~\*?)\^([^"]*)"\s+"([^"]*)";/g)].map((m) => ({
    re: new RegExp(`^${m[2]}`, m[1] === '~*' ? 'i' : ''),
    value: m[3],
  }));
  // An exact key wins over every regex in nginx, whatever its position.
  const exact = new Map(
    [...body.matchAll(/^\s*"([^~"][^"]*|)"\s+"([^"]*)";/gm)].map((m) => [m[1], m[2]])
  );
  if (rules.length === 0) return null;
  if (!new RegExp(`default \\$${source};`).test(body)) return null;
  const apply = (input) => {
    if (exact.has(input)) return exact.get(input);
    for (const { re, value } of rules) {
      const m = input.match(re);
      if (m) return value.replace(/\$\{(\w+)\}/g, (_, g) => m.groups?.[g] ?? '');
    }
    return input;
  };
  apply.rules = rules;
  return apply;
};

// THE LINE ITSELF, field for field: the stock `main` shape with the two redacted variables in place
// of `$request` and `$http_referer`, and the diagnostic tail. A lost space between two quoted fields
// still parses as a log line and splits every field after it wrongly.
const EXPECTED_FORMAT =
  'log_format canari_redacted "$remote_addr - $remote_user [$time_local] ' +
  '\\\\"$request_method $logged_request_uri $server_protocol\\\\" $status $body_bytes_sent ' +
  '\\\\"$logged_http_referer\\\\" \\\\"$http_user_agent\\\\" \\\\"$http_x_forwarded_for\\\\" ' +
  'rt=$request_time urt=$upstream_response_time ust=$upstream_status ' +
  'ce=$sent_http_content_encoding deg=$sent_http_x_canari_degraded";';
if (format !== EXPECTED_FORMAT) fail(`the log format is not the expected line:\n  ${format}`);

// The format prints the referer only through its redacting map.
if (/\$http_referer/.test(format)) fail('the log format prints $http_referer raw');
if (!/\$logged_http_referer/.test(format))
  fail('the log format does not print $logged_http_referer');

// Two maps, chained: the route rules, then the token rules on their output.
const routeMap = compileMap('request_uri', 'route_redacted_request_uri');
const tokenMap = compileMap('route_redacted_request_uri', 'logged_request_uri');
const refererMap = compileMap('http_referer', 'logged_http_referer');
if (!routeMap) fail('the `map $request_uri $route_redacted_request_uri` redaction is missing');
if (!tokenMap) fail('the `map $route_redacted_request_uri $logged_request_uri` is missing');
if (!refererMap) fail('the `map $http_referer $logged_http_referer` redaction is missing');
if (routeMap && tokenMap && refererMap) {
  {
    const apply = (uri) => tokenMap(routeMap(uri));
    const cases = [
      // The socket's whole query goes (2026-11-23): its token, and the userId that paired the client
      // address with an account. The bare route and a longer path stay.
      ['/api/ws?userId=u1&token=eyJSECRET.abc&deviceId=d1', '/api/ws?query-redacted'],
      ['/api/ws?token=eyJSECRET', '/api/ws?query-redacted'],
      // A single-use ticket (docs/wiki/services/socket-ticket.md) rides the same query, so it goes with it.
      ['/api/ws?device_id=d1&ticket=eyJSECRET', '/api/ws?query-redacted'],
      ['/api/ws?%75serId=u1', '/api/ws?query-redacted'],
      ['/api/ws', '/api/ws'],
      ['/api/ws/?userId=u1&token=eyJSECRET', '/api/ws?query-redacted'],
      ['/api/wsx?userId=keep', '/api/wsx?userId=keep'],
      // The mail relay's single-use ticket rides its query too (a refused upgrade is logged by nginx).
      ['/api/mail/relay?ticket=eyJSECRET&use=watch&cid=abc123', '/api/mail/relay?query-redacted'],
      ['/api/mail/relay?token=eyJSECRET', '/api/mail/relay?query-redacted'],
      ['/api/mail/relay/?ticket=eyJSECRET', '/api/mail/relay?query-redacted'],
      ['/api/mail/relay', '/api/mail/relay'],
      ['/api/mail/relayx?ticket=keep', '/api/mail/relayx?ticket=keep'],
      // The call socket's single-use ticket rides its query too; /api/calls/... (REST) keeps its own.
      ['/api/call?ticket=eyJSECRET', '/api/call?query-redacted'],
      ['/api/call/?ticket=eyJSECRET', '/api/call?query-redacted'],
      ['/api/call?token=eyJSECRET', '/api/call?query-redacted'],
      ['/api/call', '/api/call'],
      ['/api/calls/ongoing?groupId=g1', '/api/calls/ongoing?groupId=g1'],
      // A form's submit routes keep the route and lose the id (2026-11-23): an anonymous answer's
      // address no longer sits beside the form it answered. Anything else under /forms/ stays.
      ['/api/forms/9b2f-1c/submit', '/api/forms/redacted/submit'],
      ['/api/public/forms/9b2f-1c/submit', '/api/public/forms/redacted/submit'],
      ['/api/public/forms/9b2f-1c/submit?x=1', '/api/public/forms/redacted/submit'],
      ['/api/forms/9b2f-1c/submit/', '/api/forms/redacted/submit'],
      ['/api/forms/9b2f-1c/submit/?x=1', '/api/forms/redacted/submit'],
      ['/api/public/forms/9b2f-1c/submit/', '/api/public/forms/redacted/submit'],
      ['/api/public/forms/9b2f-1c/submit/?x=1', '/api/public/forms/redacted/submit'],
      ['/api/forms/9b2f-1c', '/api/forms/9b2f-1c'],
      ['/api/forms/9b2f-1c/submissions', '/api/forms/9b2f-1c/submissions'],
      ['/api/forms/9b2f-1c/submit/extra', '/api/forms/9b2f-1c/submit/extra'],
      ['/api/forms/submit', '/api/forms/submit'],
      ['/api/public/forms/receipts/confirm', '/api/public/forms/receipts/confirm'],
      ['/x?xtoken=keep&a=b', '/x?xtoken=keep&a=b'],
      ['/plain', '/plain'],
      // A GIF search: the whole query goes, whatever it carries (2026-10-16).
      ['/api/mls/gifs?q=chat%20noir&page=2', '/api/mls/gifs?query-redacted'],
      ['/api/mls/gifs?page=1&q=x&token=eyJSECRET', '/api/mls/gifs?query-redacted'],
      ['/api/mls/gifsy?q=keep', '/api/mls/gifsy?q=keep'],
      // The GIF relay: which GIF, beside the reader's address, is not logged either (2026-10-18).
      [
        '/api/mls/gifs/media?url=https%3A%2F%2Fstatic.klipy.com%2Fii%2Fa%2Fb.gif&t=abc',
        '/api/mls/gifs/media?query-redacted',
      ],
      // A mail sender's Gravatar: the hash of a sender's address, beside the reader's (2026-11-30).
      [`/api/mls/mail/gravatar?h=${'a'.repeat(64)}`, '/api/mls/mail/gravatar?query-redacted'],
      ['/api/mls/mail/gravatars?h=keep', '/api/mls/mail/gravatars?h=keep'],
      // Whatever its case or a trailing slash: the route a client may spell either way (review of #4323).
      [`/API/MLS/Mail/Gravatar?h=${'a'.repeat(64)}`, '/api/mls/mail/gravatar?query-redacted'],
      [`/api/mls/mail/gravatar/?h=${'a'.repeat(64)}`, '/api/mls/mail/gravatar?query-redacted'],
      ['/api/mls/gifs/media/?url=x&t=y', '/api/mls/gifs/media?query-redacted'],
      ['/API/MLS/GIFS/MEDIA?url=x&t=y', '/api/mls/gifs/media?query-redacted'],
      // A paying guest's receipt, its only proof of the answer (2026-10-22): the query goes.
      [
        '/f/abc-123/receipt?receipt=Q2FuYXJpU0VDUkVUcmVjZWlwdA',
        '/f/abc-123/receipt?query-redacted',
      ],
      ['/f/abc-123/receipt?x=1&receipt=SECRET', '/f/abc-123/receipt?query-redacted'],
      ['/f/abc-123/receipt', '/f/abc-123/receipt'],
      ['/f/abc-123?receipt=keep', '/f/abc-123?receipt=keep'],
      // The legacy presence read names every watched user (2026-10-28): the query goes.
      [`/api/presence?users=${'a'.repeat(64)},${'b'.repeat(64)}`, '/api/presence?query-redacted'],
      ['/api/presence', '/api/presence'],
      ['/api/admin/presence', '/api/admin/presence'],
      ['/api/presences?users=keep', '/api/presences?users=keep'],
      // The token key, however it is spelled (2026-10-28): twice, percent-encoded, another case,
      // an array. Each loses its whole query; `xtoken` and a value that merely says token stay.
      ['/x?token=A&x=1&token=B', '/x?query-redacted'],
      ['/x?%74oken=SECRET&a=b', '/x?query-redacted'],
      ['/x?a=b&%74%6F%6B%65%6E=SECRET', '/x?query-redacted'],
      ['/x?TOKEN=SECRET', '/x?TOKEN=redacted'],
      ['/x?token[]=SECRET', '/x?query-redacted'],
      ['/x?token%5B%5D=SECRET', '/x?query-redacted'],
      ['/x?userId=u1&token=SECRET&deviceId=d1', '/x?userId=u1&token=redacted&deviceId=d1'],
      ['/x?xtoken=a&ytoken=b', '/x?xtoken=a&ytoken=b'],
      ['/x?%78token=keep', '/x?%78token=keep'],
      ['/x?q=token%3Dkeep', '/x?q=token%3Dkeep'],
      ['/x?tokens=keep', '/x?tokens=keep'],
      // The link previews and the link check: which URL a reader opened (2026-10-28).
      [
        '/api/mls/link-preview?url=https%3A%2F%2Fa.example%2Fp',
        '/api/mls/link-preview?query-redacted',
      ],
      [
        '/api/mls/link-preview/image?url=https%3A%2F%2Fa.example%2Fi.png&t=tkt',
        '/api/mls/link-preview/image?query-redacted',
      ],
      ['/api/mls/link-safety?url=https%3A%2F%2Fa.example', '/api/mls/link-safety?query-redacted'],
      ['/api/mls/link-previews?url=keep', '/api/mls/link-previews?url=keep'],
      ['/api/mls/link-preview', '/api/mls/link-preview'],
      // The OIDC callback's one-time code (2026-10-28).
      ['/auth/callback?code=SECRET&state=S', '/auth/callback?query-redacted'],
      ['/auth/callback/?code=SECRET&state=S', '/auth/callback/?query-redacted'],
      ['/auth/callbacks?code=keep', '/auth/callbacks?code=keep'],
      // The phone apps' https return carries the same code (2027-01-02).
      ['/auth/mobile-callback?code=SECRET&state=S', '/auth/mobile-callback?query-redacted'],
      ['/auth/mobile-callback/?code=SECRET&state=S', '/auth/mobile-callback/?query-redacted'],
      ['/auth/mobile-callbacks?code=keep', '/auth/mobile-callbacks?code=keep'],
      ['/auth/callback//?code=keep', '/auth/callback//?code=keep'],
      ['/auth/login?code=keep', '/auth/login?code=keep'],
      // "Voir en tant que" leaves NO trace (owner, 2026-12-19): the member it reads as is in the query.
      ['/api/posts/admin/view-as?asUserId=u-1&feed=all', '/api/posts/admin/view-as?query-redacted'],
      [
        '/api/posts/admin/view-as/post/p-1?asUserId=u-1',
        '/api/posts/admin/view-as/post/p-1?query-redacted',
      ],
      ['/api/posts/admin/view-as/?asUserId=u-1', '/api/posts/admin/view-as?query-redacted'],
      ['/api/posts/admin/view-ass?x=keep', '/api/posts/admin/view-ass?x=keep'],
      // Express routes case-insensitively, so the rule must too.
      ['/api/posts/Admin/View-As?asUserId=u-1', '/api/posts/Admin/View-As?query-redacted'],
      // The PAGE carries the member in its path: a reload or a deep link must not log it.
      ['/admin/people/u-1/view-as', '/admin/people/redacted/view-as'],
      ['/admin/people/u-1/view-as/?x=1', '/admin/people/redacted/view-as'],
      ['/ADMIN/people/u-1/View-As?x=1', '/ADMIN/people/redacted/View-As'],
      ['/admin/people/u-1', '/admin/people/u-1'],
      ['/admin/people/u-1/view-as-not?x=keep', '/admin/people/u-1/view-as-not?x=keep'],
      // A user's avatar carries the viewer's avatar token in `t` (2026-11-03): the query goes.
      ['/api/users/u-1/avatar?t=SID.20000.MACSECRET', '/api/users/u-1/avatar?query-redacted'],
      ['/api/users/u-1/avatar?x=1&t=SECRET', '/api/users/u-1/avatar?query-redacted'],
      ['/api/users/u-1/avatar', '/api/users/u-1/avatar'],
      ['/api/users/u-1/avatars?t=keep', '/api/users/u-1/avatars?t=keep'],
      ['/api/users/u-1/avatar/x?t=keep', '/api/users/u-1/avatar/x?t=keep'],
      // An invite token in a path - its whole segment, whatever its alphabet (base64url today, a
      // percent-encoded byte tomorrow) - and quoted in a login returnTo, which loses its whole query
      // so a second invite in it cannot survive the first (2026-10-28).
      ['/c/join/INVITE-SECRET', '/c/join/redacted'],
      ['/g/join/INVITE-SECRET', '/g/join/redacted'],
      ['/c/join/Ab_9-x%41SECRET', '/c/join/redacted'],
      ['/c/join/%41SECRET', '/c/join/redacted'],
      ['/c/join/INVITE-SECRET?token=JWT', '/c/join/redacted?query-redacted'],
      ['/login?returnTo=%2Fc%2Fjoin%2FINVITE-SECRET', '/login?query-redacted'],
      ['/login?returnTo=%2fg%2fjoin%2fINVITE-SECRET', '/login?query-redacted'],
      ['/login?returnTo=%2Fc%2Fjoin%2F%41SECRET', '/login?query-redacted'],
      [
        '/login?returnTo=%2Fc%2Fjoin%2FFIRST-SECRET&next=%2Fg%2Fjoin%2FSECOND-SECRET',
        '/login?query-redacted',
      ],
      ['/x?a=/c/join/PLAIN-SECRET&b=/g/join/OTHER-SECRET', '/x?query-redacted'],
      ['/login?returnTo=%252Fc%252Fjoin%252FTWICE-SECRET', '/login?query-redacted'],
      ['/login?returnTo=%252Fchat%252Fjoin', '/login?returnTo=%252Fchat%252Fjoin'],
      ['/login?returnTo=%2525c', '/login?returnTo=%2525c'],
      ['/c/join/FIRST-SECRET/more?x=1', '/c/join/redacted/more?query-redacted'],
      // An invite route passes its query on to the query rules (2026-10-28): a join path quoted in it
      // goes, the invite in the path goes, and a plain query stays.
      [
        '/api/channels/invites/FIRST-SECRET?returnTo=%2Fc%2Fjoin%2FSECOND-SECRET',
        '/api/channels/invites/redacted?query-redacted',
      ],
      [
        '/api/mls/group-invites/FIRST-SECRET/accept?r=%252Fg%252Fjoin%252FSECOND-SECRET',
        '/api/mls/group-invites/redacted/accept?query-redacted',
      ],
      ['/api/channels/invites/FIRST-SECRET?ref=share', '/api/channels/invites/redacted?ref=share'],
      ['/login?returnTo=%2Fc%2Fjoinx%2Fkeep', '/login?returnTo=%2Fc%2Fjoinx%2Fkeep'],
      ['/login?returnTo=%2Fabc%2Fjoin%2Fkeep', '/login?returnTo=%2Fabc%2Fjoin%2Fkeep'],
      ['/api/channels/invites/INVITE-SECRET', '/api/channels/invites/redacted'],
      ['/api/channels/invites/INVITE-SECRET/accept', '/api/channels/invites/redacted/accept'],
      ['/api/mls/group-invites/INVITE-SECRET', '/api/mls/group-invites/redacted'],
      ['/api/mls/group-invites/INVITE-SECRET/accept', '/api/mls/group-invites/redacted/accept'],
      ['/c/joinx/keep', '/c/joinx/keep'],
      ['/c/join/', '/c/join/'],
      ['/abc/join/keep', '/abc/join/keep'],
      ['/login?returnTo=%2Fchat', '/login?returnTo=%2Fchat'],
      ['/api/channels/invites', '/api/channels/invites'],
      ['/api/channels/abc/invites', '/api/channels/abc/invites'],
      ['/api/mls/group-invitesx/keep', '/api/mls/group-invitesx/keep'],
    ];
    for (const [input, expected] of cases) {
      if (apply(input) !== expected) fail(`${input} logs as ${apply(input)}, expected ${expected}`);
    }
  }
  // The referer of a capability page keeps its origin only (2026-10-28); every other is unchanged.
  const referers = [
    ['https://canari.emse.fr/c/join/INVITE-SECRET', 'https://canari.emse.fr/redacted'],
    ['https://canari.emse.fr/g/join/INVITE-SECRET', 'https://canari.emse.fr/redacted'],
    [
      'https://canari.emse.fr/login?returnTo=%2Fc%2Fjoin%2FSECRET',
      'https://canari.emse.fr/redacted',
    ],
    ['https://canari.emse.fr/f/abc/receipt?receipt=SECRET', 'https://canari.emse.fr/redacted'],
    ['https://canari.emse.fr/auth/callback?code=SECRET', 'https://canari.emse.fr/redacted'],
    ['https://canari.emse.fr/auth/callback/?code=SECRET', 'https://canari.emse.fr/redacted'],
    [
      'https://canari.emse.fr/auth/mobile-callback?code=SECRET&state=S',
      'https://canari.emse.fr/redacted',
    ],
    ['https://canari.emse.fr/api/users/u-1/avatar?t=SECRET', 'https://canari.emse.fr/redacted'],
    ['/api/users/u-1/avatar?t=SECRET', '/redacted'],
    [
      'https://canari.emse.fr/api/users/u-1/avatar',
      'https://canari.emse.fr/api/users/u-1/avatar',
    ],
    ['https://canari.emse.fr/c/join/%41SECRET', 'https://canari.emse.fr/redacted'],
    [
      'https://canari.emse.fr/login?returnTo=%252Fc%252Fjoin%252FTWICE-SECRET',
      'https://canari.emse.fr/redacted',
    ],
    [
      'https://canari.emse.fr/login?returnTo=%252Fchat',
      'https://canari.emse.fr/login?returnTo=%252Fchat',
    ],
    [
      'https://canari.emse.fr/login?returnTo=%2Fc%2Fjoin%2FA-SECRET&n=%2Fg%2Fjoin%2FB-SECRET',
      'https://canari.emse.fr/redacted',
    ],
    [
      'https://canari.emse.fr/auth/callbacks?code=keep',
      'https://canari.emse.fr/auth/callbacks?code=keep',
    ],
    ['https://canari.emse.fr/c/join/', 'https://canari.emse.fr/c/join/'],
    ['https://canari.emse.fr/x?a=1&%74oken=SECRET', 'https://canari.emse.fr/redacted'],
    ['https://canari.emse.fr/api/ws?token=SECRET', 'https://canari.emse.fr/redacted'],
    ['https://canari.emse.fr/chat', 'https://canari.emse.fr/chat'],
    // A reporting page reads as the home page: a mark of its own would say what it hides.
    ['https://canari.emse.fr/vss', 'https://canari.emse.fr/'],
    ['https://canari.emse.fr/vss/0707/x?y=1', 'https://canari.emse.fr/'],
    ['https://canari.emse.fr/vssx', 'https://canari.emse.fr/vssx'],
    ['https://canari.emse.fr/c/joinx/keep', 'https://canari.emse.fr/c/joinx/keep'],
    ['https://canari.emse.fr/f/abc/receipt', 'https://canari.emse.fr/f/abc/receipt'],
    ['https://canari.emse.fr/f/abc?receipt=keep', 'https://canari.emse.fr/f/abc?receipt=keep'],
    ['https://canari.emse.fr/x?xtoken=keep', 'https://canari.emse.fr/x?xtoken=keep'],
    ['https://www.google.com/', 'https://www.google.com/'],
    ['-', '-'],
    // No Referer at all: the stock "-", not the "" a map's empty value would write.
    ['', '-'],
  ];
  for (const [input, expected] of referers) {
    const got = refererMap(input);
    if (got !== expected) fail(`referer ${input} logs as ${got}, expected ${expected}`);
  }

  // NO RULE BACKTRACKS QUADRATICALLY ON THESE SHAPES (2026-10-28). A request line or a Referer is
  // attacker-chosen and up to the header buffer (8 kB by default) long; a rule that backtracks
  // quadratically costs ~100 ms per line there and, at the PCRE match limit, makes nginx write an
  // alert and log the field as "-". Each rule runs on 16 000-character inputs shaped against the
  // rules (a host with no delimiter, runs of `&`, of `/`, of `?`, of near-miss keys and near-miss
  // join paths, a join token with no end). A quadratic rule takes tens to hundreds of milliseconds on
  // these; a linear one well under one, so the budget leaves room for a slow runner. WHAT THIS
  // PROVES: the JavaScript engine's behaviour on these shapes, a proxy for nginx's PCRE (no JIT by
  // default). The 2026-10-28 rules were also run through pcre2test on the same shapes, by hand.
  const n = 16000;
  const adversarial = {
    longHost: `https://${'a'.repeat(n)}`,
    longHostQuery: `https://${'a'.repeat(n)}?`,
    noScheme: 'a'.repeat(n),
    colons: 'a:'.repeat(n / 2),
    amps: `/x?${'a&'.repeat(n / 2)}`,
    nearKeys: `/x?${'tokex&'.repeat(n / 6)}`,
    oneKeyThenNear: `/x?token=1${'&tokenx'.repeat(n / 7)}`,
    slashes: '/'.repeat(n),
    nearJoins: `/x?${'%2fc%2fjoi'.repeat(n / 10)}`,
    questionMarks: '?'.repeat(n),
    joinPathRuns: `/c/join/${'a/'.repeat(n / 2)}`,
    // A join token with no end: the shape that made the join-page rules quadratic when the token
    // and the tail after it could both take the same characters.
    joinToken: `/c/join/${'a'.repeat(n)}`,
    joinTokenQuery: `/c/join/${'a'.repeat(n)}?`,
    joinTokenNoQuestion: `/c/join/${'a'.repeat(n)}#`,
    joinEncoded: `/c/join/${'%41'.repeat(n / 3)}`,
    joinEncodedQuery: `/c/join/${'%41'.repeat(n / 3)}?`,
  };
  const BUDGET_MS = 25;
  for (const [mapName, map] of [
    ['route', routeMap],
    ['token', tokenMap],
    ['referer', refererMap],
  ]) {
    for (const { re } of map.rules) {
      for (const [shape, input] of Object.entries(adversarial)) {
        const started = performance.now();
        re.test(input);
        const ms = performance.now() - started;
        if (ms > BUDGET_MS) {
          fail(`${mapName} rule ${re.source.slice(0, 60)}... took ${ms.toFixed(0)} ms on ${shape}`);
        }
      }
    }
  }
}

if (accessLogs.length !== 1) {
  fail(`expected exactly one access_log (server level), found ${accessLogs.length}`);
} else if (!accessLogs[0].endsWith(` ${formatName};`)) {
  fail(`the access_log does not use the redacting format: ${accessLogs[0]}`);
}
const serverAt = lines.findIndex((l) => l === 'server {');
const accessAt = lines.findIndex((l) => /^access_log\s/.test(l) && !/^access_log\s+off\s*;$/.test(l));
const firstLocation = lines.findIndex((l) => /^location\s/.test(l));
if (serverAt === -1 || accessAt < serverAt || accessAt > firstLocation) {
  fail('the access_log is not declared in the server block before its locations');
}

// THE WEBSOCKET LOCATIONS' ERROR LOG (2026-12-31). The `?token=` account credential is refused, so
// `/api/mail/relay` and `/api/call` carry a single-use 30 s ticket only and run at the server default
// level. `/api/ws` STILL carries a CanaQuiz guest pass (a 12 h bearer) in `?token=`, and the error log
// prints the raw request line of an upstream reset, so it keeps its own `crit` or above.
const LOUD_ENOUGH_LEVEL = /^error_log\s+\S+\s+(crit|alert|emerg)\s*;$/;
const MUST_BE_LOUD = new Set(['/api/ws']);
const upgrading = [];
for (let i = 0; i < lines.length; i++) {
  const path = lines[i].match(/^location\s+(?:[=~^*]+\s+)?(\S+)\s*\{$/)?.[1];
  if (!path) continue;
  let end = lines.findIndex((l, j) => j > i && /^location\s/.test(l));
  if (end === -1) end = lines.length;
  const block = lines.slice(i + 1, end);
  if (!block.some((l) => /^proxy_set_header\s+Upgrade\s+\$http_upgrade\s*;$/.test(l))) continue;
  upgrading.push(path);
  const errorLogs = block.filter((l) => /^error_log\s/.test(l));
  if (MUST_BE_LOUD.has(path)) {
    if (errorLogs.length !== 1 || !LOUD_ENOUGH_LEVEL.test(errorLogs[0])) {
      fail(
        `location ${path} upgrades a connection that can carry a guest pass in its query but does not set ` +
          `its own error_log at crit or above (found: ${errorLogs.join(' | ') || 'none'})`
      );
    }
  } else if (errorLogs.length !== 0) {
    fail(
      `location ${path} sets its own error_log (${errorLogs.join(' | ')}) - it carries a single-use ` +
        `ticket only, the server default level applies`
    );
  }
}
for (const path of ['/api/ws', '/api/call', '/api/mail/relay']) {
  if (!upgrading.includes(path)) {
    fail(`no upgrading location ${path} was found - the check above saw nothing`);
  }
}

// THE QUIET LOCATIONS' ERROR LOG. They upgrade nothing, but their query carries what the error log
// must not print: the calendar feed a bearer subscription token (2026-11-14), the mail sender
// Gravatar the SHA-256 of a sender address (2026-11-30).
const QUIET_LOCATIONS = [
  ['location = /api/associations/calendar/feed.ics {', 'its token'],
  ['location ~* ^/api/mls/mail/gravatar/?$ {', 'the hash of a sender address'],
  // The auth subrequest (review of #4323): an upstream error in it is logged with the CLIENT's raw
  // request line, so every authenticated route's query - the socket and call tokens, the Gravatar
  // hash - would reach the error log through it, whatever the calling location declares.
  ['location ~* ^/api/posts/admin/view-as(?:/|$) {', 'the member "Voir en tant que" reads as'],
  ['location = /internal/auth/verify {', 'the raw request line of the request it verifies'],
];
for (const [opening, what] of QUIET_LOCATIONS) {
  const at = lines.indexOf(opening);
  if (at === -1) {
    fail(`no \`${opening}\` was found - the check below would see nothing`);
    continue;
  }
  let end = lines.findIndex((l, j) => j > at && /^location\s/.test(l));
  if (end === -1) end = lines.length;
  const errorLogs = lines.slice(at + 1, end).filter((l) => /^error_log\s/.test(l));
  if (errorLogs.length !== 1 || !LOUD_ENOUGH_LEVEL.test(errorLogs[0])) {
    fail(
      `\`${opening}\` does not set its own error_log at crit or above ` +
        `(found: ${errorLogs.join(' | ') || 'none'}) - the error log would record ${what}`
    );
  }
}

// THE view-as LOCATION IS A COPY OF /api/posts, AND A COPY CAN DRIFT OPEN: dropping its
// `proxy_set_header X-Global-Admin` line would forward the client's own header, trusted by the
// service. Its body must equal the /api/posts body once its `error_log` line is removed.
{
  const bodyOf = (opening) => {
    const at = lines.indexOf(opening);
    if (at === -1) {
      fail(`no \`${opening}\` was found - the copy check below would see nothing`);
      return [];
    }
    const end = lines.findIndex((l, j) => j > at && l === '}');
    return lines.slice(at + 1, end);
  };
  const copy = bodyOf('location ~* ^/api/posts/admin/view-as(?:/|$) {').filter(
    (l) => !l.startsWith('error_log ')
  );
  const original = bodyOf('location /api/posts {');
  if (original.length === 0 || JSON.stringify(copy) !== JSON.stringify(original)) {
    fail(
      'the view-as location differs from /api/posts beyond its error_log line: a dropped ' +
        'X-Global-Admin or auth line would fail open'
    );
  }
  if (!copy.includes('proxy_set_header X-Global-Admin $global_admin;')) {
    fail('the view-as location does not overwrite X-Global-Admin');
  }
}

// THE REPORTING SCHEME (docs/wiki/protocols/vss-dossiers-anonymous-path.md, "The anonymous path"): no line anywhere,
// access or error, says that somebody opened it, filed through it or reads it.
for (const opening of [
  'location ^~ /api/public/vss/ {',
  'location @vss_unavailable {',
  'location /api/vss/ {',
  'location ~ ^/vss(?:/|$) {',
  // A referent's identity check names the account that signed a report (review of #5043).
  // `.+`: nginx matches the DECODED path, so an id carrying an encoded slash must still land here.
  'location ~ ^/api/mls/devices/.+/signature-keys$ {',
]) {
  const at = lines.indexOf(opening);
  if (at === -1) {
    fail(`no \`${opening}\` was found - its requests fall where they are logged`);
    continue;
  }
  let end = lines.findIndex((l, j) => j > at && /^location\s/.test(l));
  if (end === -1) end = lines.length;
  const block = lines.slice(at + 1, end);
  if (!block.includes('access_log off;')) fail(`\`${opening}\` writes an access line`);
  const errorLogs = block.filter((l) => /^error_log\s/.test(l));
  if (errorLogs.length !== 1 || !LOUD_ENOUGH_LEVEL.test(errorLogs[0])) {
    fail(`\`${opening}\` does not set its own error_log at crit or above`);
  }
}
// The key lookup's location matches what the client can send, DECODED: an id carrying an encoded
// slash, or a device id with one, must still fall in it and not in the logged /api/mls/.
{
  const keys = lines.find((l) => l.startsWith('location ~ ^/api/mls/devices/'));
  const pattern = keys && new RegExp(keys.slice('location ~ '.length, -' {'.length));
  for (const path of [
    '/api/mls/devices/user/device/signature-keys',
    '/api/mls/devices/us/er/de/vice/signature-keys',
  ]) {
    if (!pattern?.test(path)) fail(`${path} would be logged: the key lookup's location misses it`);
  }
}
// And a chunk is named for the page that asks for it.
if (lines[lines.indexOf('location /_app/immutable/ {') + 1] !== 'access_log off;') {
  fail('the content-hashed chunks are logged: the name of one tells that a reporting page was opened');
}
// What the depositor's side may pass on to the service: nothing that comes from the caller.
{
  const at = lines.indexOf('location ^~ /api/public/vss/ {');
  const block = lines.slice(at, lines.findIndex((l, j) => j > at && /^location\s/.test(l)));
  for (const header of ['Cookie', 'Authorization', 'User-Agent', 'Referer', 'Origin', 'X-Real-IP', 'X-Forwarded-For']) {
    if (!block.includes(`proxy_set_header ${header} "";`)) {
      fail(`/api/public/vss/ passes ${header} on to the service`);
    }
  }
}

if (failures.length > 0) {
  console.error(`access-log-redaction: ${failures.length} problem(s)\n`);
  for (const f of failures) console.error(`  FAIL  ${f}`);
  process.exit(1);
}
console.log(
  'access-log-redaction: the access log cannot record a token, a GIF search, a guest receipt, ' +
    'presence ids, a link a reader opened, an OIDC code, an avatar token nor an invite, in the request line or ' +
    'the referer; and the error log records no WebSocket request line'
);
