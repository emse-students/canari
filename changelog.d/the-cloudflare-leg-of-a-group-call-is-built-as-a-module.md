### Added - the app's Cloudflare leg of a group call, as a module (not yet wired)

`CallCloudflareLeg` and its HTTP client speak the Cloudflare relay's proxy (seat, push, pull by roster, leave) with every frame still encrypted by the per-sender transforms; no switch changes and `groupCallVersion` stays 1 ([calls](docs/wiki/frontend/modules/calls.md#the-cloudflare-leg-of-the-app-wp-gc4-client-cloudflare-flavour-2026-12-08)).
