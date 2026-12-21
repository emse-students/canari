### Added - the phone apps fall back to `canari-emse.fr` if `canari.emse.fr` cannot be reached

A stable build of the Android and iPhone apps now knows both names of Canari: it talks to `canari.emse.fr` first and, only when that name gives no answer at all, to `canari-emse.fr`, checking at every launch and every return to the app. Android now carries its session itself, like iPhone, so it survives the switch ([decision](docs/wiki/decisions/2026-12-21/production-origin-fallback.md)).
