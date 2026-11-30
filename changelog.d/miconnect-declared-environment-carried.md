### Fixed - a stable no longer stops on a MiConnect secret added to the stack by hand

A release recreates MiConnect's server and worker on an environment staged in the stack's `.env` when every name that differs is a declared stack variable (`infrastructure/authentik/.env.example`) whose value the other container already runs, proven by compose's own dry run - never a rotated secret or a security setting; the morning preflight asks it every day ([authentik](docs/wiki/infrastructure/authentik.md#the-release-deploys-miconnects-version-2026-11-13)).
