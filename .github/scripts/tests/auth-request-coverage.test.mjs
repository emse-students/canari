#!/usr/bin/env bun
/**
 * `auth_request` IDENTIFIES A CALLER. IT REFUSES NOBODY. THIS IS THE GATE THAT SAYS SO.
 *
 * Fifteen `location` blocks in `infrastructure/local/Dockerfile.frontend` carry
 * `auth_request /internal/auth/verify`. That sub-request goes to `/api/auth/verify`, which answers
 * **200 for a logged-out caller too**, carrying `x-logged-in: false` so signed-out pages can
 * render. nginx treats any 2xx as permission granted. So the edge check decorates; the only thing
 * that can refuse anybody is the service's own guard.
 *
 * A config that LOOKS like an access check and is not will mislead every reader, and it did: on
 * 2026-09-10 an audit of the fourteen unaudited locations found four unauthenticated payment routes
 * reaching a LIVE payment account and one form read open to anybody. Each was a route whose siblings
 * in the very same file were guarded - an omission, invisible in a diff, that no test named.
 *
 * So this gate asserts the one thing that keeps the edge honest: **every route behind an
 * `auth_request` location either carries authorization, or is DECLARED here with a reason.** A new
 * route with neither fails, by name. A declaration that no longer matches a route also fails, so
 * the list cannot rot into a list of things that used to be true.
 *
 * It is deliberately STATIC. A probe proves one endpoint on one estate at one moment; this proves
 * the shape of every route on every service, in CI, before a deploy exists.
 *
 * **IT COVERS THE RUST CRATES SINCE 2026-09-17, AND UNTIL THAT DAY IT DID NOT COVER `/api/presence`
 * - THE ROUTE IT WAS WRITTEN FOR.** Three of the fifteen locations proxy to `chat-gateway` and one
 * to `call-service`, Axum crates with no controller layer at all, and the authorization loop below
 * skipped every upstream it could not find a NestJS directory for. Worse, `call-service` was
 * DECLARED a NestJS service: `nestRoutes` walked the crate, found no `*.controller.ts`, returned an
 * empty list, and the location read as covered while being held against nothing. Four routes -
 * `/api/ws`, `/api/presence`, `/api/admin/presence` and the call socket - all four authorized, none
 * of them asserted. The next Axum route added would have been the next `/api/presence`, which is
 * the one thing this file exists to make impossible.
 *
 * So the Rust half is read from the router the crate actually builds, and **a declared service that
 * yields NO routes fails by name**. A coverage map is only coverage if every entry is doing work;
 * an entry that has quietly stopped matching anything reads exactly like one that still does.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = join(import.meta.dirname, "..", "..", "..");
const NGINX = join(REPO, "infrastructure", "local", "Dockerfile.frontend");

/**
 * Routes that sit behind an `auth_request` location with NO authorization, deliberately.
 *
 * Each entry is a claim someone has to defend, which is the whole point of writing it down: the
 * alternative is an omission that looks exactly like this and says nothing. `route` is matched
 * against `VERB /full/path` exactly.
 */
//
// THE PUBLIC SHOWCASE IS THE CEILING (owner, 2026-11-02): without an account Canari shows nothing
// portail-etu.emse.fr does not. A new entry here must name what of the showcase it serves, or be a
// capability (a signed or unguessable link handed out by a member), a liveness probe, or a value
// about nobody. The audit and the route-by-route table: docs/wiki/anonymous-surface.md.
const PUBLIC_BY_INTENT = [
  {
    route: "GET /associations/:id/events",
    why: 'answers an anonymous caller an EMPTY list, whatever the audience (owner, 2026-11-02): it stays reachable so the association page draws "no event" without a 401; a signed-in reader gets their spaces, pending events filtered in the handler',
  },
  {
    route: "GET /associations/calendar/feed",
    why: "answers an anonymous caller only through a SIGNED selection (a capability a member hands out, agenda-signature.ts); an unsigned anonymous read is refused; includePending is honoured only for an identified caller",
  },
  {
    route: "GET /associations/calendar/feed.ics",
    why: "subscribed by an external calendar client, which cannot carry a session at all: answers only a signed selection or a signed single-event link (agenda-signature.ts), a bodyless 403 otherwise",
  },
  {
    route: "GET /bookings/:bookingId/calendar.ics",
    why: "one booking opened by a calendar app, which carries no session; authorised by an HMAC bound to one of the booking's people, re-checked at every fetch (booking-calendar.ts); it carries the names of the place, which may be a person's (D10), never answers, private texts or the holder's or participants' names",
  },
  {
    route: "GET /users/:id/avatar",
    why: "an <img> subresource, which cannot carry a Bearer token: authorised instead by the viewer-bound avatar token in ?t= (checked against a live session) or the internal secret of a service (avatar-access.ts)",
  },
  {
    route: "GET /media/public/:id",
    why: "the public-asset prefix - association logos and event images, served to an <img> on pages a signed-out visitor sees; every other media route needs the JWT",
  },
  {
    route: "GET /media/public/live/:liveId/:name",
    why: "one sealed live segment (WP-L4): ciphertext under the live key only social-service hands out, by a random uuid name learned only from the manifest; unauthenticated so the SAME bytes answer every viewer from the nginx cache (live_segments) and media-service runs once per segment, not per viewer; 404 unless LIVE_ENABLED (docs/wiki/services/lives.md)",
  },
  {
    route: "GET /payments/provider",
    why: "global platform config ('lydia' | 'disabled'), never user-specific; social-service's resolvePaymentTarget (every checkout/purchase/delegation path) calls it directly over the Docker network, which never goes through nginx and so can never carry an x-user-id - a guard here 401ed all of them (2026-09-14)",
  },
  {
    route: "POST /payments/lydia-business-webhook",
    why: "Lydia's business/create webhook: Lydia, not a signed-in user, is the caller, and it signs nothing (docs/wiki/lydia-api.md 5b); so the route WRITES NOTHING - it reads which association holds the vendor_token and logs the event for a global admin, pinned by webhook.controller.spec.ts; rate-limited by the lydia_callback zone",
  },
  {
    route: "PUT /media/upload/ticket/session/:id/parts/:index",
    why: "listed here because this parser cannot see a `^~` block: it is served by `^~ /api/media/upload/ticket/`, which has no auth_request (held by upload-ticket-route.test.mjs), for a phone whose app was left: the handler refuses a caller without the upload ticket of that one session (upload-ticket.ts, 401), pinned by upload-session.service.spec.ts",
  },
  {
    route: "GET /media/upload/ticket/session/:id",
    why: "listed here because this parser cannot see a `^~` block: it is served by `^~ /api/media/upload/ticket/`, which has no auth_request (held by upload-ticket-route.test.mjs), for a phone whose app was left: the handler refuses a caller without the upload ticket of that one session (upload-ticket.ts, 401), pinned by upload-session.service.spec.ts",
  },
  {
    route: "GET /media/limits",
    why: "the upload ceiling - global platform config, never user-specific, and a number anybody discovers by attempting one upload; it exists so a client stops carrying a BUILD-TIME copy of it, and a guard here would put it behind a token the size check runs before",
  },
  {
    route: "GET /channels/health",
    why: "liveness",
  },
];

/** The route decorators, as one pattern - used both to find a handler and to find where it ends. */
const ROUTE_DECORATOR = /@(Get|Post|Put|Patch|Delete|All|Head|Options)\(/;

/**
 * Whether a line is prose rather than code.
 *
 * A DECORATOR QUOTED IN A COMMENT IS NOT A ROUTE. `media.controller.ts` explains three times why
 * `internal/:id` is declared before the catch-all `@Get(':id')`, and each of those sentences was
 * read as a route of its own: three phantoms that no service serves, reported as unauthorized -
 * and worse, each one ended the REAL handler above it early, so ten routes lost the `verifyToken`
 * call that authorizes them. A scanner that reads comments as code fails in both directions at
 * once, and the direction that matters is the one where it calls an open route closed.
 */
function isCommentLine(line) {
  const t = line.trim();
  return t.startsWith("//") || t.startsWith("*") || t.startsWith("/*");
}

/** In-body authorization idioms. Authorization here is not always a decorator, and counting
 *  decorators counts decorators - `POST /associations/:id/lydia-account` has none and calls
 *  `assertInternalSecret()` as its first statement. */
const IN_BODY_AUTH = [
  "assertInternalSecret",
  "assertContentModerator",
  "assertGlobalAdmin",
  "assertCanManageAssociation",
  "assertDistributionScope",
  "assertApiKey",
  "assertCercleApiKey",
  "verifyPushSecretAuth",
  "verifyToken",
  // media-service's `verifyToken` returning the token's mint time too: the same Bearer, expiry checked.
  "verifyCredential",
  "verifyLydiaRequestCallback",
  "requireAccessToken",
  // `GET /mls/link-preview/image` goes into an `<img src>`, which carries no Bearer and, on
  // `tauri://localhost`, no cookie - a guard would refuse every mobile reader. It verifies a
  // short-lived ticket an authenticated call minted instead, as its first statement.
  "verifyPreviewTicket",
  // `GET /mls/gifs/media`, the GIF relay, is an `<img src>` for the same reason, and verifies its own
  // day-long kind of ticket (`utils/previewTicket.ts`) as its first statement.
  "verifyGifMediaTicket",
];

/**
 * The five values the sub-request answers with, and the header each is forwarded as.
 *
 * THIS IS THE PRECONDITION FOR ONE SHARED GUARD, AND IT IS WHY THERE ARE STILL THREE.
 * `NginxAuthGuard` (core-service, social-service) refuses on an empty `x-user-id`;
 * `HeaderAuthGuard` (chat-delivery-service) refuses on `x-user-logged-in !== 'true'`. Two
 * discriminators for one rule, and they agree only because every `auth_request` location copies the
 * SAME values out of the sub-request and forwards all of them. A location that set `$user_id` and
 * forgot `X-User-Logged-In` would pass every core-service route and refuse every chat-delivery one,
 * with nothing in either service able to say why - and `X-Internal-Token` missing is a service with
 * `INTERNAL_SHARED_SECRET` set refusing everybody, which reads as an outage rather than as a config.
 *
 * All fifteen locations are uniform (measured 2026-09-17), which is exactly when to write it down:
 * an invariant asserted while it holds costs one list, and asserted after it breaks costs a day.
 */
const IDENTITY = [
  ["$user_id", "X-User-Id"],
  ["$user_logged_in", "X-User-Logged-In"],
  ["$global_admin", "X-Global-Admin"],
  ["$internal_token", "X-Internal-Token"],
  // The session the access token was minted for (its `sid`): chat-delivery binds a push
  // registration to it, so ending that session ends exactly that registration (2026-10-23).
  ["$session_id", "X-Session-Id"],
];

/** The nginx locations carrying `auth_request`, the upstream each proxies to, and what each
 *  forwards of the caller's identity. */
function authRequestLocations() {
  const raw = readFileSync(NGINX, "utf8");
  // The file is a Dockerfile heredoc: every config line ends with a literal `\n\`.
  const lines = raw.split("\n").map((l) => l.replace(/\\n\\\s*$/, "").trimEnd());
  const out = [];
  let current = null;
  for (const line of lines) {
    const loc = line.match(/^\s*location\s+(?:=\s+)?(\/\S*)\s*\{/);
    if (loc) {
      current = {
        path: loc[1],
        authRequest: false,
        upstream: null,
        rewriteTo: null,
        sets: new Set(),
        forwards: new Set(),
      };
      continue;
    }
    if (!current) continue;
    if (/auth_request\s+\/internal\/auth\/verify/.test(line)) current.authRequest = true;
    // `set $upstream_x <service>:<port>` for a service reached by DNS alone, `proxy_pass
    // http://$target_<service>` for one a release replaces with overlap (its target, set by the list
    // the deploy writes, `-` spelled `_`: docs/wiki/cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to).
    const up = line.match(/^\s*set\s+\$upstream_\w+\s+([a-z0-9-]+)(?::\d+)?;/);
    if (up) current.upstream = up[1];
    const target = line.match(/^\s*proxy_pass\s+http:\/\/\$target_(\w+)/);
    if (target) current.upstream = target[1].replaceAll("_", "-");
    // `rewrite ^/api/call(.*) /ws$1 break;` - what the upstream is asked for is NOT the location
    // path. Reading the path alone reported call-service as serving nothing under `/api/call`.
    const rw = line.match(/^\s*rewrite\s+\^(\S+?)\(\.\*\)\s+(\/\S*?)\$1\s+break;/);
    if (rw) current.rewriteTo = rw[2];
    const set = line.match(/^\s*auth_request_set\s+(\$\w+)\s/);
    if (set) current.sets.add(set[1]);
    const fwd = line.match(/^\s*proxy_set_header\s+(X-[A-Za-z-]+)\s/);
    if (fwd) current.forwards.add(fwd[1]);
    if (/^\s*\}/.test(line)) {
      if (current.authRequest) out.push(current);
      current = null;
    }
  }
  return out;
}

/** Every Nest route in `dir`, as `{ route, authorized, file, line }`. */
/**
 * Whether the controller CLASS carries a guard: the decorators stacked on the class that follows
 * `@Controller(`, never those of a DTO declared above it in the same file.
 */
function controllerClassGuarded(lines) {
  const ctrlIdx = lines.findIndex((l) => /^\s*@Controller\(/.test(l));
  if (ctrlIdx < 0) return false;
  const classIdx = lines.findIndex((l, i) => i > ctrlIdx && l.startsWith("export class"));
  let start = ctrlIdx;
  while (start > 0 && !/^(\}|export |import |const |let |function )/.test(lines[start - 1]))
    start--;
  return lines
    .slice(start, classIdx < 0 ? lines.length : classIdx)
    .some((l) => l.includes("@UseGuards"));
}

function nestRoutes(dir) {
  const files = [];
  (function walk(d) {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) {
        if (name !== "node_modules") walk(p);
      } else if (name.endsWith(".controller.ts")) {
        files.push(p);
      }
    }
  })(dir);

  const routes = [];
  for (const file of files) {
    const lines = readFileSync(file, "utf8").split("\n");
    const src = lines.join("\n");
    const prefix = (src.match(/@Controller\(([^)]*)\)/)?.[1] ?? "").trim().replace(/['"]/g, "");
    const classGuard = controllerClassGuarded(lines);

    for (let i = 0; i < lines.length; i++) {
      if (isCommentLine(lines[i])) continue;
      const m = lines[i].match(/@(Get|Post|Put|Patch|Delete|All|Head|Options)\(([^)]*)\)/);
      if (!m) continue;
      const verb = m[1].toUpperCase();
      const path = m[2].trim().replace(/['"]/g, "");

      const deco = [];
      for (let j = i - 1; j >= 0; j--) {
        const t = lines[j].trim();
        if (!(t.startsWith("@") || t.startsWith("*") || t.startsWith("/**") || t === "")) break;
        deco.push(lines[j]);
      }
      let k = i + 1;
      while (k < lines.length && lines[k].trim().startsWith("@")) deco.push(lines[k++]);

      // THE BODY ENDS WHERE THE NEXT ROUTE'S DECORATORS BEGIN, not a fixed number of lines later.
      // A 60-line window swept into the handlers below and credited a route with no guard of
      // any kind with an idiom belonging to a route further down the file. It is
      // the same trap as crediting `verify-session` with a method called `verifySession`: reading
      // past a handler reads somebody else's authorization, and an over-credit here is a route
      // this gate reports as closed while it answers anybody.
      let end = k;
      while (
        end < lines.length &&
        !(ROUTE_DECORATOR.test(lines[end]) && !isCommentLine(lines[end]))
      )
        end++;
      while (end > k && /^\s*(@|\*|\/\*\*|$)/.test(lines[end - 1])) end--;
      const body = lines.slice(k, end).join("\n");
      const authorized =
        classGuard ||
        deco.some((d) => d.includes("@UseGuards")) ||
        IN_BODY_AUTH.some((idiom) => body.includes(idiom));

      const full = `/${prefix}/${path}`.replace(/\/+/g, "/").replace(/\/$/, "") || "/";
      routes.push({ route: `${verb} ${full}`, authorized, file, line: i + 1 });
    }
  }
  return routes;
}

// -- The Rust crates ----------------------------------------------------------------------------

/**
 * In-handler authorization idioms on the Rust side.
 *
 * There is no guard LAYER on either Axum router - no `.layer(...)` anywhere that could refuse a
 * caller - so authorization is a call the handler makes itself, and the only honest way to assert
 * it is to name those calls. The Nest half has the same list for the same reason (`IN_BODY_AUTH`),
 * and neither is a list of route names: it is a list of ways to say no.
 */
const RUST_AUTH = [
  // `presence.rs` - nginx's `x-user-id` arrives EMPTY for a caller the auth sub-request did not
  // recognise, so a blank value is what an anonymous caller looks like. `caller_id` answers `None`
  // for it and `get_presence` 401s; it replaced the boolean `is_authenticated` on 2026-10-18, when
  // the handler needed WHO is asking (the presence audience) and not only whether anybody is.
  "caller_id",
  // `get_admin_presence` - the same header contract, one claim further along.
  "x-global-admin",
  // `get_admin_presence` and `get_admin_presence_history` ask that claim through ONE helper,
  // `presence.rs::is_global_admin`, which holds the literal above (2026-11-02). The handlers name
  // the helper, not the header, and a helper that stopped reading the header would be a handler
  // credited by a name - so the helper's own body is asserted below to still read it.
  "is_global_admin",
  // Both WebSocket upgrades - the access-token JWT, which nginx never reads and `auth_request`
  // therefore cannot have checked. Each handler verifies it through `decode_access_claims`, which
  // also refuses a refresh token.
  "decode_access_claims",
  // `ws_handler` since CanaQuiz slice 3 - the same check for a socket that may also be a GUEST's:
  // `decode_socket_claims` verifies a member's access token (via `decode_access_claims`, refresh
  // refused) or, failing that, a quiz guest token signed with the derived guest key, and refuses
  // everything else; the handler cannot reach an upgrade without one of the two.
  "decode_socket_claims",
  // call-service's `ws_handler` since the asymmetric access token (2026-12-24): it asks the keys the
  // process holds (`access_keys.decode_access(..)`, `access_token.rs`), which verify an ES256 token
  // under the issuer's PUBLIC key, an HS256 one only inside the rolling window, and refuse a refresh
  // token. Matched as a WHOLE identifier, so `decode_access_claims` does not credit it nor it that.
  "decode_access",
  // call-service's `ws_handler` since the single-use socket ticket: it hands the credential it chose
  // (ticket, cookie token or query token) to ONE helper, `authenticate_upgrade`, which redeems the
  // ticket or verifies the token through `decode_access` and answers a refusal otherwise. The handler
  // names the helper, not the check, so the helper's own body is asserted below to still read
  // `decode_access` and `redeem` - a helper that stopped verifying would credit the handler by a name.
  "authenticate_upgrade",
];

/**
 * For an idiom credited through a helper: what the helper's own body must still DO. A bare name is
 * a CALL of that identifier (`name(` or `.name(`, on a string-blanked skeleton); `header:<h>` is a
 * `.get("<h>")` header read, the one place a string literal is the evidence.
 */
const HELPER_PROOF = {
  is_global_admin: ["header:x-global-admin"],
  authenticate_upgrade: ["decode_access", "redeem"],
};

/**
 * A Rust source twice over: comments blanked, and comments AND string interiors blanked.
 *
 * Both copies are the SAME LENGTH as the input, so an index found in one addresses the other.
 * `skeleton` is what braces and parentheses are counted in - `format!("{}:{}", ..)` closes a
 * handler body eight lines early otherwise - and `codeOnly` is what idioms are matched in, because
 * one of the idioms IS a string literal (`"x-global-admin"`).
 *
 * NEITHER MAY BE MATCHED IN A COMMENT, which is the same trap as `isCommentLine` above one language
 * over: the docblock on `get_presence` says "REQUIRES AN AUTHENTICATED CALLER" in prose, and a
 * handler credited by its own comment is a handler nothing has checked.
 */
function maskRust(src) {
  const code = src.split("");
  const skel = src.split("");
  const hide = (arr, from, to) => {
    for (let k = from; k < to; k++) if (arr[k] !== "\n") arr[k] = " ";
  };
  let i = 0;
  while (i < src.length) {
    const two = src.slice(i, i + 2);
    if (two === "//") {
      const nl = src.indexOf("\n", i);
      const end = nl < 0 ? src.length : nl;
      hide(code, i, end);
      hide(skel, i, end);
      i = end;
    } else if (two === "/*") {
      // Rust block comments NEST, so a `/*` inside one is not the end of anything.
      let depth = 1;
      let j = i + 2;
      while (j < src.length && depth > 0) {
        if (src.slice(j, j + 2) === "/*") {
          depth++;
          j += 2;
        } else if (src.slice(j, j + 2) === "*/") {
          depth--;
          j += 2;
        } else {
          j++;
        }
      }
      hide(code, i, j);
      hide(skel, i, j);
      i = j;
    } else if (/^r#*"/.test(src.slice(i, i + 12)) && !/[A-Za-z0-9_]/.test(src[i - 1] ?? " ")) {
      const hashes = /^r(#*)"/.exec(src.slice(i, i + 12))[1];
      const close = `"${hashes}`;
      const at = src.indexOf(close, i + hashes.length + 2);
      const end = at < 0 ? src.length : at + close.length;
      hide(skel, i, end);
      i = end;
    } else if (src[i] === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      hide(skel, i + 1, j);
      i = j + 1;
    } else {
      i++;
    }
  }
  return { codeOnly: code.join(""), skeleton: skel.join("") };
}

/** `[start, end)` of the balanced run beginning at the opening delimiter at `from`, or `null`. */
function balanced(skeleton, from, open, close) {
  let depth = 0;
  for (let i = from; i < skeleton.length; i++) {
    if (skeleton[i] === open) depth++;
    else if (skeleton[i] === close && --depth === 0) return [from, i + 1];
  }
  return null;
}

/** Every `.rs` file in a crate. */
function rustFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...rustFiles(p));
    else if (name.endsWith(".rs")) out.push(p);
  }
  return out;
}

/**
 * Every route an Axum router registers, as `{ route, handler }` - `route` spelt `VERB /path`,
 * exactly as `PUBLIC_BY_INTENT` spells a Nest one.
 *
 * The path is the one the CRATE registers, never the one nginx publishes: `call-service` serves
 * `/ws` and the edge rewrites `/api/call(.*)` onto it, so the location's own `rewrite` is what
 * relates the two. A route table renamed to match the edge would be answering from the wrong end.
 *
 * A `.route(` whose handler this cannot read yields `{ handler: null }` rather than nothing, so an
 * unparseable router FAILS instead of quietly shrinking the set being asserted.
 */
function axumRoutes(crateDir) {
  const { codeOnly, skeleton } = maskRust(readFileSync(join(crateDir, "main.rs"), "utf8"));
  const tests = testSpans(skeleton);
  const out = [];
  for (const m of skeleton.matchAll(/\.route\(/g)) {
    if (tests.some(([a, z]) => m.index >= a && m.index < z)) continue;
    const span = balanced(skeleton, m.index + ".route".length, "(", ")");
    if (!span) continue;
    const args = codeOnly.slice(span[0], span[1]);
    const path = args.match(/^\(\s*"([^"]+)"/)?.[1];
    if (!path) continue;
    const calls = [
      ...args.matchAll(/\b(get|post|put|patch|delete|head|options|any)\s*\(\s*([A-Za-z_]\w*)/g),
    ];
    if (calls.length === 0) out.push({ route: `? ${path}`, handler: null });
    for (const c of calls) out.push({ route: `${c[1].toUpperCase()} ${path}`, handler: c[2] });
  }
  return out;
}

/**
 * `[start, end)` of EVERY `#[cfg(test)]` item in a skeleton: a braced module/fn, or a `;` item.
 *
 * THE TEST MODULE IS NOT THE ROUTER. `chat-gateway/src/main.rs` builds a second, minimal router
 * inside it carrying `/api/presence` with a closure answering `"ok"` - a CORS fixture with no
 * handler function behind it. Read as production routing it is a phantom reported as an unguarded
 * route; a gate that cries wolf is one nobody reads. The same spans keep a test stub of a handler's
 * name from being read as the handler.
 */
function testSpans(skeleton) {
  const out = [];
  for (const m of skeleton.matchAll(/#\[cfg\(test\)\]/g)) {
    const from = m.index + m[0].length;
    const open = skeleton.indexOf("{", from);
    const semi = skeleton.indexOf(";", from);
    if (semi >= 0 && (open < 0 || semi < open)) out.push([m.index, semi + 1]);
    else if (open >= 0) out.push([m.index, (balanced(skeleton, open, "{", "}") ?? [0, skeleton.length])[1]]);
  }
  return out;
}

/** Every `.rs` file of a crate that is production code: not under a `tests` dir, not `tests.rs`. */
function rustProductionFiles(dir) {
  return rustFiles(dir).filter((f) => !/[\\/]tests[\\/]/.test(f) && !/[\\/]tests\.rs$/.test(f));
}

/**
 * The body of a Rust function with its comments blanked, or `null` if the crate declares none.
 *
 * Only PRODUCTION declarations count: a `#[cfg(test)]` module or a `tests` directory may declare a
 * stub of the same name, and the first one in readdir order would otherwise be the one read. More
 * than one production `fn <name>` is AMBIGUOUS - which one the router calls is not decidable by a
 * regex - so it THROWS: a gate that guessed would be crediting a handler by whichever came first.
 */
function rustFnBody(crateDir, name) {
  console.debug(`[auth-coverage] rustFnBody ${name}`);
  const found = [];
  for (const file of rustProductionFiles(crateDir)) {
    const { codeOnly, skeleton } = maskRust(readFileSync(file, "utf8"));
    const tests = testSpans(skeleton);
    for (const sig of skeleton.matchAll(new RegExp(`\\bfn\\s+${name}\\s*(?:<[^(]*>)?\\s*\\(`, "g"))) {
      if (tests.some(([a, z]) => sig.index >= a && sig.index < z)) continue;
      const params = balanced(skeleton, sig.index + sig[0].length - 1, "(", ")");
      if (!params) continue;
      const open = skeleton.indexOf("{", params[1]);
      const semi = skeleton.indexOf(";", params[1]);
      if (open < 0 || (semi >= 0 && semi < open)) continue; // a bodyless trait declaration
      const span = balanced(skeleton, open, "{", "}");
      if (span) found.push({ file, body: codeOnly.slice(span[0], span[1]) });
    }
  }
  if (found.length > 1) {
    throw new Error(
      `fn ${name} is declared ${found.length} times in non-test code of ${crateDir} (${found.map((f) => f.file).join(", ")}) - this gate cannot tell which one the router calls; rename one`,
    );
  }
  return found[0]?.body ?? null;
}

/** `ident` as a CALL on a string-blanked skeleton: `ident(`, `x.ident(`, `m::ident::<T>(`. */
const callsOf = (skeleton, id) =>
  new RegExp(`(?<![A-Za-z0-9_])${id}\\s*(?:::\\s*<[^>]*>)?\\s*\\(`).test(skeleton);

/** A header read, `.get("<name>")`, on comment-blanked code - the one idiom that is a literal. */
const readsHeader = (code, header) =>
  new RegExp(`\\.get\\s*\\(\\s*"${header}"\\s*\\)`).test(code);

/** One proof item of {@link HELPER_PROOF} (or one idiom) against a body, on the right mask. */
function bodyDoes(code, skeleton, item) {
  return item.startsWith("header:")
    ? readsHeader(code, item.slice("header:".length))
    : callsOf(skeleton, item);
}

/**
 * Whether a handler body CALLS one of {@link RUST_AUTH} - matched as a whole identifier in CALL form
 * on a skeleton with comments AND string literals blanked, so `"decode_access redeem"` in a message,
 * `unredeemed`, or a prose mention credits nothing. The one literal idiom is the header read.
 *
 * A handler credited by the NAME of a helper is credited only while that helper's own body still
 * does the proof of {@link HELPER_PROOF}, by the same rule. `helperBody(name)` answers a function's
 * body or `null`.
 *
 * OUT OF SCOPE, deliberately: dead code (`if false { decode_access(..) }`, an unreachable branch, a
 * call whose result is discarded). This is a regex gate over text, not a control-flow analysis; it
 * proves the handler NAMES the check as a call, and the crates' own tests prove that it refuses.
 */
function isRustAuthorized(body, helperBody) {
  const { codeOnly: code, skeleton } = maskRust(body);
  return RUST_AUTH.some((idiom) => {
    if (idiom === "x-global-admin") return readsHeader(code, idiom);
    if (!callsOf(skeleton, idiom)) return false;
    const proof = HELPER_PROOF[idiom];
    if (!proof) return true;
    const helper = helperBody(idiom);
    if (helper === null) return false;
    const h = maskRust(helper);
    return proof.every((item) => bodyDoes(h.codeOnly, h.skeleton, item));
  });
}

// THE GATE'S OWN NEGATIVE TESTS: a helper that stops reading the header must FAIL the check, and a
// near-miss identifier must not be credited. Run on every invocation, so a gate that was loosened
// fails here before it can wave a handler through.
{
  const asks = () => '{ headers.get("x-global-admin").is_some() }';
  const silent = () => "{ true }";
  const handler = "{ if !is_global_admin(&headers) { return forbidden(); } }";
  const checks = [
    [
      "a handler asking through a helper that reads the header",
      isRustAuthorized(handler, asks),
      true,
    ],
    [
      "a handler asking through a helper that stopped reading it",
      isRustAuthorized(handler, silent),
      false,
    ],
    ["a handler naming a helper that does not exist", isRustAuthorized(handler, () => null), false],
    [
      "a handler authenticating through a helper that verifies and redeems",
      isRustAuthorized("{ authenticate_upgrade(c, &k, l, now).await }", () => "{ keys.decode_access(t); redeem(x) }"),
      true,
    ],
    [
      "a handler authenticating through a helper that stopped verifying",
      isRustAuthorized("{ authenticate_upgrade(c, &k, l, now).await }", () => "{ redeem(x) }"),
      false,
    ],
    [
      "a handler naming authenticate_upgrade with no such helper",
      isRustAuthorized("{ authenticate_upgrade(c) }", () => null),
      false,
    ],
    ["a near-miss identifier", isRustAuthorized("{ my_is_global_admin_x(&h) }", asks), false],
    [
      "a guarded controller declared below a DTO",
      controllerClassGuarded([
        "export class Dto {",
        "}",
        "",
        "@Controller('x')",
        "@UseGuards(G)",
        "export class C {}",
      ]),
      true,
    ],
    [
      "a guard above @Controller",
      controllerClassGuarded(["@UseGuards(G)", "@Controller('x')", "export class C {}"]),
      true,
    ],
    [
      "a guarded DTO above an unguarded controller",
      controllerClassGuarded([
        "@UseGuards(G)",
        "export class Dto {",
        "}",
        "@Controller('x')",
        "export class C {}",
      ]),
      false,
    ],
    [
      "a file with no controller",
      controllerClassGuarded(["@UseGuards(G)", "export class C {}"]),
      false,
    ],
    [
      "a handler verifying through the keys' decode_access",
      isRustAuthorized("{ keys.decode_access(&token, now) }", () => null),
      true,
    ],
    [
      "a near-miss of decode_access",
      isRustAuthorized("{ decode_accessible(&t) }", () => null),
      false,
    ],
    ["the header read inline", isRustAuthorized('{ h.get("x-global-admin") }', () => null), true],
    [
      "a helper with decode_access but no redeem",
      isRustAuthorized("{ authenticate_upgrade(c) }", () => "{ keys.decode_access(t) }"),
      false,
    ],
    [
      "a helper naming both only in a string",
      isRustAuthorized("{ authenticate_upgrade(c) }", () => '{ log("decode_access redeem") }'),
      false,
    ],
    [
      "a helper with `unredeemed` instead of redeem",
      isRustAuthorized("{ authenticate_upgrade(c) }", () => "{ keys.decode_access(t); unredeemed(x) }"),
      false,
    ],
    [
      "a helper naming decode_access only in a comment",
      isRustAuthorized("{ authenticate_upgrade(c) }", () => "{ /* decode_access( */ redeem(x) }"),
      false,
    ],
    [
      "a handler naming the idiom only in a string",
      isRustAuthorized('{ log("authenticate_upgrade(c)"); }', () => "{ decode_access(t); redeem(x) }"),
      false,
    ],
    [
      "a handler naming decode_access only in a string",
      isRustAuthorized('{ error!("call decode_access(token) first"); }', () => null),
      false,
    ],
    [
      "a handler mentioning is_global_admin only in a string",
      isRustAuthorized('{ log("is_global_admin(&h)"); }', asks),
      false,
    ],
    [
      "a handler naming a helper without calling it",
      isRustAuthorized("{ let f = decode_access; }", () => null),
      false,
    ],
    [
      "a handler calling a path-qualified helper",
      isRustAuthorized("{ models::decode_access_claims(&t, &k, n) }", () => null),
      true,
    ],
    [
      "the header named in a string but not read",
      isRustAuthorized('{ log("x-global-admin"); }', () => null),
      false,
    ],
  ];
  for (const [what, got, want] of checks) {
    if (got !== want) {
      console.error(`FAIL: this gate's own self-test - ${what}: expected ${want}, got ${got}`);
      process.exit(1);
    }
  }
}

// The same, on a scratch crate: a test stub must not be read as the handler, and two production
// declarations of one name must FAIL rather than be resolved by readdir order.
{
  const crate = mkdtempSync(join(tmpdir(), "auth-coverage-"));
  const fail = (what) => {
    console.error(`FAIL: this gate's own self-test - ${what}`);
    rmSync(crate, { recursive: true, force: true });
    process.exit(1);
  };
  try {
    writeFileSync(join(crate, "a.rs"), "async fn h() { keys.decode_access(t) }\n#[cfg(test)]\nmod tests { fn h() { stub() } fn only_test() {} }\n");
    mkdirSync(join(crate, "tests"));
    writeFileSync(join(crate, "tests", "t.rs"), "fn h() { other() }\n");
    if (!rustFnBody(crate, "h")?.includes("decode_access")) fail("the production fn was not the one read past test stubs");
    if (rustFnBody(crate, "only_test") !== null) fail("a cfg(test)-only fn was read as production");
    writeFileSync(join(crate, "b.rs"), "fn h() { second() }\n");
    let threw = false;
    try {
      rustFnBody(crate, "h");
    } catch {
      threw = true;
    }
    if (!threw) fail("two production fns of one name were not refused");
  } finally {
    rmSync(crate, { recursive: true, force: true });
  }
}

// ── The assertions ───────────────────────────────────────────────────────────────────────────────

const failures = [];
const locations = authRequestLocations();

if (locations.length < 10) {
  failures.push(
    `parsed only ${locations.length} auth_request locations from ${NGINX} - the parser and the config disagree, which is a failure of this gate rather than a pass`,
  );
}

/** NestJS services, and the `/api` prefix nginx strips before proxying. */
const NEST = {
  "chat-delivery-service": join(REPO, "apps", "chat-delivery-service", "src"),
  "core-service": join(REPO, "apps", "core-service", "src"),
  "media-service": join(REPO, "apps", "media-service", "src"),
  "social-service": join(REPO, "apps", "social-service", "src"),
};

/** The Axum crates. `call-service` was in the map above until 2026-09-17 and has no controller. */
const RUST = {
  "chat-gateway": join(REPO, "apps", "chat-gateway", "src"),
  "call-service": join(REPO, "apps", "call-service", "src"),
};

const allRoutes = new Map();
for (const [service, dir] of Object.entries(NEST)) {
  for (const r of nestRoutes(dir)) {
    if (!allRoutes.has(r.route)) allRoutes.set(r.route, []);
    allRoutes.get(r.route).push({ ...r, service });
  }
}

const rustRoutes = new Map(Object.entries(RUST).map(([s, dir]) => [s, axumRoutes(dir)]));

// A DECLARED SERVICE THAT YIELDS NO ROUTES IS NOT A COVERED SERVICE, and it reads as one. See the
// head of this file: `call-service` sat in NEST for six days contributing an empty list, so
// `/api/call` was held against nothing at all. Same assertion `serverProse.test.ts` makes about
// every tree it claims to walk, for the same reason - a floor on the TOTAL cannot see it.
const perService = (s) => [...allRoutes.values()].flat().filter((h) => h.service === s).length;
for (const service of Object.keys(NEST)) {
  if (perService(service) === 0) {
    failures.push(
      `NEST declares "${service}" and no *.controller.ts under it yielded a route - either it is not a NestJS service (move it to RUST) or the scan is broken; an empty list is not coverage`,
    );
  }
}
for (const [service, routes] of rustRoutes) {
  if (routes.length === 0) {
    failures.push(
      `RUST declares "${service}" and its main.rs registered no route - either the router moved out of main.rs or the parser is broken; an empty list is not coverage`,
    );
  }
}

const declared = new Set(PUBLIC_BY_INTENT.map((e) => e.route));
const matchedDeclarations = new Set();

for (const loc of locations) {
  const prefix = loc.path.replace(/^\/api/, "").replace(/\/$/, "");
  if (!NEST[loc.upstream]) continue; // the Rust gateway is asserted separately, below

  const behind = [...allRoutes.entries()].filter(([route]) => {
    const path = route.split(" ")[1];
    return path === prefix || path.startsWith(`${prefix}/`);
  });

  for (const [route, hits] of behind) {
    if (hits.some((h) => h.authorized)) continue;
    if (declared.has(route)) {
      matchedDeclarations.add(route);
      continue;
    }
    const where = hits.map((h) => `${h.file.replace(REPO, "").replace(/\\/g, "/")}:${h.line}`);
    failures.push(
      `${route} sits behind nginx location "${loc.path}" (auth_request) with NO authorization and NO declaration - ${where.join(", ")}`,
    );
  }
}

// THE RUST HALF. Axum has no guard layer here, so the handler's own body is the whole of the
// enforcement - and `/api/presence`, the route that opened this file, lives on this side.
let rustChecked = 0;
let rustAuthorized = 0;
for (const loc of locations) {
  const dir = RUST[loc.upstream];
  if (!dir) continue;
  // What the upstream is ASKED for is not the location path: `/api/call(.*)` arrives as `/ws$1`.
  const prefix = (loc.rewriteTo ?? loc.path).replace(/\/$/, "");
  for (const r of rustRoutes.get(loc.upstream)) {
    const path = r.route.split(" ")[1];
    if (!(path === prefix || path.startsWith(`${prefix}/`))) continue;
    rustChecked++;
    if (r.handler === null) {
      failures.push(
        `${loc.upstream} registers "${path}" behind nginx location "${loc.path}" with a handler this gate cannot read - name the function instead of inlining a closure, so its authorization can be asserted`,
      );
      continue;
    }
    const body = rustFnBody(dir, r.handler);
    if (body === null) {
      failures.push(
        `${loc.upstream} routes "${path}" to \`${r.handler}\`, which no .rs file in apps/${loc.upstream}/src declares - the parser and the crate disagree, which is a failure of this gate rather than a pass`,
      );
      continue;
    }
    if (isRustAuthorized(body, (name) => rustFnBody(dir, name))) {
      rustAuthorized++;
      continue;
    }
    if (declared.has(r.route)) {
      matchedDeclarations.add(r.route);
      continue;
    }
    failures.push(
      `${r.route} sits behind nginx location "${loc.path}" (auth_request) with NO authorization and NO declaration - apps/${loc.upstream}/src, fn ${r.handler}`,
    );
  }
}

const everyKnownRoute = new Set([
  ...allRoutes.keys(),
  ...[...rustRoutes.values()].flat().map((r) => r.route),
]);

// EVERY DECLARATION MUST STILL BE DOING WORK, and "the route still exists" is not that test.
// Checking existence alone let three entries survive the day their routes were guarded: the loop
// above skips an authorized route before it ever consults the list, so a declaration that has
// become unnecessary is simply never read. A reason nobody needs reads exactly like a reason
// somebody does, which is how a list of deliberate exceptions turns into a list of stale ones.
for (const entry of PUBLIC_BY_INTENT) {
  if (matchedDeclarations.has(entry.route)) continue;
  failures.push(
    !everyKnownRoute.has(entry.route)
      ? `PUBLIC_BY_INTENT names "${entry.route}", which no controller declares any more - delete the entry rather than leaving a reason for a route nobody serves`
      : `PUBLIC_BY_INTENT names "${entry.route}", which is now authorized or sits behind no auth_request location - the declaration buys nothing and must be deleted`,
  );
}

// ROUTES CLOSED TO A SIGNED-OUT CALLER ON 2026-11-02, AND KEPT CLOSED. Each served data the public
// showcase does not show; a PUBLIC_BY_INTENT entry for one of them would re-open it with a reason
// that reads like every other, so the list is asserted by name: the route still exists, and it is
// authorized (docs/wiki/anonymous-surface.md).
const CLOSED_TO_ANONYMOUS = [
  "GET /associations/:id/products",
  "GET /associations/users/:userId/memberships",
  "GET /associations/users/:userId/role-history",
  "GET /forms/:id/calendar-link",
];
for (const route of CLOSED_TO_ANONYMOUS) {
  const hits = allRoutes.get(route);
  if (!hits) {
    failures.push(
      `CLOSED_TO_ANONYMOUS names "${route}", which no controller declares any more - delete the entry`,
    );
  } else if (!hits.every((h) => h.authorized)) {
    failures.push(
      `${route} was closed to a signed-out caller on 2026-11-02 and answers anybody again`,
    );
  }
  if (declared.has(route)) {
    failures.push(
      `${route} is closed to a signed-out caller and must not be declared PUBLIC_BY_INTENT`,
    );
  }
}

// A CLIENT MAY SEND ANY HEADER IT LIKES, SO EVERY IDENTITY NAME IS EMPTIED AT SERVER LEVEL.
// nginx forwards a request header nobody overrode, and it inherits a `proxy_set_header` set only
// into a location that declares NONE of its own - so the server-level block is the net for a
// location that forgets to declare its own, which is the easy mistake and the one nobody notices.
// It must use the APP-FACING spelling: `auth_request_set` reads `X-Logged-In` off the sub-request
// and forwards it as `X-User-Logged-In`, and clearing the former protects nothing. Measured
// 2026-09-17: two of the four names were covered, and no location inherited, so the gap was inert -
// which is the only reason it was a latent trap rather than a bypass.
{
  const conf = readFileSync(NGINX, "utf8");
  const serverLevel = conf.slice(0, conf.search(/^\s*location\s/m));
  for (const [, header] of IDENTITY) {
    const cleared = new RegExp(`proxy_set_header\\s+${header}\\s+"(?:|false)"`, "i").test(
      serverLevel,
    );
    if (!cleared) {
      failures.push(
        `the server-level block never clears ${header}, so a location that declares no ` +
          `proxy_set_header of its own forwards whatever the CLIENT sent under that name`,
      );
    }
  }
}

// THE EDGE NEVER FORWARDS THE INTERNAL CREDENTIAL (2026-11-03). `X-Internal-Secret` is spoken only
// between services on the Docker network, so every proxying location must hand the upstream an EMPTY
// value. nginx INHERITS proxy_set_header from the ENCLOSING level - the enclosing location for a nested
// one, the server for a top-level one - and only into a level that declares NONE of its own. So the
// header set a proxy_pass uses is the nearest level, itself first, that declares any; that level must
// empty the credential. Every location is read whatever its modifier (`=`, `^~`, a regex, a named
// `@`); an `if` block is counted as part of its location.
const INTERNAL_CREDENTIAL = "X-Internal-Secret";

/**
 * Every way `conf` (the nginx config, one directive per line) forwards a client-sent internal
 * credential, and how many proxying locations it read.
 */
function internalCredentialFailures(conf) {
  const lines = conf.split("\n").map((l) => l.replace(/\\n\\\s*$/, "").trimEnd());
  const clearedLine = new RegExp(`^\\s*proxy_set_header\\s+${INTERNAL_CREDENTIAL}\\s+"";`, "i");
  const server = { path: "(server)", parent: null, proxies: false, declares: false, clears: false };
  const found = [];
  // The stack holds the LEVEL each open brace belongs to: a location pushes itself, any other block
  // (an `if`, the server itself) pushes the level it sits in.
  const stack = [];
  const blocks = [];
  for (const line of lines) {
    const level = stack.length ? stack[stack.length - 1] : server;
    const loc = line.match(/^\s*location\s+(.*?)\s*\{\s*$/);
    if (loc) {
      const block = { path: loc[1], parent: level, proxies: false, declares: false, clears: false };
      stack.push(block);
      blocks.push(block);
      continue;
    }
    if (/\{\s*$/.test(line)) {
      stack.push(level);
      continue;
    }
    if (/^\s*\}\s*$/.test(line)) {
      stack.pop();
      continue;
    }
    if (/^\s*proxy_pass\s/.test(line)) level.proxies = true;
    if (/^\s*proxy_set_header\s/.test(line)) level.declares = true;
    if (clearedLine.test(line)) level.clears = true;
  }
  const proxying = blocks.filter((b) => b.proxies);
  for (const block of proxying) {
    let effective = block;
    while (effective && !effective.declares) effective = effective.parent;
    // No level declares any header: the server's own check below names that.
    if (!effective || effective === server) continue;
    if (!effective.clears) {
      found.push(
        effective === block
          ? `nginx location "${block.path}" declares its own proxy_set_header and never empties ${INTERNAL_CREDENTIAL}, so it forwards whatever the CLIENT sent under that name`
          : `nginx location "${block.path}" proxies with the headers it inherits from the enclosing location "${effective.path}", which never empties ${INTERNAL_CREDENTIAL}, so it forwards whatever the CLIENT sent under that name`,
      );
    }
  }
  if (!server.clears) {
    found.push(
      `the server-level block never clears ${INTERNAL_CREDENTIAL}: the edge must never forward the internal credential`,
    );
  }
  return { found, proxying: proxying.length };
}

// SELF-TEST: the shapes the rule must tell apart, so a parser that stopped modelling inheritance
// fails here rather than passing the real config vacuously.
{
  const SERVER_CLEARS = 'server {\n  proxy_set_header X-Internal-Secret "";\n';
  const cases = [
    [
      "a nested location that declares nothing inherits from its ENCLOSING location, which never clears",
      `${SERVER_CLEARS}  location ^~ /a/ {\n    proxy_set_header Host $host;\n    location ~ /a/b {\n      proxy_pass http://x;\n    }\n  }\n}`,
      false,
    ],
    [
      "the same nesting, the enclosing location clearing",
      `${SERVER_CLEARS}  location ^~ /a/ {\n    proxy_set_header X-Internal-Secret "";\n    location ~ /a/b {\n      proxy_pass http://x;\n    }\n  }\n}`,
      true,
    ],
    [
      "a location declaring its own headers without clearing",
      `${SERVER_CLEARS}  location /a {\n    proxy_set_header Host $host;\n    proxy_pass http://x;\n  }\n}`,
      false,
    ],
    [
      "a location declaring nothing, under a server that clears",
      `${SERVER_CLEARS}  location /a {\n    if ($x) {\n      return 204;\n    }\n    proxy_pass http://x;\n  }\n}`,
      true,
    ],
    [
      "a server that never clears",
      "server {\n  proxy_set_header Host $host;\n  location /a {\n    proxy_pass http://x;\n  }\n}",
      false,
    ],
  ];
  for (const [label, conf, passes] of cases) {
    const { found } = internalCredentialFailures(conf);
    if ((found.length === 0) !== passes) {
      failures.push(
        `SELF-TEST: ${label} should ${passes ? "pass" : "fail"} the ${INTERNAL_CREDENTIAL} check, and ${passes ? `failed: ${found.join("; ")}` : "passed"}`,
      );
    }
  }
}

{
  const { found, proxying } = internalCredentialFailures(readFileSync(NGINX, "utf8"));
  if (proxying < 20) {
    failures.push(
      `the ${INTERNAL_CREDENTIAL} check found only ${proxying} proxying locations - the parser no longer reads the config`,
    );
  }
  failures.push(...found);
}

// THE IDENTITY A SERVICE RECEIVES MUST NOT DEPEND ON WHICH LOCATION IT CAME THROUGH. See IDENTITY
// above: three guards read two different discriminators out of these headers, and they can only be
// collapsed into one once nothing may set half of them.
for (const loc of locations) {
  for (const [variable, header] of IDENTITY) {
    if (!loc.sets.has(variable)) {
      failures.push(
        `nginx location "${loc.path}" carries auth_request and never does \`auth_request_set ${variable}\` - the upstream is handed half an identity, and which half decides whether it refuses`,
      );
    } else if (!loc.forwards.has(header)) {
      failures.push(
        `nginx location "${loc.path}" sets ${variable} from the sub-request and never forwards it as ${header} - a value read and dropped is the same as one never read`,
      );
    }
  }
}

// An `auth_request` location whose upstream serves nothing under it guards nothing, and reads in
// the config as though it does. `/api/groups` was exactly that until 2026-09-10.
for (const loc of locations) {
  const prefix = (loc.rewriteTo ?? loc.path).replace(/\/$/, "");
  const served = rustRoutes.has(loc.upstream)
    ? rustRoutes.get(loc.upstream).some((r) => {
        const path = r.route.split(" ")[1];
        return path === prefix || path.startsWith(`${prefix}/`);
      })
    : [...allRoutes.keys()].some((route) => {
        const path = `/api${route.split(" ")[1]}`;
        return path === prefix || path.startsWith(`${prefix}/`);
      });
  if (!served) {
    failures.push(
      `nginx location "${loc.path}" carries auth_request and proxies to "${loc.upstream}", which serves no route under it - the block decorates nothing`,
    );
  }
}

// ── Report ───────────────────────────────────────────────────────────────────────────────────────

const guarded = [...allRoutes.values()].flat().filter((r) => r.authorized).length;
const total = [...allRoutes.values()].flat().length;

if (failures.length > 0) {
  console.error(
    `FAIL: ${failures.length} problem(s) - a route behind auth_request answers anybody, or this gate cannot see whether one does:\n`,
  );
  for (const f of failures) console.error(`  ${f}`);
  console.error(
    `\n\`auth_request\` answers 200 for a logged-out caller, so it identifies and never refuses.` +
      `\nAdd the service's guard (NginxAuthGuard / HeaderAuthGuard), or declare the route in` +
      `\nPUBLIC_BY_INTENT with the reason it is meant to answer anybody.`,
  );
  process.exit(1);
}

console.log(
  `OK: ${locations.length} auth_request locations, ${guarded}/${total} controller routes authorized, ` +
    `${rustAuthorized}/${rustChecked} Axum routes behind one authorized, ` +
    `${matchedDeclarations.size} declared public by intent.`,
);
