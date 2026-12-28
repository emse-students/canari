# The edge: nginx, Cloudflare, headers, caching and CSP

The edge is everything between a browser and the application containers: Cloudflare (the CDN and tunnel), then nginx, the single public entry point, whose config is assembled in `infrastructure/local/Dockerfile.frontend`. The edge itself has no representation in git, so nginx is the only place its behaviour is written down and tested. Read this before touching a response header, a cache lifetime, the CSP (Content-Security-Policy, the browser's list of allowed sources), a CORS list or a throttle key.

## Where the code is

- `infrastructure/local/Dockerfile.frontend`: all nginx blocks, `csp.conf`, the `X-Canari-Degraded` header of `@app_shell`.
- `.github/scripts/tests/static-headers.test.mjs`, `auth-request-coverage.test.mjs`, `api-error-cors.test.mjs`: static checks of those blocks.
- `frontend/src/lib/security/cspPolicy.js`, `cspDirectives.js`, `csp.test.ts`: the CSP and its test.
- `apps/*/src/cors-origins.ts`, `apps/chat-gateway` (Rust): the CORS layers.
- `apps/chat-delivery-service/src/guards/` (`user-throttler.guard.ts`, `push-secret-throttler.guard.ts`, `client-ip-throttler.guard.ts`) and `controllers/throttle-keys.spec.ts`: throttling.
- `frontend/src/lib/utils/chat/fcmCache.ts`: the FCM message cache (see the cache rules below).

## Rules

### Secrets and identity headers

- **A permission closes one reader; the question is who can read it.** Verify a mitigation against the question: enumerate every reader of the secret and check the fix against each. A secret on a command line has more readers than a file (`systemctl show` prints `Environment=` verbatim), so pass it through an `EnvironmentFile` that only root can read, never `Environment=`.
- **A refusal that must hold for every route is made at the one choke point, and the choke point is asserted.** A suspended account is refused by `/api/auth/verify` (before the session's liveness, which a suspension ends), so every proxied location either carries `auth_request` or is declared outside it with a reason. A new `location` that proxies to a service without one, or a new reader of the platform's JWT, fails by name. nginx discards an `auth_request` subrequest's body, so the code the client branches on is written by `error_page 403`, and an `auth_request` location with an `error_page` of its own would lose it. Enforced by: `suspension-coverage.test.mjs`. See [account-suspension](services/account-suspension.md).
- **A header the app reads is cleared under the name the app reads.** `auth_request_set` forwards `X-Logged-In` from `/internal/auth/verify` as `X-User-Logged-In`, so the server-level block that empties client-supplied identity must name both spellings and `X-Internal-Token` (what one service trusts another by). Because clearing the wrong spelling leaves a client able to forge identity. Enumerate the names a service reads, then check the net covers each. Enforced by: `.github/scripts/tests/auth-request-coverage.test.mjs`.
- **A safety net that currently reaches nothing is still load-bearing.** `proxy_set_header` is inherited only into a location that declares none of its own, so a gap in the net is inert today and becomes a forged identity the first time a location is added without its own. Verify a net by asking what it would catch, not by observing that nothing has fallen.
- **A service behind nginx never throttles on the stock `ThrottlerGuard`.** It keys on `req.ip`, which is nginx's own container address for every request, so the quota would be one bucket for the whole estate. Key on what the guard before it proved: a session route per user (`HeaderAuthGuard`, then `UserThrottlerGuard`), a shut phone's route per user (`PushSecretGuard`, then `PushSecretThrottlerGuard`), and only a route that proves nobody per address (`ClientIpThrottlerGuard`, reading `X-Real-IP`). Every refusal leaves a `[THROTTLE] REFUSED` line. Enforced by: `apps/chat-delivery-service/src/controllers/throttle-keys.spec.ts`.

### Who owns a header

- **nginx owns every response header; the edge adds none.** Because the edge has no representation in git, so no review, test or deploy could see it change.
- **A header two layers can set belongs to exactly one of them.** Two `Access-Control-Allow-Origin` values are malformed to every browser. Use `proxy_hide_header` before `add_header`.
- **A policy that must be restated per block is declared once and included.** `add_header` replaces the inherited set, and verbatim copies do not stay equal. Enforced by: `.github/scripts/tests/static-headers.test.mjs` (every block carries the security headers itself).
- **A refusal is never a throw.** A CORS policy refuses with `callback(null, false)`, never `callback(new Error(...))`, because a throw is a 500 and reports a fault the system does not have (`apps/*/src/cors-origins.ts`).
- **An environment value that must come from the deploy has no default in the compose file.** A literal in the compose file beats the `.env` the deploy writes, so `ALLOW_ORIGIN: "*"` made the deployed allowlist unread. Use `${VAR:?...}` where it must be set. A default is a policy nobody chose.
- **A variable read by two consumers with different shapes is one of them being wrong.** A name says what a value is, so two shapes means two names.
- **An origin list is verified by reading the served header, never by the deploy's colour.** A wrong origin parses and matches nothing, so only an empty list is loud. The list describes the clients, and a Tauri WebView calls the API cross-origin with one spelling per platform, so a missing spelling is an outage with no server-side error. See [chat-gateway](services/chat-gateway.md#verifying-it-and-why-the-deploys-colour-is-not-the-proof).
- **A cache that exists to show something earlier must never show something worse later.** The FCM cache draws a message before the MLS sync arrives, and its entries outlive the app, so one written while the app was running can overwrite the full envelope the WebSocket already delivered. Ask of every pre-injection what happens when it arrives second, and make the write state which of the two rows is richer.
- **A `put` by primary key claims the caller knows more than what is there, and a best-effort writer never does.** `saveMessage` is an unconditional overwrite, right for the MLS pipeline and wrong for anything speculative. Settle it with the existing predicate (`isEnvelopeContent`, used by `shouldUpgradeMessage`). The check cannot move inside the write's transaction, because an IndexedDB transaction closes at the first `await` of a non-IDB promise and reading a row awaits WebCrypto.

### What may hold a response, and for how long

- **A purge reaches a shared cache and never a disk.** Anything a deploy invalidates is offered to the edge with `s-maxage` and to the browser with `max-age=0`. Because the SSR shell names content-hashed chunks the next image does not contain, a shell that outlives its build is a blank page, recoverable at the edge (the deploy purges) and not in a browser told to keep it.
- **A shared TTL is also the blast radius of the purge failing**, so pick the smaller of "how fresh must this be" and "how long may this be broken". The shell uses `max-age=0, s-maxage=60`, with no `stale-while-revalidate` because it buys hit rate and extends exactly the stale window.
- **A degraded answer served as 200 must be `no-store`.** `@app_shell` answers 200 (Cloudflare replaces origin 5xx bodies), and a 200 is cacheable, so any TTL would pin the site in degraded mode after the outage ended. Enforced by: `static-headers.test.mjs`, from the `X-Canari-Degraded` header the block announces itself with.
- **`BYPASS` and `DYNAMIC` name different causes.** `DYNAMIC` means Cloudflare judged the response ineligible, so no rule covers it. `BYPASS` means it judged it eligible and the origin declined. No token here may read a ruleset, so `curl -I` and `cf-cache-status` are the whole verification of a Cache Rule.
- **A zone-wide purge is a fact about the zone, not about the deploy that ran it.** The dev estate shares production's zone, so the dev deploy deliberately does not purge and its staleness is bounded by the TTL alone. Say which estates a sweep touches before wiring it to one.
- **Probe an origin at the origin, never through its cache.** A CDN in front of a broken origin deletes the report: the edge serves the cached shell while the origin answers 502. A correct setting on the vhost in front of you is no evidence about the other vhosts.

### CSP

- **A second CSP header can only remove permissions, never grant one.** The effect is the intersection, so a rule added to loosen a policy does nothing and deleting it is safe.
- **`*` matches network schemes only**, never `blob:`, `data:` or `filesystem:`, so `connect-src *` is stricter than `connect-src 'self' blob:` for the case that matters.
- **A permission to display is not a permission to read.** The allowed half is the visible half, so the feature looks alive and does nothing.
- **A CSP refusal looks like an ordinary failure, by design.** Only the `securitypolicyviolation` event names the directive, so build a probe on that event.
- **An allowlist is a description of the code**, so a test fails when the code calls a host it does not name. Enforced by: `frontend/src/lib/security/csp.test.ts`.
- **A page's script policy is written by whoever knows its script hashes: SvelteKit, not nginx.** A hashless second policy on a page is intersected with it and refuses every inline script, so page blocks carry only `frame-ancestors`. An inline script must be fixed text: a per-build value goes in an attribute it reads, so it can be hashed in advance.

## Topology and reachability

- **The account is the unit of audit, not the zone, and a second hostname can name the same destination.** Only the tunnel ingress table shows it; a DNS listing shows names alone.
- **The single public entry point is a single point of disconnection.** A frontend redeploy cuts every proxied WebSocket at once, so every deploy exercises the reconnect ladder fleet-wide, and a measurement window that straddles a deploy explains its own fallout.
- **Configuration assembled as text is validated in the build.** `RUN nginx -t` in `Dockerfile.frontend` costs a red pipeline instead of a site that will not start.
- **A Cloudflare 1033 is the edge saying the origin stopped answering it, almost never the application.** Do not restart `cloudflared`: it survives the cut and re-dials, so a restart destroys the evidence.
- **When two hosts that share no hardware fail together, the cause is in what they share**, such as a network path. Test the hypervisor idea on the other host first.
- **Never infer host identity from an address.** A `listen 443` with no address answers on every address the interface holds, which makes two addresses look like two servers. Run `ip -4 -o addr` on the host. When a plan's table and prose disagree, the table is the dangerous one.
- **Reachability is a property of (source, port), never of a host.** A connect to a second port from the same address separates a filter from a ban: a ban takes both ports, a per-port result is a filter upstream. Confirm at the host before believing it, and do not plan a transport from a runner it was never tried from.
- **A routing table says what a host knows, never what its gateway knows.** `ip route get` and a real connect are the measurement; a missing route is a question for the next hop.
- **The self-hosted runner is not a GitHub runner, and `jq` is the first thing to miss.** `serve-prod.yml` runs on the deploy host, which has `curl`; `jq` is REQUIRED there since the server-only release (2026-12-27: authentik's `release-lib.sh` already used it, and `server-release-deploy.sh` reads the resolved compose configuration with it and refuses cleanly, changing nothing, when it is missing), but a step that must work without it still checks `command -v jq`. Parse anchored on a value you can name (the zone's name) and assert the match is unique.
- **A status the edge wrote is about the probe, not the target.** Cloudflare may challenge a monitor's request (`403`, `cf-mitigated: challenge`) while the site answers a phone `200`. Keep the evidence (`server`, `cf-mitigated`, body) on every reading, class an edge refusal as blindness with its own report, and let only an answer the target wrote close an outage. See [upstream-reachability](infrastructure/upstream-reachability.md#when-the-monitor-is-refused).

## See also

- [cloudflare-edge](infrastructure/cloudflare-edge.md), including [no script runs unless the policy names it](infrastructure/cloudflare-edge.md#no-script-runs-unless-the-policy-names-it) and [the 22h tunnel band](infrastructure/cloudflare-edge.md#the-tunnel-drops-in-the-22h-band)
- [nginx](infrastructure/nginx.md), [chat-gateway](services/chat-gateway.md#cors), [mobile](frontend/mobile.md#fcm-message-cache)
- [estate-migration](infrastructure/estate-migration.md), [auth](frontend/modules/auth.md#wp-reconnect-1---the-ladder-that-stopped-and-the-two-silences-under-it), [cicd](cicd.md)
- [weak-network audit](frontend/weak-network-audit-2026-11-10.md#36-fixed-server---post-mlspushregister-shared-one-rate-limit-bucket-with-the-whole-estate)
