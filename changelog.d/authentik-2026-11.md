### Changed - MiConnect runs authentik 2026.11.0, its gate nginx 1.31.10

The blueprint applier and its tests no longer enter a tenant (authentik removed multi-tenancy), set
passwords through password devices and read the new flow-title and application-library shapes; the
release writes each stack's base URL from a GitHub secret and refuses an upgrade that would start
without one, CI's upgraded leg runs the real 2026.8 to 2026.11 upgrade, and the way back is a dump
restore, never the old tag ([authentik](docs/wiki/infrastructure/authentik.md#authentik-202611-2026-12-05-what-changed-the-rollout-the-way-back)).
