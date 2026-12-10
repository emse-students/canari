## Reading owed - media-service and call-service no longer have a gap on each release (built 2026-12-07)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Both services are `canari.deploy.replace: overlap` now (call-service since 2026-12-02, media-service
since slice 5 of [the Postgres move](../services/media-service.md#slice-5-the-flip-built-2026-12-07)):
the new container serves beside the old one and the old one is drained, so an upload or a call started
during a deploy no longer fails. The history of the five slices is on that wiki page; what is left is
reading it on dev, on the first alpha carrying slice 5:

0. The first deploy over the pre-Postgres build logs `the running replica was deployed exclusive ... stopped, then started`, and the index is intact after it (a media uploaded just before it still serves).
1. The deploy's resolver report no longer names `gap - media-service x2 "Host not found"`.
2. The old media-service replica logs its `Draining` / `Drained` lines, and a resumable upload and a
   live segment sent across the deploy both complete (no `[SESSIONS]` or `[LIVE_STORE]` ERROR).
3. `http://mesh:3011` answers from a core-service container (the callers moved off Docker DNS), and the
   frontend's media routes (`/api/media`, the live segments) answer through the rotation.
4. The boot logs `loaded from Postgres` with the legacy file read-only: no write to
   `media_metadata.json`, no `[INDEX]` ERROR. A stable's first production boot still imports the
   pre-Postgres file once.
5. Still owed from the earlier slices: the CanaReels chat-reel path and parts sent across a deploy
   (slice 3), `garage-live` healthy and `live/` absent from the main Garage (slice 4).

The cleanup that follows once the stable has run on every estate is
[its own entry](p3-media-service-drops-its-legacy-index-import-and-the-orphan-volumes.md).
