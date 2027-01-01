### Docs - the `localReady` boot design is amended after its deep review

The design keeps the anchor after init and draws a read-only list at `localReady` (composers stay disabled until MLS is ready), names every exit of the phase including the pre-live ones, and guards the single local write with the restore generation ([design](docs/wiki/frontend/local-ready-boot-design.md)).
