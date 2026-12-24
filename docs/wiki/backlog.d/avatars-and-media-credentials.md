## P2 - Avatars: signed URLs and one MiGallery key per purpose

target: 1.12.3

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

The URL carries the viewer's token, so each viewer's first load of each face each day misses the edge AND the browser cache (a full `200` where a `304` answered before). The community-open budget is already over on every row ([community-open-budget](../frontend/community-open-budget.md)). The token is a pure function of (session, UTC day) and `userAvatarCache.ts` keys blobs by user id, so it is once per face per day and per new session. **Owed before phase 2:** the AV reading, the Mi 9T community open with cold avatars, on a bench account given a photo (the bench accounts carry none; [device-verification](../device-verification.md)). If it breaks the 200 ms budget the answer is a cache key the edge can share, never a Cache Rule that ignores `t` (it would hand a cached photo to a request core would refuse), and never a weaker token.

#### The cold start: no token until the first refresh

The token lives in memory, so between a cold start and the first sign-in or refresh answer (and for a session whose token is older than yesterday), `avatarUrl` builds unsigned URLs. **Phase 2 would draw initials for exactly that window**: before the cut, either the faces wait for the first refresh answer or the token survives the cold start like the refresh credential. Decide, and measure the window (`access=unsigned origin=native` lines of builds above the floor are this gap).

#### The edge: the trade-off phase 2 must choose

`canari.emse.fr` has no CDN. `canari-emse.fr` (behind Cloudflare) caches per full URL, query included, so a refused or forged token is never served a viewer's cached photo (safe). But an entry stored for a valid URL is served until its TTL without asking core whether the session is live: ending a session stops its avatar URLs at the origin at once and at the edge only after the TTL. Phase 2 must accept that window and write its length down (read from the Cache Rule), or take this path out of the rule ([core-service](../services/core-service-avatars.md#the-proxy)).

### P2 - Canari uses one MiGallery key per purpose

`MIGALLERY_API_KEY` was read by core-service (avatar proxy) and chat-delivery (album previews), so narrowing it for one purpose broke the other (2026-12-06: every avatar fetch got a 403 for 18 minutes). The code shipped: each service reads its own variable (`MIGALLERY_AVATAR_API_KEY`, `MIGALLERY_PREVIEW_API_KEY`) and falls back to the shared key with a boot WARN ([legacy-compatibility](../legacy-compatibility.md#the-shared-migallery-key-2026-12-06)).

**Left:** once the two keys exist in MiGallery and the secrets are set (order in `infrastructure/MIGRATION.md`), the lead removes the fallback, so a service that cannot find its own key says so at boot, and deletes this entry. **Proven by** a boot spec per service and one production reading: avatars and album previews both answer after the split, and revoking one key leaves the other purpose working.
