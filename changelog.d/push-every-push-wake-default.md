### Changed - a new estate starts in wake mode, and the full-path retirement readings are one file

Every push already goes to wake mode on a current client (salons and social included); a fresh estate now starts on `wake` (migration 054) so Google and Apple see no content by default, and `tools/read-only-sql/push-wake-floor.sql` holds the three production readings that gate retiring the full path for devices below version 2, which stays until they are few ([content-free-push](docs/wiki/protocols/content-free-push.md#12-every-push-in-wake-mode-owner-2026-12-24)).
