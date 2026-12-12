## P2 - Reading owed - An upload over 8 MiB on dev crosses a release

target: 1.10.1
reading-bucket: C
reading-when: next-alpha
reading-fixtures: a dev test account, a 15-20 MB video
reading-procedure: Send a 15-20 MB video into a DM; PASS = it plays and media-service logs ONE "Chunk upload ... completed" and no "could not be" ERROR. Start a second and cancel it; PASS = ONE "Upload session ... cancelled", the admin panel's uploadStagingCount back to 0 within a minute, no "Upload staging ... not removed" WARN. Step 3 (an upload crossing a deploy restarts under a new id and completes) rides the alpha.4 deploy with the ringing-call entry.

_2026-12-12: owner rule (c) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): read on production, read-only ([production evidence](../device-readings-1-10-1-prod-evidence.md)): no `Chunk upload ... completed` line in the window (about 60 h; 0 `could not be` ERROR, 0 `not removed` WARN), the legacy chunk route was not used; the entry stays._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built 2026-12-07, slice 3b of [the media-service entry](p2-media-service-and-call-service-have-a-gap-on-each-release.md): the legacy chunk route (`upload/chunk/*`, what `encryptAndUpload` calls for every blob over 8 MiB) stages its chunks in the object store through the session rows ([design](../services/media-service.md#slice-3b-the-legacy-chunk-route-built-2026-12-07)). The specs prove two replicas, a re-sent chunk and an abandoned upload against a memory store and a stubbed object store; Garage and a real deploy are NOT proven. Owed, on the first dev pre-release carrying it:

1. Send a file over 8 MiB (a 10 to 20 MB video in a chat) with the deploy landing between two of its chunks: the upload FAILS (the client never retries a chunk) and the next attempt restarts under a new id and completes, the media plays, with exactly one `Chunk upload ... completed` line.
2. Cancel a second upload of the same size mid-way: one `Upload session ... cancelled` line, and `uploadStagingCount` in the admin panel back to 0.
3. No `Chunk upload ... could not be` ERROR and no `Upload staging ... not removed` WARN over the sitting.

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. Dev web, test account: send a 15-20 MB video into a DM. PASS: it completes and plays, with one `Chunk upload ... completed` line in the media-service dev log and no `could not be` ERROR.
2. Start a second 15-20 MB upload and cancel it mid-way: one `Upload session ... cancelled` line, the staging count back to 0 within a minute, no `Upload staging ... not removed` WARN.
3. If a dev deploy runs anyway, retry an upload across it: the next attempt restarts under a new id and completes.
