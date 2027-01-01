### Added - the media tombstone window is the last retention duration to become an admin setting

How long the index keeps the trace of a purged media (default 90 days, 1 to 3650) is now set at `/admin/platform` and rendered by the privacy policy; a new tombstone is stamped at its purge, so a changed setting moves no stored one ([decision](docs/wiki/decisions/retention-expiry-by-trigger.md#the-media-tombstone-the-last-slice-2026-12-31)).
