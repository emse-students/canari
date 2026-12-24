### Removed - the live replays platform switch

Replays have been on in production since 2026-11-19, so `platform_config.live_replays_mode` is gone: the column (a held
`DROP COLUMN`, core migration 053), the `/admin/platform` control, social-service's reader and the client's wait on
`/api/version` before a posts read. The organiser's "Rediffusion" switch is now the only lock, and `/api/version` still
publishes `liveReplays.mode: "on"` for the builds that gate on it
([live-replays](docs/wiki/live-replays.md#the-platform-switch-is-removed-2026-12-24)).
