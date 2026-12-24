### Changed - a new estate starts in wake mode, and the full-path retirement readings are one file

Production has run `push_mode = wake` since 2026-12-14 (read 2026-12-24) and every push already goes to wake mode on a current client, so this changes only the default for a missing row and the seeds (migration 054). `tools/read-only-sql/push-wake-floor.sql` holds the three production readings that gate retiring the full path for devices below version 2, which stays until they are few ([content-free-push](docs/wiki/protocols/content-free-push.md#12-every-push-in-wake-mode-owner-2026-12-24)).
