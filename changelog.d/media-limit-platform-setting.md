### Changed - the upload ceiling is a platform setting, 200 MB by default

The largest file (posts, messages, documents) is `media_max_mb` in `/admin/platform`, journaled and read at every request; the `MEDIA_MAX_SIZE_MB` environment variable is gone. It is a ceiling, not a target ([decision](docs/wiki/decisions/2026-12-14/the-upload-ceiling-is-a-platform-setting.md)).
