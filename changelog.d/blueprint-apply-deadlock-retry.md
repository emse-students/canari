### Fixed - the blueprint apply survives a Postgres deadlock with the authentik worker

Deleting an object cascades to task rows the worker updates in its own lock order, so Postgres could abort the apply (and the CI rig clean-up); the whole atomic transaction is now run once more on a typed `DeadlockDetected`, logged as a WARN, and a second one still fails ([authentik-blueprints](docs/wiki/infrastructure/authentik-blueprints.md)).
