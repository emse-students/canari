### Added - the call service joins a Cloudflare relay room (dark, `groupCallVersion` unchanged)

A room token signing `mode: "cloudflare"` is now joined through the relay's proxy with no call socket, tiles, seat count and E2E evidence included; no server signs it for this build yet, so nothing changes for a user. [calls](docs/wiki/frontend/modules/calls.md#callservice-joins-the-cloudflare-relay-wp-gc4-client-2026-12-08)
