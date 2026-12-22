# The estate: one school host, and the public names

**This page is the public summary.** The operating detail (host and network map, access routes, firewall and intrusion-prevention behaviour, accounts, certificate and DNS exchanges) is an access map for infrastructure this project does not own and stays in the operators' private notes. What is here is what was decided and the rules that bind code.

Related: [cloudflare-edge](cloudflare-edge.md), [nginx](nginx.md), [dev-environment](dev-environment.md), [host-updates](host-updates.md).

## Shape

Production, the dev estate, Le Cercle, the identity provider (MiConnect) and the self-hosted CI runner run on ONE school-managed Docker host. Public names live under `emse.fr` (legacy `canari-emse.fr` names remain). Every service binds loopback; the host's nginx terminates TLS and routes by `Host`; no Cloudflare connector runs on the host for these names. Only 22, 80 and 443 enter the host (the filter is the school's network border), so nothing else can be relied on to be reachable (for example, no inbound UDP range).

- Production, dev and the runner are separated by compose project and by working directory; the runner is a dedicated unprivileged account with one install directory per repository.
- The move rebuilds from compose files, so debris is dropped by not being recreated. Each estate moves by verified copy; rollback stays one line on a machine we own.
- The identity provider's stack is hand-deployed; its configuration is code and applied by the release ([authentik](authentik.md)). **The authentik containers are the project's own stack on the shared host** (owner): the IT department's no-touch rule covers the host (packages, accounts, firewall, cron, nginx), not our containers, so the release upgrades authentik's image and keeps rollback copies in the runner account's dump directory (3 copies, 30 days at most, [authentik](authentik-release-deploy.md)).
- **No install, removal or security setting on the host without the IT department's written agreement, asked BEFORE** ([durable-rules](../durable-rules.md)). What this project installed was handed to them for their audit and is kept in the private notes. Two older project-team VMs are out of scope of every audit and runbook here; nothing in this repository names or addresses them.

## Rules that bind code

- **What the edge did, the origin must do.** Without a CDN the origin owns real client addresses, compression, WebSocket upgrade settings, app-shell caching and the redirect of legacy names. Each one not ported broke something.
- **Probe the origin directly after any move, not the public name**: a CDN cache can hide an origin that fails.
- **Set `real_ip` (trusted proxy address, `real_ip_header X-Forwarded-For`, `real_ip_recursive on`) on a vhost BEFORE pointing log-parsing intrusion protection at its log.** The in-line bouncer and WAF apply to every server block; log-parsing scenarios read only the logs they are told about. Otherwise one address stands for every visitor and the first abusive request bans the proxy and the whole name. Bans are global per address.
- **Do not tidy the production frontend host port back to its old value.** The old default collided with a service already bound on the shared host and the first automated deploy failed. The port is computed in `infrastructure/deploy/render-env.sh`, defaulted in `deploy-environment.sh`, and the reserved list in `deploy-env.test.sh` is measured on the host, not derived. A manual move must be followed by a change to every file that still encodes the old value.
- **Certificates come from the school, not ACME.** Renewal is an external event: verify the certificate actually served, never assume it was renewed.
- **The frontend bakes one absolute origin per build** (SvelteKit bakes `import.meta.env.*`), so a second public name needs its own build or origin-relative URLs. Check every absolute URL a build carries against every name that serves it.
- **The public name of Canari is an environment variable in each sibling project**: changing the default here reaches none of them; change each deployment's variable.

## Public names and the legacy name

Names are requested from the school as DNS records (no delegated zone, no wildcard), one batch per request. The legacy names redirect documents and keep serving `/api/`, `/.well-known/` and an open tab's assets.

- **Deep links**: a redirect cannot preserve a native app's association with the legacy name; association files must be served from the new name.
- **A browser cannot follow a redirect and keep its state**: origin-bound state (IndexedDB, storage, cookies) does not cross origins. The owner accepted that cost: the legacy name serves apps only.
- **The OIDC issuer** keeps its legacy host name until the identity provider's own move. The school's IT department replaced, rather than extended, the CAS callback ([cas-callback-state](cas-callback-state.md)); after any callback change, sign in end to end.
- **SEO**: each site exposes one indexable presentation page (absolute URLs from the request origin, JSON-LD with `<` and `&` escaped, `robots.txt` allowing only `/$`, `X-Robots-Tag: noindex, nofollow` as the second voice). A thrown `redirect()` bypasses `resolve`, so each handler catches `isRedirect`.
- Owed to the user: [backlog](../backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks).
