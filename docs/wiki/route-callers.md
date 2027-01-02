# Every served route has a caller, or a reason (owner, 2026-12-23)

> Owner, 2026-12-23: _"Il faut que les routes serveurs correspondent a ce qui est faisable dans l'app ...
> sauf exception, [une route jamais appelee] indique ou bien un manque dans l'interface, ou bien une
> surface d'attaque potentielle a retirer."_ A route nobody calls is either a screen that was never
> built, or a door nobody uses and an attacker might. This gate makes the second kind visible the day
> it appears. The charter's "simplicity" ([principes](../principes.md)) says the same thing as code.

## The gate

`.github/scripts/tests/route-callers.test.mjs`, run by `make test-ci-scripts` and by CI. It reads the
two lists below through `.github/scripts/lib/route-callers.mjs` and fails on:

- a served route with no caller and no entry in either list;
- an entry whose route is no longer served, or has gained a caller (no stale and no redundant entry);
- an entry missing what its category requires (below), or whose `evidence` is no longer in its file;
- a scan under its floors (800 routes, per-service floors about 5% under the real counts, 4300 caller files, 11900 caller paths):
  a broken enumerator must never pass for a clean codebase. The test also feeds its judge an emptied
  scan, a stale entry and an orphan, and fails unless the judge fails on each.

## How the routes are enumerated (static, no service booted)

| Service                                                                             | How                                                                                                                                                                                                                       | Routes at the first run |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `core-service`, `social-service`, `chat-delivery-service`, `media-service` (NestJS) | each non-spec file with `@Controller(prefix)`, its `@Get/Post/Put/Patch/Delete/All(path)` decorators, comments stripped, under the global prefix `api` that each `main.ts` sets (asserted: a service that drops it fails) | 118 + 529 + 135 + 50    |
| `chat-gateway`, `call-service` (Axum)                                               | the production router of `main.rs`, from the first `Router::new()` to its `.with_state(` (the later routers are tests')                                                                                                   | 7 + 2                   |

836 routes in all (after the removals below). The enumerator also asserts that every `@Controller(` of a file is one the parser read, so an argument shape it does not know fails loudly instead of dropping a controller. The decision NOT to boot the Nest module graph (the way `route-params.coverage.spec.ts`
does) is speed: the scan takes about two seconds and needs no database. The cost is that a route
registered by a means other than a decorator is invisible; none exists today, and `grep` for
`httpAdapter` or `app.get(` in a `main.ts` is the check when one is added.

## How the callers are enumerated (text, path-level)

Every tracked, non-test file of `frontend/src`, `frontend/static`, `frontend/src-tauri` (Kotlin, Swift,
Rust), `apps`, `libs`, `tools`, `scripts`, `infrastructure` (nginx and Dockerfiles included) and the
workflows and CI scripts is read for path candidates. A parameter of the ROUTE takes any word; a caller's wildcard (`${id}`) meets ONLY a route parameter, never a literal
(review of #5230: `associations/slug/${slug}` used to "call" `associations/:id/push-mute`). A service is never the
caller of its own routes (`apps/<service>/` files do not count for that service's routes). `frontend/src/lib/demo/`
is not a caller. A candidate covers a route when:

1. it starts with `/api/` and equals the route (`` `${coreUrl()}/api/users/${id}/admin` ``);
2. it follows an interpolation and equals the END of the route (`` `${base}/suspension` ``), starting on
   a literal word of the route;
3. it is a relative path of two segments or more handed to a helper, a service-to-service helper's
   argument (`deliveryUrl('internal/push/notify')`), or the word handed to one of the few helpers whose base
   lives in another file (`BASED_HELPERS` in the lib: `deliveryPost('row-health')`, the Android
   `postPushSecretJson`, the PIN client's `route:`, the Cloudflare proxy's `call('PUT', 'renegotiate')`,
   `restoreUrl(...)`, core-service's `(associationId, 'lydia-...')` and `internalLydiaCredentialsUrl(...)`);
4. it joins a literal base and a literal tail of the SAME file (`${origin}/api/vss` with `json('dispositifs')`,
   or `${base}${path}` with a `/${id}/parts/${n}` tail).

Comment lines and nginx `location` lines are not callers (a `location` declares a route at the edge).
Libraries and tools read only rule 1 and service helpers: a shell script's `${DIR}/scripts/x` is not an
HTTP path.

### What the scan cannot see (and so what a green gate does not prove)

- **Method.** Matching is by path. `GET /x` called and `PUT /x` never called look the same. The
  routes of one path share a verdict.
- **Joined across files.** A base in one file and a tail in another is not paired (rule 4 is per
  file); such routes are declared with a named piece of `evidence` the test re-reads.
- **Loose on purpose in one direction.** Rules 2 to 4 can call a route "called" because of a
  coincidence of words, never the other way round except for concatenation. So a green run is a
  floor, not a proof, and every ORPHAN is read by hand before it is believed: the 33 the scan reported after the review of #5230 were
  each checked against `git log -S` and the code: 27 are declared below, 5 were removed after it, 1 awaits a screen.
- **Callers outside this repository.** MiGallery, Sky, Le Cercle and Portail-etu call some routes;
  their repositories are not scanned, so those routes are exceptions of category `public-api` that name
  the caller repository.

## The exceptions (decided)

Category is one of `external-callback`, `internal-service`, `operations-tool`, `legacy-shim` (carries
its removal condition from [legacy compatibility](legacy-compatibility.md)), `public-api` (carries
`callerRepo`), `edge-alias`, `built-indirectly` (carries `evidence`), `built-ahead` (a route built ahead of its caller: carries `callerSlice` and `evidence`, which must be a `docs/wiki/backlog.d/` entry (never its README) whose first line under its title is `target: <version>` and which names the route in backticks, exactly, so the declaration fails when that entry is deleted at ship; removed when the caller lands). The list is
`.github/scripts/lib/route-callers-exceptions.mjs`; an entry may carry `evidence: { file, includes }`, which
the test re-reads. The public-api entries cite what this repository holds of the caller (the `createRemoteJWKSet` call in `libs/handoff`, the wiki page of the showcase or of the Cercle link), and the edge alias cites the nginx `location /api/call`; the sibling repositories themselves are not scanned.

| Route                                                                                                                                                                                   | Category                                           | Why                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/auth/handoff/jwks`                                                                                                                                                            | public-api: MiGallery, Sky, Le Cercle, Portail-etu | the keys a sibling site verifies a sign-in handoff with                                                                                                                                                  |
| `GET /api/public/cotisant-status`                                                                                                                                                       | public-api: Le Cercle                              | the inbound cotisant-status check, key gated                                                                                                                                                             |
| `GET /api/public/carte`, `.../associations/:id/members`, `.../members/:memberId/avatar`                                                                                                 | public-api: Portail-etu                            | the showcase's own reads                                                                                                                                                                                 |
| `POST /api/external/gallery/notices`                                                                                                                                                    | external-callback                                  | MiGallery announces new photos                                                                                                                                                                           |
| `POST /api/payments/lydia-request-callback`, `.../lydia-business-webhook`                                                                                                               | external-callback                                  | Lydia answers at a URL the server builds                                                                                                                                                                 |
| `GET /api/bookings/:bookingId/calendar.ics`                                                                                                                                             | external-callback                                  | a calendar app fetches the signed link the booking shows                                                                                                                                                 |
| `POST /api/internal/media/classify-unclassified`, `POST /api/media/internal/reclaim-orphans`                                                                                            | operations-tool                                    | the media-reclaim runbook                                                                                                                                                                                |
| `GET /api/internal/account-erasure/journal`                                                                                                                                             | operations-tool                                    | `restore.sh` through `restore-replay.ts`                                                                                                                                                                 |
| `GET /ws` (call-service)                                                                                                                                                                | edge-alias                                         | the client opens `/api/call`, the edge rewrites it                                                                                                                                                       |
| `GET /api/mls/link-safety` (full URL, builds below `1.12.6`)                                                                                                                            | legacy-shim                                        | removal condition in the file and in [legacy compatibility](legacy-compatibility.md#the-link-safety-check-by-full-url-and-the-reader-fetched-preview-2026-12-30)                                         |
| upload `parts` and `complete`, forms `close` and `reopen`, `public/vss/dispositifs`, the distribution-group member routes, the two forms-submission internal routes, `may-edit-a-price` | built-indirectly / internal-service                | a caller exists but joins the path across files or with a ternary; the evidence is named                                                                                                                 |
| `PUT upload/ticket/session/:id/parts/:index`                                                                                                                                            | built-indirectly                                   | the Android worker and the iOS shell join it to the address the page hands them ([upload hand-off](services/media-streaming-upload.md#the-hand-off-to-the-phone-when-the-app-is-left-2027-01-02-reversible)) |

## Removed on 2026-12-23 (owner: "Si certaines choses sont utiles garde, sinon non")

Each route had no caller in the app and its last supported caller was gone (floor `1.12.0`), so it was
deleted in the pull request that added this gate, with its service code, its tests and its wiki lines:

| Route                                                                                         | Last caller                                                                    | Note                                                                                                                    |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `GET /api/associations/me/push-mutes`, `GET`, `PUT`, `DELETE /api/associations/:id/push-mute` | the bell control, 2026-11-08 (#3156)                                           | the shim entry is closed; `association_push_mutes` is dropped by social migration 272 (held)                            |
| `GET /api/posts/me/suggested-posts`                                                           | removed from the client 2026-11-10 (#3299)                                     | `suggested-posts.ts` stays: Pour toi uses it                                                                            |
| `GET /api/posts/my-reels`                                                                     | removed from the client 2026-10-09                                             |                                                                                                                         |
| `GET /api/users/canaquiz-characters`                                                          | never called                                                                   | can return with a caller (the in-game drawing of other players)                                                         |
| `PUT /api/calls/sfu/tracks/close`                                                             | never called                                                                   | the Cloudflare leg never built the client side                                                                          |
| `GET /api/posts/health`                                                                       | nothing probes it (the services' `/api/health` is what compose and nginx read) |                                                                                                                         |
| `POST /api/mls/kick-stale-user`                                                               | never called (`kick-stale-device` is)                                          | the shared `deactivateDeviceMembership` stays, `kick-stale-device` uses it                                              |
| `POST /api/channels/roles`                                                                    | the client stopped offering it 2026-08-20                                      | `ChannelService.createRole` went; the grant bound stays pinned through `setRoleBasePermission` and the assignment specs |
| `POST /api/media/internal/promote-public`                                                     | a one-off repair of group avatars (2026-10-02)                                 | the repair is done                                                                                                      |
| `GET /api/forms/:id/submission`                                                               | builds before `1.8.0`                                                          | `getSubmission` went; the legacy row is closed                                                                          |
| `GET /api/associations/categories`                                                            | builds older than the per-map carte zones                                      | dropped with held social migration `264`                                                                                |

`PUT /api/associations/:id/lydia-business-key` is **not served** on `main` (the paste routes left with
#4256): the Lydia admin-token chantier adds its own route and its own caller, and the gate holds it to one.

## Orphans to decide (owner, 2026-12-23)

`ORPHANS_TO_DECIDE` is EMPTY since 2026-12-23: the last one, `GET /api/posts/space-pins/:spaceId`, got its screen (the
moderation "Epingles" tab, [admin](frontend/modules/admin.md#moderation)). **Never add one:** a new route needs its
caller, or an exception with a reason, in the pull request that adds it.

## Adding a route

Give it its caller in the same pull request (a screen, a service, a tool). If its caller lives in
another repository or at the edge, add an exception with the category that says so and one line of
reason. A legacy shim carries the removal condition from
[legacy compatibility](legacy-compatibility.md). `bun .github/scripts/tests/route-callers.test.mjs` names the
route that failed.
