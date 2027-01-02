# core-service: avatars

## Purpose

Core serves a member's photo by proxying MiGallery (the photo service of the same school ecosystem),
tells a client which faces exist, and stores one fact of its own: a member's "no photo" choice. It never
lists or names a member's photos. The service overview is [core-service](core-service.md).

## Where it lives

| What | Where |
| --- | --- |
| Proxy, outcomes, in-process cache, upstream health | `apps/core-service/src/users/avatar.service.ts`, `avatar.cache.ts`, `upstream-health.ts` |
| Who may ask (avatar token or internal secret) | `users/avatar-access.ts`, `auth/avatar-token.ts` |
| Routes `GET /api/users/:id/avatar`, `GET /api/users/avatar-presence` | `users/users.controller.ts` |
| "No photo" choice | `users/avatar-choice.controller.ts`, `avatar-choice.store.ts`, table `avatar_choices` (migration 044), erased with the account (`account-erasure/erasure-policy.ts`) |
| Dev-only explicit avatars | `users/dev-avatar-override.ts` (`DEV_AVATAR_OVERRIDE_DIR`, `DEV_AVATAR_OVERRIDE_EXTRA`; the process refuses to boot if a directory is named on a non-dev estate) |
| Client cache | `frontend/src/lib/utils/userAvatarCache.ts`, `avatarUrl.ts`, `avatarPresence.ts` |
| Choice screen | `frontend/src/lib/components/profile/AvatarChoiceModal.svelte`, `frontend/src/lib/avatarChoice/` |

## How it works today

### The proxy

`GET /api/users/:id/avatar` asks MiGallery (`MIGALLERY_API_URL`, header `x-api-key` from
`MIGALLERY_AVATAR_API_KEY`) and answers one outcome. Only an ANSWER may be cached.

**Who may ask** is decided first (`avatar-access.ts`): a viewer whose `?t=` avatar token verifies against
a live session ([sessions](../sessions.md#the-avatar-token)), or a service proving `x-internal-secret` on
the Docker network. A wrong credential is a bodyless `403` with `Cache-Control: no-store` before any
answer about the id; a request with no token is answered (`access=unsigned`) unless `AVATAR_REFUSE_UNSIGNED=1`,
which refuses it the same way and turns every `public` below into `private` for a viewer (not for a service) ([sessions](../sessions.md#the-avatar-token));
a session store that cannot answer is a `503` `no-store`. Every response carries one `[AVATAR]` line with
`access=internal|signed|unsigned|refused` (and the refusal `reason`). An id outside `[a-zA-Z0-9_-]{1,128}`
is a `400`; an id of the review cohort is a `404` `no-store` for everybody.

| Outcome | When | Response | Cached |
| --- | --- | --- | --- |
| `image` | upstream 200 (or 304 to our conditional request) | bytes, upstream `Content-Type` and `ETag`; `Cache-Control: public, no-cache`; `304` on a matching `If-None-Match` | 1 h in process, then revalidated by `If-None-Match` (not re-downloaded) |
| `absent` | upstream 404, or the member chose no photo | `404`, no body, `public, max-age=600` | 10 min in process and in the browser |
| `disabled` | no `MIGALLERY_AVATAR_API_KEY` (and no legacy key): this estate has no provider | `404`, no body, `public, max-age=600` | like `absent`; announced once at boot |
| `unavailable` | timeout, transport failure, upstream 5xx or 429, our key refused, the choice unreadable, or the gallery known down | `502`, no body, `no-store` | never, at any layer |

- The cache holds at most 500 entries; an entry with no validator is not kept stale.
- The upstream budget is 4000 ms; redirects are not followed.
- **The gallery is not asked by every face during an outage** (`UpstreamHealth`): one probe goes out,
  spaced by a count of skipped requests, the rest answer `unavailable` without asking; the log has one
  `DOWN` line and one return line, and each spared request is logged by the controller as `known-down`.
- **An upstream 401/403 is `unavailable`**, logged at `error` once per occurrence because a human must
  rotate a key; a transient failure is a `warn`.
- **The browser and the edge revalidate** (`no-cache` plus the upstream's asset-keyed ETag), so a changed
  photo shows on the next render. `chat-delivery` re-exposes the image at `/api/mls/push/avatar/:id` for
  native notification readers, which keep a 24 h disk copy.

### Which faces exist

`GET /api/users/avatar-presence?ids=a,b,c` (`NginxAuthGuard`) answers `{ withPhoto: string[] | null }`
from MiGallery's `GET /api/users/avatar-presence`. At most 100 ids (a refusal, never a truncation), each
matching the avatar id shape. No key configured answers an empty list; a gallery that cannot say
(unreachable, key refused, a build without the route) answers `null`, logged at warn; ids whose choice is
"none" are dropped; an unreadable choice table answers `null`. The client (`avatarPresence.ts`) asks once
per turn of the event loop for every face it has not seen and `userAvatarCache.ts` requests only a face

### The version in the address (2026-12-17)

The presence answer also carries `versions: { id: v }`: MiGallery states, per face, 16 hex of a SHA-256 over the CROP key
its avatar ETag is keyed on (asset, face index and stored box, so a re-detected face is a new image; hashed, so the asset
id never leaves it). Core forwards it beside `withPhoto`, dropping any version that is not 16 hex or whose id has no photo,
and the client puts it in the address as `?v=`. Core serves a versioned address `private, max-age=31536000, immutable`
(in practice no revalidation within a day: the daily token is part of the address) ONLY after proving the body IS that
version (the body's own ETag hashed the same way). On a mismatch it drops its held copy (an hour old at most), asks
MiGallery once more, and if the body still differs answers `public, no-cache` like an unversioned address and says so at
warn (`[AVATAR_VERSION]`). Only a well-formed `v` counts: any other `?v=` is an unversioned request and never drops the copy.

- Never an old photo for ever: the client forgets a face's version with its bytes (idle past `AVATAR_WARM_MS`), so the next
  mount asks presence again (one batched request replacing one 304 per face); a changed photo is a new address, a removed
  one is absent from presence and never requested. No request is added.
- The avatar token stays in the address: an `<img>` or a cross-origin native `fetch` cannot carry a header, and a cookie
  would be ambient where the token proves THIS session; the browser cache is per UTC day, a version spares the revalidation
  within it.
- Deploy order is free: an old client ignores `versions`, a new client with an old core or gallery gets none and revalidates.
- Pinned by `avatar-version.spec.ts` (core), `avatarVersioning.test.ts`, `avatarUrl.test.ts` (client) and
  `tests/avatar-presence.test.ts` (MiGallery, same hash vector).
that is not known absent.

### The avatar choice

A member's photo is chosen at MiGallery with MiGallery's own picker ("Choisir sur MiGallery", opened by
`openProfilePhotoPage`); Canari adds one word, "Aucune photo".

- **Canari stores only "none".** `avatar_choices(userId, mode, updatedAt)` with `mode IN ('none')`: a row
  means none; no row means MiGallery's own choice or automatic pick is served. No photo id, crop or image.
- **"None" is read before any cache and before any ask**, so MiGallery's automatic pick never returns for
  that member. A choice that cannot be read answers `502`, never the gallery's photo.
- **Routes** (`avatar-choice.controller.ts`, behind the nginx guard, all `me/...`, none takes a member
  id): `GET /api/users/me/avatar-choice` (`{ mode: 'none' | 'auto' }`), `PUT` (none), `DELETE` (back to
  auto), `POST /api/users/me/avatar-refresh` (`204`, drops the caller's cached entry; the client calls it
  once when the member returns from MiGallery, via `watchReturnFromGallery`, and redraws with `fetch(...,
  { cache: 'reload' })`). `avatar-refresh` has no throttle because it only drops the caller's own entry.
- **The nudge** is the `prompt-profile-photo` help ([guided-help](../frontend/guided-help.md)): shown to an
  account whose avatar is initials, never again once seen, never when a photo exists, never to a member
  who chose "Aucune photo".
- The register ([C1](../compliance/register-of-processing.md#2-canari)) states the one stored fact.

### The client cache

`userAvatarCache.ts` is keyed by USER ID, never by URL (the URL carries the viewer's avatar token, which
rotates daily and at every sign-in). It answers a kind: `blob` (bytes held locally), `direct` (nothing
cached, let the element fetch it, which keeps native clients working where `fetch` can be refused) or
`none` (the server answered and there is nothing to draw).

- A blob is held only for the mounts displaying that face, then kept `AVATAR_WARM_MS` (3 min) under a
  300-entry cap; in-flight loads are coalesced. Cache Storage is not used (the retired bucket is deleted at
  start by `purgeRetiredAvatarCache`).
- A 404 is remembered per user id until the page ends or the signed-in reader changes (no timer).
- A 5xx is remembered per user for the life of the outage (`unavailableUsers`), ended by an event: any
  avatar the source answered with 200 or 404, the browser's `online`, the app returning to the
  foreground, a navigation boundary, or the reader changing. One `warn` per outage.
- A 403 is not remembered (the next load carries the next token) and is warned.

## Rules in force

- **Only an answer is cached; `unavailable` is never disguised as a 404** because a 404 says "no photo",
  which we do not know, and a cached lie outlives the outage.
- **An upstream 401/403 never reaches the browser as a 401** because this service's credentials are not
  the user's, and a 401 crossing that boundary becomes a logout.
- **No response has a body except the image** because a JSON body on an `<img>` request produces three
  console lines per miss (404, `ERR_BLOCKED_BY_ORB`, `ERR_ABORTED`).
- **A wrong credential is refused before any answer about the id** because a refusal must never say
  whether there is a photo.
- **A key naming a content may be cached for ever; a key naming an identity may not** because this URL
  names a person whose photo MiGallery may change.
- **The conditional request carries the upstream ETag whole** (weak marker and quotes included) because
  re-deriving an opaque validator is how it stops matching; `validateStatus` accepts a 304 only while a
  conditional request is in flight.
- **One MiGallery key per purpose**: avatars read `MIGALLERY_AVATAR_API_KEY`, chat-delivery reads
  `MIGALLERY_PREVIEW_API_KEY`, because narrowing a shared key broke the other purpose. While the avatar
  variable is unset the legacy `MIGALLERY_API_KEY` is used with a boot warning; never narrow a key before
  the service holding it reads its own variable ([legacy-compatibility](../legacy-compatibility.md)).
- **Canari holds no capability to list a member's photos** (charter principle 1, [principes](../../principes.md))
  because with a server key that could change the id it would be new biometric reach; no route names a
  photo, a crop or another member, and a spec fails if one does.
- **"Aucune photo" is not memoised by time** because a clock would decide whether a member's "none" holds;
  the cost is one primary-key read per request.
- **The presence list is not part of `users/batch`** because names would wait on MiGallery's health.
- **Batching the images into one answer is refused** because twenty stable URLs are twenty cache entries
  every render hits, where one JSON answer is one entry keyed on ids no two renders share.
- **The face cache is keyed by user id and holds no clock-based absence** because a clock deciding
  whether to send traffic means a wrong clock sends more.

## How to verify

- `cd apps/core-service && bun run test avatar` (`avatar.service.spec.ts`, `avatar.cache.spec.ts`,
  `avatar-access.spec.ts`, `avatar-choice.spec.ts`, `avatar-presence.spec.ts`, `avatar-outage.spec.ts`,
  `users.avatar-log.spec.ts` for headers, 304 and log lines).
- `cd frontend && bun run test userAvatarCache avatarPresence avatarUrl`.
- Logs: one `[AVATAR]` line per request; `Avatar gallery ... is DOWN` and `is back`;
  `MiGallery refused our API key` at error.

## See also

- [core-service](core-service.md), [sessions: the avatar token](../sessions.md#the-avatar-token), [chat-delivery](chat-delivery.md) (the native avatar route and preview key), [profiles-and-access](../profiles-and-access.md)
