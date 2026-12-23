### Fixed - a blueprint that fails to apply now says why

`apply-blueprints.py` printed only "Blueprint validation failed" (two production deploys, 2026-12-23); the public log now carries the model, field names and error codes, and the full text stays on the host ([authentik-blueprints](docs/wiki/infrastructure/authentik-blueprints.md)).
