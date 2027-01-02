# Nginx routing

**Source of truth**: `infrastructure/local/Dockerfile.frontend` (the whole config is a `printf`/heredoc inside a `RUN`).

## Overview

Nginx is the sole public HTTP entry point. It runs inside the `frontend` image next to the SvelteKit build assets. In production the Cloudflare Tunnel forwards to the host proxy, which forwards to Nginx:80.

HTML navigations go to `frontend-ssr` ([below](#html-navigations-go-to-frontend-ssr)); a prerendered shell answers when that container is unreachable.

Most `/api` locations carry `auth_request /internal/auth/verify` (core-service `/api/auth/verify`). **It identifies the caller; it never refuses one** - read [Auth subrequest](#auth-subrequest) before adding a location. Headers injected upstream:

| Header | Value |
|---|---|
| `X-User-Id` | OIDC sub |
| `X-Logged-In` | `true` / `false` - `false` for an anonymous caller, who is still proxied |
| `X-Global-Admin` | `true` / `false` |
| `X-Session-Id` | the access token's `sid` (chat-delivery binds a push registration to it, [sessions](../sessions.md)); empty when anonymous |

## Route table

| Public route | Upstream | Auth | Notes |
|---|---|---|---|
| `/api/ws` | `chat-gateway:3000` | yes | WebSocket upgrade, token from `canari_ws_token` cookie |
| `/api/presence` | `chat-gateway:3000` | yes | `POST` with ids in the body, `client_max_body_size 128k`; legacy `GET ?users=` for installed clients ([chat-gateway](../services/chat-gateway-presence.md#the-ids-travel-in-a-body-never-in-the-url)) |
| `/api/admin/presence` (+ `/history`) | `chat-gateway:3000` | yes | Admin counts by platform and version ([census](../services/chat-gateway-presence.md#the-anonymous-census)) |
| `/api/mls/*` | `chat-delivery-service:3010` | yes | MLS API and Redis history. `client_body_buffer_size 1m` so a commit, Welcome or send above the 16k default stays in memory (no temp file, no warning); nginx allocates only the body received (`nginx-body-buffer.test.mjs`) |
| `/api/chat-delivery-health` | `chat-delivery-service:3010` | no | Liveness probe -> `GET /api/health` |
| `/api/media/*` | `media-service:3011` | yes | Encrypted blobs (Garage). `client_body_buffer_size 10m`: one request carries at most 8 MiB ciphertext plus envelope (`MEDIA_REQUEST_BODY_BUDGET_BYTES`, under the 10 MiB the WAF drops), so no upload is spooled. A chunked body (no `Content-Length`) allocates the whole buffer up front: worst case 10 MiB per concurrent such upload, and the frontend container has no memory limit. Request buffering stays ON so a phone that abandons an upload never reaches media-service as a truncated multipart |
| `^~ /api/media/public/live/` -> `~ <uuid>/<uuid>\z` | `media-service:3011` via `proxy_cache live_segments` | no | One sealed live segment: cached from the second viewer on (`proxy_cache_lock`), keyed on path, `private, max-age=120`, WebView CORS allowlist; `lives_segments` limit 30 r/s burst 60 per address, `limit_conn` 24, `limit_rate` 750 000 B/s, refusals at `warn`; `proxy_force_ranges on`. The `^~` owns the whole prefix: any other spelling is a JSON 404. The only `proxy_cache` in the file ([lives](../services/lives-viewers.md#the-segment-fetch-is-the-same-request-for-every-viewer), `live-segments-route.test.mjs`) |
| `/api/posts/*`, `/api/forms/*`, `/api/bookings/*`, `/api/associations/*` | `social-service:3014` | yes | Feed, forms, bookings, clubs (Stripe Connect) |
| `/api/lives/*` | `social-service:3014` | yes | 404 unless `LIVE_ENABLED` ([lives](../services/lives.md)). `client_max_body_size 5m` (a segment is at most 4 MiB); zone `lives_ingest` 2 r/s burst 20 per address on `PUT`, answering 429. nginx's own 413 and 429 go to `@api_error_413`/`@api_error_429` with the WebView CORS headers (`api-error-cors.test.mjs`) |
| `/api/channels/*` | `social-service:3014` | yes | `client_body_buffer_size 128k` |
| `/api/minesweeper/*` | `social-service:3014` | yes | `client_body_buffer_size 128k`: a submit carries a move log (up to about 48 kB) |
| `/api/auth/*` | `core-service:3012` | no | OIDC login, refresh, logout |
| `/api/users/*` | `core-service:3012` | yes | Profiles, search |
| `= /api/payments/lydia-request-callback` | `core-service:3012` | yes | Lydia public callback, zone `lydia_callback` 5 r/s burst 50 per address on `POST`, 429; `client_max_body_size 16k` (a `confirm` is 8 short fields, about 1.5 KB; anything bigger is not Lydia; [lydia-api](../lydia-api.md#3-callbacks-confirm_url-cancel_url-expire_url)) |
| `= /api/payments/lydia-business-webhook` | `core-service:3012` | yes | Unsigned `business/create` webhook, same zone and 16k cap; the route writes nothing |
| `/api/payments/*` | `core-service:3012` | yes | No `proxy_read_timeout`, so the 60 s default; the Lydia onboarding bounds its chain at 55 s to answer first |
| `/internal/auth/verify` | `core-service:3012` | internal | `auth_request` subrequest only, never public |
| `/_app/immutable/*`, `/.well-known/*`, `*.mjs`, assets | static | no | From `build/client` + `build/prerendered` in the image |
| `/*` (HTML) | `frontend-ssr:3000` | no | `@ssr`, via `try_files $uri $uri/ @ssr`; falls back to `@app_shell` on 502/503/504 |

The three `limit_req` zones of the file are `lives_ingest`, `lives_segments`, `lydia_callback`.

## Adding a new route

1. Add the `location` in `Dockerfile.frontend`; without it the route is unreachable from outside Docker.
2. Decide on `auth_request` - it decorates and never refuses, so **this step protects nothing**.
3. Add `proxy_set_header X-User-Id $upstream_http_x_user_id;` if the upstream needs the user. Guarded locations set `X-User-Logged-In $user_logged_in`; unguarded and server-level blocks overwrite it with `"false"`, because a client-supplied copy must never be trusted (`Dockerfile.frontend`).
4. **Put the guard on the route itself**, or declare it public with its reason in `.github/scripts/tests/auth-request-coverage.test.mjs` (CI refuses the route otherwise).

Docker strips `#` comment lines inside a backslash-continued `RUN`, so comments never reach the generated `nginx.conf`. Anything reproducing the file locally must strip comments first and join continuations second, or it diagnoses a config the image does not contain.

`RUN nginx -t` follows the `printf` (after the layer writing `/etc/nginx/snippets`, so every `include` resolves): a bad config fails the build, and production keeps serving the previous image.

## CORS: one layer answers per header

- `/api/public/*` is the only nginx location that speaks CORS: `Access-Control-Allow-Origin: *`, `OPTIONS` answered with 204, and the upstream's `Access-Control-Allow-Origin`/`-Credentials` hidden with `proxy_hide_header`. Rule: **a header two layers can set belongs to exactly one of them**, because two `Allow-Origin` headers are invalid and a browser blocks the response. The service allowlists are for credentialed routes, which do not pass through this location.
- Services answer an unrecognised origin with `callback(null, false)` (omit the headers), never `callback(new Error(...))`, because a thrown error becomes a 500 for the whole request, public GETs included.
- `/api/ws`, `/api/presence`, `/api/admin/presence` reach the chat-gateway untouched; its own `CorsLayer` reads `ALLOW_ORIGIN` ([chat-gateway](../services/chat-gateway.md#cors)).
- The services' `CORS DENIED` log skips `EDGE_OWNED_CORS_PREFIXES` (`/api/public/`), where nginx owns CORS and no denial can happen. A new location where nginx answers CORS itself belongs in that list (`cors-origins.spec.ts`).

## HTML navigations go to `frontend-ssr`

`location /` is `try_files $uri $uri/ @ssr`: files on disk are served by Nginx, every page URL is proxied to the `adapter-node` server in `frontend-ssr`. That server renders **no component** (the app is a SPA, `ssr = false`); it exists so `frontend/src/hooks.server.ts` can write Open Graph tags into the shell, because an unfurler never runs the client.

- **The shell is offered to a shared cache only**: `Cache-Control: public, max-age=0, s-maxage=60`, since a purge reaches Cloudflare and never a browser's disk. Why, and what purges the zone: [cloudflare-edge](cloudflare-edge.md#the-shell-is-cached-at-the-edge-only). Asserted by `static-headers.test.mjs`.
- A degraded page (`X-Canari-Degraded` from frontend-ssr) is turned into `no-store` by `$ssr_cache_control`. A response declaring its own `public, max-age=N` (the sitemap) keeps it, through `$ssr_cache_control_declared`.
- **`proxy_buffer_size 32k`** in `@ssr`: SvelteKit's `Link:` header lists about 130 modulepreload chunks (about 7.5 KB) against the 4 KB default; nginx answers 502 `upstream sent too big header` rather than truncate.
- The image deletes the base `index.html`, and `/` is routed by an exact `location = /` to `@ssr`; otherwise the index module serves the welcome page or answers 403.
- The two images (`frontend`, `frontend-ssr`) are built from one artifact and deployed together; deploying only one ships assets that do not match the server.
- Assets stay on Nginx (immutable caching, `.well-known` content type, `.mjs` `default_type`); Node handles only HTML.

### When `frontend-ssr` is down: `@app_shell`

`frontend/src/routes/app-shell/` is prerendered to `build/prerendered/app-shell.html`, a plain shell that boots the SPA on whatever URL was requested. `@ssr` carries `error_page 502 503 504 =200 @app_shell`, and `@app_shell` is `try_files /app-shell.html =502`.

- **`=200`**, because Cloudflare replaces the body of an origin 5xx with its own plain-text page, so a preserved 502 would never deliver the shell. The price is a generic `<head>`; the site stays up.
- The response carries `X-Canari-Degraded: ssr-unavailable` and `Cache-Control: no-store`. That header is the only external symptom (the status says nothing); the container's healthcheck shows in `docker compose ps`.
- **The shell's asset paths must be absolute**: `kit.config.js` sets `paths: { relative: !buildsForWeb }`. A relative `./_app/...` resolves against `/auth/` on a two-segment URL, falls to the dead `@ssr` and returns `text/html` for a module script. **A degraded path is verified on a route with more than one segment, or it is not verified.**

## WebSocket location

`/api/ws` needs `proxy_http_version 1.1`, `Upgrade $http_upgrade`, `Connection "upgrade"` and `proxy_read_timeout 86400s`.

## Auth subrequest

**IT IDENTIFIES. IT REFUSES ONE THING: A SUSPENDED ACCOUNT.** `/api/auth/verify` answers 200 for a logged-out caller too (`x-logged-in: false`, so signed-out pages render), and nginx treats any 2xx as permission. **The one exception (2026-12-22)**: for an account a platform admin suspended, verify answers a 403 (before it reads the session, and for a WebSocket upgrade it reads the socket credential from the cookie or the query), and `error_page 403 @api_error_403` writes the body `{ code: 'ACCOUNT_SUSPENDED' }` that the client branches on ([account-suspension](../services/account-suspension.md); `suspension-coverage.test.mjs` asserts that no proxied location escapes verify without a declared reason). A location with `auth_request` tells the upstream who the caller is and passes an anonymous one through the same way: **every route behind it is as open as its own guard makes it.** The block is `auth_request /internal/auth/verify;` plus `auth_request_set` for `x-user-id`, `x-logged-in`, `x-global-admin` and the matching `proxy_set_header` lines.

### What refuses, and what asserts that something does

- The refusal is the service's own: `NginxAuthGuard` (core, social) and `HeaderAuthGuard` (chat-delivery) require `x-user-id`/`x-user-logged-in`, verify the per-minute HMAC `x-internal-token` when `INTERNAL_SHARED_SECRET` is set, and fail closed in production. Some routes authorize in the body (`assertInternalSecret()`, `assertCanManageAssociation()`, `verifyPushSecretAuth()`), so counting decorators counts decorators.
- A client cannot forge `x-user-logged-in` alone (the HMAC is required), and chat-delivery is reached only through nginx in production (`expose`, no `ports:`; only the developer compose publishes 3010). This is why CodeQL `js/user-controlled-bypass` on `header-auth.guard.ts` is a false positive; `header-auth.guard.spec.ts` covers missing, empty, `false`, `True`, forged and no-secret-in-production cases.
- **The edge never forwards `X-Internal-Secret`**: `proxy_set_header X-Internal-Secret "";` at server level and in the header set every `proxy_pass` uses, because nginx inherits `proxy_set_header` only from the nearest enclosing level that declares any. `auth-request-coverage.test.mjs` models that inheritance. The `mesh` nginx (`infrastructure/edge/mesh.conf`) is service-to-service only, reachable from no edge ([cicd](../cicd.md#service-to-service-calls-go-through-the-mesh)).
- On the two Axum crates there is no guard layer: the handler body is the enforcement (`get_presence`, `get_admin_presence` read nginx's headers; both WebSocket upgrades decode the `canari_ws_token` JWT, which `auth_request` never sees).

`.github/scripts/tests/auth-request-coverage.test.mjs` (`make test-ci-scripts`) parses the `auth_request` locations, maps each to its upstream, scans every `*.controller.ts` and each Axum router's `.route(...)` table and handler body, and fails on:

1. a route behind an `auth_request` location with no authorization and no declaration (NestJS or Axum);
2. a `PUBLIC_BY_INTENT` declaration that does no work any more, because a stale reason reads like a live one;
3. a declared service yielding no routes, because a gate that cannot see a tree reports the same green as one that checked it;
4. an `auth_request` location whose upstream serves nothing under it.

Every exception carries its reason in that file. The scanner must not read a fixed window of handler lines, must ignore route decorators in comments, and must ignore `#[cfg(test)]` modules: an over-crediting scanner reports a finished audit.

### An `<img src>` cannot carry a Bearer

Four routes are fetched by the browser itself, with no `Authorization` header (and no cookie on `tauri://localhost`): `GET /api/users/:id/avatar` (carries the viewer's avatar token in `?t=`, bound to a live session, [sessions](../sessions.md#the-avatar-token)), `GET /api/media/public/:id` (assets public pages show anyway), `GET /api/mls/link-preview/image` and `GET /api/mls/gifs/media` (each verifies an HMAC ticket minted by an authenticated `GET /api/mls/link-preview/ticket`: five-minute bucket for the preview, day-long `gifTicket` for GIFs so the URL stays cacheable). The discriminator travels to where the decision is made: `apps/chat-delivery-service/src/utils/previewTicket.ts` and `frontend/src/lib/utils/previewTicket.svelte.ts`.

## The access log never records a token

The container's `access_log` is declared **inside the server block** (at http level it would add to the base image's `main` and write the raw line beside the redacted one) in format `canari_redacted`, whose request line comes from two chained maps. Gates: `access-log-redaction.test.mjs` (every rule with a case that must be redacted and a near-miss that must stay readable; removing any rule fails it; asserts the line field by field), `static-headers.test.mjs` (referrer policy map), `frontend/src/routes/capabilityReferrer.test.ts` (the `<meta>`).

| URL | Request line in the log | `Referrer-Policy` on the page |
| --- | --- | --- |
| `/api/ws?...&token=` (web and Tauri send the JWT in the query) | token value redacted (`xtoken=` untouched); the whole query of `/api/ws` is dropped because `userId`/`deviceId` pair an address with an account | - |
| `/api/forms/<id>/submit`, `/api/public/forms/<id>/submit` | id replaced by `redacted` (an anonymous answer's address beside its form); trailing slash covered; only the submit POST | - |
| `/api/mls/gifs?query`, `/api/mls/gifs/media?query`, `/api/presence?query` (legacy) | `?query-redacted` (a search or a loaded GIF beside an address is what those routes keep from KLIPY; the presence query names watched users) | - |
| `/f/<id>/receipt?receipt=` | `?query-redacted` | `no-referrer` (every `/f/` page) |
| `/c/join/<token>`, `/g/join/<token>` | `/c/join/redacted` (whole segment) | `strict-origin` |
| `/auth/callback?code=&state=` | `?query-redacted` | `strict-origin` |
| `/api/channels/invites/<token>[/accept]`, `/api/mls/group-invites/<token>[/accept]` | token `redacted`, suffix kept | API |
| `/api/mls/link-preview`, `/link-preview/image`, `/link-safety` with a query | `?query-redacted` | API |
| `/api/users/<id>/avatar?t=` | `?query-redacted`; as a referer, origin only | API |
| any query naming a join path (plain, percent-encoded, twice encoded) | `?query-redacted` | `strict-origin` on `/login` |
| a `token` key spelled twice, encoded, in another case or as an array | `?query-redacted` | - |

Mechanics and rules:

- **Two chained maps.** `$route_redacted_request_uri` holds route rules, `$logged_request_uri` runs the query rules on its output, because a map applies one rule. A query with one literal `token=` keeps everything but the value.
- **The referer goes through `$logged_http_referer`**: a referer naming a join token, a receipt or callback query, or a `token` key logs as `<origin>/redacted`; an absent referer logs `"-"` (a map's empty value would log `""`).
- **Every rule is linear in its input**, because a request line or Referer is client-chosen up to 8 kB and a rule with two repetitions over the same characters backtracks quadratically (PCRE, JIT off: the match limit makes nginx log `"-"` and an alert). Origin groups end at a lookahead delimiter, join tails start with `/`, query repetitions stop at `&`. The gate runs every rule on 16 000-character adversarial inputs with a 25 ms budget (a proxy for PCRE).
- **The policy map is `$capability_referrer_policy`**, sent by `@ssr` and `@app_shell`, keyed on `$request_uri`. `/login` is covered because a join page sends a signed-out reader there with the invite in `returnTo`.
- **`strict-origin`, not `no-referrer`, for the join, callback and login pages**, because the app never reloads its document and `no-referrer` can make a later native form post carry `Origin: null` ([measured](#who-sends-origin-null)), which a service logs as a refused CORS origin. `strict-origin` sends no path or token and keeps the real `Origin`. Cost: the referer path is absent from this log for the rest of that tab. The receipt page keeps `no-referrer`.
- The same policy is also a `<meta name="referrer">` on those pages, because Tauri has no nginx, a dev server sends no header, and a client-side navigation gets no response header.
- `%` is written `%%` in the Dockerfile (`printf`); the gate reads it back as one.

**What this config does not govern**: only the container's own access log and its response headers. The host proxy, the Cloudflare log and the school's logs see the full URL and belong to the host ([estate-migration](estate-migration.md)); that is why presence ids moved into a body rather than only out of this log.

### Who sends `Origin: null`

Measured 2027-01-02 on Chromium, Firefox 162 and WebKit 18.0 (Playwright's, not Safari), from a same-origin page under each policy:

| Request | `no-referrer` page | `strict-origin` page |
| --- | --- | --- |
| `fetch()` POST, with or without `referrerPolicy: 'no-referrer'` | real origin | real origin |
| native `<form method=post>` (`Sec-Fetch-Mode: navigate`) | `null` | real origin |

Fetch nulls the origin by referrer policy only when the request mode is not `cors`. The app posts with `fetch` only, so **a `CORS DENIED origin "null"` line is not one of our pages calling**: it is a sandboxed frame, a foreign page's form post, or a client that is not a browser. The refusal is correct and `null` is never listed. The line names the request, `Sec-Fetch-Site` and `Sec-Fetch-Mode` (both `absent`: no browser), once per process (`cors-origins.ts`). The one such line of the `1.7.0` day named none of this, so its sender is not knowable.

## Compression

The frontend server block gzips JS, CSS, WASM, SVG, JSON and manifests, with `gzip_proxied any` (the host proxy adds `Via`, and nginx otherwise refuses to compress silently) and `gzip_vary on`. No brotli: `nginx:stable-alpine` ships no such module. `/_app/immutable/` is `max-age=31536000, immutable`; production speaks h2, not h3. Gate: `static-compression.test.mjs`. To verify after a release, read `content-encoding: gzip` on a hashed `.wasm` through the host proxy.

## See also

[cloudflare-edge](cloudflare-edge.md), [docker](docker.md), [request-body-ceiling](request-body-ceiling.md), [seo](../frontend/seo.md).
