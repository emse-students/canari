## P2 - Avatars: signed URLs and one MiGallery key per purpose

target: 1.12.5

### P2 - signed avatar URLs, phase 2: refuse an avatar request that carries no token, once the measurement says the old builds are gone

Phase 1 shipped (`v1.6.3`, [sessions](../sessions.md#the-avatar-token)): every client builds avatar URLs through `avatarUrl(userId)` (`?t=`), core-service verifies, and a request with NO token is still answered, logged as `[AVATAR] outcome=... access=unsigned via=<nginx|direct> origin=<native|web|none>`.

**Phase 2 is one change in `apps/core-service/src/users/avatar-access.ts`**: `unsigned` becomes a `refused` reason (bodyless `403`, `no-store`), the `via=`/`origin=` tail goes, and the tests that pin the phase-1 acceptance become refusals. No clock decides it: the measurement below does.

#### The measurement that lifts the gate (owner, 2026-11-03)

Ship only when, for 7 CONSECUTIVE UTC days, fewer than 1 % of avatar requests arrive unsigned (`access=unsigned via=nginx` over all `[AVATAR]` requests); a day at or above 1 % restarts the count.

**How it is read (2026-12-23).** The container log resets at every deploy, so seven days could not be read from it. Each core-service process now adds its per-UTC-day count by class (access, and via/origin for the unsigned ones) to `avatar_access_daily` (migration 052) every minute and at shutdown, and `tools/read-only-sql/avatar-unsigned-streak.sql` prints the last 14 days, the ratio, the streak of completed days under 1 % (gate open at 7) and flags a `via=direct` day. A day with no row is NO DATA and breaks the streak; a crash loses at most one minute of one replica ([sessions](../sessions.md#the-avatar-token)). The table is empty before the deploy of 052: the streak starts there.

- Readings: 2026-11-13, about 0.19 % over 24 h (log). 2026-12-23, partial, from the log after the latest restart: 0 unsigned of 716 `[AVATAR]` lines over 4 h. Read it against store adoption of the floor (`bun tools/play-vitals/vitals.mjs`, App Store Connect) to say who the residue is.

- `origin=web` after the deploy is a page building the URL by hand (a defect, `avatarUrl.test.ts` should catch it), not an old build.
- **`access=unsigned via=direct` must be ZERO**: a service calling core without `x-internal-secret`, which no client upgrade fixes (the roster relay sends it; `public.controller.spec.ts`).
- The count only sees what reaches core: on the apps domain Cloudflare answers a cached entry without asking the origin, so it under-counts there; read it as a floor.

#### The cold-avatar cost

The URL carries the viewer's token, so each viewer's first load of each face each day misses the edge AND the browser cache (a full `200` where a `304` answered before). The community-open budget is already over on every row ([community-open-budget](../frontend/community-open-budget.md)). The token is a pure function of (session, UTC day) and `userAvatarCache.ts` keys blobs by user id, so it is once per face per day and per new session. **Before phase 2, the lead takes the AV reading (a procedure, not a `Reading owed - ` entry, which would gate a stable):** on the Mi 9T, give a bench account a photo in MiGallery, sign in, force-stop the app (cold avatars), open the largest community and read the open time in the app's own timing line against the 200 ms budget; repeat once warm for the reference ([device-verification](../device-verification.md)). If it breaks the 200 ms budget the answer is a cache key the edge can share, never a Cache Rule that ignores `t` (it would hand a cached photo to a request core would refuse), and never a weaker token.

#### The cold start: no token until the first refresh

The token lives in memory, so between a cold start and the first sign-in or refresh answer (and for a session whose token is older than yesterday), `avatarUrl` builds unsigned URLs. **Phase 2 would draw initials for exactly that window.**

**Decided (2026-12-24, reversible, recommended option): the faces wait for the first refresh answer; the token is NEVER persisted** (a stored token would be a second credential at rest for a proof the refresh already re-issues). The phase-2 pull request owes this client half: a `403` on a request built with no token is not an answer about the face, so `loadAvatar` (`userAvatarCache.ts`) retries it ONCE, on the event that adopts a token (`setAvatarToken` with a value), never on a clock; a session that never adopts one keeps the initials and asks nobody. Its test: a load answered `403` while unsigned resolves to the photo after the adoption, and a signed `403` is not retried (that one is a refused token, still warned). Not built before the cut because, in phase 1, an unsigned request is answered and the retry could never fire (a branch that cannot run cannot be tested honestly).

**Measuring the window (read-only, the lead, no new code):** in the `avatar-unsigned-streak.sql` output, the `nginx_native` column of the days AFTER the store floor is the cold-start gap plus the old builds; subtract the old builds with `bun tools/play-vitals/vitals.mjs` (share of installs below the floor). What is left is the window. If it stays above 1 % of requests once the floor is served by both stores, phase 2 must ship WITH the retry above, never without.

#### The edge: the trade-off phase 2 must choose

`canari.emse.fr` has no CDN. `canari-emse.fr` (behind Cloudflare) caches per full URL, query included, so a refused or forged token is never served a viewer's cached photo (safe). But an entry stored for a valid URL is served until its TTL without asking core whether the session is live: ending a session stops its avatar URLs at the origin at once and at the edge only after the TTL. Phase 2 must accept that window and write its length down (read from the Cache Rule), or take this path out of the rule ([core-service](../services/core-service-avatars.md#the-proxy)).

### P2 - Canari uses one MiGallery key per purpose: what is left is the lead's (decided 2026-12-28)

The code is DONE and wired (core-service reads `MIGALLERY_AVATAR_API_KEY`, chat-delivery `MIGALLERY_PREVIEW_API_KEY`; both compose files, `.env.example`, `env-manifest.tsv`, `serve-prod.yml`, `serve-dev.yml` and `infrastructure/MIGRATION.md` name them). Each service still accepts the old shared `MIGALLERY_API_KEY` while its own key is unset, with a boot WARN `using the shared legacy MIGALLERY_API_KEY` ([legacy-compatibility](../legacy-compatibility.md#the-shared-migallery-key-2026-12-06)). The history: on 2026-12-06 narrowing the shared key for one purpose broke the other (avatars answered 403 for 18 minutes). Owner decision, 2026-12-28: one key per purpose, the lead creates and stores them.

**Left, in this order (never reorder: removing the fallback before step 4 repeats the outage):**

1. Create the keys in MiGallery `/admin/api-keys` (v2.34.0 or later): one scoped `avatars`, one scoped `preview`.
2. Store them as GitHub secrets: `MIGALLERY_AVATAR_API_KEY` and `MIGALLERY_PREVIEW_API_KEY` (production), `DEV_MIGALLERY_AVATAR_API_KEY` (dev has no MiGallery, so no preview key).
3. Deploy (a pre-release for dev, a stable for production), then READ the boot logs of core-service and chat-delivery: no `using the shared legacy MIGALLERY_API_KEY` line may appear in either. Then check one avatar and one album card answer.
4. Prove the split: revoke ONE key (the preview key first), check the other purpose still answers, then restore it.
5. ONE pull request removes the fallbacks in `avatar.service.ts` and `url-guard.ts` (a service without its own key says so at boot and serves none, as it already does when both are unset), the `MIGALLERY_API_KEY` lines of both compose files, `.env.example`, `env-manifest.tsv`, the two workflows, `env-from-prod.sh` and the `compose-wiring.test.sh` list, turns the legacy-compatibility section into history, and adds a boot spec per service.
6. Only then delete the old `MIGALLERY_API_KEY` in MiGallery and the GitHub secrets `MIGALLERY_API_KEY` and `DEV_MIGALLERY_API_KEY`. Delete this part of the entry.
