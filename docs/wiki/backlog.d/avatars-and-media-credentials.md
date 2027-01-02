## P2 - Avatars: refuse unsigned avatar requests once old apps are gone, and give each MiGallery use its own key

target: 1.12.6

### P2 - signed avatar URLs, phase 2 is built behind `AVATAR_REFUSE_UNSIGNED`, off until the measurement says the old builds are gone

Phase 1 shipped (`v1.6.3`, [sessions](../sessions.md#the-avatar-token)). The refusal is BUILT and inert: the switch, what it refuses and why viewer answers turn `private` with it are in [sessions](../sessions.md#the-avatar-token). No clock decides it: the measurement below does.

**The old builds no longer hold it back: the switch may be turned on (read from the code, 2027-01-02).** The floor is `1.12.5` (`GET /api/version` on production). Every build since `v1.6.3` signs: the client's URLs all come from `avatarUrl` (`avatarUrl.test.ts` refuses another builder), and the phone notifications ask `/api/mls/push/avatar`, which core answers as a service. What a build at the floor still sends unsigned is the window where it holds no token ([cold start](#the-cold-start-no-token-until-the-first-refresh)); the avatar component retries that once. One gap is specific to `1.12.5`: its link cards are not rebuilt at token adoption, so a member card resolved inside the window keeps its initials until the app restarts. Two conditions remain before the lead flips it:

- **The estate runs a release that reads the variable.** Neither `v1.12.5` nor `v1.12.6-alpha.6` does: development needs a later pre-release, production the `1.12.6` stable.
- **The measurement below reads open.** Production counts since `v1.12.3`, so seven completed days can be read.

**Left (the lead):**

1. Read the measurement below and the AV reading ([cold-avatar cost](#the-cold-avatar-cost)).
2. Set the variable on `development`, deploy, check that a signed-in cold start draws its faces, then set it on `production` (`gh variable set AVATAR_REFUSE_UNSIGNED --env <environment> --body 1`, then a deploy). Reading: on a signed avatar URL behind `canari-emse.fr`, `cache-control` says `private` and `cf-cache-status` is never `HIT`; a `HIT` means the edge rule overrides the origin, and the avatar path must leave the rule (owner, Cloudflare dashboard). Know before flipping: these readers have NO retry on a `403` and rely on a token being held when they draw - the carte poster (`PosterCanvas.svelte`), the trombinoscope print (`trombinoscope.ts`), the mail notification icon (`mailNotify.ts`), the `Avatar.svelte` direct fallback and, on `1.12.5`, the link cards.
3. Once it has held, ONE pull request removes the switch, the `public` branch and the `via=`/`origin=` tail, and turns the phase-1 tests into refusals.

#### The measurement that lifts the gate (owner, 2026-11-03)

Ship only when, for 7 CONSECUTIVE UTC days, fewer than 1 % of avatar requests arrive unsigned (`access=unsigned via=nginx` over all `[AVATAR]` requests); a day at or above 1 % restarts the count.

**Read 2027-01-02 (the lead, `avatar-unsigned-streak.sql` on production): the gate is OPEN** - 8 consecutive days under 1 % (highest 0.838 % on 2026-12-27, 0 on 2027-01-01 and 01-02). What remains is a release that reads `AVATAR_REFUSE_UNSIGNED` (the 1.12.6 stable), then the flip.

**How it is read (2026-12-23).** The container log resets at every deploy, so seven days could not be read from it. Each core-service process now adds its per-UTC-day count by class (access, and via/origin for the unsigned ones) to `avatar_access_daily` (migration 052) every minute and at shutdown, and `tools/read-only-sql/avatar-unsigned-streak.sql` prints the last 14 days, the ratio, the streak of completed days under 1 % (gate open at 7) and flags a `via=direct` day. A day with no row is NO DATA and breaks the streak; a crash loses at most one minute of one replica ([sessions](../sessions.md#the-avatar-token)). The table is empty before the deploy of 052: the streak starts there.

- Readings: 2026-11-13, about 0.19 % over 24 h (log). 2026-12-23, partial, from the log after the latest restart: 0 unsigned of 716 `[AVATAR]` lines over 4 h. Read it against store adoption of the floor (`bun tools/play-vitals/vitals.mjs`, App Store Connect) to say who the residue is.

- `origin=web` after the deploy is a page building the URL by hand (a defect, `avatarUrl.test.ts` should catch it), not an old build.
- **`access=unsigned via=direct` must be ZERO**: a service calling core without `x-internal-secret`, which no client upgrade fixes (the roster relay sends it; `public.controller.spec.ts`).
- The count only sees what reaches core: on the apps domain Cloudflare answers a cached entry without asking the origin, so it under-counts there; read it as a floor.

#### The cold-avatar cost

The URL carries the viewer's token, so each viewer's first load of each face each day misses the edge AND the browser cache (a full `200` where a `304` answered before). The community-open budget is already over on every row ([community-open-budget](../frontend/community-open-budget.md)). The token is a pure function of (session, UTC day) and `userAvatarCache.ts` keys blobs by user id, so it is once per face per day and per new session. **Before phase 2, the lead takes the AV reading (a procedure, not a `Reading owed - ` entry, which would gate a stable):** on the Mi 9T, give a bench account a photo in MiGallery, sign in, force-stop the app (cold avatars), open the largest community and read the open time in the app's own timing line against the 200 ms budget; repeat once warm for the reference ([device-verification](../device-verification.md)). If it breaks the 200 ms budget the answer is a cache key the edge can share, never a Cache Rule that ignores `t` (it would hand a cached photo to a request core would refuse), and never a weaker token.

#### The cold start: no token until the first refresh

The token lives in memory, so between a cold start and the first sign-in or refresh answer (and for a session whose token is older than yesterday), `avatarUrl` builds unsigned URLs. **Phase 2 would draw initials for exactly that window.**

**Decided (2026-12-24, reversible, recommended option): the faces wait for the first refresh answer; the token is NEVER persisted.** The client retry is built ([sessions](../sessions.md#the-avatar-token)) and inert until the switch is on.

**Measuring the window (read-only, the lead, no new code):** in the `avatar-unsigned-streak.sql` output, the `nginx_native` column of the days AFTER the store floor is the cold-start gap plus the old builds; subtract the old builds with `bun tools/play-vitals/vitals.mjs` (share of installs below the floor). What is left is the window.

### P2 - Canari uses one MiGallery key per purpose: what is left is the lead's (decided 2026-12-28)

The code is DONE and wired (core-service reads `MIGALLERY_AVATAR_API_KEY`, chat-delivery `MIGALLERY_PREVIEW_API_KEY`; both compose files, `.env.example`, `env-manifest.tsv`, `serve-prod.yml`, `serve-dev.yml` and `infrastructure/MIGRATION.md` name them). Each service still accepts the old shared `MIGALLERY_API_KEY` while its own key is unset, with a boot WARN `using the shared legacy MIGALLERY_API_KEY` ([legacy-compatibility](../legacy-compatibility.md#the-shared-migallery-key-2026-12-06)). The history: on 2026-12-06 narrowing the shared key for one purpose broke the other (avatars answered 403 for 18 minutes). Owner decision, 2026-12-28: one key per purpose, the lead creates and stores them.

The two keys are stored as GitHub secrets (2026-12-25, with the `DEV_` avatar key), and the production deploy of `v1.12.5` wrote both non-empty.

**Left, in this order (never reorder: removing the fallback before step 2 repeats the outage):**

1. Done 2027-01-02 (the lead, read-only): no `using the shared legacy MIGALLERY_API_KEY` line in the boot logs of production core-service and chat-delivery, nor of dev core-service; production core-service served 2376 `[AVATAR]` requests in the previous 24 h, dev answered avatars with 200.
2. Prove the split: revoke ONE key in MiGallery `/admin/api-keys` (the preview key first), check the other purpose still answers, then restore it.
3. ONE pull request removes the fallbacks in `avatar.service.ts` and `url-guard.ts` (a service without its own key says so at boot and serves none, as it already does when both are unset), the `MIGALLERY_API_KEY` lines of the compose files, `.env.example`, `env-manifest.tsv`, the two workflows, `env-from-prod.sh` and the `compose-wiring.test.sh` list, turns the legacy-compatibility section into history, and adds a boot spec per service.
4. Only then delete the old `MIGALLERY_API_KEY` in MiGallery and the GitHub secrets `MIGALLERY_API_KEY` and `DEV_MIGALLERY_API_KEY`. Delete this part of the entry.
