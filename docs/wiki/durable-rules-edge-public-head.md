# Public head, link previews and the browser-facing origin

The public head is the `<head>` that the SSR server (the SvelteKit server that renders pages) injects for crawlers and link unfurlers (the bots that build a preview card from a shared link), plus the sitemap. Everything behind a login is invisible to them. Read this before gating a route, adding a public route, changing a fallback page or changing how the frontend finds its API.

## Where the code is

- `frontend/src/lib/seo/serverSeo.ts`, `staticRoutes.ts`, `sitemap.ts`: head injection, the static route set, the sitemap builder.
- `frontend/src/routes/sitemap.xml/+server.ts`, `frontend/src/hooks.server.ts`: the server-side consumers of the API.
- `apps/social-service/src/posts/feed-audience.guard.ts`, `post-preview.service.ts`: the feed gate and the public post preview.
- `frontend/src/lib/utils/apiUrl.ts` (`resolveServiceUrl`, `coreUrl`, `gatewayUrl`, `deliveryUrl`): the origin a client calls.
- `infrastructure/local/Dockerfile.frontend`: the nginx config, including the `@app_shell` fallback.
- `.github/scripts/ssr-routes.mjs` (`ROUTE_TABLE`): the production route probe.

## Rules

### Security and exposure

- **A public preview is a narrower door beside a gate, never a hole through it.** `/api/public/posts/:id/preview` answers only for association posts that are not hidden, not scheduled and whose association is not archived, and every refusal is the same 404 as a missing post. Because a different answer would let a guessed id reveal whether a hidden post exists. One predicate serves both the JSON and the image bytes, and a list of such posts is a feed, so it needs a session.
- **Enumerate a route's server-side consumers before gating it.** Adding a guard such as `FeedAudienceGuard` is a breaking change for every caller that is not a browser, and session-less callers (the head injector, the sitemap builder) treat a failed read as a degraded preview, not an error. Because the result is silent: every shared post gets a generic title and the sitemap advertises zero posts, with nothing red anywhere. Look in `hooks.server.ts` and `routes/*/+server.ts`, never only in the client.
- **Put the statement of who may read something next to the code that enforces it.** The rule lives in SQL on the service that owns posts, and the sitemap and previews read that. Because a comment such as "readable without a session" goes false the day a guard is added.
- **A second route table must carry the first one's precedence.** `serverSeo.ts` picks an enricher by regex, but SvelteKit resolves a literal segment before a parameterised sibling and a regex does not. Because `/forms/success` was read as a form id. The set of static paths is derived from the route tree (`STATIC_PAGE_ROUTES`, an `import.meta.glob`), never listed by hand. Enforced by: `frontend/src/lib/seo/staticRoutes.test.ts`.
- **Declare `og:image:width` and `og:image:height` only where both are known, and both or neither.** Because an unfurler reserves the box before the bytes arrive, so a guessed pair leaves a gap and a lone width describes nothing. A post's stored photo carries its size; an association logo does not.

### Serving and failure

- **A crawler sees no content.** Googlebot renders as an anonymous visitor and gets the login screen, so the injected `<head>` is the whole indexable surface and the sitemap is the whole link graph.
- **A fallback page is served from a URL it does not own, so its asset paths must be absolute.** nginx answers `@app_shell` with `/app-shell.html` on whatever URL was asked, so SvelteKit's default `paths.relative: true` (which Tauri needs and the web must not have) resolves `./_app/...` against the wrong directory, falls through to the dead upstream and returns HTML. Verify a degraded path on a route with more than one segment, or you have verified only the root.
- **A green deploy proves the containers started, never that the site answers.** Probe each shape of path (`ROUTE_TABLE`). Enforced by: `.github/scripts/ssr-routes.mjs`, `.github/scripts/tests/ssr-routes.test.mjs`.
- **Cloudflare replaces the body of an origin 5xx with its own 16-byte page.** So an `error_page` without `=` reaches nobody behind the tunnel.
- **nginx does not truncate an oversized upstream header, it answers 502.** SvelteKit's `Link: rel=modulepreload` header is about 7.5 KB against a 4 KB `proxy_buffer_size` default, so every nginx location that proxies the SSR server (and the host mesh) needs `proxy_buffer_size 32k`. Enforced by: `.github/scripts/tests/deploy-replace.test.sh`.
- **A JSON request body may flatten to at most 1000 leaves, or the host WAF answers 403 before any service sees it.** Every leaf counts, containers do not, exactly 1000 pass; the refusal is silent and a client that retries 403 loops on it. Bound every array in a body DTO with `@ArrayMaxSize` so the worst case is at most 1000, and send a long list as one compact string (the minesweeper `packedMoves`). Enforced by: `request-body-leaves.spec.ts` in each NestJS app.

### Which origin a client calls

- **In any real browser, `window.location.origin` is the base URL, checked before the build-time `VITE_*_URL`.** Only Tauri (`tauri://localhost`, no nginx behind it) still needs the baked absolute URL, so `isTauriRuntime()` comes ahead of the env var, never after it. Because a build that bakes one absolute origin breaks every call (a `connect-src` CSP violation) on any second public hostname. Enforced by: `resolveServiceUrl` in `frontend/src/lib/utils/apiUrl.ts` and its test.

## See also

- [seo](frontend/seo.md), [nginx](infrastructure/nginx.md), [cicd](cicd.md)
- [anonymous-surface](anonymous-surface.md) for the public preview and every other anonymous door
- [request-body-ceiling](infrastructure/request-body-ceiling.md), [json-body-leaf-budget](frontend/json-body-leaf-budget.md)
- [estate-migration](infrastructure/estate-migration.md) for the two-hostname history behind the origin rule
