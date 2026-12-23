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
- a scan under its floors (700 routes, 100 per large service, 2000 caller files, 1000 caller paths):
  a broken enumerator must never pass for a clean codebase. The test also feeds its judge an emptied
  scan, a stale entry and an orphan, and fails unless the judge fails on each.

## How the routes are enumerated (static, no service booted)

| Service                                                                             | How                                                                                                                                                                                                                       | Routes at the first run |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `core-service`, `social-service`, `chat-delivery-service`, `media-service` (NestJS) | each non-spec file with `@Controller(prefix)`, its `@Get/Post/Put/Patch/Delete/All(path)` decorators, comments stripped, under the global prefix `api` that each `main.ts` sets (asserted: a service that drops it fails) | 119 + 536 + 136 + 50    |
| `chat-gateway`, `call-service` (Axum)                                               | the production router of `main.rs`, from the first `Router::new()` to its `.with_state(` (the later routers are tests')                                                                                                   | 7 + 2                   |

850 routes in all. The decision NOT to boot the Nest module graph (the way `route-params.coverage.spec.ts`
does) is speed: the scan takes about two seconds and needs no database. The cost is that a route
registered by a means other than a decorator is invisible; none exists today, and `grep` for
`httpAdapter` or `app.get(` in a `main.ts` is the check when one is added.

## How the callers are enumerated (text, path-level)

Every tracked, non-test file of `frontend/src`, `frontend/static`, `frontend/src-tauri` (Kotlin, Swift,
Rust), `apps`, `libs`, `tools`, `scripts`, `infrastructure` (nginx and Dockerfiles included) and the
workflows and CI scripts is read for path candidates. A parameter on either side (`${id}`, `$id`,
`:id`) is a wildcard. A candidate covers a route when:

1. it starts with `/api/` and equals the route (`` `${coreUrl()}/api/users/${id}/admin` ``);
2. it follows an interpolation and equals the END of the route (`` `${base}/suspension` ``), starting on
   a literal word of the route;
3. it is a relative path of two segments or more handed to a helper (`call('tracks/close')`), or a
   service-to-service helper's argument (`deliveryUrl('internal/push/notify')`);
4. it joins a literal base and a literal tail of the SAME file (`${origin}/api/vss` with `json('dispositifs')`,
   or `${base}${path}` with a `/${id}/parts/${n}` tail).

Comment lines and nginx `location` lines are not callers (a `location` declares a route at the edge).
Libraries and tools read only rule 1 and service helpers: a shell script's `${DIR}/scripts/x` is not an
HTTP path.

### What the scan cannot see (and so what a green gate does not prove)

- **Method.** Matching is by path. `GET /x` called and `PUT /x` never called look the same. The
  routes of one path share a verdict.
- **Joined across files.** A base in one file and a tail in another is not paired (rule 4 is per
  file); six routes are declared `built-indirectly` with a named piece of `evidence` for that reason.
- **Loose on purpose in one direction.** Rules 2 to 4 can call a route "called" because of a
  coincidence of words, never the other way round except for concatenation. So a green run is a
  floor, not a proof, and every ORPHAN is read by hand before it is believed: the 17 the scan reported on its first run
  were each checked against `git log -S` and the code.
- **Callers outside this repository.** MiGallery, Sky, Le Cercle and Portail-etu call some routes;
  their repositories are not scanned, so those routes are exceptions of category `public-api` that name
  the caller repository.

## The exceptions (decided)

Category is one of `external-callback`, `internal-service`, `operations-tool`, `legacy-shim` (carries
its removal condition from [legacy compatibility](legacy-compatibility.md)), `public-api` (carries
`callerRepo`), `edge-alias`, `built-indirectly` (carries `evidence`). The list is
`.github/scripts/lib/route-callers-exceptions.mjs`.

| Route                                                                                                     | Category                                           | Why                                                                                                                      |
| --------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/auth/handoff/jwks`                                                                              | public-api: MiGallery, Sky, Le Cercle, Portail-etu | the public keys a sibling site verifies a sign-in handoff with                                                           |
| `GET /api/public/cotisant-status`                                                                         | public-api: Le Cercle                              | the inbound cotisant-status check, key gated                                                                             |
| `GET /api/public/carte`                                                                                   | public-api: Portail-etu                            | the showcase reads the published map; the no-space branch is a legacy entry                                              |
| `POST /api/external/gallery/notices`                                                                      | external-callback                                  | MiGallery announces new photos                                                                                           |
| `POST /api/internal/media/classify-unclassified`                                                          | operations-tool                                    | the one-off classification pass of the media-reclaim runbook                                                             |
| `GET /ws` (call-service)                                                                                  | edge-alias                                         | the client opens `/api/call`, the edge location rewrites it                                                              |
| `POST /api/associations/calendar/feed-signature`                                                          | legacy-shim                                        | older store builds sign subscription URLs; condition: under 10 pair links over 7 days and the floor at the token release |
| `PUT /api/associations/read-grants/comments`                                                              | legacy-shim                                        | a no-op `204` for admin sheets before 2026-12-23; goes with `withheld-client-branches-removal`                           |
| `PUT /api/media/upload/session/:id/parts/:index`, `POST .../:id/complete`                                 | built-indirectly                                   | the resumable upload joins its base (`media.ts`) and these paths (`resumableUpload.ts`) in two files                     |
| `DELETE` and `POST .../cancel` of `/api/internal/mls/distribution-groups/:scope/:scopeId/members/:userId` | internal-service                                   | social-service reaches them through `callDelivery`; the two-part scope is one interpolation                              |
| `POST /api/internal/forms/submissions/:submissionId/provider-confirm`, `.../cancel-pending`               | internal-service                                   | core-service picks the last segment as the `suffix` of `internalSubmissionUrl`                                           |

## Orphans to decide (owner, 2026-12-23)

Listed so the gate lands green, NOT decided: each is a route nobody calls and nobody has said may stay.
They are `ORPHANS_TO_DECIDE` in the same file, and the backlog entry
[route-callers-orphans](backlog.d/route-callers-orphans.md) empties the list. **Never add a new one:**
a new route needs its caller, or an exception with a reason, in the pull request that adds it.

| Route                                 | Service       | What was found                                                                                                                                                                             | Recommendation                                                                                                             |
| ------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `PUT /api/calls/sfu/tracks/close`     | chat-delivery | proxies Cloudflare `tracks/close` for the caller's own session; the client proxy `callCloudflareApi.ts` has session, tracks and renegotiate only, since the leg landed (#4598, 2026-12-08) | remove, or wire the leg to close a track when a camera or microphone goes off mid-call                                     |
| `GET /api/associations/me/push-mutes` | social        | last caller left with the bell control (#3156, 2026-11-08); a legacy entry with no date; the floor is `1.12.0`, past the first stable with the bell                                        | remove now, with the `:id/push-mute` routes if they too have no caller, and plan the held drop of `association_push_mutes` |
| `GET /api/posts/me/suggested-posts`   | social        | the client-placed suggested posts of Mon espace; last caller removed 2026-11-10 (#3299); the legacy entry asks a floor of `1.6.9`, the floor is `1.12.0`                                   | remove now, with `PostsService.listSuggestedPosts` and its specs                                                           |

Two routes the owner named do not appear because the code is already as he wants it:

- `PUT /api/associations/:id/lydia-business-key` is **not served** on `main`: the paste routes left with
  #4256, and the Lydia admin-token chantier adds its own route and its own caller. Its entry belongs
  to that pull request, which the gate will hold to a caller.
- `PUT /api/associations/read-grants/comments` is a declared legacy shim, not an orphan.

## Adding a route

Give it its caller in the same pull request (a screen, a service, a tool). If its caller lives in
another repository or at the edge, add an exception with the category that says so and one line of
reason. A legacy shim carries the removal condition from
[legacy compatibility](legacy-compatibility.md). Reading this page is not a substitute for running
`bun .github/scripts/tests/route-callers.test.mjs`: it names the route that failed.
