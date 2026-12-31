### Fixed - MiConnect's blueprint apply deletes the unused Docker connection that failed its monitor every few minutes

The release's apply now removes any Docker service connection no outpost uses (the leftover of the mounted socket), so the worker's only error line goes away at the next stable ([authentik-blueprints](docs/wiki/infrastructure/authentik-blueprints.md)).
