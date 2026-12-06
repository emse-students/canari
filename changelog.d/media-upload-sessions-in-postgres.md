### Changed - media-service's resumable upload sessions are rows in Postgres, their parts objects

A session and its received parts are rows and each staged part is an object of its own, so any replica takes the next part, answers the status or completes it, and a session's budget belongs to the session rather than to the process that reserved it (slice 3, [media-service](docs/wiki/services/media-service.md#slice-3-the-upload-sessions-built-2026-12-06)).
