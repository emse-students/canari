### Added - the Reseau console has a read-only role

MiConnect's `reseau` application admits a second group, `acces-reseau-lecture`, and sends it in the `groups` claim so the console can tell its read-only operators from its admins ([authentik](docs/wiki/infrastructure/authentik.md#the-reseau-console-of-the-mde-network-owner-2026-11-25)).
