# Cloudflare edge

**Source of truth: the Cloudflare zone itself.** The edge is production infrastructure with no representation in git, so no review, test or deploy can see it change. It is configured by hand in a dashboard, and a hand-made change there outranks this repository.

Related: [nginx](nginx.md) (the origin behind it), [docker](docker.md).

## Topology

The four public names (`canari-emse.fr`, `dev.`, `auth.`, `cercle.`) are Cloudflare-proxied A records straight to the school host: the edge opens an ordinary TLS connection to the host's nginx, which holds its own certificate. A home Cloudflare Tunnel survives only for unrelated administrative routes ([below](#administrative-hostnames-are-gated-by-cloudflare-access)); no Canari, dev, auth or Cercle traffic crosses it. The host's address is in the private operations notes.

The zone's **SSL/TLS mode is a real control**: `Full` makes the edge speak TLS to the origin and accept the host's certificate without validating its chain. Full (strict) would need a publicly chained certificate naming these hostnames; it is not required.

## Who owns a response header

**The origin owns every response header, including `Content-Security-Policy`. The edge adds none.** nginx writes them all except a PAGE's policy, which SvelteKit writes because only it knows the hashes of the page's scripts.

Because a browser enforces every CSP header it receives independently, the effective policy is their **intersection**: a second policy can only remove permissions, never grant one. (A Transform Rule "CSP permissive" once added a policy and silently removed `blob:` from `fetch`, `XMLHttpRequest` and `Worker`, because `*` matches network schemes only.) So `http_response_headers_transform` stays empty.

**How to verify**: `curl -sI` and count the headers. **A page carries exactly two** (SvelteKit's full policy and nginx's `frame-ancestors 'none'`), every other response one; one more means the edge is injecting. To learn which directive refused something, read the browser's `securitypolicyviolation` event: a blocked `fetch` and an unreachable network both throw `TypeError: Failed to fetch`, and a refused `<video>` reports the same code as an unplayable codec. An empty violation list is the verdict.

## No script runs unless the policy names it

**Scripts have no `'unsafe-inline'` and no `'unsafe-eval'`, on the web and in the native WebView.** Only the bundle (`'self'`), inline scripts whose SHA-256 the policy carries, and WebAssembly compilation run.

| Response | Policy | Written by |
|---|---|---|
| A web page (`@ssr`) | the directives, plus the hash of SvelteKit's start script and of each of `app.html`'s inline scripts | SvelteKit, `kit.csp` in hash mode, from `frontend/src/lib/security/cspPolicy.js` (web build only) |
| The degraded shell (`@app_shell`) | the same, as a `<meta>` written at prerender | SvelteKit |
| Both page blocks, in addition | `frame-ancestors 'none'` (the one directive a `<meta>` cannot carry) | nginx, `snippets/csp-page.conf` |
| Every other web response (scripts, workers, WASM, JSON, media) | the same directives, no hash | nginx, `snippets/csp.conf` |
| The native WebView | its own directive map plus hashes Tauri computes | `frontend/src-tauri/tauri.conf.json` (`app.security.csp`) |

- **A page is not given `csp.conf`**, because the second policy is intersected with the first and `csp.conf` holds no hash, so it would refuse every inline script (`static-headers.test.mjs` fails a page block including it). Two copies exist because a worker's policy is its own response's: the MLS worker compiles WebAssembly under nginx's `'wasm-unsafe-eval'`; `csp.test.ts` holds `csp.conf` equal to `cspPolicy.js`.
- **Hash, never nonce**, because a page is cached at the edge for 60 s and a nonce would be served to every visitor of that minute.
- Why each source is there is written beside the directives in `cspPolicy.js`. Do not narrow: `'wasm-unsafe-eval'` (the MLS engine; without it every encrypted conversation stops), `img-src https:` (a GIF from any host is drawn directly, [chat](../frontend/modules/chat-gif.md)), `style-src 'unsafe-inline'` (Svelte `style=`; styles run no code). `connect-src` names no bare `ws:`/`wss:` (both WebSockets are same-origin; the estate's own `wss://` names are listed because `'self'` matches `wss:` only under CSP Level 3).
- Inline scripts must be hashable: `app.html`'s WASM preload is fixed text, the server writes the binary URL into the attributes of a marker `<meta>` (`frontend/src/lib/server/wasmPreload.ts`); `csp.test.ts` fails on any inline `on...=` handler in an HTML string.
- **Native policy**: `connect-src` names Tauri's IPC bridge and, in `https`/`wss` form, every backend a store build may bake (classified by `.github/scripts/lib/backend-url.sh`). The HTTP and WebSocket plugins bypass the policy; their reach is the capability scope (`capabilities/default.json`). `dangerousDisableAssetCspModification: ["style-src"]` stops Tauri adding inline-style hashes, which would make a browser ignore `'unsafe-inline'`. The local-estate overlay `tauri.local.conf.json` may widen to `http:`/`ws:`; **no release build may name a plaintext origin**. No capability declares `remote`, so no network page gets the IPC. `tauri dev` has its own `devCsp` (plus the Vite server on 1420).
- **Not done**: `require-trusted-types-for 'script'` (Svelte 5 assigns template HTML to `innerHTML` and `{@html}` does too; a default pass-through policy is the control's absence). WebKit before 16 and Chromium before 97 do not know `'wasm-unsafe-eval'`, so the iOS app needs iOS 16 and an Android System WebView older than 97 would refuse the MLS engine.
- **What the edge may inject, and the policy refuses**: Bot Fight Mode / JavaScript detections, Web Analytics auto-injection, Rocket Loader, Email Obfuscation, Zaraz, Browser Insights, challenge interstitials, APO. Each carries a per-request script, so no hash or nonce can admit it, and widening the policy is never the fix. JavaScript detections are on for the dev zone and refused on every dev document (one `securitypolicyviolation` per load; the cross-client rig forgives exactly this, `DEV_EDGE_CSP_EXCEPTION`); production is served by the host's nginx with no Cloudflare script. Turning it off means dropping Bot Fight Mode for the whole zone (the API refuses one without the other), which the owner declined.
- **The reading this owes** (a refusal looks like an ordinary failure): load the web and Android apps, open a chat, a community, an image, a video, the GIF picker, the PDF viewer, a trombinoscope export and the sign-in, and read the console for `securitypolicyviolation`. Empty is the verdict.

## The origin policy is stated once

`Dockerfile.frontend` writes the policy into `/etc/nginx/snippets/csp.conf` and every block that sets headers `include`s it, because **nginx's `add_header` replaces the inherited set**, and verbatim copies of a security policy drift. `frontend/src/lib/security/csp.test.ts` asserts: one declaration per snippet, more than one `include`, no `'unsafe-inline'`/`'unsafe-eval'` in the three script policies, KLIPY's `static.klipy.com` in `connect-src` (kept for web tabs on an older bundle) and `api.klipy.com` absent (search goes through chat-delivery), and no bare scheme. It lives in the frontend suite because what invalidates the policy is frontend code calling a host nobody added.

**Displaying a remote image and reading its bytes are two permissions**: a wide `img-src` next to a narrow `connect-src` is the right shape (the feed renders arbitrary image URLs; what the app may read into memory stays an allowlist), and it is also why a missing `connect-src` host looks like a broken button (an end-to-end encrypted GIF attachment must be read before it is encrypted).

## Administrative hostnames are gated by Cloudflare Access

Every administrative interface published through a tunnel sits behind **Cloudflare Access**, in front of the application's own login. One reusable Access **group** holds the allowlist and every application references it. Which hostname serves which product is not written here (public repository).

- **The account is the unit of audit, not the zone**: the account carries several zones and tunnels, and auditing one zone left an interface open on another.
- **A second hostname can name the same destination, and gating one gates nothing.** The tunnel ingress table (`GET /accounts/{account}/cfd_tunnel/{id}/configurations`) is the authoritative list of what is published because it maps hostname to service; a DNS listing shows names, not destinations.
- Before gating, check what already calls the service by its public name (`docker inspect <container> --format '{{range .Config.Env}}...'`): a consumer using the public hostname breaks the moment Access applies.

## Settings that are deliberate

Read live values with `GET /zones/{zone}/settings`.

| Setting | Value | Why |
|---|---|---|
| `min_tls_version` | `1.2` | TLS 1.0/1.1 are deprecated and every client does 1.2 |
| `email_obfuscation` | `off` | It rewrites addresses in SSR output and injects a `/cdn-cgi/` script |
| `websockets` | `on` | Required by `/api/ws` |
| `rocket_loader` | `off` | It re-orders scripts and breaks SvelteKit hydration |
| `browser_cache_ttl` | `14400` | Left alone: it does not override the origin's `immutable` on `/_app/immutable/` (measured through the edge) |
| `ssl` | `full` | See [topology](#topology) |
| `0rtt` | `off` | 0-RTT permits replay of early data |
| JavaScript detections | on in the dev zone, off in production | See the injection note above; kept because it is tied to Bot Fight Mode |

## Zone rulesets

| Phase | Rule |
|---|---|
| `http_response_headers_transform` | none, deliberately |
| `http_request_dynamic_redirect` | `www.` -> apex, 301 |
| `http_config_settings` | BIC disabled on the auth subdomain |
| `http_request_cache_settings` | cache bypassed on the auth subdomain; `/_app/immutable/*` eligible, TTL from the origin; the shell rule below |

### The edge caches by file extension, not by what the origin asks for

The origin sends `public, max-age=31536000, immutable` on all of `/_app/immutable/`, but Cloudflare's default caching is decided by extension: `.js` is listed, `.wasm` is not, so the 723 kB encryption engine paid an origin round trip on every load. **A correct `Cache-Control` is not a cached response here.** The Cache Rule is the statement of intent; do not rename an asset to a friendlier extension. Rule traps: `http.request.full_uri` carries scheme and host (use `http.request.uri.path`), and the wildcard operator matches the whole path (`/_app/immutable/` without a trailing `*` matches nothing under it). Verify: the second request is a `HIT`:

```sh
curl -sSo /dev/null -D - -H 'Accept-Encoding: br' https://canari-emse.fr/_app/immutable/assets/mls_wasm_bg.*.wasm | grep -i cf-cache-status
```

### The shell is cached at the edge only

A second Cache Rule makes everything outside `/api/` and `/internal/` eligible with Edge TTL "use cache-control if present, bypass if not", so the tunable stays in `Dockerfile.frontend`. The origin says **`public, max-age=0, s-maxage=60`**:

| | who may hold the shell | can it be told to forget |
|---|---|---|
| `s-maxage=60` | Cloudflare | yes: `serve-prod.yml` purges the zone after the health check |
| `max-age=0` | the browser | never |

- A shell that outlives its build names content-hashed chunks the next image lacks: a blank page. Recoverable at the edge, not on a disk.
- 60 s is both the freshness budget `serverSeo.ts` set for these bytes and the ceiling on a stale shell if the purge fails; no `stale-while-revalidate`, for that reason.
- **No agent token can read rulesets** (`Authentication error`), so the rule's presence is read from outside: `curl -sSI https://canari-emse.fr/ | grep -i cf-cache-status`. `DYNAMIC` means ineligible (no rule covers it); `BYPASS` means eligible and the origin declined, which only the rule produces.
- **The purge derives its zone from the token** (`CLOUDFLARE_CACHE_PURGE_TOKEN` carries `#zone:read` beside `#cache_purge:edit`), asserts the zone match unique and anchored on the NAME, never `result[0]` (a `jq` parse of the purge answer is not needed: the runner has `jq`, required since 2026-12-27, but the anchored match is the rule), fails loudly on a missing token, a zone count other than one or a refusal, and quotes Cloudflare's `"message"` fields only (the success body holds the account id and name servers).
- **`dev.canari-emse.fr` is on this zone and is not purged** (`purge_everything` is zone-wide and would flush production on every alpha); dev's exposure is up to 60 s of blank page after a deploy.
- Nothing here leaks: the app is a SPA with `ssr = false` and `hooks.server.ts` reads only `event.url.pathname`, so caching changes freshness, never who may read the document.
- `no-store` does not cost the back/forward cache in the measured Chrome (`pageshow` with `persisted: true`); re-measure before arguing otherwise: stamp `window`, traverse away, `history.back()`, read the stamp.

## The daemon on the origin, and the token it carries

The tunnel is remotely managed: the ingress lives in the Cloudflare API, and the box holds the daemon (Cloudflare's apt repository) and a systemd unit. Hosts, the rotation runbook and recovery routes are in the private operations notes. Rules:

- **The run token never appears on a process command line.** `600` on the unit file closes `systemctl cat`, but `systemctl show -p ExecStart` answers any local user. Use `EnvironmentFile=` (a `600 root:root` file in a `700` directory), never `Environment=` and never `--token`.
- **Never switch a daemon from a local config to `--token` without diffing the two** (the remote configuration may have been masked); rename a superseded local file, do not leave `config.yml`.
- **A verification that cannot fail is not one**: assert a token fingerprint is non-empty before comparing (sha256 of the empty string equals itself).
- **Nothing keeps the daemon current**, and the update timer `cloudflared service install` leaves must not be enabled (it replaces the binary under `dpkg`). Upgrade with apt, after checking no package owns the unit file carrying the token and comparing the fingerprint across the upgrade.

### Rotating the run token, and the order that matters

Two API calls (reset the tunnel secret, read the new run token) and a unit change, from a workstation with an account-scoped token. **Resetting invalidates the old token instantly, so prove you can read the new one BEFORE the reset**: a refusal afterwards leaves a tunnel that looks healthy and dies at its next restart. A restart tears down the session that issues it when the tunnel is the only door: run it detached and leave a verdict in a log. A tunnel up is not the site up. **A recovery route that has not been exercised is not one.**

## The tunnel drops in the 22h band

Historical context only for the surviving tunnel (the four public names no longer cross it): a 1033 (no connector registered; the connector logged `failed to dial to edge with quic: timeout`) means the origin stopped answering the edge. **Do not restart the connector in response to a 1033**: it destroys the evidence. Re-read its journal if one is reported at night. The cause is upstream (the school's border firewall) and no request goes to the school's services. Two explanations are refuted and not to be reopened: a hypervisor snapshot freezing the container (a ledger gap is evidence about its writer first) and a nightly campus-wide network loss. Whether outbound stalls correlate across boxes is read from [`infrastructure/egress-probe/`](../../../infrastructure/egress-probe/README.md); the code side is `UpstreamUnreachableError` and `OUTBOUND_BUDGET_MS`.

## Working against the API

The account id and token are not in this repository, ever. Read them inside each command. An account-scoped token (`cfat_` prefix) returns `Invalid API Token` from `/user/tokens/verify` while working elsewhere: that endpoint is for user tokens only. The **user token** reaches DNS, zone settings and Access but no tunnel or ruleset; the **account token** lists and edits tunnels and their ingress and lists rulesets, but is refused on a zone's dynamic-redirect phase. A token can rotate itself through its own value endpoint (verify the new one is `active` and the old one `401`). Neither is a GitHub secret; CI carries narrower tokens (`CLOUDFLARE_CACHE_PURGE_TOKEN`, the Calls/TURN pair).

## A 413 on a legacy name is the relay's nginx, not Cloudflare

A request body over 1 MiB answered `413` with `Server: cloudflare` on the legacy names: the page itself names the author (nginx's own `413 Request Entity Too Large`, which Cloudflare only decorates). The limit is nginx's default `client_max_body_size 1m` on the relay the legacy names cross; the current name does not cross it, and nothing downstream is limited at that size. The relay's server blocks are hand-written and not in this repository. The client no longer retries a 413 ([chat](../frontend/modules/chat-outbox-sending.md)); the 301 on documents moves current clients to the current name, so `CHUNK_SIZE` is not lowered to dodge it.

## The tunnel's transport

No transport change is taken for the tunnel (`--protocol http2` is not set): a 25-minute QUIC silence of one connector was an independent network fault outside the project (owner), and nothing shows QUIC was the cause. If `tunnel-down` issues ([upstream-reachability](upstream-reachability.md)) recur from the same connector, `http2` is one reversible flag on a connector the project owns; cloudflared falls back to http2 only when QUIC cannot be dialled, not when an established session goes silent.

## A 522 on a chunk URL at the edge: what to record if it recurs (2026-12-14, owner 2026-12-15: not open work until it recurs)

On dev two `/_app/immutable/chunks/*.js` URLs answered 522 after about 20 s through the edge, in every encoding and after a purge, while the same URL with a query string answered 200 and the origin served the file; production was not affected, and both answered 200 a few hours later with no change on our side. A next occurrence needs the `cf-ray` of a failing request, whether a query-string variant answers, and the origin access log for that path at the same minute.
