### Changed - an upload over 8 MiB no longer depends on one replica's disk

The chunk routes behind every blob over 8 MiB keep their contract but stage their chunks in the object store through the session rows, so any replica takes a chunk or completes the upload and a restart forgets nothing; an abandoned upload ends by its row's expiry ([the design](docs/wiki/services/media-service.md#slice-3b-the-legacy-chunk-route-built-2026-12-07)). Migration `004_media_chunk_uploads.sql` is additive.
