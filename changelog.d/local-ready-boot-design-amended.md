### Docs - the `localReady` boot design is amended after its deep review

The design keeps the anchor after init, names every exit of the phase (the pre-live ones too) and its order against the store close, guards the single local write with the restore generation, lists the removals of the old rebuild, and gates the outbox flush on `mlsReady` ([design](docs/wiki/frontend/local-ready-boot-design.md)).
