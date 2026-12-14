### Fixed - a ~1 GB video no longer fails to publish with "could not be saved on this device"

A video above the upload ceiling is now compressed in the composer, with progress and a cancel, before anything is written to the publish queue, so the raw source is never persisted whole. A video too long to fit the ceiling at the lowest quality (about 23 min at 100 MB) is refused at pick with its limit, whatever its weight. A write that really fails now says why, and a 413 has its own message ([decision](docs/wiki/decisions/2026-12-13/a-large-video-is-compressed-before-it-is-queued.md)).
