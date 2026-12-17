# Nginx routing

**Source of truth**: `infrastructure/local/Dockerfile.frontend`

## Overview

Nginx is the sole public HTTP entry point. It runs inside the `frontend` Docker image alongside the SvelteKit build assets. In production, Cloudflare Tunnel forwards to `http://localhost:8080` -> Nginx:80.

It no longer serves the app shell on the happy path: HTML navigations go to `frontend-ssr`, see [SSR head](#html-navigations-go-to-frontend-ssr). It keeps a prerendered shell to fall back on when that container is unreachable.

Most `/api` locations carry `auth_request /internal/auth/verify`, which calls `core-service:3012/api/auth/verify` internally and injects three headers into the upstream request. **It identifies the caller; it never refuses one** - see [Auth subrequest](#auth-subrequest), and read that section before adding a location, because the name says the opposite of what the directive does here:

| Header | Value | Description |
|---|---|---|
| `X-User-Id` | OIDC sub | Authenticated user ID |
| `X-Logged-In` | `true` / `false` | **`false` for an anonymous caller, and the request is still proxied** |
| `X-Global-Admin` | `true` / `false` | Global admin flag |
| `X-Session-Id` | session UUID or empty | The `sid` of the access token: the login it was minted for. chat-delivery binds a push registration to it ([sessions](../sessions.md#a-session-that-ends-takes-its-devices-push-registration-with-it-2026-10-22)); empty for an anonymous request |

## Route table

| Public route | Upstream | Auth | Notes |
|---|---|---|---|
| `/api/ws` | `chat-gateway:3000` | yes | WebSocket upgrade, token from `canari_ws_token` cookie |
| `/api/presence` | `chat-gateway:3000` | yes | Online presence (Redis): `POST` with the ids in the body, `client_max_body_size 128k`; the legacy `GET ?users=` for installed clients ([chat-gateway](../services/chat-gateway.md#the-ids-travel-in-a-body-never-in-the-url-2026-10-28)) |
| `/api/admin/presence` (and `/history`) | `chat-gateway:3000` | yes | Admin monitoring: connected people and devices counted by platform and app version, now and over 24 h / 7 d / 30 d (`?window=`) - counts only ([census](../services/chat-gateway.md#the-anonymous-census-and-its-24-hour-series-2026-11-02)) |
| `/api/mls/*` | `chat-delivery-service:3010` | yes | MLS API; Redis history at `/api/mls/history/*`. `client_body_buffer_size 1m`, so a commit, Welcome or send above the 16k default stays in memory instead of a temp file and a warning each time (~4300 a day at 16k, 2026-11-13; at 128k still 6 a day from sends above it, 2026-12-02; nginx allocates no more than the body it receives, so the larger ceiling costs nothing for small bodies; `nginx-body-buffer.test.mjs`) |
| `/api/chat-delivery-health` | `chat-delivery-service:3010` | no | Liveness probe -> `GET /api/health` |
| `/api/media/*` | `media-service:3011` | yes | Encrypted blob storage (Garage). `client_body_buffer_size 10m`: one request carries at most 8 MiB of ciphertext plus its envelope (`MEDIA_REQUEST_BODY_BUDGET_BYTES`, under the 10 MiB the WAF drops), so no upload is ever spooled to a temp file and the warning (3 a day, 2026-12-02) cannot fire. Memory bound: nginx allocates the whole buffer up front when the client sends NO `Content-Length` (a chunked body), so the worst case is 10 MiB per concurrent such upload, and the usual case the size of the body actually received; with the 8 MiB request budget the clients always send a length. The production frontend container has NO memory limit (`HostConfig.Memory` is 0, read with `docker inspect` on 2026-12-02; it used 17 MiB of the host's 11.7 GiB), so the bound is 10 MiB x concurrent uploads - 100 simultaneous chunked uploads would be 1 GiB - against 3 uploads a day measured, and a body is only read after the `auth_request` passed. Request buffering stays ON: with it off, an upload the phone abandons halfway would reach media-service as a truncated multipart and be logged there |
| `^~ /api/media/public/live/` -> nested `~ <uuid>/<uuid>\z` | `media-service:3011`, through the `live_segments` **`proxy_cache`** | no | One sealed live segment, answered from this nginx's cache from the second viewer on (`proxy_cache_lock`: viewers arriving together make ONE upstream request), keyed on the path alone; `private, max-age=120`; the WebView CORS allowlist; `lives_segments` limit 30 r/s burst 60 per address, plus `limit_conn` 24 (the viewer cap) and `limit_rate` 750 000 B/s per address (a coarse bound, twice the live share), refusals logged at `warn`; `proxy_force_ranges on` so a Range is a `206` from the cache. The `^~` guard owns the whole prefix: any other spelling (upper case, trailing slash) is its JSON 404, never `/api/media/public/`. The only `proxy_cache` in the file ([lives](../services/lives.md#serving-a-segment-from-the-nginx-cache-wp-l4), `live-segments-route.test.mjs`) |
| `/api/posts/*` | `social-service:3014` | yes | News feed |
| `/api/forms/*` | `social-service:3014` | yes | Forms with payments |
| `/api/bookings/*` | `social-service:3014` | yes | Bookings of rooms and slots |
| `/api/lives/*` | `social-service:3014` | yes | Live broadcasts, 404 unless `LIVE_ENABLED` ([lives](../services/lives.md)). `client_max_body_size 5m` (a segment is at most 4 MiB), and the `limit_req` zone `lives_ingest`: 2 r/s burst 20 per client address on `PUT` only (viewers polling from one campus address share it), answering 429. nginx's own 413 and 429 go to `@api_error_413` / `@api_error_429` with the WebView CORS headers, like its 5xx (`api-error-cors.test.mjs`) |
| `/api/associations/*` | `social-service:3014` | yes | Clubs (Stripe Connect) |
| `/api/channels/*` | `social-service:3014` | yes | Workspaces and channels; `client_body_buffer_size 128k`, same reason |
| `/api/minesweeper/*` | `social-service:3014` | yes | Ranked minesweeper; `client_body_buffer_size 128k`: a submit carries the move log of a game, 22 kB at the median and 48 kB at the largest of 343 stored on production (2026-12-02), so every submit was spooled and warned at the 16k default |
| `/api/auth/*` | `core-service:3012` | no | OIDC login, refresh, logout |
| `/api/users/*` | `core-service:3012` | yes | User profiles, search |
| `= /api/payments/lydia-request-callback` | `core-service:3012` | yes | Lydia's public callback, one of the three `limit_req` zones of this file (`lives_ingest`, `lives_segments`, `lydia_callback`): `lydia_callback`, 5 r/s burst 50 per client address on `POST`, answering 429; `client_max_body_size 16k` - the largest measured callback, a `confirm`, is 8 short multipart text fields (`currency`, `request_id`, `amount`, `signed`, `vendor_token`, `order_ref`, `sig`, `transaction_identifier`; [lydia-api](../lydia-api.md#3-callbacks-confirm_url-cancel_url-expire_url)), about 1.5 KB with its boundaries and part headers, so 16k is ten times that and anything bigger is not Lydia ([payments](../frontend/modules/payments.md#what-confirms-a-payment-2026-10-16)) |
| `= /api/payments/lydia-business-webhook` | `core-service:3012` | yes | Lydia's UNSIGNED `business/create` webhook, in the same `lydia_callback` zone and the same 16k body cap (two fields, `vendor_token` and `event`); the route writes nothing ([payments](../frontend/modules/payments.md#the-key-is-captured-at-businesscreate-enrolment-lot-1)) |
| `/api/payments/*` | `core-service:3012` | yes | Lydia payments; no `proxy_read_timeout`, so nginx's 60 s default - the Lydia onboarding bounds its whole chain at 55 s to answer first ([payments](../frontend/modules/payments.md#a-businesscreate-with-no-answer-the-outcome-is-unknown-and-the-screen-says-so)) |
| `/internal/auth/verify` | `core-service:3012` | internal | `auth_request` subrequest only - never public |
| `/_app/immutable/*`, `/.well-known/*`, `*.mjs`, other assets | static | no | Served from `build/client` + `build/prerendered` inside the image |
| `/*` (HTML) | `frontend-ssr:3000` | no | Named `@ssr` location, reached via `try_files $uri $uri/ @ssr`; falls back to `@app_shell` on 5xx |

## Adding a new route

When adding a new API route:
1. Add the `location` block in `infrastructure/local/Dockerfile.frontend`.
2. Decide whether it needs `auth_request` (most routes do) - remembering that it decorates and
   never refuses, so **this step does not protect anything**.
3. Add `proxy_set_header X-User-Id $upstream_http_x_user_id;` if the upstream needs the user ID.
4. **Put the guard on the route itself**, or declare it public with its reason in
   `.github/scripts/tests/auth-request-coverage.test.mjs` - CI refuses the route otherwise.
5. Update the route table in `docs/wiki/architecture.md` and `CLAUDE.md`.

Skipping step 1 means the route will be unreachable from outside Docker, even if the service implements it.

**The config is generated by a heredoc inside a `RUN`, and Docker strips `#` comment lines inside a
continued instruction.** So a comment written between two backslash-continued lines never reaches
the shell, and never reaches the generated `nginx.conf` either - which also means an apostrophe in
one is harmless, because the line is gone before `sh` sees it. Anything that reproduces this file
locally to reason about it has to strip the comments **first** and join the continuations
**second**; doing it the other way round produces a config that does not match what the image
contains, and the bug you then diagnose does not exist.

## CORS: one layer answers, and it is this one

`/api/public/*` is the only location that speaks CORS. It adds
`Access-Control-Allow-Origin: *` and answers `OPTIONS` itself with a 204, and it
**hides whatever the upstream sent**:

```
proxy_hide_header Access-Control-Allow-Origin;
proxy_hide_header Access-Control-Allow-Credentials;
add_header Access-Control-Allow-Origin "*" always;
```

Without those two lines the response carried **two** `Access-Control-Allow-Origin`
headers whenever the caller's origin was one social-service's own allowlist
recognises - it allows `localhost` and `127.0.0.1` on any port and echoes them
back with `Allow-Credentials: true`, and nginx added `*` on top. Two of that
header is invalid: a browser blocks the response outright, and so does
SvelteKit's universal `fetch`, which is how it was found - every detail page of
portail-etu 503ing in local development while production, whose origin the
allowlist does *not* recognise, worked fine. Measured on prod 2026-08-19:

```
curl -D- -o/dev/null -H 'Origin: http://localhost:4319'   https://canari-emse.fr/api/public/associations/slug/bde
  -> access-control-allow-origin: http://localhost:4319
     access-control-allow-origin: *
```

The rule this leaves: **a header two layers can set belongs to exactly one of
them.** The service-level allowlist is for the credentialed routes, which do not
pass through this location.

The same measurement found the sharper half of it, which is fixed in the
services rather than here: three of the four Nest services answered an
unrecognised origin with `callback(new Error(...))`. That is not a refusal, it is
a throw - Nest turns it into a **500 for the whole request**, including public
GETs that need no CORS at all. `GET /api/media/public/:id` answered 500 to any
request carrying an unknown `Origin`. `callback(null, false)` omits the headers
instead, which is what actually blocks a credentialed browser call while leaving
the response correct for everything else. social-service already had it, with the
comment that explains why; core, media and chat-delivery now match.

### The third layer is the chat-gateway's own, and nginx does not see it

`/api/ws`, `/api/presence` and `/api/admin/presence` are proxied straight to the **chat-gateway**,
which applies its own `CorsLayer` from `ALLOW_ORIGIN` - so the rule above ("a header two layers can
set belongs to exactly one of them") is satisfied here by nginx staying out of it entirely. That
layer served `Access-Control-Allow-Origin: *` in production until 2026-08-30, because the value was
a literal on the service in `docker-compose.prod.yml` and the allowlist CD wrote never reached the
container. The measurement, the fix and how to verify an origin list at all are on
[chat-gateway](../services/chat-gateway.md#cors-the-list-is-a-fact-about-the-clients).

**`/api/public/*` has ONE CORS layer, nginx's, and the services do not log a denial there** (2026-11-06).
`location /api/public/` hides the upstream `Access-Control-Allow-*` headers and sends
`Access-Control-Allow-Origin: *`, so a browser reads those routes from any origin whatever the NestJS
allowlist says. The services' `CORS DENIED` line (`cors-origins.ts`, which since 2026-12-17 also names the refused request as `METHOD /shape`: the query is cut and every segment that is not a short fixed route word, or that follows a value-carrying word such as `invites` or `slug`, is folded to `:x`) used to fire there for
`https://portail-etu.emse.fr`, claiming a failure that cannot happen. `corsOptions` now reads the request
path and skips the line for `EDGE_OWNED_CORS_PREFIXES` (`/api/public/`); every other route still logs a
real refusal. A new `location` where nginx answers CORS itself belongs in that list
(`cors-origins.spec.ts`).

## The generated config is validated at build time

The `RUN printf` that writes `default.conf` is a shell string: nothing checks it.
A stray quote, an unbalanced brace or a directive in the wrong context builds a
perfectly green image that then fails to start - and a `frontend` that will not
start is the whole site, found by a human looking at a 502.

`RUN nginx -t` immediately after the `printf` moves that failure to the build,
where it costs a red pipeline and production keeps serving the previous image.
It runs after the layer that writes `/etc/nginx/snippets`, so every `include`
resolves.

## HTML navigations go to `frontend-ssr`

`location /` is `try_files $uri $uri/ @ssr`: anything that exists on disk is served by Nginx with
its usual cache headers, and everything else - i.e. every page URL - is proxied to the SvelteKit
`adapter-node` server in the `frontend-ssr` container.

That server renders **no component**. The app is still a SPA (`ssr = false`); the server exists so
that `frontend/src/hooks.server.ts` can write the page's Open Graph tags into the shell before it
is sent. Nothing else can: an unfurler or a crawler never runs the client, so before this every
shared Canari link previewed as the bare `app.html`.

**The shell is offered to a SHARED cache and to no other** - `Cache-Control: public, max-age=0,
s-maxage=60` since 2026-09-17, because a purge can reach Cloudflare and can never reach a browser's
disk. Why those terms, what purges the zone and what `dev` gets instead are on
[cloudflare-edge](cloudflare-edge.md#the-shell-is-cached-at-the-edge-and-nowhere-else-and-the-deploy-says-when-it-expired);
the assertions that keep them honest are in `.github/scripts/tests/static-headers.test.mjs`.
**Except a degraded page (2026-10-18):** when frontend-ssr's enrichment got no answer it sends `X-Canari-Degraded`, and `$ssr_cache_control` turns the header into `no-store` - nothing may cache the generic card. A response that declares its own `public, max-age=N` (the sitemap, 1 h) keeps it: the first map `$ssr_cache_control_declared` passes it through, only a page declaring nothing gets the 60 s default ([seo](../frontend/seo.md#a-shared-post-and-the-ten-days-it-previewed-as-nothing)).

Two things the first deployment got wrong, both worth keeping in mind for any future upstream:

- **`proxy_buffer_size 32k`** in `@ssr`. SvelteKit answers every page with a `Link:` header listing
  ~130 `rel=modulepreload` chunks - about 7.5 KB, against the 4 KB nginx allocates for a whole
  upstream header by default. nginx does not truncate an oversized header: it logs `upstream sent
  too big header` and answers **502**, so every navigation failed while the upstream was healthy
  and answering 200 to a direct `wget`.
- **`root` is not `index.html` any more.** `adapter-static` used to overwrite the base image's own
  `/usr/share/nginx/html/index.html`; `adapter-node` emits none, so nginx's welcome page survived
  the `COPY` and the index module happily served it on `/`. The image now deletes it, and `/` is
  routed by an exact `location = /` straight to `@ssr` - without one, `try_files $uri` on `/` tests
  a directory, falls into the index module and answers 403.

The two images are built from one artifact and deployed together (`build.yml` rebuilds both whenever
either changes) - deploying only one ships an nginx whose assets do not match the server's.

### When `frontend-ssr` is down: `@app_shell`

`adapter-node` emits no `index.html`, so at first there was nothing to answer with and a dead
`frontend-ssr` meant a 502 on **every** navigation - the entire site, to spare a `<head>`. The app
is a SPA and needs no server at all to run, so that trade was wrong.

`frontend/src/routes/app-shell/` is prerendered to `build/prerendered/app-shell.html`: a plain
shell that boots the SPA on whatever URL was requested (`kit.start(app, element)` with no route
data, exactly like the static build's fallback). `@ssr` carries `error_page 502 503 504
@app_shell`, and `@app_shell` is `try_files /app-shell.html =502`.

Two details that are the whole point:

- **`=200` on that `error_page`, decided by measurement.** Preserving the 5xx is better in theory -
  a crawler retries it, where a 200 gets the generic head indexed - and a browser runs the scripts
  of a 5xx body, so a person would still get a working app. But **Cloudflare replaces the body of
  an origin 5xx** with its own `error code: 502` plain-text page (measured 2026-08-05: the origin
  answered 502 with the full 15 886-byte shell, the tunnel delivered 16 bytes). The shell therefore
  never reaches anyone behind the tunnel, and a fallback nobody receives is not a fallback. A
  degraded `<head>` is the price of the safety net; the site being unreachable is not.
- The response carries `X-Canari-Degraded: ssr-unavailable` and `Cache-Control: no-store`, so the
  outage is greppable in the access log and nothing caches the degraded answer. **That header is
  now the only external symptom** - with `=200` the status no longer says anything.

- **The shell's asset paths must be ABSOLUTE, and SvelteKit's default is not** (fixed 2026-09-04).
  `paths.relative` defaults to `true`, which writes `./_app/immutable/...` into every prerendered
  page - correct for Tauri, which serves the build from an opaque root, and fatal here: this file is
  served on **whatever URL was requested**, so on `/auth/callback` the browser resolves those hrefs
  against `/auth/` and asks for `/auth/_app/immutable/...`. That is not a file, `try_files` sends it
  to `@ssr`, `@ssr` is the upstream that is DOWN, and the browser gets `text/html` back for a module
  script - so every chunk is refused on its MIME type and the shell renders nothing. **One segment
  deep it worked**, `./` being the root there, which is why `/chat` and `/posts` hid it for the whole
  life of the feature. Measured both directions on the local estate with `frontend-ssr` stopped:
  `/_app/immutable/chunks/<hash>.js` answers `200 application/javascript`, `/auth/_app/...` answers
  `200 text/html`. `kit.config.js` now sets `paths: { relative: !buildsForWeb }` - the polarity
  follows the adapter, like everything else in that file. **A degraded path is verified on a route
  with more than one segment, or it is not verified.**

What is lost while degraded is exactly the per-page `<head>`: the bonus the SSR container adds.
The outage stays visible through that container's healthcheck in `docker compose ps`.

Assets deliberately stay on Nginx rather than going through Node: they keep the proven
`immutable` caching, the `.well-known` content type and the `.mjs` `default_type` fix, and the
Node process only ever handles the small number of HTML requests.

## WebSocket specifics

The `/api/ws` location requires these headers for the upgrade:

```nginx
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
proxy_read_timeout 86400s;  # keep alive for long-running connections
```

## Auth subrequest

**IT IDENTIFIES. IT NEVER REFUSES.** `/api/auth/verify` answers **200 for a logged-OUT caller** as
well, carrying `x-logged-in: false` so signed-out pages can render - and nginx treats any 2xx as
permission granted. So a `location` carrying `auth_request` decorates the upstream request with
whatever the verifier could work out about the caller, and passes an anonymous one through exactly
the same way. **Every route behind such a location is as open as its own guard makes it.**

Read the block below as "tell the upstream who this is", never as "let only members in". Reading it
the other way is how four `/api/posts` endpoints, `/api/presence`, `GET /api/forms/:id`, five
`/api/payments` routes and the three `/api/mls/link-*` endpoints each answered a caller with no
session at all, and it is why the identification is spelled out here rather than assumed.

```nginx
auth_request /internal/auth/verify;
auth_request_set $user_id $upstream_http_x_user_id;
auth_request_set $logged_in $upstream_http_x_logged_in;
auth_request_set $global_admin $upstream_http_x_global_admin;

proxy_set_header X-User-Id $user_id;
proxy_set_header X-Logged-In $logged_in;
proxy_set_header X-Global-Admin $global_admin;
```

### What refuses, and what asserts that something does

The refusal is the service's own: `NginxAuthGuard` (core-service, social-service) and
`HeaderAuthGuard` (chat-delivery-service) require `x-user-id` / `x-user-logged-in`, verify the
per-minute HMAC in `x-internal-token` when `INTERNAL_SHARED_SECRET` is set, and fail closed in
production. Authorization is not always a decorator, though - several routes call
`assertInternalSecret()`, `assertCanManageAssociation()` or `verifyPushSecretAuth()` as their first
statement, and **counting decorators counts decorators.**

#### Code scanning `js/user-controlled-bypass` on `HeaderAuthGuard` is a false positive (audited 2026-10-05)

CodeQL alert #2547 flags `if (loggedIn !== 'true')` in `apps/chat-delivery-service/src/guards/header-auth.guard.ts`
because the value is a request header. Written justification, for the USER to dismiss it ("false positive"):

- **Who sets the header.** nginx, from the `/internal/auth/verify` sub-request (`auth_request_set`), in every
  guarded location of `infrastructure/local/Dockerfile.frontend` (`proxy_set_header X-User-Logged-In $user_logged_in;`,
  e.g. lines 345, 369, 427, 470). The unguarded and server-level blocks overwrite it with `"false"` / `""` (lines 101-103, 165-167, 500-502).
- **A client cannot forge it alone.** Even if a header reached the service, in production the guard also requires
  the per-minute HMAC `x-internal-token` for the same `x-user-id` (`internal-token.ts`), minted by nginx under
  `INTERNAL_SHARED_SECRET`, and it FAILS CLOSED when that secret is unset and `NODE_ENV=production`.
- **The service is not reachable except through nginx.** `infrastructure/docker-compose.prod.yml` declares it with
  `expose: "3010"` (no `ports:`). Only `infrastructure/local/docker-compose.yml` publishes 3010, a developer stack
  with no secret and `NODE_ENV=development`, which is the one place the bare header is trusted.
- **Tests** (`header-auth.guard.spec.ts`): missing, empty, `false` and `True` headers are refused; a forged
  `x-user-logged-in: true` + `x-user-id` without a valid token is refused when the secret is set; production with
  no secret refuses even the `true` header.

**The edge never forwards the internal credential** (2026-11-03). `X-Internal-Secret` is spoken only
between services on the Docker network, so `proxy_set_header X-Internal-Secret "";` stands at server
level AND in the header set every `proxy_pass` uses. nginx inherits `proxy_set_header` from the
ENCLOSING level (the enclosing location for a nested one, the server for a top-level one), and only
into a level that declares none of its own, so that set is the nearest level, itself first, that
declares any. `auth-request-coverage.test.mjs` models that inheritance, reads every location whatever
its modifier, and carries self-tests of the nested shape. The other nginx on that network, `mesh`
(`infrastructure/edge/mesh.conf`), is where services call each other: it is reachable from no edge,
and forwards every header untouched, that one included
([cicd](../cicd.md#service-to-service-calls-go-through-the-mesh)).

**On the two Axum crates there is no guard layer at all**, so the handler's own body is the whole of
the enforcement: `get_presence` and `get_admin_presence` read the headers nginx set
(`is_authenticated`, `x-global-admin`), and both WebSocket upgrades decode the `canari_ws_token` JWT,
which nginx never sees and `auth_request` therefore cannot have checked.

`.github/scripts/tests/auth-request-coverage.test.mjs`, run by `make test-ci-scripts`, is what keeps
this true without anybody re-reading it. It parses the `auth_request` locations out of the
Dockerfile heredoc (following a `rewrite` where there is one), maps each to its upstream, scans
every `*.controller.ts` for route decorators, class and method `@UseGuards`, and the in-body idioms,
reads each Axum router's `.route(...)` table and the body of the handler each one names, and fails
on four things:

1. a route behind an `auth_request` location with no authorization and no declaration - **on either
   side, NestJS or Axum**;
2. a `PUBLIC_BY_INTENT` declaration that no longer does any work - the route is gone, or has since
   been guarded, or sits behind no such location. **A reason nobody needs reads exactly like a
   reason somebody does**, which is how a list of deliberate exceptions becomes a list of stale
   ones;
3. a declared service that yields NO routes, which is what an unchecked service looks like from the
   inside;
4. an `auth_request` location whose upstream serves nothing under it - `/api/groups` was exactly
   that, guarding a service that had never had a route there.

Every exception is declared in that file WITH ITS REASON, so adding a public route is a sentence
somebody has to write rather than a decorator somebody forgot.

**Three traps the scanner had to be taught, all of which made it call an open route closed.** It
read the handler body as a fixed 60 lines, which swept into the routes below and credited
`GET /posts/health` with an idiom belonging to somebody else; it matched route decorators QUOTED IN
COMMENTS, inventing three routes that no service serves while truncating the real handlers above
them; and on the Rust side it would have read `chat-gateway`'s `#[cfg(test)] mod tests`, which builds
a second router carrying `/api/presence` with a closure answering `"ok"` as a CORS fixture - a
phantom route with no handler to look at. The same family as crediting `verify-session` with a check
called `verifySession` - the method's own name. A scanner that over-credits is worse than no scanner,
because it reports a finished audit.

**AND IT DID NOT REACH THE RUST SIDE AT ALL UNTIL 2026-09-17**, six days after it was written for a
Rust route. Three locations proxy to `chat-gateway` and one to `call-service`; the authorization loop
skipped every upstream with no NestJS directory, and `call-service` was worse than skipped - it was
DECLARED a NestJS service, so the walk found no `*.controller.ts`, returned an empty list, and
`/api/call` read as covered while being held against nothing. All four routes were in fact
authorized; none of them was asserted. **A gate that cannot see a tree reports the same green as one
that has checked it**, which is why a declared service yielding no routes is now a failure by
name.

### An `<img src>` cannot carry a Bearer, and that is a design constraint, not an exemption

Four routes are reached by the browser itself rather than by application code -
`GET /api/users/:id/avatar`, `GET /api/media/public/:id`, `GET /api/mls/link-preview/image`,
`GET /api/mls/gifs/media` - so no `Authorization` header exists to check, and on
`tauri://localhost` no cookie either. The second serves assets that public pages show anyway. The
first, a person's photo, carries the viewer's **avatar token** in `?t=`, bound to a live session
([sessions](../sessions.md#the-avatar-token)); a service asking it presents the internal secret. The
third served an arbitrary external URL to anybody who asked, so it carries a **ticket** instead: an
authenticated call to `GET /api/mls/link-preview/ticket` mints an HMAC over a five-minute bucket,
and the image route verifies that. The fourth, the GIF relay, verifies a second KIND minted by the
same call (`gifTicket`, a day-long bucket, so a GIF keeps one URL in the browser cache). The discriminator is carried to where the decision is made rather than learned by
failing - `apps/chat-delivery-service/src/utils/previewTicket.ts` and
`frontend/src/lib/utils/previewTicket.svelte.ts` are the two halves.


## The access log never records a token (2026-10-06)

The web and Tauri clients open the socket as `/api/ws?...&token=<JWT>` on purpose (WebMlsService,
CallService: Tauri and proxies that drop the `canari_ws_token` cookie), and the default `main` log
format printed `$request`, so the container's access log held a live bearer token (1 h) per
connection. Auth is unchanged. `Dockerfile.frontend` now declares a `map $request_uri
$logged_request_uri` that redacts every `token=` query value (`xtoken=` is left alone), a
`canari_redacted` format that is `main` with `$request` rebuilt from it, and the `access_log` **inside
the server block** - at http level it would ADD to the base image's `main` and write the raw line
beside the redacted one (measured). Gate: `.github/scripts/tests/access-log-redaction.test.mjs`.
Since 2026-11-23 the route map also drops the whole query of `/api/ws` (its `userId` paired the client address with an account; the whole query goes rather than that one key because the `deviceId` carries the user id's prefix and a map rewrites one spelling of a key, owner-approved 2026-11-23) and replaces the id of `/api/forms/<id>/submit` and `/api/public/forms/<id>/submit` with `redacted` (an anonymous answer's address beside the form it answered). A trailing slash (`/submit/`, `/api/ws/?...`) is covered too, since Express routing is not strict. Only the submit POST is covered: reading a form (`GET /api/public/forms/<id>`, the page `/f/<id>`, authenticated `/api/forms/<id>...`) still logs its URL, and this redaction is this container's log only - the host-level reverse proxy and the edge log the full URL. The same map drops the whole query of the GIF search (`/api/mls/gifs?query-redacted`, 2026-10-16)
and of the GIF relay (`/api/mls/gifs/media?query-redacted`, 2026-10-18, its own rule first): a
search, or which GIF a reader loaded, beside their address is what those routes keep from KLIPY.
And of the legacy presence read (`/api/presence?query-redacted`, 2026-10-28): its query named every
user a member watches. Current clients send those ids in a POST body, which no access log records
([chat-gateway](../services/chat-gateway.md#the-ids-travel-in-a-body-never-in-the-url-2026-10-28)).

### URLs that carry a capability (2026-10-28)

Referrer policy and access-log redaction were tightened for the pages and routes whose URL carries a
capability. The table is what the container's own config does:

| URL | Request line in the log | `Referrer-Policy` on the page |
| --- | --- | --- |
| `/f/<id>/receipt?receipt=` | `/f/<id>/receipt?query-redacted` | `no-referrer` (every `/f/` page) |
| `/c/join/<token>`, `/g/join/<token>` | `/c/join/redacted`, `/g/join/redacted` (the whole segment, any alphabet; a query, if any, becomes `?query-redacted`) | `strict-origin` |
| `/auth/callback?code=&state=`, `/auth/callback/?...` | `/auth/callback?query-redacted` (slash kept) | `strict-origin` |
| `/api/channels/invites/<token>[/accept]`, `/api/mls/group-invites/<token>[/accept]` | token replaced by `redacted`, suffix kept | (API, no page) |
| `/api/mls/link-preview`, `/link-preview/image`, `/link-safety` with a query | `<path>?query-redacted` | (API, no page) |
| `/api/users/<id>/avatar?t=` (the viewer's avatar token, 2026-11-03) | `/api/users/<id>/avatar?query-redacted`; as a referer, its origin only | (API, no page) |
| a query naming a join path anywhere, plain, percent-encoded or encoded twice (`/login?returnTo=%2Fc%2Fjoin%2F<token>`, `%252F...`), on any route including the invite API routes | `<path>?query-redacted`, so a second invite in it goes too | `strict-origin` on `/login` (any query) |
| a `token` key spelled twice, percent-encoded, in another case or as an array (`token[]`) | `<path>?query-redacted` | - |

How it is built, in `Dockerfile.frontend`:

- **Two chained maps for the request line.** `$route_redacted_request_uri` holds the route rules;
  `$logged_request_uri` runs the query rules on ITS output. A map applies one rule, so one map could
  not redact both an invite path and a `token=`, or a join path quoted in the query, on the same
  line. The join-in-query rule is in the second map for that reason: an invite API route keeps its
  query in the first map, and the second still drops it when it names a join path. The query map
  redacts the whole query whenever the key appears twice or in any spelling other than one literal `token=`: a regex
  rewrites one occurrence, and the services decode the key before reading it. A query with ONE
  literal `token=` keeps everything except the value, so the `/api/ws` line keeps `userId` and
  `deviceId`.
- **The referer field goes through `$logged_http_referer`.** A referer that names a join token, a
  receipt or callback query, or any `token` key is logged as `<origin>/redacted`. Every other referer
  is unchanged, and a request without one still logs `"-"`: nginx writes `"-"` for an absent header
  but writes `""` for a map's empty value (measured), so the map gives `""` the stock `"-"`.
- **Every rule is written to be linear in its input.** A request line or a Referer is chosen by the
  client and can be as long as the header buffer (8 kB by default). A rule whose two repetitions can
  take the same characters backtracks quadratically, and two did:
  - The first referer map had an optional origin group (`[^/?#]*`) followed by a wildcard, so a long
    host with no delimiter was re-split against the wildcard at every length: ~100 ms per 8 kB line.
  - The join-page rules had a token (`[^/?]+`) followed by a tail (`[^?]*`): 48 ms on an 8 kB token,
    and the `match limit exceeded` error on the bare form.

  With PCRE's JIT off by default, the match limit makes nginx write an alert and log the field as
  `"-"`. Now the origin group must end at a delimiter (a lookahead), a join tail must start with
  `/`, and each repetition in the query map can stop only at `&`.
- **What proves it, and with which engine.** The gate runs every rule on 16 000-character inputs
  shaped against the rules, with a 25 ms budget. That measures the JavaScript engine, a proxy for
  nginx's PCRE: each old form takes ~200-250 ms there and fails, the new ones take well under 1 ms.
  PCRE was checked separately by hand (2026-10-28), with `pcre2test` from Alpine 3.20's `pcre2-tools`
  and no JIT, on the same shapes at 8 000 characters: every new rule took 1.4 ms or less. On the built
  image, an 8 kB adversarial Referer is answered in 5 ms, logged whole, and leaves no alert.
- **The referrer policy is the existing `$capability_referrer_policy` map** (until 2026-10-28 called
  `$public_form_referrer_policy`), sent by `@ssr` and `@app_shell`. It is keyed on `$request_uri`, so
  the degraded shell gets it too. `/login` is covered because a join page sends a signed-out reader
  there with the invite in `returnTo`. Measured on the built image: the join, callback and login pages
  answer `strict-origin`, the receipt page `no-referrer`, and `/chat` and `/logins` answer none.
- **`strict-origin` for the 2026-10-28 pages, not `no-referrer`, and the trade-off.** The app never
  reloads its document, so a policy set by one of these pages lasts for the rest of the tab. The Fetch
  standard ("append a request Origin header") makes a non-GET request under `no-referrer` carry
  `Origin: null`. Every NestJS service logs that as a refused CORS origin (`cors-origins.ts`), and the
  auth logs record `origin=null`. `strict-origin` sends only the origin as Referer, so no path or
  token leaves, and it keeps the real `Origin`. The cost is the referer PATH in this log for the rest
  of a tab that passed through one of these pages: requests made later in that tab log only their
  origin. Measured in Chrome 156 against the built image (HTTP loopback): a same-origin POST from
  `/login` carried `Origin: http://127.0.0.1:18080` and `Referer: http://127.0.0.1:18080/`. A POST from
  the `no-referrer` receipt page ALSO carried the real `Origin` and an empty Referer. So Chromium does
  not apply the `null` rule there. WebKit (the iOS app and Safari) and Firefox were not measured, and
  neither was HTTPS. The receipt page keeps the `no-referrer` it shipped with.
- **The pages also carry the same policy as a `<meta name="referrer">`** (`strict-origin` on the two
  join pages, the callback and login, `no-referrer` on the receipt page). The Tauri app has no nginx, a
  dev server sends no header, and a client-side navigation onto one of these pages gets no response
  header, so the `<meta>` covers all three. In Tauri every API call is cross-origin to the public host,
  so the default policy already sent only an origin there.
- `%` is spelled `%%` in the Dockerfile because the config is written by `printf`; the gate reads it
  back as one.

Gates: `.github/scripts/tests/access-log-redaction.test.mjs` runs all three maps, in order, against a
case that must be redacted and a near-miss that must stay readable for every rule. Removing any single
rule fails it. The same test asserts the log line field for field, and runs the linear-time budget
above. `static-headers.test.mjs` does the same for the policy map, and
`frontend/src/routes/capabilityReferrer.test.ts` pins the `<meta>` and its value in the five pages.
The built image passes `nginx -t`. Run with real requests, its access log held none of the secrets
sent.

**What this config does NOT govern.** It controls the container's OWN access log and the response
headers it sends, and nothing else:

- The host-level nginx on the Portail-etu host (`sites-available/canari*.conf`), the Cloudflare edge
  log and any log the school keeps see the same URL. Their formats belong to the host, and the user
  has to check them ([estate-migration](estate-migration.md)). That is why the presence ids moved
  into a body rather than only out of this log: a client still on the legacy GET writes its long
  query line to those logs until it updates.

## The origin compresses the assets a cold start is made of (2026-10-09)

Production had no CDN in front of it since the move onto `emse.fr`, and the frontend server block
named `gzip_types application/json` alone: a read of `canari.emse.fr` showed the 2 126 190-byte MLS WASM,
the 240 kB stylesheet and every JS chunk with NO `Content-Encoding`. The block now lists JS, CSS, WASM,
SVG, JSON and manifests, with `gzip_proxied any` (the host proxy adds `Via`, and nginx then refuses to
compress with no log line) and `gzip_vary on`. WASM 2.09 MB -> 0.76 MB, JS 1.97 -> 0.73 MB, CSS 237 -> 37 kB;
Slow 3G cold start 94 s -> 39 s, 2G 12 min -> 4.7 min ([offline-and-weak-network](../frontend/offline-and-weak-network.md#10-package-status-2026-10-09)).
No brotli: the stock `nginx:stable-alpine` ships no such module. The cache headers were already right
(`/_app/immutable/` is `max-age=31536000, immutable`). Production speaks h2, not h3. Gate:
`.github/scripts/tests/static-compression.test.mjs`. It reaches users only with a pre-release or stable
(an nginx image change), and the first thing to read afterwards is a `content-encoding: gzip` on a
hashed `.wasm` through the host proxy.

**The body-buffer sizes were checked with a real nginx (2026-12-02):** building `Dockerfile.frontend` locally runs its own `RUN nginx -t` on the generated config (nginx 1.30.8), which accepted `client_body_buffer_size` 1m (`/api/mls/`), 10m (`/api/media`) and 128k (`/api/channels`, `/api/minesweeper`).
