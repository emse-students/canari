### Fixed - the blueprint apply survives a Postgres deadlock with the authentik worker

The worker owns the other half of the lock order on the task rows a delete cascades into, so Postgres could abort the apply; it is now re-run once on a typed `DeadlockDetected` (WARN), a second deadlock fails loudly, and the CI rig waits for the worker to settle before deleting its fixtures ([authentik-blueprints](docs/wiki/infrastructure/authentik-blueprints.md)).
