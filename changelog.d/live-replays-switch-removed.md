### Removed - the live replays platform switch

Replays have been on in production since 2026-11-19 (the switch read `on` on both production and dev on 2026-12-24), so the switch is gone: the `/admin/platform` control, social-service's reader and the client's wait on
`/api/version` before a posts read. The organiser's "Rediffusion" switch is now the only lock, and `/api/version` still
publishes `liveReplays.mode: "on"` for the builds that gate on it
([live-replays](docs/wiki/live-replays.md#the-platform-switch-is-removed-2026-12-24)).
