## Reading owed - media-service and call-service no longer have a gap on each release (built 2026-12-07)

target: 1.10.1
reading-bucket: C
reading-when: next-alpha
reading-fixtures: a dev redeploy (the alpha.4 cut), a seat uploading across it, `gh run` deploy log
reading-procedure: From the alpha.4 dev deploy log: media-service and call-service print "overlap", no "gap - media-service x2 Host not found", old replicas log Draining then Drained, new ones "loaded from Postgres" with no write to media_metadata.json; an in-flight upload completes with no [SESSIONS] or [LIVE_STORE] ERROR. (The alpha.3 deploy job already printed "overlap".) Take it with the ringing-call and 8 MiB entries.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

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

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. Rider of the call hand-off sitting: read it from the SAME dev redeploy (see reading-owed-a-ringing-call-is-handed-to-the-next-replica).
2. PASS: no `gap - media-service x2 "Host not found"` in the deploy report, the old media-service logs `Draining` then `Drained`, the new one logs `loaded from Postgres`, an upload in flight across the deploy completes with no `[SESSIONS]` or `[LIVE_STORE]` ERROR.
3. The chat-reel parts across a deploy and `garage-live` healthy with `live/` absent from the main Garage may be dropped to the wiki as unread if not at hand.
