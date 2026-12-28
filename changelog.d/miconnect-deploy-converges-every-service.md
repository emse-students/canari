### Fixed - the MiConnect deploy recreates any service whose running image differs from its pin

The deploy read only server and worker, so a pin moved on the `gate` (nginx 1.31.9 running, 1.31.11 pinned) never reached production. It now compares every service of the stack, recreates a differing one alone, and refuses a differing database ([deploy](docs/wiki/infrastructure/authentik-release-deploy.md)).
