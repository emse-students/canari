## P2 - Reading owed - An upload over 8 MiB on dev crosses a release

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built 2026-12-07, slice 3b of [the media-service entry](p2-media-service-and-call-service-have-a-gap-on-each-release.md): the legacy chunk route (`upload/chunk/*`, what `encryptAndUpload` calls for every blob over 8 MiB) stages its chunks in the object store through the session rows ([design](../services/media-service.md#slice-3b-the-legacy-chunk-route-built-2026-12-07)). The specs prove two replicas, a re-sent chunk and an abandoned upload against a memory store and a stubbed object store; Garage and a real deploy are NOT proven. Owed, on the first dev pre-release carrying it:

1. Send a file over 8 MiB (a 10 to 20 MB video in a chat) with the deploy landing between two of its chunks: the upload FAILS (the client never retries a chunk) and the next attempt restarts under a new id and completes, the media plays, with exactly one `Chunk upload ... completed` line.
2. Cancel a second upload of the same size mid-way: one `Upload session ... cancelled` line, and `uploadStagingCount` in the admin panel back to 0.
3. No `Chunk upload ... could not be` ERROR and no `Upload staging ... not removed` WARN over the sitting.
