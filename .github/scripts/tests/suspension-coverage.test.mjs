#!/usr/bin/env bun
/**
 * A SUSPENDED ACCOUNT IS REFUSED AT EVERY DOOR - AND THIS GATE IS WHAT KEEPS A NEW DOOR FROM BEING
 * ONE THAT IS NOT (docs/wiki/services/account-suspension.md, "The inventory").
 *
 * The enforcement is one durable column (`users."suspendedAt"`) read at a small number of places. The
 * claim "every authenticated route refuses a suspended account" holds exactly as long as every route
 * reaches one of those places, which is a fact about the SHAPE of the estate, so it is asserted
 * statically, here, on every build:
 *
 * 1. EVERY NGINX LOCATION THAT PROXIES TO A SERVICE either carries `auth_request` (and so passes
 *    `/api/auth/verify`, which answers the suspension) or is DECLARED in `OUTSIDE_VERIFY` with the
 *    reason it needs no suspension check - or, for `/api/auth`, the doors core-service guards itself.
 *    A new location with neither fails by name; a declaration naming no location fails too, so the
 *    list cannot rot into things that used to be true.
 * 2. THE VERIFY ROUTE'S ORDER: the suspension is read BEFORE the session's liveness (a suspension ends
 *    the sessions; the other order would answer the ended session's anonymous 401, which logs the
 *    client out, instead of the 403 that keeps its identity), and likewise in `requireAccessToken`.
 * 3. THE DOORS CORE-SERVICE GUARDS ITSELF (`/api/auth`): the refresh refuses before it rotates, the
 *    sign-in (and so the restore) before it mints a session, the restore before it consumes the key.
 * 4. NGINX WRITES THE BODY: a 403 `auth_request` makes carries the code `ACCOUNT_SUSPENDED` through the
 *    server-level `error_page 403`, and no `auth_request` location declares an `error_page` of its own
 *    (any declaration there drops the inherited ones, and the suspended person would read nginx's HTML).
 * 5. EVERY OTHER READER OF THE ACCESS TOKEN is declared: a service that verifies the platform's JWT
 *    itself (not through nginx) or derives a key from the signing secret must say which door it sits behind.
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const REPO = join(import.meta.dirname, '..', '..', '..');
const NGINX = join(REPO, 'infrastructure', 'local', 'Dockerfile.frontend');
const AUTH_CONTROLLER = join(REPO, 'apps', 'core-service', 'src', 'auth', 'auth.controller.ts');

/**
 * Locations that proxy to a service and carry NO `auth_request`, deliberately. `kind`:
 * - `public`: no account identity is consumed (assets a signed-out page shows, a signed capability, a
 *   machine caller with its own credential); a suspended account has nothing more to be refused;
 * - `self`: core-service authenticates the caller itself and asks the suspension (point 3).
 */
const OUTSIDE_VERIFY = [
  { location: '/api/auth', kind: 'self', why: 'core-service verifies the token itself (`requireAccessToken`) and refuses a suspended account in every handler that mints or rotates: refresh, sign-in, restore, session routes' },
  { location: '/api/public/', kind: 'public', why: 'the signed-out showcase (docs/wiki/anonymous-surface.md): nothing of an account' },
  { location: '^~ /api/public/vss/', kind: 'public', why: 'the signed-out showcase of a public dossier: nothing of an account' },
  { location: '/api/media/public/', kind: 'public', why: 'public assets (logos, event images) a signed-out page shows' },
  { location: '^~ /api/media/upload/ticket/', kind: 'public', why: 'a signed capability: the ticket of ONE upload session, which only adds parts to it and reads them; `complete`, which publishes, stays behind `/api/media`, where verify refuses a suspended account' },
  { location: '/api/associations/calendar/feed.ics', kind: 'public', why: 'a calendar app subscribes with a signed selection and carries no session' },
  { location: '/api/external', kind: 'public', why: 'machine callers with their own API keys (Sky, MiGallery, the Cercle); no member session exists on this path' },
  { location: '/api/external/gallery/notices', kind: 'public', why: 'a machine caller with its own API key' },
  { location: '/api/version', kind: 'public', why: 'the build number: a value about nobody' },
  { location: '/api/chat-delivery-health', kind: 'public', why: 'liveness' },
  { location: '/api/hooks/miconnect/(alumni-merge|alumni-account-created)', kind: 'public', why: 'MiConnect, not a member, is the caller; it signs its hook' },
  { location: '/api/media/public/live/<segment>', kind: 'public', why: 'one sealed live segment under a random name, cached for every viewer' },
  { location: '/api/media/public/live-poster/<poster>', kind: 'public', why: 'one live poster under random names, cached for every viewer' },
];

/**
 * Every place that verifies the platform's access token ITSELF (a `jsonwebtoken` read), and the door
 * it sits behind. A new reader of the token fails until it says where its suspension is read.
 */
const TOKEN_READERS = [
  { file: 'apps/core-service/src/auth/auth.controller.ts', door: 'the verify route and the session routes: the suspension is read in `check` and `requireAccessToken`' },
  { file: 'apps/core-service/src/auth/access-token-keys.ts', door: 'the one place core-service signs and verifies an access token (ES256 under the public key, HS256 only inside the rolling window); its callers are `check` and `requireAccessToken` in the controller above, which read the suspension after it, and the throttler guard, which only keys a rate limit on routes already behind `auth_request`' },
  { file: 'apps/core-service/src/auth/handoff/handoff-token.ts', door: 'signs a handoff with its own ES256 key, minted only by a route that passed `requireAccessToken`' },
  { file: 'apps/core-service/src/auth/restore/restore-credentials.service.ts', door: 'derives a challenge key from the secret; the restore route refuses a suspended account first' },
  { file: 'apps/chat-delivery-service/src/controllers/calls.controller.ts', door: 'reads a call token on routes behind `auth_request` (`/api/calls/`)' },
  { file: 'apps/chat-delivery-service/src/services/calls.service.ts', door: 'mints and verifies five-minute ROOM tokens, minted only on a call route behind `auth_request`' },
  { file: 'apps/chat-delivery-service/src/services/apns-voip.service.ts', door: 'signs a push credential for Apple; reads no account token' },
  { file: 'apps/call-service/src/main.rs', door: 'the call socket: upgraded through `/api/call`, an `auth_request` location whose verify reads the socket credential (`socket-credential.ts`)' },
  { file: 'apps/call-service/src/access_token.rs', door: 'verifies the call socket credential with the issuer\'s public key (HS256 only inside the window), behind the same `/api/call` `auth_request` location as main.rs' },
  { file: 'apps/call-service/src/socket_ticket.rs', door: 'redeems the single-use socket ticket behind `/api/call`, an `auth_request` location whose verify reads the `ticket` query (`socket-credential.ts`) and refuses a suspended account; the mint (`POST /api/auth/socket-ticket`) refuses one through `requireAccessToken`' },
  { file: 'apps/call-service/src/room_end.rs', door: 'signs a room-end notice for chat-delivery; reads no account token' },
  { file: 'apps/chat-gateway/src/access_token.rs', door: 'verifies the member socket token with the issuer\'s public key (HS256 only inside the window), behind `/api/ws` and `/api/mail/relay`, `auth_request` locations whose verify reads the socket credential' },
  { file: 'apps/chat-gateway/src/handlers.rs', door: 'the member socket: upgraded through `/api/ws` and `/api/mail/relay`, `auth_request` locations whose verify reads the socket credential' },
  { file: 'apps/chat-gateway/src/socket_ticket.rs', door: 'redeems the single-use socket ticket behind `/api/ws`, an `auth_request` location whose verify reads the `ticket` query (`socket-credential.ts`) and refuses a suspended account; the mint (`POST /api/auth/socket-ticket`) refuses one through `requireAccessToken`' },
  { file: 'apps/chat-gateway/src/models.rs', door: 'decodes the socket token behind the same two locations' },
  { file: 'apps/chat-gateway/src/main.rs', door: 'loads the secret into the state the socket handlers read' },
  { file: 'apps/chat-gateway/src/usage.rs', door: 'derives the usage dashboard key from the secret; reads no token' },
  { file: 'apps/media-service/src/media/access-keys.ts', door: 'loads the keys the Bearer of `/api/media` is verified with (media.controller.ts through access-token.ts), an `auth_request` location: verify has refused a suspended account before the request reaches it' },
  { file: 'apps/media-service/src/media/erased-owners.ts', door: 'keys the erased-owner record from its own secret; JWT_SECRET is named in a comment only; reads no token' },
  { file: 'apps/social-service/src/canaquiz/canaquiz-guest-token.ts', door: 'a CanaQuiz GUEST token (no account) signed under its own derived key' },
  { file: 'apps/social-service/src/vss/vss-work.ts', door: 'derives a work key from the secret for a public dossier; reads no account token' },
];

const failures = [];
const fail = (message) => failures.push(message);

// ── 1. The nginx locations ───────────────────────────────────────────────────────────────────────
const raw = readFileSync(NGINX, 'utf8');
// The file is a Dockerfile heredoc: every config line ends with a literal `\n\`.
const lines = raw.split('\n').map((l) => l.replace(/\\n\\\s*$/, '').trimEnd());

/** @type {{ text: string, authRequest: boolean, proxies: boolean, internal: boolean, errorPages: string[] }[]} */
const locations = [];
/** The braces a line opens and closes, quoted strings (a JSON body, a `{8}` quantifier) left out. */
const braceDelta = (line) => {
  const bare = line.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\\"/g, '');
  return (bare.match(/\{/g) ?? []).length - (bare.match(/\}/g) ?? []).length;
};
let current = null;
let depth = 0;
for (const line of lines) {
  const open = line.match(/^\s*location\s+(.+?)\s*\{\s*$/);
  if (!current) {
    if (open) {
      current = { text: open[1], authRequest: false, proxies: false, internal: false, errorPages: [] };
      depth = braceDelta(line);
    }
    continue;
  }
  // A nested location (the live segments sit inside a `^~` guard) and an `if` block are folded into
  // their parent: the block ends when the braces that opened it are all closed.
  if (/^\s*auth_request\s+\/internal\/auth\/verify;/.test(line)) current.authRequest = true;
  if (/^\s*proxy_pass\s+http:\/\/\$target_/.test(line)) current.proxies = true;
  if (/^\s*internal;/.test(line)) current.internal = true;
  if (/^\s*error_page\s/.test(line)) current.errorPages.push(line.trim());
  depth += braceDelta(line);
  if (depth <= 0) {
    locations.push(current);
    current = null;
  }
}

/** The key a declaration is matched by: the location's own text, without its operator. */
const keyOf = (text) =>
  text
    .replace(/^(=|~\*|~|\^~)\s+/, (m) => (m.startsWith('^~') ? '^~ ' : ''))
    .replace(/^"|"$/g, '');

const proxied = locations.filter((l) => l.proxies && !l.internal && !l.text.startsWith('@'));
const matched = new Set();

/** Every declaration naming this location (a prefix, or a regex location by its leading literal). */
function declarationsFor(loc) {
  const key = keyOf(loc.text);
  return OUTSIDE_VERIFY.filter(
    (d) =>
      d.location === key ||
      key.includes(d.location) ||
      (d.location.includes('<segment>') && key.includes('/api/media/public/live/')) ||
      (d.location.includes('<poster>') && key.includes('/api/media/public/live-poster/'))
  );
}

for (const loc of proxied) {
  if (loc.authRequest) continue;
  const found = declarationsFor(loc);
  if (found.length === 0) {
    fail(
      `nginx location "${loc.text}" proxies to a service and carries no auth_request: a suspended account is never refused there. Add auth_request /internal/auth/verify, or declare it in OUTSIDE_VERIFY with the reason it needs no suspension check`
    );
    continue;
  }
  for (const d of found) matched.add(d.location);
}
for (const d of OUTSIDE_VERIFY) {
  if (!matched.has(d.location)) {
    fail(
      `OUTSIDE_VERIFY declares "${d.location}" but no nginx location proxying to a service without auth_request matches it any more - a stale reason reads like a live one`
    );
  }
}
if (proxied.filter((l) => l.authRequest).length < 10) {
  fail('fewer than 10 auth_request locations parsed: this gate cannot see the nginx file');
}

// ── 4. The body nginx writes ─────────────────────────────────────────────────────────────────────
if (!lines.some((l) => /^\s*error_page\s+403\s+@api_error_403;/.test(l))) {
  fail('the server has no `error_page 403 @api_error_403`: a suspended person would read nginx HTML, with no code to branch on');
}
const bodyAt = lines.findIndex((l) => /^\s*location\s+@api_error_403\s*\{/.test(l));
const body = bodyAt < 0 ? '' : lines.slice(bodyAt, bodyAt + 6).join('\n');
if (!body.includes('ACCOUNT_SUSPENDED')) {
  fail('`location @api_error_403` does not return the code ACCOUNT_SUSPENDED');
}
for (const loc of proxied.filter((l) => l.authRequest && l.errorPages.length > 0)) {
  fail(
    `nginx location "${loc.text}" carries auth_request and its own error_page (${loc.errorPages.join(' ')}): a location that declares one loses the server-level \`error_page 403\`, so a suspended account reads nginx's own page`
  );
}

// ── 2 and 3. The doors core-service guards itself ────────────────────────────────────────────────
const source = readFileSync(AUTH_CONTROLLER, 'utf8');

/** The text of the method whose declaration contains `signature`, up to the next method of the class. */
function methodBody(signature) {
  const at = source.indexOf(signature);
  if (at < 0) return null;
  const next = source.slice(at + signature.length).search(/\n  (?:@\w+|private |async |public )/);
  return source.slice(at, next < 0 ? undefined : at + signature.length + next);
}

/** `first` must appear in `text`, and before `second` when both do. */
function orderOf(label, text, first, second) {
  if (text === null) return fail(`${label}: the method was not found in auth.controller.ts - this gate cannot see it`);
  const a = text.indexOf(first);
  const b = text.indexOf(second);
  if (a < 0) return fail(`${label}: never calls ${first}`);
  if (b >= 0 && a > b) fail(`${label}: calls ${first} AFTER ${second} - the order is the guarantee`);
}

orderOf('verify (check)', methodBody('private async check('), 'suspensions.suspensionOf(', 'sessionOfToken(');
orderOf('requireAccessToken', methodBody('private async requireAccessToken('), 'refuseIfSuspended(', 'sessionOfToken(');
orderOf('refresh', methodBody('async refreshToken('), 'refuseIfSuspended(', 'authSessions.rotate(');
orderOf('issueSession (sign-in and restore)', methodBody('private async issueSession('), 'refuseIfSuspended(', 'authSessions.create(');
orderOf('restoreAssertion', methodBody('async restoreAssertion('), 'refuseIfSuspended(', 'restoreCredentials.consume(');
{
  const check = methodBody('private async check(') ?? '';
  if (!check.includes('socketCredentialsOf(')) {
    fail('verify (check) never reads the socket credential: a suspended account would open a WebSocket');
  }
  // NO PATH GATE: nginx matches its locations on the NORMALISED URI while X-Original-URI is the raw
  // one (`/api//call`, `/api/%63all`, `/api/./call`), so a credential read only on a socket-looking
  // path is a door with a trivial bypass. The credential is read on EVERY header-less request.
  const credential = readFileSync(join(REPO, 'apps/core-service/src/auth/socket-credential.ts'), 'utf8')
    .split('\n')
    .filter((l) => !/^\s*(\/?\*|\/\/)/.test(l))
    .join('\n');
  if (/isSocketPath|SOCKET_PATH_PREFIXES|startsWith\(/.test(credential)) {
    fail('socket-credential.ts gates on the request path: a non-canonical path (`/api//call`) would walk through');
  }
}

// ── 4b. GDPR rights during a suspension: the decision is written, where the gate can see it ──────
// A suspended person has no session (a suspension ends them and the sign-in is refused), so no route
// is "exempted" in code - an exemption nobody could reach would be dead code. The rights are served by
// the by-hand procedure of docs/wiki/compliance/data-subject-requests.md, and the design page says so.
{
  const design = readFileSync(join(REPO, 'docs/wiki/decisions/2026-12-17/account-suspension-design.md'), 'utf8');
  if (!design.includes('GDPR rights during a suspension')) {
    fail('the design page has no "GDPR rights during a suspension" decision (principle 1: the rights outlive a suspension)');
  }
}

// ── 5. Every reader of the access token is declared ─────────────────────────────────────────────
const readers = execFileSync(
  'git',
  ['grep', '-l', '-E', 'jsonwebtoken|JWT_SECRET', '--', 'apps/*/src/*.ts', 'apps/*/src/**/*.ts', 'apps/*/src/*.rs', 'apps/*/src/**/*.rs'],
  { cwd: REPO, encoding: 'utf8' }
)
  .split('\n')
  .filter((f) => f && !/(\.(spec|test)\.ts$|(^|\/)tests\.rs$)/.test(f));
const declaredReaders = new Map(TOKEN_READERS.map((r) => [r.file, r]));
for (const file of readers) {
  if (!declaredReaders.has(file)) {
    fail(`${file} reads the platform's JWT and is not in TOKEN_READERS: say which door (verify, or its own suspension check) refuses a suspended account before it`);
  }
}
for (const r of TOKEN_READERS) {
  if (!readers.includes(r.file)) {
    fail(`TOKEN_READERS declares ${r.file}, which no longer reads the JWT - a stale reason reads like a live one`);
  }
}

if (failures.length > 0) {
  console.error(`FAIL: ${failures.length} problem(s) - a suspended account may pass a door this gate cannot see closed:\n`);
  for (const f of failures) console.error(`  ${f}`);
  process.exit(1);
}
console.log(
  `OK: ${proxied.filter((l) => l.authRequest).length} auth_request locations, ${matched.size} declared outside verify, ` +
    `${readers.length} readers of the token declared, the order of every self-guarded door asserted.`
);
