# CanaReels - the server half

## Purpose

A reel is a post of `kind = 'reel'`: same table, feed, reactions, comments, reports and moderation,
plus a duration, an expiry and a worker that deletes the whole thing when the expiry passes. This page
is the contract the camera tab, the full-screen viewer and the on-device compression are built
against ([client half](../frontend/modules/reels.md)). The server transcodes nothing and makes no
thumbnail: the phone compresses and the server stores the bytes.

## Where it lives

| What | Where |
| --- | --- |
| Constants and the rule | `apps/social-service/src/posts/reel.constants.ts`, `posts/reel-rules.ts` (`assertCreateKindShape`, `assertReelEditShape`) |
| Full-screen list clause | `posts/full-screen-post-sql.ts` (`FULL_SCREEN_POST_SQL`) |
| Worker | `posts/reel-retention.scheduler.ts` (`ReelRetentionScheduler`) |
| Blob class and claim | media-service `media/media.controller.ts` (`internal/reel-claim`, `internal/reel-purge`), social `internal/media-retention-class.ts` |
| Columns | `posts.kind`, `posts."durationMs"`, `posts."expiresAt"` (migration 069), CHECK `posts_kind_shape` |
| Client rule | `frontend/src/lib/reels/reelRule.ts` |

## How it works today

### The numbers, and where each is the one copy

| Number | Value | Lives in | Clients read it from |
| --- | --- | --- | --- |
| Longest reel | 90 000 ms | `REEL_MAX_DURATION_MS` | `GET /api/posts/reel-limits` |
| Longest VERTICAL reel | 180 000 ms | `REEL_VERTICAL_MAX_DURATION_MS` | same (`maxVerticalDurationMs`) |
| Widest reel | `width / height <= 0.8` (4:5) | `REEL_MAX_ASPECT_RATIO` | same (`maxAspectRatio`) |
| Longest reel sent in a chat | 60 000 ms | `CHAT_REEL_MAX_DURATION_MS` | same (`chatMaxDurationMs`) |
| Conversations one send may reach | 15 | `CHAT_REEL_MAX_TARGETS` | same (`chatReelMaxTargets`) |
| Kept for | 365 days by default | platform setting `platform_config.retention_reel_days` ([retention-settings](../retention-settings.md)), read at each publication and stamped into `expiresAt`; `REEL_RETENTION_DAYS` is the default | same (`retentionDays`) and every row's `expiresAt` |
| "About to expire" window | 7 days | `REEL_EXPIRY_WARNING_DAYS` | same |
| Blob ceiling | the platform setting `media_max_mb` | media-service | `GET /api/media/limits` |

A client carries no copy of these: an installed app keeps what it was built with, so the camera asks
the server before it arms its ring timer. `GET /api/posts/reel-limits` (JWT) serves
`{ rule: "vertical-or-short", maxDurationMs, maxVerticalDurationMs, chatMaxDurationMs,
chatReelMaxTargets, maxAspectRatio, retentionDays, warningWindowDays }`.

### The rule: what is a CanaReel

A video is a CanaReel when it is **VERTICAL OR 90 s or shorter**: a vertical one up to 3 minutes, any
frame up to 90 s, filmed or picked from the gallery. Only a long landscape or square video, or a
vertical one past 3 minutes, stays an ordinary post video.

- "Vertical" is defined once: `isReelFrame` (`width / height <= REEL_MAX_ASPECT_RATIO`) on the PREPARED
  file's frame (the client bakes the container rotation into the frames). 4:5 is Instagram's tallest
  feed format: it keeps 9:16 and the iOS camera's 3:4 in and a near-square crop out.
- **The door**: `assertCreateKindShape` / `isReelVideo` accept a declared reel whose declared frame is
  vertical and length is 1 ms to `REEL_VERTICAL_MAX_DURATION_MS`, or whatever its frame when its length
  is 1 ms to `REEL_MAX_DURATION_MS`. The client declares kind, duration and frame; the server cannot
  see inside the ciphertext. It does NOT refuse a `kind: 'post'` carrying one vertical short video.
- **Version skew**: a client applies the OR only when it reads `rule: 'vertical-or-short'`
  (`reelRuleOf`); a client or an estate without it keeps the narrower rule (vertical AND 90 s), whose
  reels the door still accepts.
- The client applies it at the publish queue (`reelDeclarationFor`), the composer notice
  (`reelRuleNotice`) and the gallery pick (`reelPickRefusal`). The camera's own cap stays 90 s. A post
  carrying a poll, an attached form, a linked event, a schedule or a second attachment stays a post.
- Migration 176 (held) converted every published single-video post into a reel expiring one year
  after publication; a converted reel has no `durationMs` (`posts_kind_shape` allows exactly that).

### Publishing: `POST /api/posts` with `kind: "reel"`

The ordinary create request plus `durationMs`. Any member may publish; the mute check, the
`POST_AS_ASSO` rule and `anonymous` behave as for a post. The client first uploads the blob with
`retentionClass: 'reel'`; social-service then claims it for the author (below). Refusals are `400`:

| Condition | Because |
| --- | --- |
| `durationMs` missing, not an integer, `< 1`, or beyond `REEL_VERTICAL_MAX_DURATION_MS` | the door |
| the declared frame and length outside the rule (a missing `width`/`height` counts as not vertical, so the 90 s cap applies) | the door |
| `durationMs` on a post that is not a reel | one fact, not two |
| `media` is not exactly ONE `type: "video"` entry with a `video/*` MIME | a reel is one video |
| `polls`, `forms`, `attachedFormId`, `linkedCalendarEventId` or `scheduledAt` present | none has a meaning on a reel that expires |
| the blob is not the author's, does not exist, or is deleted | the claim failed |

`markdown` may be empty for a reel. An unreachable media service is `503`, never a reel stored without
its blob. The answer carries `kind`, `durationMs`, `expiresAt` (`createdAt` + the retention setting,
fixed at creation). `PATCH /api/posts/:id` on a reel changes only the caption (and the reach and
students-only switch); a payload naming `media`, `images`, `polls`, `attachedFormId`,
`linkedCalendarEventId` or `scheduledAt` is `400`. `DELETE` also deletes the blob at once.

### Reading

Every post row carries `kind` (`post`|`reel`), `durationMs` (null for a post) and `expiresAt`.
`GET /api/posts?feed=` takes `all`, `followed`, `foryou`, `custom`, `associations` or `reels`
(`LIST_POST_FEEDS`, `posts/list-feed.ts`); `feed=reels` is the CanaReels viewer's list (every reel the
reader may see, `kind` forced to `reel`), and an installed client's `kind=reel` on `all` is read as it
(`resolveListFeed`, logged `[LEGACY]`). `kind=reel|post` is optional on the others; absent means both.
The viewer list is newest first by `publishedAt` (a pin is a feed concept), or ranked with `ranked=true`
(`for-you-feed.ts`, pages sliced by `asOf` and `cursor`); `withReplays` adds live replays for a client
that can draw them. Every `listPosts` and `searchPosts` order ends in `posts.id DESC` so offset pages
neither repeat nor skip.

`multiMedia=true` (with `kind=reel`) adds the full-screen posts, by `FULL_SCREEN_POST_SQL`: 1 to 10
attachments in all (`CAROUSEL_MAX_MEDIA`, files counted), AT LEAST ONE a picture or a video (by `type`,
or by `image/`/`video/` MIME for a legacy row), no poll, form, attached form or linked event; a link in
the text is allowed. **Files and audio among the attachments are drawn as chips under the caption (owner,
2026-12-30, "Medias en plein ecran, fichiers en pastilles", charter principle 7: the essential is never
lost): a video plus an HTML file is a CanaReel.** The page shows only the pictures and videos
(`fullScreenMediaListOf`, in the post's order, a carousel when there are several) and
`ReelFileChips` draws one `PostMedia` row per file (`fullScreenFilesOf`), the card zone's own, so a tap
opens it as on the card, encrypted media included; an audio is a chip too, as on the card. A viewer opened FROM A CARD (`viewerPostOf`) shows the same chips while the card under it shows the same files: kept on purpose (nothing hidden, one rule). The chip box scrolls itself past 30% of the screen and is outside the viewer's gestures (`data-reel-file-chips`, `NOT_A_GESTURE`, and the up/down keys); the chips of a neighbour slide are `deferred`. An item with neither `type` nor `mimeType` is read as a file. The client
predicate `reels/fullScreenPost.ts` mirrors the SQL; both are pinned by
`full-screen-post-sql.integration.spec.ts` and `fullScreenPost.test.ts`. A JSON
`null` or scalar column counts as empty through a `CASE` on `jsonb_typeof`. The older switches
(`singlePhotos`, `singleMedia`, `withLinks`) are no longer DTO fields. A video post never expires: only
`reel` and `replay` rows have `expiresAt`.

**An expired reel is never served**, whether the worker reached it or not (`GET /api/posts/:id`
answers `404`), so the client needs no clock. An older client renders a reel as a post with a video.

`GET /api/posts/my-reels` (the author's own live reels with `expiringSoon`) was removed 2026-12-23: its
last client caller went on 2026-10-09 (every reel is saved from the ref the viewer's player holds).

Reports and moderation are unchanged (`POST /api/moderation/reports`, `contentType: "post"`). A hidden
reel still expires and is purged with its row.

### What the server can and cannot verify

`durationMs` is declared and enforced as a declaration: the video is AES-GCM ciphertext, so a modified
client can declare 10 s over a longer video. What the server bounds for real: the blob size ceiling,
the author's ownership of the blob, one video by declared type and MIME, and the expiry on its own
clock. The real bound is storage, not time. Re-encoding server-side is refused (it would cost CPU).

### The retention class `reel` and the claim

media-service has the class `reel`: the idle sweep keeps it (the sweep is an allowlist of
`ephemeral`), account deletion takes it, and `ReelRetentionScheduler` reaps it. `getStorageStats`
reports `reelCount` / `reelBytes`. Two internal routes (`X-Internal-Secret`, batches of 500):

- `POST /api/media/internal/reel-claim { mediaIds, ownerId } -> { claimed, refused }` sets the class on
  every entry that exists, is not purged, is not a public asset and whose `ownerId` equals the named
  owner. Idempotent.
- `POST /api/media/internal/reel-purge { items: [{ mediaId, ownerId }], reason }` ->
  `results[mediaId]` in `deleted | released | absent | refused | failed`. **The allowlist of this
  delete is ownership**: it touches an object only if the entry's `ownerId` equals the one named and it
  is neither a public asset nor an `association` document. `reason` is `moderation` (purges with every
  hold on it), `author` or `retention` (release the post's hold only, so a file also sent to
  conversations stays until its chat hold lapses); any other value is `400`, an absent one is the
  legacy shim ([legacy-compatibility](../legacy-compatibility.md)). `absent` and `released` are
  success, `refused` is logged at WARN and left alone, `failed` is the only outcome that keeps the row.

A comment on a reel may carry a media uploaded by the commenter under another class; the worker names
the COMMENTER as its owner, so a member citing someone else's blob id can never get it deleted.

### The worker: `ReelRetentionScheduler`

Hourly (`@Cron('23 * * * *')`). The predicate is the state; no marker of the last run.

1. Select `kind IN ('reel', 'replay') AND "expiresAt" <= NOW()` (live replays too,
   [live-replays](../live-replays.md)), oldest first, batches of 50.
2. Per reel, in its own `try`: list the blobs (the reel's media and every comment's media with the
   comment's author as owner), call `reel-purge`, and only if none came back `failed` delete the row
   and its `post_notifications`. The row delete repeats the predicate
   (`DELETE ... WHERE id = $1 AND kind IN ('reel','replay') AND "expiresAt" <= NOW()`), so a plain post
   cannot be touched by this path.
3. A failing blob keeps its own reel (logged WARN, retried next tick) and nobody else's; a crash between
   blobs and row is finished by the next tick (`absent` is success). Invalidates the feed cache once.

Observed by one `[REEL_GC]` line per run that found work and the admin storage panel's reel block
(`/admin/storage`): `live`, `expiringSoon`, `overdue`, `oldestOverdueMs`; `overdue` above zero for more
than a couple of ticks means the worker is stuck. The boot backfill that classifies feed media
`archive` (`PostMediaRetentionService`) skips reels and re-applies `reel` to every live reel's blob;
without that skip the next boot would flip every reel's blob to `archive`.

## Rules in force

- A reel's duration is a declaration the server refuses beyond the rule, never a measurement, because
  it cannot read the ciphertext.
- A destructive blob delete is allowed by ownership, never by class, because a forged `mediaId` must
  never be deletable through this feature.
- A reel row is deleted only after every blob is gone or absent, because the row is what names the blob.
- A reel's video, duration and expiry are fixed at publication; only the caption edits.
- A client reads the rule as served and falls back to the narrower rule when it is absent, because
  installed apps and estates skew.
- The migrations that convert or re-date reels are data-only and idempotent (`WHERE` is an allowlist:
  never a post, never a live replay).

## How to verify

In `apps/social-service`: `reel-rules.spec.ts`, `posts.service.reels.spec.ts`,
`reel-retention.scheduler.spec.ts`, `post-media-retention.reels.spec.ts`; with
`SOCIAL_IT_DATABASE_URL`: `reel-retention.integration.spec.ts`, `reels-list.integration.spec.ts`,
`full-screen-post-sql.integration.spec.ts`, `reels-one-year-migration.integration.spec.ts`,
`gallery-videos-become-reels-migration.integration.spec.ts`. Logs: `[REEL_GC]`.

## See also

[social-service-posts](social-service-posts.md), [media-service](media-service.md),
[reels module](../frontend/modules/reels.md), [reels in chat](../frontend/modules/reels-in-chat.md),
[retention-settings](../retention-settings.md).
