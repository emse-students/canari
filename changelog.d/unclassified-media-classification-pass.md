### Fixed - a served download no longer mints an unclassified media entry, and a one-off pass classifies the 436 that exist

A download of an object whose index entry was lost used to re-create it with no class, owner or size, so it could never be swept. It now serves the bytes and logs an error instead. A dry-run-first internal pass classifies the existing entries by what cites them and never deletes: [media-service](docs/wiki/services/media-service.md#the-one-off-classification-pass-and-the-download-that-minted-entries-2026-12-08), register C6.
