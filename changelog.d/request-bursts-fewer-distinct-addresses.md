### Fixed - opening Canari no longer asks for hundreds of different addresses at once

Logos and group images are fetched only when their tile comes near the screen, and the sweep over the
communities and salons a device holds reads their rows in ONE request (`POST /api/mls/group-rows`)
instead of one per group, so people behind a shared address are no longer blocked by the host's crawl
protection ([request bursts](docs/wiki/decisions/2026-12-17/request-bursts.md)).
